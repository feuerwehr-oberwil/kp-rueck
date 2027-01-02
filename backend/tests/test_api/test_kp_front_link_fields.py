"""The live link's shared values (services/kp_front_link_fields.py): contact, address, people, photos."""

import asyncio
from contextlib import asynccontextmanager
from datetime import timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.live_link import Envelope, State
from app.models import (
    Event,
    EventAttendance,
    Incident,
    IncidentAssignment,
    KpFrontLink,
    KpFrontPhoto,
    Personnel,
    RekoReport,
    Setting,
    User,
)
from app.schemas.kp_front_link import LinkAnswer
from app.services import duplicates, kp_front_link, kp_front_link_fields, kp_front_link_view
from app.services.photo_storage import photo_storage
from app.utils.error_codes import DomainError

from .test_kp_front_link import (  # noqa: F401 - fixtures
    FRONT,
    NOW,
    SECRET,
    StubFront,
    card,
    desks,
    envelope,
    front,
    roster,
    say,
    shown,
    someone,
    state,
    tap,
    tick,
)

ANNA = {"name": "Muster Anna", "phone": "061 111 11 11"}
BEAT = {"name": "Beispiel Beat", "phone": "061 222 22 22"}
JPEG = b"\xff\xd8\xff" + b"0" * 64


def mark(*edits: str, **more: Any) -> dict[str, Any]:
    """Of a value of KP Front that knows these edits."""
    return {"mark": {"edits": sorted(edits), "when": NOW.isoformat(), **more}}


async def _link(client: AsyncClient, card: Incident) -> dict[str, Any]:
    link: dict[str, Any] = (await shown(client, card))["kp_front_link"]
    return link


async def _contact(client: AsyncClient, card: Incident) -> tuple[Any, Any]:
    seen = await shown(client, card)
    return seen["contact"], seen["contact_phone"]


async def _type(client: AsyncClient, card: Incident, **values: Any) -> None:
    response = await client.patch(f"/api/incidents/{card.id}", json=values)
    assert response.status_code == 200, response.text


async def _said(db: AsyncSession, front: StubFront) -> State:
    """What this board says now."""
    await tick(db)
    said = front.got[-1].state
    assert said
    return said


async def _here(db: AsyncSession, event_id: UUID, *names: str) -> list[Personnel]:
    """People of the roster who are checked in."""
    people = await roster(db, *names)
    for person in people:
        db.add(EventAttendance(event_id=event_id, personnel_id=person.id, checked_in=True, checked_in_at=NOW))
    await db.commit()
    return people


async def _crew(db: AsyncSession, card_id: UUID) -> set[UUID]:
    return {row.resource_id for row in await _rows(db, card_id)}


async def _rows(db: AsyncSession, card_id: UUID) -> list[IncidentAssignment]:
    return list(
        await db.scalars(
            select(IncidentAssignment)
            .where(IncidentAssignment.incident_id == card_id, IncidentAssignment.unassigned_at.is_(None))
            .execution_options(populate_existing=True)
        )
    )


async def _other_card(db: AsyncSession, event_id: UUID, *crew: Personnel) -> Incident:
    other = Incident(
        event_id=event_id, title="Keller", type="elementarereignis", priority="low", status="active",
        location_address="Poststrasse 6",
    )  # fmt: skip
    db.add(other)
    await db.flush()
    for person in crew:
        db.add(IncidentAssignment(incident_id=other.id, resource_type="personnel", resource_id=person.id))
    await db.commit()
    return other


