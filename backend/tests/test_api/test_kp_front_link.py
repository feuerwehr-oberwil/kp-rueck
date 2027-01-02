"""The live link to KP Front (services/kp_front_link.py): POST /api/alarms/link, the taps on the
card, and the sender. KP Front is a stub at the module's `client` seam.
"""

import asyncio
import hashlib
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
import pytest_asyncio
from httpx import AsyncClient
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app import live_link
from app.config import settings
from app.crud import events as events_crud
from app.database import AppSession
from app.live_link import Answer, Envelope
from app.models import (
    AuditLog,
    DiveraEmergency,
    Event,
    EventLead,
    Incident,
    IncidentAssignment,
    KpFrontLink,
    Personnel,
    PersonnelExternalIdentity,
    StatusTransition,
    User,
)
from app.schemas import EventUpdate
from app.schemas.kp_front_link import LinkAnswer
from app.services import alarm_attach, kp_front_link
from app.utils.error_codes import DomainError

SECRET = "l" * 40
ALARM_SECRET = "w" * 40
FRONT = UUID("00000000-0000-4000-8000-00000000f401")
NOW = datetime.now(UTC).replace(microsecond=0)


class StubFront:
    """KP Front's end of the link: it keeps the newest state per Einsatz."""

    def __init__(self) -> None:
        self.got: list[Envelope] = []
        self.status = 200
        self.answer: dict[str, Any] = {}
        #: an answer that is not simply «yes, I have it»: (version, digest)
        self.holds: tuple[int, str] | None = None

    def __call__(self, request: httpx.Request) -> httpx.Response:
        assert str(request.url) == "https://front.example.org/api/alarms/link"
        assert request.headers["X-Webhook-Secret"] == SECRET
        if self.status != 200:
            return httpx.Response(self.status)
        envelope = Envelope.model_validate_json(request.content)
        self.got.append(envelope)
        have, digest = self.holds or (envelope.version, envelope.digest)
        here = envelope.decision
        said = {
            "status": "apart" if here.apart else "linked",
            "steps": sorted(here.steps),
            "have": have,
            "digest": digest,
        }
        return httpx.Response(200, json=said | self.answer)


