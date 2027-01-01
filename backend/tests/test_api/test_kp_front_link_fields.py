"""The live link's shared values (services/kp_front_link_fields.py): contact, address, people, photos."""

from datetime import timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Event, EventAttendance, Incident, IncidentAssignment, KpFrontLink, KpFrontPhoto, Personnel
from app.services import kp_front_link
from app.services.photo_storage import photo_storage

from .test_kp_front_link import (  # noqa: F401 - fixtures
    FRONT,
    NOW,
    SECRET,
    StubFront,
    card,
    envelope,
    front,
    say,
    shown,
    state,
    tap,
    tick,
)

ANNA = {"name": "Muster Anna", "phone": "061 111 11 11"}
BEAT = {"name": "Beispiel Beat", "phone": "061 222 22 22"}
JPEG = b"\xff\xd8\xff" + b"0" * 64


async def _link(client: AsyncClient, card: Incident) -> dict[str, Any]:
    link: dict[str, Any] = (await shown(client, card))["kp_front_link"]
    return link


async def _contact(client: AsyncClient, card: Incident) -> tuple[Any, Any]:
    seen = await shown(client, card)
    return seen["contact"], seen["contact_phone"]


async def _type(client: AsyncClient, card: Incident, **values: Any) -> None:
    response = await client.patch(f"/api/incidents/{card.id}", json=values)
    assert response.status_code == 200, response.text


async def _person(db: AsyncSession, event_id: UUID, name: str) -> Personnel:
    person = Personnel(name=name, status="available")
    db.add(person)
    await db.flush()
    db.add(EventAttendance(event_id=event_id, personnel_id=person.id, checked_in=True, checked_in_at=NOW))
    await db.commit()
    return person


async def _crew(db: AsyncSession, card_id: UUID) -> set[UUID]:
    return set(
        await db.scalars(
            select(IncidentAssignment.resource_id).where(
                IncidentAssignment.incident_id == card_id, IncidentAssignment.unassigned_at.is_(None)
            )
        )
    )


async def _other_card(db: AsyncSession, event_id: UUID, person: Personnel) -> Incident:
    other = Incident(
        event_id=event_id,
        title="Keller",
        type="elementarereignis",
        priority="low",
        status="active",
        location_address="Poststrasse 6",
    )
    db.add(other)
    await db.flush()
    db.add(IncidentAssignment(incident_id=other.id, resource_type="personnel", resource_id=person.id))
    await db.commit()
    return other


async def test_a_new_contact_arrives_by_itself_and_says_where_it_is_from(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    card: Incident,
    front: StubFront,
):
    card.contact = card.contact_phone = None
    await db_session.commit()
    await say(editor_client, envelope(version=1, state=state(contact=ANNA)))
    assert await _contact(editor_client, card) == ("Muster Anna", "061 111 11 11")
    assert (await _link(editor_client, card))["contact_from_front_at"]
    await _type(editor_client, card, contact="Muster A.")
    assert not (await _link(editor_client, card))["contact_from_front_at"]
    # an unchanged value from there does not take the correction back
    await say(editor_client, envelope(version=1, state=state(contact=ANNA)))
    assert (await _contact(editor_client, card))[0] == "Muster A."


@pytest.mark.parametrize("take", [True, False])
async def test_a_contact_changed_in_both_is_asked_once(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    card: Incident,
    front: StubFront,
    take: bool,
):
    await _type(editor_client, card, contact=ANNA["name"], contact_phone=ANNA["phone"])
    await say(editor_client, envelope(version=1, state=state(contact=ANNA)))
    await _type(editor_client, card, contact="Probe Carla", contact_phone=None)
    await say(editor_client, envelope(version=2, state=state(contact=BEAT)))
    assert (await _link(editor_client, card))["contact_question"] == BEAT
    assert (await _contact(editor_client, card))[0] == "Probe Carla"

    old = await tap(editor_client, card, "contact", take=take, contact=ANNA)
    assert old.status_code == 409
    assert (await tap(editor_client, card, "contact", take=take, contact=BEAT)).status_code == 200
    await say(editor_client, envelope(version=2, state=state(contact=BEAT)))
    assert (await _link(editor_client, card))["contact_question"] is None
    assert (await _contact(editor_client, card))[0] == ("Beispiel Beat" if take else "Probe Carla")
    await tick(db_session)
    said = front.got[-1].state
    assert said and bool(said.refused.get("contact")) is not take