@pytest.fixture
def photo_source(front: StubFront, monkeypatch: pytest.MonkeyPatch, tmp_path):
    """KP Front's photos by id; `asked` counts the reads."""
    monkeypatch.setattr(photo_storage, "photos_dir", tmp_path)
    monkeypatch.setattr(kp_front_link_fields, "_photo_wait", {})
    photos: dict[str, bytes] = {}
    asked: list[str] = []

    def serve(request: httpx.Request) -> httpx.Response:
        assert request.headers["X-Webhook-Secret"] == SECRET
        asked.append(request.url.path.rsplit("/", 1)[1])
        return httpx.Response(200, content=photos[asked[-1]])

    monkeypatch.setattr(kp_front_link, "client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(serve)))
    return photos, asked


async def _photo_tick(db: AsyncSession) -> None:
    @asynccontextmanager
    async def session():
        yield db

    await kp_front_link_fields.photo_tick(session)  # type: ignore[arg-type]


# ---------------------------------------------------------------- contact


async def test_a_new_contact_arrives_by_itself_and_says_when_it_was_set(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront
):
    card.contact = card.contact_phone = None
    await db_session.commit()
    body = envelope(state=state(contact=ANNA | mark("f1")))
    await say(editor_client, body)
    assert await _contact(editor_client, card) == ("Muster Anna", "061 111 11 11")
    assert (await _link(editor_client, card))["contact_from_front_at"].startswith(NOW.isoformat()[:19])
    await _type(editor_client, card, contact="Muster A.")
    assert not (await _link(editor_client, card))["contact_from_front_at"]
    await say(editor_client, body)
    assert (await _contact(editor_client, card))[0] == "Muster A.", "an unchanged value takes no correction back"
    said = (await _said(db_session, front)).contact
    assert said and said.name == "Muster A." and "f1" in said.mark.edits, "KP Front reads that its value was known"


@pytest.mark.parametrize("gone", [{"name": "", "phone": ""}, {"none": True}], ids=["cleared", "Entfällt"])
async def test_a_contact_cleared_there_is_cleared_here_and_cleared_against_a_change_is_asked(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront, gone: dict[str, Any]
):
    card.contact = card.contact_phone = None
    await db_session.commit()
    await say(editor_client, envelope(state=state(contact=ANNA | mark("f1"))))
    await _said(db_session, front)
    await say(editor_client, envelope(version=2, state=state(contact=gone | mark("f1", "f2"))))
    assert await _contact(editor_client, card) == (None, None)
    assert (await _link(editor_client, card))["contact_none"] is bool(gone.get("none"))
    said = (await _said(db_session, front)).contact
    assert said and said.none is bool(gone.get("none")) and said.mark.edits == ["f1", "f2"], "taken, not decided here"

    await _type(editor_client, card, contact="Probe Carla")
    await say(editor_client, envelope(version=3, state=state(contact=ANNA | mark("f1", "f3"))))
    await say(editor_client, envelope(version=4, state=state(contact=gone | mark("f1", "f4"))))
    question = (await _link(editor_client, card))["contact_question"]
    assert question["name"] == "" and question["none"] is bool(gone.get("none"))
    assert (await _contact(editor_client, card))[0] == "Probe Carla"


async def test_a_contact_cleared_here_stays_cleared_and_says_so(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront
):
    await _type(editor_client, card, contact=ANNA["name"], contact_phone=ANNA["phone"])
    await say(editor_client, envelope(state=state(contact=ANNA | mark("f1"))))
    await _said(db_session, front)
    await _type(editor_client, card, contact=None, contact_phone=None)
    await say(editor_client, envelope(state=state(contact=ANNA | mark("f1"))))
    assert await _contact(editor_client, card) == (None, None)
    said = (await _said(db_session, front)).contact
    assert said and said.name == "" and "f1" in said.mark.edits and len(said.mark.edits) == 3


@pytest.mark.parametrize("take", [True, False])
async def test_a_contact_changed_in_both_is_asked_once_and_the_first_answer_counts(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront, take: bool
):
    await _type(editor_client, card, contact=ANNA["name"], contact_phone=ANNA["phone"])
    await say(editor_client, envelope(state=state(contact=ANNA | mark("f1"))))
    await _type(editor_client, card, contact="Probe Carla", contact_phone=None)
    body = envelope(version=2, state=state(contact=BEAT | mark("f2")))
    await say(editor_client, body)
    question = (await _link(editor_client, card))["contact_question"]
    assert (question["name"], question["phone"]) == (BEAT["name"], BEAT["phone"]) and question["at"]
    assert (await _contact(editor_client, card))[0] == "Probe Carla"

    assert (await tap(editor_client, card, "contact", take=take, rev="of another one")).status_code == 409
    assert (await tap(editor_client, card, "contact", take=take, rev=question["rev"])).status_code == 200
    second = await tap(editor_client, card, "contact", take=not take, rev=question["rev"])
    assert second.status_code == 409, "the first answer counts"
    await say(editor_client, body)
    shown_still = (await _link(editor_client, card))["contact_question"]
    assert shown_still is None if take else not shown_still["ask"]
    assert (await _contact(editor_client, card))[0] == ("Beispiel Beat" if take else "Probe Carla")
    said = (await _said(db_session, front)).contact
    assert said and said.mark.kept == (None if take else ["f2"])
    if not take:  # kept apart, «Übernehmen» still ends the difference
        again = await tap(editor_client, card, "contact", take=True, rev=shown_still["rev"])
        assert again.status_code == 200, again.text
        assert (await _link(editor_client, card))["contact_question"] is None


async def test_what_kp_front_had_before_is_no_proof_that_it_saw_the_change_here(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront
):
    """Both change the value within the seconds of one exchange, and KP Front changes it back."""
    await _type(editor_client, card, contact=ANNA["name"], contact_phone=ANNA["phone"])
    await say(editor_client, envelope(state=state(contact=ANNA | mark("f1"))))
    await _said(db_session, front)
    await _type(editor_client, card, contact="Probe Carla", contact_phone=None)
    await _said(db_session, front)
    # Typed there without this board's change: the same words as before, and a new decision.
    await say(editor_client, envelope(version=3, state=state(contact=ANNA | mark("f1", "f3"))))
    assert (await _link(editor_client, card))["contact_question"]["name"] == ANNA["name"]
    assert (await _contact(editor_client, card))[0] == "Probe Carla"


async def test_released_an_accepted_contact_stays_and_an_unconfirmed_one_goes(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront
):
    await _type(editor_client, card, contact=ANNA["name"], contact_phone=ANNA["phone"])
    await say(editor_client, envelope(state=state(contact=ANNA | mark("f1"))))
    known = (await _said(db_session, front)).contact.mark.edits
    beat = BEAT | mark("f2", *known)
    await say(editor_client, envelope(version=2, state=state(contact=beat)))
    assert (await _contact(editor_client, card))[0] == BEAT["name"]
    await tap(editor_client, card, "release")
    assert (await _contact(editor_client, card))[0] == ANNA["name"]

    await tap(editor_client, card, "reconnect")
    await tick(db_session)
    steps = front.got[-1].steps
    await say(editor_client, envelope(version=3, steps=steps, state=state(contact=beat)))
    assert (await _contact(editor_client, card))[0] == BEAT["name"], "connected again, it counts as before"
    await _type(editor_client, card, contact="Probe Carla", contact_phone=None)
    await say(editor_client, envelope(version=4, steps=steps, state=state(contact=ANNA | mark("f4"))))
    question = (await _link(editor_client, card))["contact_question"]
    assert (await tap(editor_client, card, "contact", take=True, rev=question["rev"])).status_code == 200
    await tap(editor_client, card, "release")
    assert (await _contact(editor_client, card))[0] == ANNA["name"]


async def test_released_a_contact_typed_over_the_one_from_kp_front_stays(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront
):
    await say(editor_client, envelope(state=state(contact=ANNA | mark("f1"))))
    assert (await _contact(editor_client, card))[0] == ANNA["name"]
    await _type(editor_client, card, contact=BEAT["name"], contact_phone=BEAT["phone"])
    said = await _said(db_session, front)
    assert said.contact and said.contact.name == BEAT["name"]
    await tap(editor_client, card, "release")
    assert (await _contact(editor_client, card))[0] == BEAT["name"]


async def test_after_a_restored_backup_a_value_that_differs_is_a_question(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront
):
    await _type(editor_client, card, contact=ANNA["name"], contact_phone=ANNA["phone"])
    await say(editor_client, envelope(state=state(contact=ANNA | mark("f1"))))
    front.holds = (50, "of a state this board does not remember")
    await _said(db_session, front)
    front.holds = None
    said = await _said(db_session, front)
    assert front.got[-1].version > 50 and said.contact
    await say(editor_client, envelope(version=2, state=state(contact=BEAT | mark("f2", "typed in the lost weeks"))))
    assert (await _link(editor_client, card))["contact_question"]["name"] == BEAT["name"]


async def test_merged_into_another_card_the_contacts_of_both_are_a_question(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront, test_event: Event
):
    card.contact = card.contact_phone = None
    target = await _other_card(db_session, test_event.id)
    target.contact = "Probe Carla"
    await db_session.commit()
    await say(editor_client, envelope(state=state(contact=ANNA | mark("f1"))))
    await duplicates.merge_report(db_session, report=card, target=target, user=None)
    await db_session.commit()
    assert (await _contact(editor_client, target))[0] == "Probe Carla"
    assert (await _link(editor_client, target))["contact_question"]["name"] == ANNA["name"]
    await duplicates.unmerge_report(db_session, card, user=None)
    await db_session.commit()
    assert (await _contact(editor_client, card))[0] == ANNA["name"]
    assert (await _contact(editor_client, target))[0] == "Probe Carla"


# ---------------------------------------------------------------- address


async def _answer_address(client: AsyncClient, card: Incident, address: str, *, take: bool) -> None:
    rev = (await shown(client, card))["new_address_rev"]
    body = {"address": address, "rev": rev, "take": take}
    answer = await client.post(f"/api/incidents/{card.id}/new-address", json=body)
    assert answer.status_code == 200, answer.text


async def test_an_address_always_asks_and_a_kept_one_is_not_asked_again(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront
):
    mine = (await shown(editor_client, card))["location_address"]
    await say(editor_client, envelope(state=state(address={"address": mine, **mark("f1")})))
    assert (await shown(editor_client, card))["new_address"] is None
    there = {"address": "Musterweg 30", "lat": 47.5, "lng": 7.5, **mark("f1", "f2")}
    await say(editor_client, envelope(version=2, state=state(address=there)))
    seen = await shown(editor_client, card)
    assert (seen["new_address"], seen["location_address"]) == ("Musterweg 30", mine)
    await _answer_address(editor_client, card, "Musterweg 30", take=False)
    said = (await _said(db_session, front)).address
    assert said and said.mark.kept == ["f1", "f2"]
    await say(editor_client, envelope(version=3, state=state(address=there)))
    seen = await shown(editor_client, card)
    assert seen["new_address"] is None and seen["kp_front_link"]["address_differs"] == "Musterweg 30"
    await say(editor_client, envelope(version=4, state=state(address={"address": "Musterweg 32", **mark("f1", "f4")})))
    assert (await shown(editor_client, card))["new_address"] == "Musterweg 32"
    await say(editor_client, envelope(version=5, state=state(address={"address": mine, **mark("f1", "f5")})))
    assert (await shown(editor_client, card))["new_address"] is None


@pytest.mark.parametrize("take", [True, False])
async def test_a_pin_moved_further_than_a_few_metres_is_a_question_with_the_newest_place(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront, take: bool
):
    card.location_lat, card.location_lng = 47.5, 7.5
    await db_session.commit()
    mine = (await shown(editor_client, card))["location_address"]

    def pin(version: int, lat: float, **more: Any) -> dict[str, Any]:
        address = {"address": mine, "lat": lat, "lng": 7.5, **mark("f1", f"f{version}"), **more}
        return envelope(version=version, state=state(address=address))

    await say(editor_client, pin(1, 47.5))
    await _said(db_session, front)
    await say(editor_client, pin(2, 47.5001))  # 11 m
    await say(editor_client, pin(3, 47.51, rough=True))
    assert (await shown(editor_client, card))["new_address"] is None, "near enough, or only looked up"
    await say(editor_client, pin(4, 47.501))
    await say(editor_client, pin(5, 47.502))
    seen = await shown(editor_client, card)
    assert (seen["new_address"], seen["new_address_pin"]) == (mine, True)
    await _type(editor_client, card, location_address=mine)
    assert (await shown(editor_client, card))["new_address"] == mine, "typing the same text answers nothing"

    await _answer_address(editor_client, card, mine, take=take)
    seen = await shown(editor_client, card)
    assert float(seen["location_lat"]) == (47.502 if take else 47.5)
    await _said(db_session, front)
    await say(editor_client, pin(5, 47.502))
    link = await _link(editor_client, card)
    assert (await shown(editor_client, card))["new_address"] is None
    assert link["pin_differs_m"] == (None if take else 222)


async def test_an_open_question_goes_when_the_offered_address_is_typed_here(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront
):
    there = {"address": "Musterweg 30", **mark("f1")}
    await say(editor_client, envelope(state=state(address=there)))
    assert (await shown(editor_client, card))["new_address"]
    await _type(editor_client, card, location_address="Musterweg 30")
    said = (await _said(db_session, front)).address
    assert said and "f1" in said.mark.edits, "the same value knows the other one"
    assert (await shown(editor_client, card))["new_address"] is None


async def test_the_alarms_own_open_question_is_not_replaced(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront
):
    card.address_offer = {"address": "Alarmweg 1", "lat": None, "lng": None, "revision": 7, "answer": None}
    await db_session.commit()
    await say(editor_client, envelope(state=state(address={"address": "Musterweg 30", **mark("f1")})))
    assert (await shown(editor_client, card))["new_address"] == "Alarmweg 1"
    await _answer_address(editor_client, card, "Alarmweg 1", take=False)
    await tick(db_session)
    assert (await shown(editor_client, card))["new_address"] == "Musterweg 30"


async def test_an_old_tap_on_a_moved_pin_takes_no_newer_place(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront
):
    card.location_lat, card.location_lng = 47.5, 7.5
    await db_session.commit()
    mine = (await shown(editor_client, card))["location_address"]
    revs = []
    for version, lat in ((1, 47.501), (2, 47.502)):
        there = {"address": mine, "lat": lat, "lng": 7.5, **mark(f"f{version}")}
        await say(editor_client, envelope(version=version, state=state(address=there)))
        revs.append((await shown(editor_client, card))["new_address_rev"])
    url = f"/api/incidents/{card.id}/new-address"
    for rev, status in ((revs[0], 409), (None, 409), (revs[1], 200), (revs[1], 200)):
        answer = await editor_client.post(url, json={"address": mine, "rev": rev, "take": True})
        assert answer.status_code == status, answer.text
    assert float((await shown(editor_client, card))["location_lat"]) == 47.502


async def test_an_address_kept_apart_can_still_be_taken_and_the_next_change_asks_again(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront
):
    there = {"address": "Musterweg 30", "lat": 47.5, "lng": 7.5, **mark("f1")}
    await say(editor_client, envelope(state=state(address=there)))
    await _answer_address(editor_client, card, "Musterweg 30", take=False)
    await _said(db_session, front)
    await _type(editor_client, card, location_address="Musterweg 32")
    await _said(db_session, front)
    assert (await shown(editor_client, card))["new_address"] == "Musterweg 30", "it was kept against the other one"
    await _answer_address(editor_client, card, "Musterweg 30", take=False)
    await _said(db_session, front)
    link = await _link(editor_client, card)
    assert link["address_differs"] == "Musterweg 30"
    assert (await tap(editor_client, card, "address", take=True, rev="of another one")).status_code == 409
    taken = await tap(editor_client, card, "address", take=True, rev=link["address_rev"])
    assert taken.status_code == 200, taken.text
    seen = await shown(editor_client, card)
    assert (seen["location_address"], float(seen["location_lat"])) == ("Musterweg 30", 47.5)
    assert seen["new_address"] is None and seen["kp_front_link"]["address_differs"] is None


async def test_an_address_written_in_another_way_is_taken_once(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront
):
    """The alarm's rule calls the two the same place, and the link's does not."""
    db_session.add(Setting(key="home_city", value="Musterdorf"))
    await db_session.commit()
    await _type(editor_client, card, location_address="Teststrasse 82")
    there = {"address": "Musterdorf, Teststrasse 82", **mark("f1")}
    await say(editor_client, envelope(state=state(address=there)))
    await _answer_address(editor_client, card, there["address"], take=True)
    await _said(db_session, front)
    assert (await shown(editor_client, card))["new_address"] is None


# ---------------------------------------------------------------- people


async def test_a_corrected_time_is_the_same_stay_and_a_new_one_an_arrival(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront, test_event: Event
):
    (anna,) = await _here(db_session, test_event.id, "Muster Anna")

    async def present(version: int, *people: dict[str, Any]) -> set[UUID]:
        await say(editor_client, envelope(version=version, state=state(people=list(people))))
        return await _crew(db_session, card.id)

    assert await present(1, someone("Muster Anna", since=NOW.isoformat()), {"name": "Gast Gerda"}) == {anna.id}
    assert [person["name"] for person in (await _link(editor_client, card))["present"]] == ["Muster Anna", "Gast Gerda"]
    (row,) = await _rows(db_session, card.id)
    await editor_client.post(f"/api/incidents/{card.id}/unassign/{row.id}")
    later = (NOW + timedelta(hours=1)).isoformat()
    assert await present(2, someone("Muster Anna", since=later)) == set(), "only the time was corrected"
    assert await present(3) == set()
    assert await present(4, someone("Muster Anna", since=later)) == set(), "still the stay somebody ended here"
    assert await present(5, someone("Muster Anna", since=later, stay=2)) == {anna.id}
    assert await present(6) == set(), "gone there, and only the link had put them here"
    assert await present(7, someone("Muster Anna", since=later, stay=2)) == {anna.id}, "the departure was undone"


async def test_a_row_somebody_here_works_with_is_theirs(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront, test_event: Event
):
    anna, beat, carla = await _here(db_session, test_event.id, "Muster Anna", "Beispiel Beat", "Probe Carla")
    everybody = [someone("Muster Anna"), someone("Beispiel Beat"), someone("Probe Carla")]
    other = await _other_card(db_session, test_event.id)
    await say(editor_client, envelope(state=state(people=everybody)))
    rows = {row.resource_id: row.id for row in await _rows(db_session, card.id)}
    led = await editor_client.patch(f"/api/incidents/{card.id}/assignments/{rows[anna.id]}", json={"is_leader": True})
    assert led.status_code == 200, led.text
    away = {"target_incident_id": str(other.id), "assignment_ids": [str(rows[beat.id])]}
    moved = await editor_client.post(f"/api/incidents/{card.id}/transfer", json=away)
    assert moved.status_code == 200, moved.text

    await say(editor_client, envelope(state=state(people=everybody)))
    assert (await _link(editor_client, card))["elsewhere"] == [], "moved on by somebody here: no question"
    await say(editor_client, envelope(version=2, state=state(people=[])))
    assert await _crew(db_session, card.id) == {anna.id}
    assert await _crew(db_session, other.id) == {beat.id}
    assert carla.id not in await _crew(db_session, card.id)
    assert (await tap(editor_client, card, "release")).status_code == 200
    assert await _crew(db_session, card.id) == {anna.id}


async def test_a_name_alone_assigns_and_removes_nobody(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront, test_event: Event
):
    """A guest with a member's name, and two members with one name."""
    anna, _beat = await _here(db_session, test_event.id, "Muster Anna", "Beispiel Beat")
    twin = Personnel(name="Muster Anna", status="available")
    db_session.add(twin)
    await db_session.commit()
    guest = {"name": "Muster Anna", "ids": []}
    await say(editor_client, envelope(state=state(people=[guest, {"name": "Beispiel Beat"}], leader=guest)))
    assert await _crew(db_session, card.id) == set()
    link = await _link(editor_client, card)
    assert link["leader_name"] == "Muster Anna" and (await shown(editor_client, card))["leader_name"] is None
    await say(editor_client, envelope(version=2, state=state(people=[guest, someone("Muster Anna")])))
    assert await _crew(db_session, card.id) == {anna.id}
    assert [person["name"] for person in (await _link(editor_client, card))["present"]] == ["Muster Anna"] * 2
    people = (await _said(db_session, front)).people or []
    assert [(person.name, person.ids) for person in people] == [("Muster Anna", ["divera:Muster Anna"])]


@pytest.mark.parametrize("take", [True, False])
async def test_somebody_at_two_places_is_asked_and_never_moved_by_itself(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    card: Incident,
    front: StubFront,
    test_event: Event,
    take: bool,
):
    (anna,) = await _here(db_session, test_event.id, "Muster Anna")
    other = await _other_card(db_session, test_event.id, anna)
    here = envelope(state=state(people=[someone("Muster Anna", since=NOW.isoformat())]))
    await say(editor_client, here)
    (asked,) = (await _link(editor_client, card))["elsewhere"]
    assert (asked["holder"], asked["holder_id"]) == ("Poststrasse 6", str(other.id)) and asked["since"]
    assert await _crew(db_session, card.id) == set()

    body = {"take": take, "personnel_id": str(anna.id), "holder_id": str(other.id), "stay": 1}
    wrong = await tap(editor_client, card, "person", **(body | {"holder_id": str(uuid4())}))
    assert wrong.status_code == 409
    done = await tap(editor_client, card, "person", **body)
    assert done.status_code == 200, done.text
    assert (await tap(editor_client, card, "person", **(body | {"take": not take}))).status_code == 409
    await say(editor_client, here)
    assert (await _link(editor_client, card))["elsewhere"] == []
    assert await _crew(db_session, card.id) == ({anna.id} if take else set())
    assert await _crew(db_session, other.id) == (set() if take else {anna.id})
    await tap(editor_client, card, "release")
    assert await _crew(db_session, card.id) == ({anna.id} if take else set()), "moved by a person: it stays"


async def test_left_where_they_are_holds_for_one_stay(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront, test_event: Event
):
    (anna,) = await _here(db_session, test_event.id, "Muster Anna")
    other = await _other_card(db_session, test_event.id, anna)

    async def asked(version: int, *people: dict[str, Any]) -> int:
        await say(editor_client, envelope(version=version, state=state(people=list(people))))
        return len((await _link(editor_client, card))["elsewhere"])

    assert await asked(1, someone("Muster Anna")) == 1
    body = {"take": False, "personnel_id": str(anna.id), "holder_id": str(other.id), "stay": 1}
    assert (await tap(editor_client, card, "person", **body)).status_code == 200
    assert await asked(2, someone("Muster Anna", since=NOW.isoformat())) == 0
    assert await asked(3) == 0
    assert await asked(4, someone("Muster Anna", stay=2)) == 1
    for take in (True, False):  # a desk that still shows the first stay
        assert (await tap(editor_client, card, "person", **(body | {"take": take}))).status_code == 409
    assert await _crew(db_session, other.id) == {anna.id}
    assert len((await _link(editor_client, card))["elsewhere"]) == 1
    assert (await tap(editor_client, card, "person", **(body | {"stay": 2}))).status_code == 200


async def test_the_crew_from_kp_front_goes_with_a_merge_and_back(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront, test_event: Event
):
    (anna,) = await _here(db_session, test_event.id, "Muster Anna")
    target = await _other_card(db_session, test_event.id)
    await say(editor_client, envelope(state=state(people=[someone("Muster Anna")])))
    await duplicates.merge_report(db_session, report=card, target=target, user=None)
    await db_session.commit()
    assert await _crew(db_session, target.id) == {anna.id}
    await duplicates.unmerge_report(db_session, card, user=None)
    await db_session.commit()
    assert (await _crew(db_session, card.id), await _crew(db_session, target.id)) == ({anna.id}, set())
    await say(editor_client, envelope(version=2, state=state(people=[])))
    assert await _crew(db_session, card.id) == set()


# ---------------------------------------------------------------- photos


async def test_photos_come_once_and_go_with_their_source(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront, photo_source, tmp_path
):
    photos, asked = photo_source
    photo, taken = str(uuid4()), (NOW - timedelta(hours=2)).isoformat()
    photos[photo] = JPEG
    await say(editor_client, envelope(state=state(photos=[{"id": photo, "at": taken}])))
    await _photo_tick(db_session)
    await _photo_tick(db_session)
    assert asked == [photo]
    (seen,) = (await _link(editor_client, card))["photos"]
    assert seen["at"].startswith(taken[:19]), "when it was taken, not when it came"
    got = await editor_client.get(f"/api/photos/{seen['incident_id']}/{seen['filename']}")
    assert got.content == JPEG

    corrected = (NOW - timedelta(hours=3)).isoformat()
    await say(editor_client, envelope(version=2, state=state(photos=[{"id": photo, "at": corrected}])))
    await _photo_tick(db_session)
    (again,) = (await _link(editor_client, card))["photos"]
    assert again["at"][:16] == corrected[:16] and again["filename"] == seen["filename"] and asked == [photo]
    await say(editor_client, envelope(version=3, state=state(photos=[])))
    await _photo_tick(db_session)
    assert (await _link(editor_client, card))["photos"] == []
    assert await db_session.scalar(select(func.count()).select_from(KpFrontPhoto)) == 0
    assert list(tmp_path.rglob("*.jpg")) == []


async def test_a_photo_that_is_too_large_or_no_picture_holds_up_no_other(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    card: Incident,
    front: StubFront,
    photo_source,
    monkeypatch: pytest.MonkeyPatch,
):
    photos, _asked = photo_source
    monkeypatch.setattr(photo_storage, "max_size_bytes", 1000)
    good = str(uuid4())
    photos |= {str(uuid4()): JPEG + b"0" * 1000, str(uuid4()): b"<html>", good: JPEG}
    await say(editor_client, envelope(state=state(photos=[{"id": photo} for photo in photos])))
    await _photo_tick(db_session)
    kept = (await db_session.scalars(select(KpFrontPhoto.photo_id))).all()
    assert [str(photo) for photo in kept] == [good]


async def test_a_photo_taken_here_names_no_time(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront
):
    photo = uuid4()
    db_session.add(RekoReport(incident_id=card.id, token="t", is_draft=False, photos_json=[f"{photo}.jpg"]))
    await db_session.commit()
    await say(editor_client, envelope(state=state()))
    assert [(one.id, one.at) for one in (await _said(db_session, front)).photos or []] == [(photo, None)]


async def test_kp_front_reads_only_a_photo_the_card_names(editor_client: AsyncClient, card: Incident, front: StubFront):
    url = f"/api/alarms/link/{card.id}/photos/{uuid4()}"
    assert (await editor_client.get(url, headers={"X-Webhook-Secret": "x"})).status_code == 403
    assert (await editor_client.get(url, headers={"X-Webhook-Secret": SECRET})).status_code == 404


# ---------------------------------------------------------------- at the same moment


async def test_two_desks_answer_one_contact_and_two_workers_read_one_photo(desks, photo_source, tmp_path):
    sessions, card, user = desks
    photos, _asked = photo_source
    photo = uuid4()
    photos[str(photo)] = JPEG
    said = envelope(
        alarms=[{"source": "kp-rueck", "id": str(card.id)}],
        state=state(contact=BEAT | mark("f1"), photos=[{"id": str(photo)}]),
    )
    async with sessions() as db:
        (await db.get_one(Incident, card.id)).contact = "Probe Carla"
        await db.commit()
        assert (await kp_front_link.receive(db, Envelope.model_validate(said))).status == "linked"
        await db.commit()
        seen = (await kp_front_link_view.views(db, [await db.get_one(Incident, card.id)]))[card.id].link
        assert seen and seen.contact_question
        rev = seen.contact_question.rev

    async def desk(take: bool) -> bool | None:
        async with sessions() as db:
            reply = LinkAnswer(front_id=FRONT, action="contact", take=take, rev=rev)
            try:
                await kp_front_link.answer(db, card.id, reply, user=await db.get_one(User, user.id))
            except DomainError:
                return None
            await asyncio.sleep(0.1)
            await db.commit()
            return take

    (first,) = [answer for answer in await asyncio.gather(desk(True), desk(False)) if answer is not None]
    await asyncio.gather(*(kp_front_link_fields.photo_tick(sessions) for _ in range(2)))
    async with sessions() as db:
        assert (await db.get_one(Incident, card.id)).contact == (BEAT["name"] if first else "Probe Carla")
        (row,) = (await db.scalars(select(KpFrontPhoto))).all()
        assert [file.stem for file in tmp_path.rglob("*.jpg")] == [str(row.file_id)]
        assert await db.get(KpFrontLink, FRONT)