@pytest.fixture
def front(monkeypatch: pytest.MonkeyPatch) -> StubFront:
    stub = StubFront()
    monkeypatch.setattr(settings, "kp_front_link", SECRET)
    monkeypatch.setattr(settings, "kp_front_alarm_url", "https://front.example.org/api/alarms")
    monkeypatch.setattr(settings, "kp_front_alarm_secret", "f" * 40)
    monkeypatch.setattr(settings, "alarm_webhook_secret", ALARM_SECRET)
    monkeypatch.setattr(settings, "demo_mode", False)
    monkeypatch.setattr(kp_front_link, "client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(stub)))
    return stub


@pytest_asyncio.fixture
async def card(db_session: AsyncSession, test_incident: Incident) -> Incident:
    """A card that came from KP Front: the link is certain."""
    test_incident.source, test_incident.source_ref = live_link.FRONT, str(FRONT)
    test_incident.status = "active"
    db_session.add(
        StatusTransition(incident_id=test_incident.id, from_status="incoming", to_status="active", timestamp=NOW)
    )
    await db_session.commit()
    return test_incident


def envelope(front_id: UUID = FRONT, version: int = 1, **more: Any) -> dict[str, Any]:
    place = {"title": "Brand", "address": "Hauptstrasse 123, Basel", "started_at": NOW.isoformat()}
    said = {"sender": "kp-front", "incident": str(front_id), "version": version, "place": place, **more}
    # The fingerprint KP Front computed; here any text that changes with the state.
    return {"digest": hashlib.sha256(repr(said.get("state")).encode()).hexdigest(), **said}


def taken_back(steps: list[str]) -> list[str]:
    """«Wieder verbinden» in KP Front, which knows these."""
    return [*steps, *(f"-{step}" for step in steps)]


def state(**parts: Any) -> dict[str, Any]:
    return {"report": {"summary": "Löschangriff über die Fassade.", "open": 2}, **parts}


def someone(name: str, **more: Any) -> dict[str, Any]:
    """A person as KP Front names them, by the id both apps have (`roster`)."""
    return {"name": name, "ids": [f"divera:{name}"], **more}


async def roster(db: AsyncSession, *names: str) -> list[Personnel]:
    """People of the roster here that `someone` means."""
    people = [Personnel(id=uuid4(), name=name, status="available") for name in names]
    db.add_all(people)
    await db.flush()
    db.add_all(PersonnelExternalIdentity(personnel_id=p.id, provider="divera", external_id=p.name) for p in people)
    await db.commit()
    return people


async def say(client: AsyncClient, body: dict[str, Any], *, secret: str = SECRET) -> Answer:
    response = await client.post("/api/alarms/link", json=body, headers={"X-Webhook-Secret": secret})
    assert response.status_code == 200, response.text
    return Answer.model_validate(response.json())


async def shown(client: AsyncClient, card: Incident) -> dict[str, Any]:
    answer: dict[str, Any] = (await client.get(f"/api/incidents/{card.id}")).json()
    return answer


async def tap(client: AsyncClient, card: Incident, action: str, front_id: UUID = FRONT, **more: Any) -> httpx.Response:
    return await client.post(
        f"/api/incidents/{card.id}/kp-front/link", json={"front_id": str(front_id), "action": action, **more}
    )


async def tick(db: AsyncSession, now: datetime | None = None) -> None:
    @asynccontextmanager
    async def session():
        yield db

    await kp_front_link.tick(session, now=now)  # type: ignore[arg-type]


async def test_off_or_with_another_secret_there_is_no_link(
    editor_client: AsyncClient, card: Incident, front: StubFront, monkeypatch: pytest.MonkeyPatch
):
    for headers in ({"X-Webhook-Secret": ALARM_SECRET}, {"X-Webhook-Secret": "x"}, {}):
        refused = await editor_client.post("/api/alarms/link", json=envelope(), headers=headers)
        assert refused.status_code == 403
    assert (await editor_client.post(f"/api/alarms/link?secret={SECRET}", json=envelope())).status_code == 403
    alarm = {"source": "elz", "source_id": "1", "title": "Brand"}
    made = await editor_client.post("/api/alarms", json=alarm, headers={"X-Webhook-Secret": SECRET})
    assert made.status_code == 403
    monkeypatch.setattr(settings, "kp_front_link", "")
    off = await editor_client.post("/api/alarms/link", json=envelope(), headers={"X-Webhook-Secret": SECRET})
    assert off.status_code == 404
    monkeypatch.setattr(settings, "kp_front_link", SECRET)
    monkeypatch.setenv("DEPLOYMENT_ROLE", "staging")
    assert not kp_front_link.enabled()


async def test_a_certain_match_connects_by_itself_and_shows_the_newest_state(
    editor_client: AsyncClient, card: Incident, front: StubFront
):
    answer = await say(editor_client, envelope(version=0))
    assert (answer.status, answer.incident, answer.number) == ("linked", card.id, card.number)
    arrived = NOW - timedelta(minutes=20)
    await say(editor_client, envelope(version=2, state=state(on_site_since=arrived.isoformat())))
    link = (await shown(editor_client, card))["kp_front_link"]
    assert link["status"] == "linked" and not link["silent"] and not link["ask_end"]
    assert link["summary"] == "Löschangriff über die Fassade."
    assert (link["rapport_in_front"], link["rapport_open"], link["rapport_done"]) == (True, 2, False)
    assert datetime.fromisoformat(link["on_site_since"]) == arrived

    late = await say(editor_client, envelope(version=1, state=state(report={"summary": "alt"})))
    assert late.have == 2
    assert (await shown(editor_client, card))["kp_front_link"]["summary"] == "Löschangriff über die Fassade."


async def test_the_same_divera_alarm_or_a_hand_over_is_certain_too(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    db_session.add(
        DiveraEmergency(source="divera", divera_id=4711, title="Brand", created_incident_id=test_incident.id)
    )
    await db_session.commit()
    by_alarm = await say(editor_client, envelope(alarms=[{"source": "divera", "id": "4711"}]))
    assert (by_alarm.status, by_alarm.incident) == ("linked", test_incident.id)
    other = uuid4()
    handed = await say(editor_client, envelope(other, alarms=[{"source": "kp-rueck", "id": str(test_incident.id)}]))
    # A second Einsatz of KP Front on the same card waits for «Welcher zählt?».
    assert (handed.status, handed.incident) == ("apart", test_incident.id)
    question = (await shown(editor_client, test_incident))["kp_front_question"]
    assert (question["status"], question["front_id"]) == ("which", str(other))


async def test_same_place_and_time_only_asks_and_each_answer_counts_once(
    editor_client: AsyncClient, test_incident: Incident, front: StubFront
):
    assert (await say(editor_client, envelope())).status == "waiting"
    seen = await shown(editor_client, test_incident)
    assert seen["kp_front_link"] is None and seen["kp_front_question"]["status"] == "same"
    assert (await tap(editor_client, test_incident, "decline")).status_code == 200
    assert (await shown(editor_client, test_incident))["kp_front_question"] is None
    # The same question does not come back, and the late «Verbinden» of another board is refused.
    assert (await say(editor_client, envelope())).status == "unknown"
    late = await tap(editor_client, test_incident, "connect")
    assert (late.status_code, late.json()["code"]) == (409, "kp_front_link_changed")

    other = uuid4()
    await say(editor_client, envelope(other))
    assert (await tap(editor_client, test_incident, "connect", other)).status_code == 200
    assert (await say(editor_client, envelope(other))).status == "linked"


async def test_another_street_another_evening_or_an_exercise_is_never_asked(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, test_event: Event, front: StubFront
):
    place = envelope()["place"]
    far = envelope(place={**place, "address": "Hauptstrasse 9, Basel"})
    late = envelope(place={**place, "started_at": (NOW - timedelta(hours=5)).isoformat()})
    assert (await say(editor_client, far)).status == "unknown"
    assert (await say(editor_client, late)).status == "unknown"
    assert (await say(editor_client, envelope(steps=["w1"]))).status == "apart"
    test_event.training_flag = True
    await db_session.commit()
    assert (await say(editor_client, envelope(uuid4()))).status == "unknown"


async def test_the_link_follows_a_merge_and_goes_back(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, test_user: User, front: StubFront
):
    target = Incident(
        id=uuid4(), title="Rauch", type="brandbekaempfung", priority="low", status="active",
        event_id=card.event_id, created_by=test_user.id,
    )  # fmt: skip
    db_session.add(target)
    await db_session.commit()
    await say(editor_client, envelope(state=state()))
    merged = await editor_client.post(f"/api/incidents/{card.id}/merge", json={"target_id": str(target.id)})
    assert merged.status_code == 200, merged.text
    assert (await say(editor_client, envelope(version=2, state=state()))).number == target.number
    assert (await shown(editor_client, target))["kp_front_link"]["status"] == "linked"
    await tick(db_session)
    # For KP Front it stays the same card, with the number of the live one.
    sent = front.got[-1]
    assert (sent.incident, sent.state and sent.state.number) == (card.id, target.number)


async def test_two_einsaetze_of_kp_front_on_one_card_ask_which_one_counts(
    editor_client: AsyncClient, card: Incident, front: StubFront
):
    other = uuid4()
    await say(editor_client, envelope(state=state(report={"summary": "erster"})))
    await say(
        editor_client,
        envelope(
            other, alarms=[{"source": "kp-rueck", "id": str(card.id)}], state=state(report={"summary": "zweiter"})
        ),
    )
    await say(
        editor_client,
        envelope(
            other,
            version=2,
            alarms=[{"source": "kp-rueck", "id": str(card.id)}],
            state=state(report={"summary": "zweiter"}),
        ),
    )
    seen = await shown(editor_client, card)
    assert (seen["kp_front_link"]["summary"], seen["kp_front_question"]["front_id"]) == ("erster", str(other))
    await tap(editor_client, card, "count", other)
    seen = await shown(editor_client, card)
    assert (seen["kp_front_link"]["summary"], seen["kp_front_question"]) == ("zweiter", None)


async def test_the_einsatzleiter_of_the_scene_leads_here_until_the_link_is_released(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, test_user: User, front: StubFront
):
    here, _there = await roster(db_session, "Muster Anna", "Beispiel Beat")
    db_session.add(
        IncidentAssignment(
            incident_id=card.id,
            resource_type="personnel",
            resource_id=here.id,
            is_leader=True,
            assigned_by=test_user.id,
        )
    )
    card.leader_personnel_id = here.id
    await db_session.commit()

    await say(editor_client, envelope(state=state(leader=someone("Beispiel Beat"))))
    assert (await shown(editor_client, card))["leader_name"] == "Beispiel Beat"
    await say(editor_client, envelope(version=2, state=state(leader={"name": "Nachbar Nina"})))
    seen = await shown(editor_client, card)
    # Nobody of the roster: the name shows in the block only.
    assert (seen["leader_name"], seen["kp_front_link"]["leader_name"]) == ("Muster Anna", "Nachbar Nina")
    await say(editor_client, envelope(version=3, state=state(leader=someone("Beispiel Beat"))))
    await tap(editor_client, card, "release")
    seen = await shown(editor_client, card)
    assert (seen["leader_name"], seen["kp_front_link"]["status"]) == ("Muster Anna", "released")
    assert seen["kp_front_link"]["summary"] is None


async def test_release_and_reconnect_travel_and_the_later_decision_wins(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront
):
    await say(editor_client, envelope(state=state()))
    await tap(editor_client, card, "release")
    await tick(db_session)
    assert (front.got[-1].decision.released, len(front.got[-1].steps)) == (True, 1)
    told = len(front.got)
    await tick(db_session, NOW + timedelta(hours=1))
    assert len(front.got) == told
    # An older envelope of KP Front does not bring the link back, its «Wieder verbinden» does.
    assert (await say(editor_client, envelope(version=5, state=state()))).status == "apart"
    assert (
        await say(editor_client, envelope(version=5, steps=taken_back(front.got[-1].steps), state=state()))
    ).status == "linked"
    assert (await shown(editor_client, card))["kp_front_link"]["status"] == "linked"


async def test_the_end_in_kp_front_asks_once_and_moves_no_card(
    editor_client: AsyncClient, card: Incident, front: StubFront
):
    closed = {"closed_at": NOW.isoformat()}
    await say(editor_client, envelope(state=state(**closed)))
    seen = await shown(editor_client, card)
    assert seen["status"] == "active" and seen["kp_front_link"]["ask_end"]
    assert (await tap(editor_client, card, "keep_open", **closed)).status_code == 200
    assert not (await shown(editor_client, card))["kp_front_link"]["ask_end"]
    again = {"closed_at": (NOW + timedelta(minutes=30)).isoformat()}
    await say(editor_client, envelope(version=2, state=state(**again)))
    assert (await shown(editor_client, card))["kp_front_link"]["ask_end"]
    assert (await tap(editor_client, card, "keep_open", **closed)).status_code == 409


async def test_kp_front_away_turns_pale_and_after_long_offers_an_own_rapport(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront
):
    await say(editor_client, envelope(state=state()))
    link = (await db_session.scalars(select(KpFrontLink))).one()
    link.in_at = NOW - timedelta(minutes=5)
    await db_session.commit()
    seen = (await shown(editor_client, card))["kp_front_link"]
    assert (seen["silent"], seen["offer_own_rapport"], seen["rapport_in_front"]) == (True, False, True)
    link.in_at = NOW - timedelta(minutes=20)
    await db_session.commit()
    assert (await shown(editor_client, card))["kp_front_link"]["offer_own_rapport"]
    # An old board still offers it after KP Front came back, or its Rapport is complete.
    link.in_at = datetime.now(UTC)
    await db_session.commit()
    assert (await tap(editor_client, card, "own_rapport")).status_code == 409
    link.in_at, whole = NOW - timedelta(minutes=20), link.in_state
    link.in_state = {**whole, "report": {**whole["report"], "done": True}}
    await db_session.commit()
    assert (await tap(editor_client, card, "own_rapport")).status_code == 409
    assert (await shown(editor_client, card))["kp_front_link"]["rapport_in_front"]
    link.in_state = whole
    await db_session.commit()
    for _desk in range(2):
        assert (await tap(editor_client, card, "own_rapport")).status_code == 200
    seen = (await shown(editor_client, card))["kp_front_link"]
    assert (seen["offer_own_rapport"], seen["rapport_in_front"]) == (False, False)


async def test_the_sender_says_a_change_once_repeats_it_after_a_fault_and_beats(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront
):
    await say(editor_client, envelope(state=state()))
    at = datetime.now(UTC)
    await tick(db_session, at)
    await tick(db_session, at + timedelta(seconds=3))
    assert [(e.version, e.state and e.state.number) for e in front.got] == [(1, card.number)]
    await tick(db_session, at + live_link.HEARTBEAT)
    assert [e.version for e in front.got] == [1, 1]

    front.status = 502
    card.status = "complete"
    await db_session.commit()
    await tick(db_session, at + timedelta(seconds=40))
    front.status = 200
    await tick(db_session, at + timedelta(seconds=41))
    assert len(front.got) == 2
    await tick(db_session, at + timedelta(seconds=46))
    assert front.got[-1].version > 1 and front.got[-1].state is not None and front.got[-1].state.closed_at is not None

    # KP Front was restored from a backup and holds a higher version: ours goes above it.
    front.holds = (40, "of another state")
    await tick(db_session, at + timedelta(minutes=20))
    front.holds = None
    await tick(db_session, at + timedelta(minutes=21))
    assert front.got[-1].version == 41


async def test_a_kp_front_without_the_link_is_asked_rarely(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront
):
    await say(editor_client, envelope(state=state()))
    front.status = 404
    at = datetime.now(UTC)
    await tick(db_session, at)
    link = (await db_session.scalars(select(KpFrontLink))).one()
    assert link.next_attempt_at == at + live_link.UNSUPPORTED_WAIT


async def test_while_a_standby_box_leads_the_link_waits(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront
):
    await say(editor_client, envelope(state=state()))
    db_session.add(EventLead(event_id=card.event_id, holder="standby", since=NOW))
    await db_session.commit()
    assert (await say(editor_client, envelope(version=2, state=state()))).status == "paused"
    await tick(db_session)
    assert front.got == []


async def test_no_second_rapport_is_owed_while_kp_front_writes_it(
    editor_client: AsyncClient, card: Incident, front: StubFront
):
    async def missing() -> list[str]:
        answer = (await editor_client.get(f"/api/events/{card.event_id}/restliste")).json()
        return [row["incident_id"] for row in answer["missing_rapport"]]

    assert await missing() == [str(card.id)]
    await say(editor_client, envelope(state=state()))
    assert await missing() == []


async def test_a_leader_picked_here_between_two_from_kp_front_comes_back(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront
):
    _anna, beat, _carla = await roster(db_session, "Muster Anna", "Beispiel Beat", "Probe Carla")
    await say(editor_client, envelope(state=state(leader=someone("Muster Anna"))))
    card.leader_personnel_id, card.leader_manual = beat.id, True
    await db_session.commit()
    await say(editor_client, envelope(version=2, state=state(leader=someone("Probe Carla"))))
    assert (await shown(editor_client, card))["leader_name"] == "Probe Carla"
    await tap(editor_client, card, "release")
    assert (await shown(editor_client, card))["leader_name"] == "Beispiel Beat"


@pytest.mark.parametrize("version", [1, 2], ids=["sign of life", "newer state"])
async def test_the_einsatz_left_on_the_card_brings_its_leader_when_it_is_heard_again(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront, version: int
):
    await roster(db_session, "Muster Anna", "Beispiel Beat")
    other, alarms = uuid4(), [{"source": "kp-rueck", "id": str(card.id)}]
    await say(editor_client, envelope(state=state(leader=someone("Muster Anna"))))
    second = envelope(other, version=1, alarms=alarms, state=state(leader=someone("Beispiel Beat")))
    await say(editor_client, second)
    question = await shown(editor_client, card)
    assert question["kp_front_link"]["address"] == question["kp_front_question"]["address"] == "Hauptstrasse 123, Basel"
    await tap(editor_client, card, "release")
    await say(editor_client, envelope(other, version=version, state=state(leader=someone("Beispiel Beat"))))
    assert (await shown(editor_client, card))["leader_name"] == "Beispiel Beat"


async def test_the_first_choice_between_two_einsaetze_counts(
    editor_client: AsyncClient, card: Incident, front: StubFront
):
    other = uuid4()
    await say(editor_client, envelope(state=state()))
    await say(editor_client, envelope(other, alarms=[{"source": "kp-rueck", "id": str(card.id)}], state=state()))
    assert (await tap(editor_client, card, "count")).status_code == 200
    assert (await tap(editor_client, card, "count")).status_code == 200
    assert (await tap(editor_client, card, "count", other)).status_code == 409


async def test_a_question_goes_when_kp_front_releases_and_text_no_database_stores_is_cleaned(
    editor_client: AsyncClient, test_incident: Incident, front: StubFront
):
    assert (await say(editor_client, envelope())).status == "waiting"
    await say(editor_client, envelope(steps=["r1"]))
    assert (await shown(editor_client, test_incident))["kp_front_question"] is None
    other = uuid4()
    assert (await say(editor_client, envelope(other))).status == "waiting"
    await tap(editor_client, test_incident, "connect", other)
    await say(editor_client, envelope(other, version=2, state=state(report={"summary": "Keller\x00 leer"})))
    assert (await shown(editor_client, test_incident))["kp_front_link"]["summary"] == "Keller leer"


async def test_the_boards_hear_of_each_step_of_the_link(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    card: Incident,
    front: StubFront,
    monkeypatch: pytest.MonkeyPatch,
):
    told: list[Any] = []

    async def board_response(db: AsyncSession, incident: Incident) -> Any:
        from app.services.kp_front_link_view import views

        told.append((await views(db, [incident])).get(incident.id))
        return Answer(status="linked")  # anything that can be dumped

    await say(editor_client, envelope(state=state()))
    monkeypatch.setattr("app.services.board_cards.board_response", board_response)
    link = (await db_session.scalars(select(KpFrontLink))).one()
    link.in_at, link.sent_at = datetime.now(UTC) - timedelta(minutes=5), datetime.now(UTC)
    await db_session.commit()
    await tick(db_session)
    await tick(db_session)
    assert [(entry.link.silent, entry.link.offer_own_rapport) for entry in told] == [(True, False)]
    link.in_at = datetime.now(UTC) - timedelta(minutes=20)
    await db_session.commit()
    await tick(db_session)
    await tick(db_session)
    assert [entry.link.offer_own_rapport for entry in told] == [False, True]
    # An Übung after all: the last word to the boards is a card without a link.
    await say(editor_client, envelope(steps=["w1"]))
    assert told[-1] is None


async def test_closing_the_card_ends_the_question_in_the_same_answer(
    editor_client: AsyncClient, card: Incident, front: StubFront
):
    await say(editor_client, envelope(state=state(closed_at=NOW.isoformat())))
    closed = await editor_client.post(
        f"/api/incidents/{card.id}/status", json={"from_status": "active", "to_status": "complete"}
    )
    assert closed.status_code == 200, closed.text
    assert not (closed.json().get("kp_front_link") or {}).get("ask_end")
    assert not (await shown(editor_client, card))["kp_front_link"]["ask_end"]


# ---------------------------------------------------------------- what stays right when things go wrong


async def test_the_same_version_with_another_content_is_not_confirmed_and_ours_goes_again_above(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront
):
    """One of the two came back from a backup: both count the same version, with different content."""
    await say(editor_client, envelope(version=5, state=state()))
    restored = envelope(version=5, state=state(report={"summary": "nach dem Backup"}))
    answer = await say(editor_client, restored)
    assert (answer.have, answer.digest) != (5, restored["digest"])
    answer = await say(editor_client, {**restored, "version": 6})
    assert (answer.have, answer.digest) == (6, restored["digest"])
    assert (await shown(editor_client, card))["kp_front_link"]["summary"] == "nach dem Backup"

    at = datetime.now(UTC)
    front.holds = (1, "of the state before the backup")
    await tick(db_session, at)
    front.holds = None
    await tick(db_session, at + timedelta(seconds=3))
    await tick(db_session, at + timedelta(seconds=6))
    assert [e.version for e in front.got] == [1, 2]


async def test_an_envelope_from_before_a_release_changes_nothing_after_the_reconnect(
    editor_client: AsyncClient, card: Incident, front: StubFront
):
    await say(editor_client, envelope(state=state()))
    await tap(editor_client, card, "release")
    await tap(editor_client, card, "reconnect")
    late = await say(editor_client, envelope(version=9, state=state(report={"summary": "alt"})))
    assert (late.status, len(late.steps), late.decision.released) == ("apart", 2, False)
    assert (await shown(editor_client, card))["kp_front_link"]["summary"] is None
    # An Einsatz that names another card than the connected one is refused too, and asks afresh.
    wrong = await say(editor_client, envelope(version=9, steps=late.steps, peer=str(uuid4()), state=state()))
    assert wrong.status == "unknown"
    assert (await shown(editor_client, card))["kp_front_link"]["summary"] is None


async def _card(db: AsyncSession, like: Incident, user: User, **more: Any) -> Incident:
    card = Incident(
        id=uuid4(), title="Rauch", type="brandbekaempfung", priority="low", status="active",
        event_id=like.event_id, created_by=user.id, **more,
    )  # fmt: skip
    db.add(card)
    await db.commit()
    return card


@pytest.mark.parametrize("choose", [False, True], ids=["the own one counts", "the other one chosen"])
async def test_separated_again_each_card_has_the_leader_of_its_own_einsatz(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    card: Incident,
    test_user: User,
    front: StubFront,
    choose: bool,
):
    *_, carla = await roster(db_session, "Muster Anna", "Beispiel Beat", "Probe Carla")
    other = uuid4()
    target = await _card(db_session, card, test_user, source=live_link.FRONT, source_ref=str(other))
    target.leader_personnel_id, target.leader_manual = carla.id, True
    await db_session.commit()
    await say(editor_client, envelope(state=state(leader=someone("Muster Anna"))))
    await say(editor_client, envelope(other, state=state(leader=someone("Beispiel Beat"))))

    async def leaders(of: Incident) -> tuple[str | None, str | None]:
        seen = await shown(editor_client, of)
        return seen["leader_name"], seen["kp_front_link"]["leader_name"]

    merged = await editor_client.post(f"/api/incidents/{card.id}/merge", json={"target_id": str(target.id)})
    assert merged.status_code == 200, merged.text
    assert await leaders(target) == ("Beispiel Beat", "Beispiel Beat")
    if choose:
        await tap(editor_client, target, "count")
        assert await leaders(target) == ("Muster Anna", "Muster Anna")
    apart = await editor_client.post(f"/api/incidents/{card.id}/unmerge")
    assert apart.status_code == 200, apart.text
    assert await leaders(card) == ("Muster Anna", "Muster Anna")
    assert await leaders(target) == ("Beispiel Beat", "Beispiel Beat")
    await tap(editor_client, target, "release", other)
    assert (await shown(editor_client, target))["leader_name"] == "Probe Carla"


async def test_one_question_per_card_and_an_answer_to_an_old_one_connects_nothing(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    first, second = uuid4(), uuid4()
    assert (await say(editor_client, envelope(first))).status == "waiting"
    assert (await say(editor_client, envelope(second))).status == "unknown"
    # Meanwhile the card belongs to the second one for certain: the open question is over.
    alarms = [{"source": "kp-rueck", "id": str(test_incident.id)}]
    assert (await say(editor_client, envelope(second, alarms=alarms))).status == "linked"
    late = await tap(editor_client, test_incident, "connect", first)
    assert (late.status_code, late.json()["code"]) == (409, "kp_front_link_changed")
    seen = await shown(editor_client, test_incident)
    assert (seen["kp_front_link"]["front_id"], seen["kp_front_question"]) == (str(second), None)


async def test_a_deleted_card_ends_the_link_and_wins_no_match(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, test_user: User, front: StubFront
):
    await roster(db_session, "Muster Anna")
    linked = await say(editor_client, envelope(state=state(leader=someone("Muster Anna"))))
    assert (await editor_client.delete(f"/api/incidents/{card.id}")).status_code == 204
    peer = str(linked.incident)
    assert (await say(editor_client, envelope(version=2, peer=peer, state=state()))).status == "unknown"
    link = (await db_session.scalars(select(KpFrontLink).execution_options(populate_existing=True))).one()
    assert (link.incident_id, link.in_state, card.leader_personnel_id) == (None, None, None)
    # Another card that is here for certain is found, though the deleted one names the Einsatz first.
    other = await _card(db_session, card, test_user)
    db_session.add(DiveraEmergency(source="divera", divera_id=4711, title="Brand", created_incident_id=other.id))
    await db_session.commit()
    again = await say(editor_client, envelope(alarms=[{"source": "divera", "id": "4711"}]))
    assert (again.status, again.incident) == ("linked", other.id)


async def test_an_archived_ereignis_keeps_its_link_and_gets_no_new_one(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, test_event: Event, front: StubFront
):
    await say(editor_client, envelope(state=state()))
    test_event.archived_at = NOW
    await db_session.commit()
    done = state(report={"summary": "Fertig.", "done": True})
    assert (await say(editor_client, envelope(version=2, state=done))).status == "linked"
    handed = envelope(uuid4(), alarms=[{"source": "kp-rueck", "id": str(card.id)}])
    assert (await say(editor_client, handed)).status == "unknown"


async def test_a_withdrawn_einsatz_leaves_the_card_and_comes_back_only_by_a_later_word(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront
):
    await roster(db_session, "Muster Anna")
    await say(editor_client, envelope(state=state(leader=someone("Muster Anna"))))
    gone = await say(editor_client, envelope(steps=["w1"]))
    assert (gone.status, gone.steps) == ("apart", ["w1"])
    seen = await shown(editor_client, card)
    assert (seen["kp_front_link"], seen["leader_name"]) == (None, None)
    assert (await say(editor_client, envelope(version=7, state=state()))).status == "apart"
    assert (await say(editor_client, envelope(version=7, steps=["w1", "-w1"], state=state()))).status == "linked"
    # Withdrawn before this board heard of it at all: a late envelope still connects nothing.
    other = uuid4()
    await say(editor_client, envelope(other, steps=["w1"]))
    handed = envelope(other, alarms=[{"source": "kp-rueck", "id": str(card.id)}])
    assert (await say(editor_client, handed)).status == "apart"


@pytest.mark.parametrize("released", [False, True])
async def test_an_einsatz_kp_front_does_not_have_any_more_leaves_the_card(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront, released: bool
):
    await say(editor_client, envelope(state=state()))
    if released:
        await tap(editor_client, card, "release")
    front.answer = {"status": "unknown", "steps": []}
    await tick(db_session)
    assert (await shown(editor_client, card))["kp_front_link"] is None
    await tick(db_session, NOW + timedelta(minutes=5))
    assert len(front.got) == 1


async def test_closing_from_an_old_question_is_refused_and_a_closed_card_says_that_it_runs_there(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront
):
    closed = {"closed_at": NOW.isoformat()}
    await say(editor_client, envelope(state=state(**closed)))
    assert (await tap(editor_client, card, "close", **closed)).status_code == 200
    assert (await shown(editor_client, card))["status"] == "active"
    await say(editor_client, envelope(version=2, state=state()))
    late = await tap(editor_client, card, "close", **closed)
    assert (late.status_code, late.json()["code"]) == (409, "kp_front_link_changed")
    assert not (await shown(editor_client, card))["kp_front_link"]["open_there"]
    card.status = "complete"
    await db_session.commit()
    assert (await shown(editor_client, card))["kp_front_link"]["open_there"]
    link = (await db_session.scalars(select(KpFrontLink))).one()
    link.answers = {**link.answers, "own_rapport": True}
    await db_session.commit()
    assert (await shown(editor_client, card))["kp_front_link"]["open_there"], "also with an own Rapport here"


async def test_a_message_for_another_card_decides_nothing_and_an_old_state_changes_no_place(
    editor_client: AsyncClient, card: Incident, front: StubFront
):
    await say(editor_client, envelope(version=2, state=state()))
    tap_there = await tap(editor_client, card, "release")
    assert tap_there.status_code == 200 and (await tap(editor_client, card, "reconnect")).status_code == 200
    both = (await say(editor_client, envelope(version=2, state=state()))).steps
    await say(editor_client, envelope(version=2, steps=both, state=state()))
    refused = await say(editor_client, envelope(steps=[*both, "r1"], peer=str(uuid4())))
    assert refused == Answer(status="unknown"), "a refused identity says nothing of this card's decision"
    old = {**envelope()["place"], "title": "Alter Titel"}
    await say(editor_client, envelope(version=1, steps=both, state=state(), place=old))
    link = (await shown(editor_client, card))["kp_front_link"]
    assert (link["status"], link["title"]) == ("linked", "Brand")


@pytest.mark.parametrize("merged", [False, True])
async def test_a_card_from_an_exercise_alarm_stays_one_in_a_real_ereignis(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    card: Incident,
    test_user: User,
    front: StubFront,
    merged: bool,
):
    made = await _card(db_session, card, test_user, merged_into_id=card.id) if merged else card
    db_session.add(DiveraEmergency(source="training", title="Brand", is_training=True, created_incident_id=made.id))
    await db_session.commit()
    assert (await say(editor_client, envelope(state=state()))).status == "unknown"
    assert (await shown(editor_client, card))["kp_front_link"] is None
    # Nor is it asked about.
    card.source, card.source_ref = "operator", None
    await db_session.commit()
    assert (await say(editor_client, envelope(uuid4()))).status == "unknown"


@pytest.mark.parametrize("into", ["exercise", "real"])
async def test_a_merge_with_an_exercise_card_ends_the_link_before_it_writes_anything(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, test_user: User, front: StubFront, into: str
):
    await roster(db_session, "Muster Anna")
    played = await _card(db_session, card, test_user)
    db_session.add(DiveraEmergency(source="training", title="Brand", is_training=True, created_incident_id=played.id))
    await db_session.commit()
    await say(editor_client, envelope(state=state(leader={"name": "Muster Anna"})))
    report, target = (card, played) if into == "exercise" else (played, card)
    merged = await editor_client.post(f"/api/incidents/{report.id}/merge", json={"target_id": str(target.id)})
    assert merged.status_code == 200, merged.text
    seen = await shown(editor_client, target)
    assert (seen["leader_name"], seen["kp_front_link"]) == (None, None)
    assert (await say(editor_client, envelope(version=2, state=state()))).status == "unknown"


async def test_a_merge_with_an_exercise_card_takes_the_open_question_off_it(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, test_user: User, front: StubFront
):
    played = await _card(db_session, test_incident, test_user)
    db_session.add(DiveraEmergency(source="training", title="Brand", is_training=True, created_incident_id=played.id))
    await db_session.commit()
    assert (await say(editor_client, envelope())).status == "waiting"
    await editor_client.post(f"/api/incidents/{played.id}/merge", json={"target_id": str(test_incident.id)})
    assert (await shown(editor_client, test_incident))["kp_front_question"] is None


async def test_an_ereignis_that_becomes_an_exercise_ends_its_links_and_questions(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, test_user: User, front: StubFront
):
    await roster(db_session, "Muster Anna")
    asked = await _card(db_session, card, test_user, location_address="Hauptstrasse 9, Basel")
    await say(editor_client, envelope(state=state(leader={"name": "Muster Anna"})))
    place = {**envelope()["place"], "address": asked.location_address}
    assert (await say(editor_client, envelope(uuid4(), place=place))).status == "waiting"
    changed = await editor_client.put(f"/api/events/{card.event_id}", json={"training_flag": True})
    assert changed.status_code == 200, changed.text
    seen = await shown(editor_client, card)
    assert (seen["leader_name"], seen["kp_front_link"]) == (None, None)
    assert (await shown(editor_client, asked))["kp_front_question"] is None


@pytest.mark.parametrize("here", [True, False])
async def test_a_released_card_that_becomes_an_exercise_has_no_link_to_reconnect(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront, here: bool
):
    """`here`: «Wieder verbinden» was tapped on the card, and KP Front has not heard of it yet."""
    await say(editor_client, envelope(state=state()))
    await tap(editor_client, card, "release")
    await tick(db_session)
    released = front.got[-1].steps
    if here:
        await tap(editor_client, card, "reconnect")
    event = f"/api/events/{card.event_id}"
    assert (await editor_client.put(event, json={"training_flag": True})).status_code == 200
    seen = await shown(editor_client, card)
    assert (seen["kp_front_link"], seen["kp_front_question"]) == (None, None)
    back = envelope(version=2, peer=str(card.id), steps=taken_back(released), state=state())
    if here:
        await tick(db_session)
        assert (front.got[-1].incident, front.got[-1].decision.released) == (None, False), "the tap is not forgotten"
        back["steps"] = front.got[-1].steps
    assert (await say(editor_client, back)).status == "unknown"
    assert (await shown(editor_client, card))["kp_front_link"] is None
    assert (await editor_client.put(event, json={"training_flag": False})).status_code == 200
    assert (await say(editor_client, back)).status == "linked"


async def test_a_refused_release_goes_again_until_kp_front_holds_it(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront
):
    await say(editor_client, envelope(state=state()))
    await tap(editor_client, card, "release")
    front.answer = {"status": "apart", "steps": []}  # it is on another card there
    await tick(db_session)
    front.answer = {}
    later = datetime.now(UTC) + live_link.UNSUPPORTED_WAIT
    await tick(db_session, later)
    await tick(db_session, later + timedelta(hours=1))
    assert [e.decision.released for e in front.got] == [True, True]


async def test_an_answer_of_another_einsatz_decides_nothing(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront
):
    await say(editor_client, envelope(state=state()))
    front.answer = {"status": "apart", "incident": str(uuid4()), "steps": ["r1"]}
    await tick(db_session)
    assert (await shown(editor_client, card))["kp_front_link"]["status"] == "linked"
    front.answer["incident"] = str(FRONT)
    await tick(db_session, datetime.now(UTC) + timedelta(minutes=2))
    assert (await shown(editor_client, card))["kp_front_link"]["status"] == "released"


@pytest.mark.parametrize("change", ["archived", "exercise", "complete", "moved"])
async def test_connecting_checks_the_card_again(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    test_incident: Incident,
    test_event: Event,
    front: StubFront,
    change: str,
):
    assert (await say(editor_client, envelope())).status == "waiting"
    if change == "archived":
        test_event.archived_at = NOW
    elif change == "exercise":
        test_event.training_flag = True
    elif change == "complete":
        test_incident.status = "complete"
    else:
        test_incident.location_address = "Hauptstrasse 9, Basel"
    await db_session.commit()
    late = await tap(editor_client, test_incident, "connect")
    assert (late.status_code, late.json()["code"]) == (409, "kp_front_link_changed")


@pytest.mark.parametrize("action", ["close", "keep_open"])
async def test_the_end_is_answered_only_for_the_einsatz_that_counts(
    editor_client: AsyncClient, card: Incident, front: StubFront, action: str
):
    closed = {"closed_at": NOW.isoformat()}
    await say(editor_client, envelope(state=state()))
    other = uuid4()
    alarms = [{"source": "kp-rueck", "id": str(card.id)}]
    await say(editor_client, envelope(other, state=state(**closed), alarms=alarms))
    assert (await tap(editor_client, card, action, other, **closed)).status_code == 409


async def test_a_question_about_the_end_that_was_answered_closes_nothing(
    editor_client: AsyncClient, card: Incident, front: StubFront
):
    closed = {"closed_at": NOW.isoformat()}
    await say(editor_client, envelope(state=state(**closed)))
    for _ in range(2):
        assert (await tap(editor_client, card, "keep_open", **closed)).status_code == 200
    assert (await tap(editor_client, card, "close", **closed)).status_code == 409


async def test_the_time_of_the_alarm_counts_not_the_time_the_card_was_made(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    went_out = NOW - timedelta(hours=9)
    db_session.add(
        DiveraEmergency(
            source="divera", divera_id=4711, title="Brand", created_incident_id=test_incident.id,
            raw_payload_json={"ts_create": went_out.timestamp()},
        )
    )  # fmt: skip
    await db_session.commit()
    assert (await say(editor_client, envelope())).status == "unknown"
    place = {**envelope()["place"], "started_at": went_out.isoformat()}
    assert (await say(editor_client, envelope(place=place))).status == "waiting"


@pytest.mark.parametrize(("hours", "flagged"), [(1, True), (6, False)])
async def test_an_einsatz_opened_by_hand_in_both_apps_is_a_double_within_four_hours(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    test_incident: Incident,
    front: StubFront,
    hours: int,
    flagged: bool,
):
    test_incident.created_at = NOW - timedelta(hours=hours)
    alarm = DiveraEmergency(
        source=live_link.FRONT, source_id=str(FRONT), title="Brand", address="Hauptstrasse 123, Basel",
        raw_payload_json={"started_at": NOW.isoformat()},
    )  # fmt: skip
    db_session.add(alarm)
    await db_session.commit()
    attached = await alarm_attach.attach(db_session, alarm, test_incident.event_id, actor=None)
    await db_session.commit()
    fresh = attached.incident
    assert (fresh.possible_duplicate_of_id == test_incident.id) is flagged
    if not flagged:
        return
    assert (await say(editor_client, envelope(state=state()))).number == fresh.number
    joined = await editor_client.post(
        f"/api/incidents/{fresh.id}/merge", json={"target_id": str(fresh.possible_duplicate_of_id)}
    )
    assert joined.status_code == 200, joined.text
    assert (await shown(editor_client, test_incident))["kp_front_link"]["status"] == "linked"


async def test_a_batch_is_claimed_before_it_goes_out(
    editor_client: AsyncClient, db_session: AsyncSession, card: Incident, front: StubFront
):
    await say(editor_client, envelope(state=state()))
    at = datetime.now(UTC)
    assert len(await kp_front_link._due(db_session, at)) == 1
    assert await kp_front_link._due(db_session, at) == []
    assert len(await kp_front_link._due(db_session, at + live_link.CLAIM)) == 1


# ---------------------------------------------------------------- two desks at the same moment


@pytest_asyncio.fixture
async def desks(test_engine, front: StubFront):
    """Sessions of their own, as two requests have them, and a real Ereignis with one open card."""
    sessions = async_sessionmaker(test_engine, class_=AppSession, expire_on_commit=False, autoflush=False)
    async with sessions() as db:
        user = User(id=uuid4(), username=f"desk-{uuid4().hex[:8]}", password_hash="x", role="editor")
        event = Event(id=uuid4(), name="Sturm")
        db.add_all([user, event])
        await db.flush()
        card = Incident(
            id=uuid4(), title="Brand", type="brandbekaempfung", priority="low", status="active",
            location_address="Hauptstrasse 123, Basel", event_id=event.id, created_by=user.id,
        )  # fmt: skip
        db.add(card)
        await db.commit()
    yield sessions, card, user
    async with sessions() as db:
        await db.execute(delete(KpFrontLink))
        await db.execute(delete(AuditLog))
        await db.execute(delete(Event).where(Event.id == event.id))
        await db.execute(delete(User).where(User.id == user.id))
        await db.commit()


async def test_two_einsaetze_ask_about_one_card_at_once_and_two_desks_answer(desks):
    sessions, card, user = desks
    fronts = [uuid4(), uuid4()]

    async def ask(front_id: UUID) -> str:
        async with sessions() as db:
            answer = await kp_front_link.receive(db, Envelope.model_validate(envelope(front_id)))
            await asyncio.sleep(0.2)  # both are under way
            await db.commit()
            return answer.status

    assert sorted(await asyncio.gather(*map(ask, fronts))) == ["unknown", "waiting"]

    async def connect(front_id: UUID) -> bool:
        async with sessions() as db:
            desk = await db.get_one(User, user.id)
            reply = LinkAnswer(front_id=front_id, action="connect")
            try:
                await kp_front_link.answer(db, card.id, reply, user=desk)
            except DomainError:
                return False
            await db.commit()
            return True

    assert sorted(await asyncio.gather(*map(connect, fronts))) == [False, True]
    async with sessions() as db:
        linked = (await db.scalars(select(KpFrontLink).where(KpFrontLink.incident_id == card.id))).all()
        assert len(linked) == 1


@pytest.mark.parametrize("first", ["connect", "exercise"])
async def test_an_ereignis_turns_into_an_exercise_while_its_card_is_connected(desks, first: str):
    """Its first envelope, a certain match: nobody else can see the new row before the commit."""
    sessions, card, _user = desks
    front_id = uuid4()
    started = asyncio.Event()

    async def connect() -> None:
        async with sessions() as db:
            said = envelope(front_id, alarms=[{"source": "kp-rueck", "id": str(card.id)}])
            await kp_front_link.receive(db, Envelope.model_validate(said))
            started.set()
            await asyncio.sleep(0.2)
            await db.commit()

    async def exercise() -> None:
        async with sessions() as db:
            await kp_front_link.becomes_exercise(db, card.event_id)
            await events_crud.update_event(db, card.event_id, EventUpdate(training_flag=True))
            started.set()
            await asyncio.sleep(0.2)
            await db.commit()

    async def second(task) -> None:
        await started.wait()
        await task()

    one, two = (connect, exercise) if first == "connect" else (exercise, connect)
    await asyncio.wait_for(asyncio.gather(one(), second(two)), 10)
    async with sessions() as db:
        links = (await db.execute(select(KpFrontLink.incident_id, KpFrontLink.candidate_id))).all()
        assert {*links} <= {(None, None)}