async def test_a_contact_decided_in_kp_front_ends_the_question_here(
    editor_client: AsyncClient,
    card: Incident,
    front: StubFront,
):
    await _type(editor_client, card, contact="Probe Carla", contact_phone=None)
    await say(editor_client, envelope(version=1, state=state(contact=BEAT)))
    assert (await _link(editor_client, card))["contact_question"] == BEAT
    await say(editor_client, envelope(version=2, state=state(contact=BEAT, refused={"contact": "carla probe|"})))
    assert (await _contact(editor_client, card))[0] == "Probe Carla"  # the key of another value decides nothing
    await say(editor_client, envelope(version=3, state=state(contact=BEAT, refused={"contact": "probe carla|"})))
    assert (await _contact(editor_client, card))[0] == "Beispiel Beat"


async def test_an_address_always_asks_and_a_kept_one_is_not_asked_again(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    card: Incident,
    front: StubFront,
):
    mine = (await shown(editor_client, card))["location_address"]
    await say(editor_client, envelope(version=1, state=state(address={"address": mine})))
    assert (await shown(editor_client, card))["new_address"] is None
    there = {"address": "Musterweg 30", "lat": 47.5, "lng": 7.5}
    await say(editor_client, envelope(version=2, state=state(address=there)))
    seen = await shown(editor_client, card)
    assert (seen["new_address"], seen["location_address"]) == ("Musterweg 30", mine)
    kept = await editor_client.post(
        f"/api/incidents/{card.id}/new-address", json={"address": "Musterweg 30", "take": False}
    )
    assert kept.status_code == 200, kept.text
    await tick(db_session)
    said = front.got[-1].state
    assert said and said.refused == {"address": "musterweg 30"}
    await say(editor_client, envelope(version=3, state=state(address=there)))
    seen = await shown(editor_client, card)
    assert seen["new_address"] is None and seen["kp_front_link"]["address_differs"] == "Musterweg 30"
    await say(editor_client, envelope(version=4, state=state(address={"address": "Musterweg 32"})))
    assert (await shown(editor_client, card))["new_address"] == "Musterweg 32"
    await say(editor_client, envelope(version=5, state=state(address={"address": mine})))
    assert (await shown(editor_client, card))["new_address"] is None


async def test_who_is_present_joins_the_crew_once_per_stay(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    card: Incident,
    front: StubFront,
    test_event: Event,
):
    anna = await _person(db_session, test_event.id, "Muster Anna")
    people = [{"name": "Anna Muster", "since": NOW.isoformat()}, {"name": "Gast Gerda"}]
    await say(editor_client, envelope(version=1, state=state(people=people, leader={"name": "Muster Anna"})))
    assert await _crew(db_session, card.id) == {anna.id}
    assert (await _link(editor_client, card))["present"] == [
        {"name": "Anna Muster", "leads": True},
        {"name": "Gast Gerda", "leads": False},
    ]
    row = await db_session.scalar(select(IncidentAssignment).where(IncidentAssignment.resource_id == anna.id))
    assert row
    await editor_client.post(f"/api/incidents/{card.id}/unassign/{row.id}")
    await say(editor_client, envelope(version=1, state=state(people=people)))
    assert await _crew(db_session, card.id) == set(), "whoever was taken off here is not put back"
    people[0]["since"] = (NOW + timedelta(hours=1)).isoformat()
    await say(editor_client, envelope(version=2, state=state(people=people)))
    assert await _crew(db_session, card.id) == {anna.id}
    await say(editor_client, envelope(version=3, state=state(people=[])))
    assert await _crew(db_session, card.id) == set()


async def test_leaving_kp_front_releases_nobody_assigned_here(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    card: Incident,
    front: StubFront,
    test_event: Event,
):
    anna = await _person(db_session, test_event.id, "Muster Anna")
    db_session.add(IncidentAssignment(incident_id=card.id, resource_type="personnel", resource_id=anna.id))
    await db_session.commit()
    await say(editor_client, envelope(version=1, state=state(people=[{"name": "Muster Anna"}])))
    await say(editor_client, envelope(version=2, state=state(people=[])))
    assert await _crew(db_session, card.id) == {anna.id}
    await tick(db_session)
    said = front.got[-1].state
    assert said and [person.name for person in said.people or []] == ["Muster Anna"]


@pytest.mark.parametrize("take", [True, False])
async def test_somebody_at_two_places_is_asked_and_never_moved_by_itself(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    card: Incident,
    front: StubFront,
    test_event: Event,
    take: bool,
):
    anna = await _person(db_session, test_event.id, "Muster Anna")
    other = await _other_card(db_session, test_event.id, anna)
    here = state(people=[{"name": "Muster Anna", "since": NOW.isoformat()}])
    await say(editor_client, envelope(version=1, state=here))
    (asked,) = (await _link(editor_client, card))["elsewhere"]
    assert (asked["holder"], asked["holder_id"]) == ("Poststrasse 6", str(other.id))
    assert await _crew(db_session, card.id) == set()

    body = {"take": take, "personnel_id": str(anna.id), "holder_id": str(other.id)}
    wrong = await tap(editor_client, card, "person", **(body | {"holder_id": str(uuid4())}))
    assert wrong.status_code == 409
    done = await tap(editor_client, card, "person", **body)
    assert done.status_code == 200, done.text
    await say(editor_client, envelope(version=1, state=here))
    assert (await _link(editor_client, card))["elsewhere"] == []
    assert await _crew(db_session, card.id) == ({anna.id} if take else set())
    assert await _crew(db_session, other.id) == (set() if take else {anna.id})


async def test_photos_come_once_and_go_with_their_source(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    card: Incident,
    front: StubFront,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path,
):
    monkeypatch.setattr(photo_storage, "photos_dir", tmp_path)
    photo, asked = uuid4(), []

    def serve(request: httpx.Request) -> httpx.Response:
        if request.method == "GET":
            assert request.url.path == f"/api/alarms/link/{FRONT}/photos/{photo}"
            asked.append(request.url.path)
            return httpx.Response(200, content=JPEG)
        return front(request)

    monkeypatch.setattr(kp_front_link, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(serve)))
    await say(editor_client, envelope(version=1, state=state(photos=[{"id": str(photo)}])))
    await tick(db_session)
    await tick(db_session)
    assert len(asked) == 1
    (seen,) = (await _link(editor_client, card))["photos"]
    got = await editor_client.get(f"/api/photos/{seen['incident_id']}/{seen['filename']}")
    assert got.content == JPEG
    said = front.got[-1].state
    assert said and said.photos == [], "a photo from there is never offered back"

    await say(editor_client, envelope(version=2, state=state(photos=[])))
    await tick(db_session)
    assert await db_session.scalar(select(KpFrontPhoto)) is None
    assert (await _link(editor_client, card))["photos"] == []


async def test_kp_front_reads_only_a_photo_the_card_names(
    editor_client: AsyncClient,
    card: Incident,
    front: StubFront,
):
    url = f"/api/alarms/link/{card.id}/photos/{uuid4()}"
    assert (await editor_client.get(url, headers={"X-Webhook-Secret": "x"})).status_code == 403
    assert (await editor_client.get(url, headers={"X-Webhook-Secret": SECRET})).status_code == 404


async def test_released_the_link_takes_back_only_what_it_wrote(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    card: Incident,
    front: StubFront,
    test_event: Event,
):
    anna = await _person(db_session, test_event.id, "Muster Anna")
    beat = await _person(db_session, test_event.id, "Beispiel Beat")
    db_session.add(IncidentAssignment(incident_id=card.id, resource_type="personnel", resource_id=beat.id))
    card.contact = card.contact_phone = None
    await db_session.commit()
    people = [{"name": "Muster Anna"}, {"name": "Beispiel Beat"}]
    there = {"address": "Musterweg 30"}
    await say(editor_client, envelope(version=1, state=state(contact=ANNA, people=people, address=there)))
    assert await _crew(db_session, card.id) == {anna.id, beat.id}
    assert (await tap(editor_client, card, "release")).status_code == 200
    assert await _crew(db_session, card.id) == {beat.id}
    assert await _contact(editor_client, card) == (None, None)
    assert (await shown(editor_client, card))["new_address"] is None
    link = await db_session.get(KpFrontLink, FRONT, populate_existing=True)
    assert link and not link.answers["joined"]
