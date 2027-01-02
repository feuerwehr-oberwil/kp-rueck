"""Which Ereignis an alarm goes to, the one it opens itself, and the alarms a new one takes along."""

import asyncio
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi import BackgroundTasks, Request
from httpx import AsyncClient
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.api.divera import detach_emergency_from_event
from app.config import settings
from app.crud import events as events_crud
from app.crud import incidents as incidents_crud
from app.database import AppSession
from app.environment import ROLE_STANDBY
from app.models import (
    AuditLog,
    DiveraEmergency,
    Event,
    EventAttendance,
    Incident,
    IncidentAssignment,
    JournalEntry,
    Personnel,
    Setting,
    StatusTransition,
    User,
    Vehicle,
)
from app.schemas.divera import DetachEmergencyRequest, DiveraWebhookPayload
from app.schemas.events import EVENT_ACTIVE_FOR
from app.services import alarm_event, divera_poller
from app.services.alarm_attach import AUTO_ATTACH_MAX_AGE, try_auto_attach
from app.services.gps_automation import GPS_SYSTEM_USER_ID
from app.services.journal import journal_rows
from app.services.pdf_report_service import _row_incident_ref, journal_row_text
from tests.conftest import wait_until_blocked

NOW = datetime.now(UTC)
QUIET = NOW - EVENT_ACTIVE_FOR - timedelta(minutes=1)


def _alarm(**more: Any) -> DiveraEmergency:
    return DiveraEmergency(
        **{
            "id": uuid4(),
            "source": "webhook",
            "source_id": str(uuid4()),
            "title": "Elementarereignis, Musterweg 3",
            "address": "Musterweg 3, Musterdorf",
            "received_at": datetime.now(UTC),
        }
        | more
    )


def _event(**more: Any) -> Event:
    return Event(**{"id": uuid4(), "name": "Sturm", "auto_attach_divera": True, "created_at": NOW} | more)


async def _take_in(db: AsyncSession, **more: Any) -> DiveraEmergency:
    """One alarm as the intake leaves it: stored, then offered to the boards."""
    alarm = _alarm(**more)
    db.add(alarm)
    await db.commit()
    await try_auto_attach(db, alarm)
    await db.commit()
    await db.refresh(alarm)
    return alarm


async def _gps_user(db: AsyncSession) -> User:
    user = await db.get(User, GPS_SYSTEM_USER_ID)
    if user is None:
        user = User(id=GPS_SYSTEM_USER_ID, username="gps-automation", password_hash="", role="editor")
        db.add(user)
        await db.commit()
    return user


async def _set_status(db: AsyncSession, card_id: UUID | None, by: User) -> None:
    assert card_id is not None
    await incidents_crud.update_incident_status(db, card_id, "enroute", by, None)
    await db.commit()


async def _events(db: AsyncSession) -> list[Event]:
    return list(await db.scalars(select(Event).order_by(Event.created_at)))


# --- where an alarm goes ------------------------------------------------------


async def test_an_alarm_without_an_ereignis_opens_one(db_session: AsyncSession):
    alarm = await _take_in(db_session, raw_payload_json={"started_at": datetime.now(UTC).isoformat()})

    [event] = await _events(db_session)
    assert alarm.attached_to_event_id == event.id
    assert event.opened_by_alarm and event.auto_attach_divera and not event.training_flag
    assert event.name.startswith("Elementarereignis, ")
    # The next alarm joins it.
    second = await _take_in(db_session)
    assert second.attached_to_event_id == event.id


@pytest.mark.parametrize(
    ("title", "name"),
    [
        ("Elementarereignis, Musterweg 3", "Elementarereignis, 1. Januar"),
        ("BMA Schulhaus", "BMA Schulhaus, 1. Januar"),
        (", Musterweg 3", "Alarm, 1. Januar"),
        ("X" * 200, "X" * 59 + "…, 1. Januar"),
    ],
)
def test_the_name_is_the_einsatzart_and_the_day_at_the_station(title: str, name: str):
    # 23:30 UTC on 31 December is 1 January at the station.
    alarm = _alarm(title=title, raw_payload_json={"started_at": "2026-12-31T23:30:00+00:00"})
    assert alarm_event.event_name(alarm) == name


async def test_during_an_uebung_a_real_alarm_opens_its_own(db_session: AsyncSession):
    exercise = _event(training_flag=True)
    db_session.add(exercise)
    alarm = await _take_in(db_session)
    assert alarm.attached_to_event_id not in (None, exercise.id)


async def test_a_quiet_ereignis_takes_no_alarm(db_session: AsyncSession):
    quiet = _event(created_at=QUIET, last_activity_at=QUIET)
    db_session.add(quiet)
    alarm = await _take_in(db_session)
    assert alarm.attached_to_event_id not in (None, quiet.id)


@pytest.mark.parametrize("work", ["journal", "check-in", "assignment", "gps"])
async def test_only_work_of_a_person_keeps_an_ereignis_running(db_session: AsyncSession, test_user: User, work: str):
    event = _event(created_at=QUIET, last_activity_at=QUIET)
    db_session.add(event)
    await db_session.flush()
    card = Incident(
        event_id=event.id, title="Keller", type="elementarereignis", priority="low", status="incoming", created_at=QUIET
    )
    db_session.add(card)
    await db_session.commit()
    await db_session.execute(update(JournalEntry).values(occurred_at=QUIET))
    if work == "journal":
        db_session.add(JournalEntry(event_id=event.id, kind="manual", text="Strom aus", author_name="Muster"))
    elif work == "check-in":
        person = Personnel(id=uuid4(), name="Muster Eva", status="available")
        db_session.add(person)
        await db_session.flush()
        db_session.add(EventAttendance(event_id=event.id, personnel_id=person.id, checked_in=True, checked_in_at=NOW))
    elif work == "assignment":
        vehicle = Vehicle(id=uuid4(), name="TLF", type="TLF", display_order=1, status="available", radio_call_sign="M1")
        db_session.add(vehicle)
        await db_session.flush()
        db_session.add(
            IncidentAssignment(
                incident_id=card.id, resource_type="vehicle", resource_id=vehicle.id, assigned_by=test_user.id
            )
        )
    else:
        await _set_status(db_session, card.id, await _gps_user(db_session))
    await db_session.commit()

    alarm = await _take_in(db_session)
    assert (alarm.attached_to_event_id == event.id) is (work != "gps")


async def test_auto_attach_off_keeps_the_alarm_in_the_pool(db_session: AsyncSession):
    older = _event(created_at=QUIET, last_activity_at=QUIET)
    off = _event(auto_attach_divera=False)
    db_session.add_all([older, off])
    alarm = await _take_in(db_session)
    assert alarm.attached_to_event_id is None
    assert len(await _events(db_session)) == 2


async def _poll(db: AsyncSession, monkeypatch: pytest.MonkeyPatch, **item: Any) -> DiveraEmergency:
    """One open Divera alarm as the poll stores it."""
    maker = async_sessionmaker(bind=db.bind, expire_on_commit=False, join_transaction_mode="create_savepoint")
    monkeypatch.setattr(divera_poller, "async_session_maker", maker)
    assert await divera_poller._take_in_polled_alarm(DiveraWebhookPayload(id=556000, title="FEUER Schopf", **item))
    return (await db.scalars(select(DiveraEmergency).where(DiveraEmergency.divera_id == 556000))).one()


async def test_a_polled_alarm_without_a_time_opens_nothing(db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch):
    alarm = await _poll(db_session, monkeypatch)
    assert alarm.attached_to_event_id is None
    assert await _events(db_session) == []


async def test_a_polled_alarm_without_a_time_joins_a_running_call(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
):
    event = _event()
    db_session.add(event)
    await db_session.commit()
    alarm = await _poll(db_session, monkeypatch)
    assert alarm.attached_to_event_id == event.id
    assert alarm.created_incident_id is not None


@pytest.mark.parametrize("sent_as", ["kprueck-7920dc15-1f39-45f0-924a-ac144dafa878", "kprueck-test-4711"])
@pytest.mark.parametrize("via", ["poll", "webhook"])
@pytest.mark.parametrize("running", [False, True])
async def test_what_kp_rueck_sent_itself_makes_no_card(
    client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    sent_as: str,
    via: str,
    running: bool,
):
    if running:
        db_session.add(_event())
        await db_session.commit()
    if via == "poll":
        await _poll(db_session, monkeypatch, foreign_id=sent_as, ts_create=int(NOW.timestamp()))
    else:
        db_session.add(Setting(key="alarm_webhook_secret", value="not-a-secret"))
        await db_session.commit()
        body = {"id": 556000, "title": "FEUER Schopf", "foreign_id": sent_as}
        response = await client.post("/api/divera/webhook", json=body, params={"secret": "not-a-secret"})
        assert response.status_code == 200, response.text
    assert (await db_session.scalars(select(Incident))).all() == []
    assert len(await _events(db_session)) == running


@pytest.mark.parametrize(
    "more",
    [{"source": "webhook", "raw_payload_json": {"foreign_id": "kprueck-7"}}, {"source": "divera"}],
    ids=["generic", "divera without our id"],
)
async def test_a_number_that_looks_like_ours_is_an_ordinary_alarm(db_session: AsyncSession, more: dict[str, Any]):
    alarm = await _take_in(db_session, divera_number="kprueck-7", **more)
    assert alarm.created_incident_id is not None


@pytest.mark.parametrize(
    "more",
    [
        {"is_training": True},
        {"is_archived": True},
        {"raw_payload_json": {"started_at": (NOW - AUTO_ATTACH_MAX_AGE - timedelta(minutes=1)).isoformat()}},
    ],
    ids=["training", "archived", "too old"],
)
async def test_these_alarms_open_nothing(db_session: AsyncSession, more: dict[str, Any]):
    alarm = await _take_in(db_session, **more)
    assert alarm.attached_to_event_id is None
    assert await _events(db_session) == []


@pytest.mark.parametrize("where", ["demo", "standby"])
async def test_no_ereignis_opens_by_itself_on(db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch, where: str):
    if where == "demo":
        monkeypatch.setattr(settings, "demo_mode", True)
    else:
        monkeypatch.setattr(alarm_event, "deployment_role", lambda: ROLE_STANDBY)
    await _take_in(db_session)
    assert await _events(db_session) == []


@pytest.mark.usefixtures("real_commits")
async def test_two_alarms_in_the_same_second_open_one_ereignis(test_engine):
    sessions = async_sessionmaker(test_engine, class_=AppSession, expire_on_commit=False, autoflush=False)
    first, second = _alarm(), _alarm(title="Elementarereignis, Musterweg 9")
    async with sessions() as db:
        db.add_all([first, second])
        await db.commit()

    async with sessions() as one, sessions() as two:
        assert await try_auto_attach(one, await one.get_one(DiveraEmergency, first.id))
        # The second looked for an Ereignis before the first has committed: it finds none and queues.
        waiting = asyncio.create_task(try_auto_attach(two, await two.get_one(DiveraEmergency, second.id)))
        await wait_until_blocked(sessions)
        await one.commit()
        assert await asyncio.wait_for(waiting, timeout=10)
        await two.commit()

    async with sessions() as db:
        [event] = await _events(db)
        assert await db.scalar(select(func.count()).where(Incident.event_id == event.id)) == 2


# --- a new Ereignis takes alarms along ----------------------------------------


async def _board_with_two_cards(db: AsyncSession) -> tuple[Event, DiveraEmergency, DiveraEmergency]:
    old = _event(name="Alte Lage")
    db.add(old)
    await db.commit()
    return old, await _take_in(db), await _take_in(db, title="Brand, Musterweg 9", address="Musterweg 9")


async def _create(client: AsyncClient, source: Event, alarms: list[UUID], **more: Any) -> dict[str, Any]:
    offer = {"event_id": str(source.id), "alarm_ids": [str(alarm) for alarm in alarms]}
    response = await client.post("/api/events/", json={"name": "Neue Lage", "take_alarms": [offer]} | more)
    assert response.status_code == 201, response.text
    return response.json()


async def test_a_move_takes_the_card_itself_along(editor_client: AsyncClient, db_session: AsyncSession):
    old, first, second = await _board_with_two_cards(db_session)
    came_in = NOW - timedelta(minutes=16)
    offer = {"address": "Musterweg 5", "revision": 105, "answer": None}
    # The second came in first, so it gets the first number there.
    for card_id, at in ((first.created_incident_id, NOW), (second.created_incident_id, came_in)):
        await db_session.execute(
            update(Incident).where(Incident.id == card_id).values(created_at=at, address_offer=offer)
        )
    await db_session.commit()

    new = await _create(editor_client, old, [first.id, second.id])

    assert new["alarm_count"] == new["incident_count"] == 2
    # No card stays behind, not even a deleted one that «Wiederherstellen» could bring back.
    cards = (await db_session.scalars(select(Incident).order_by(Incident.number))).all()
    for card in cards:
        await db_session.refresh(card)
    assert [(card.id, str(card.event_id), card.number, card.created_at) for card in cards] == [
        (second.created_incident_id, new["id"], 1, came_in),
        (first.created_incident_id, new["id"], 2, NOW),
    ]
    assert all(card.address_offer == offer and card.deleted_at is None for card in cards)
    await db_session.refresh(first)
    assert str(first.attached_to_event_id) == new["id"]


async def test_a_move_stands_in_both_verlaeufe(editor_client: AsyncClient, db_session: AsyncSession):
    old, first, _ = await _board_with_two_cards(db_session)
    new = await _create(editor_client, old, [first.id])
    rows = (await db_session.scalars(select(JournalEntry))).all()
    moves = {
        (str(row.event_id), row.data["action"], row.data["other_event"])
        for row in rows
        if (row.data or {}).get("action") in ("moved_to", "moved_from")
    }
    assert moves == {(str(old.id), "moved_to", "Neue Lage"), (new["id"], "moved_from", "Alte Lage")}
    [line] = [row for row in await journal_rows(db_session, old.id) if (row.data or {}).get("action") == "moved_to"]
    assert not line.incident_deleted
    assert journal_row_text(line) == f"«{first.address}» ins Ereignis «Neue Lage» verschoben"
    assert "gelöscht" not in _row_incident_ref(line, {}, {})


async def test_undo_of_an_attach_is_refused_once_the_card_has_moved(
    editor_client: AsyncClient, db_session: AsyncSession
):
    old, first, _ = await _board_with_two_cards(db_session)
    new = await _create(editor_client, old, [first.id])
    undo = {"incident_id": str(first.created_incident_id), "event_id": str(old.id)}
    url = f"/api/divera/emergencies/{first.id}/detach"
    assert (await editor_client.post(url, json=undo)).status_code == 409
    assert (await editor_client.post(url, json=undo | {"event_id": new["id"]})).status_code == 204


async def test_a_second_desk_with_the_same_offer_moves_nothing(editor_client: AsyncClient, db_session: AsyncSession):
    old, first, second = await _board_with_two_cards(db_session)
    new = await _create(editor_client, old, [first.id])
    late = await _create(editor_client, old, [first.id, second.id], name="Zweites Pult")
    assert late["alarm_count"] == 1
    await db_session.refresh(first)
    assert str(first.attached_to_event_id) == new["id"]


async def test_an_alarm_sent_more_than_a_day_ago_is_not_offered(editor_client: AsyncClient, db_session: AsyncSession):
    _, first, second = await _board_with_two_cards(db_session)
    sent = NOW - timedelta(hours=25)
    await db_session.execute(
        update(DiveraEmergency)
        .where(DiveraEmergency.id == first.id)
        .values(raw_payload_json={"started_at": sent.isoformat()})
    )
    await db_session.commit()
    [offer] = (await editor_client.get("/api/events/takeable-alarms")).json()
    assert [alarm["alarm_id"] for alarm in offer["alarms"]] == [str(second.id)]


async def test_a_card_somebody_works_on_stays(editor_client: AsyncClient, db_session: AsyncSession):
    old, first, second = await _board_with_two_cards(db_session)
    vehicle = Vehicle(id=uuid4(), name="TLF", type="TLF", display_order=1, status="available", radio_call_sign="M1")
    db_session.add(vehicle)
    await db_session.flush()
    db_session.add(
        IncidentAssignment(incident_id=second.created_incident_id, resource_type="vehicle", resource_id=vehicle.id)
    )
    await db_session.commit()

    offer = (await editor_client.get("/api/events/takeable-alarms")).json()
    assert [(o["event_name"], [a["alarm_id"] for a in o["alarms"]]) for o in offer] == [(old.name, [str(first.id)])]
    assert offer[0]["alarms"][0]["address"] == first.address

    # Also when the dialog still showed it as free.
    new = await _create(editor_client, old, [first.id, second.id])
    assert new["alarm_count"] == 1
    await db_session.refresh(second)
    assert second.attached_to_event_id == old.id


async def test_an_uebung_takes_no_real_alarm(editor_client: AsyncClient, db_session: AsyncSession):
    old, first, _ = await _board_with_two_cards(db_session)
    new = await _create(editor_client, old, [first.id], training_flag=True)
    assert new["incident_count"] == 0
    await db_session.refresh(first)
    assert first.attached_to_event_id == old.id


# --- the archive of an untouched one ------------------------------------------


async def _go_quiet(db: AsyncSession, event: Event) -> None:
    await db.execute(update(Event).where(Event.id == event.id).values(last_activity_at=QUIET))
    await db.execute(update(JournalEntry).where(JournalEntry.event_id == event.id).values(occurred_at=QUIET))
    await db.commit()


async def _opened_and_quiet(db: AsyncSession) -> Event:
    alarm = await _take_in(db)
    event = await db.get_one(Event, alarm.attached_to_event_id)
    await _go_quiet(db, event)
    return event


async def _archived(db: AsyncSession, event: Event) -> bool:
    await alarm_event.archive_untouched(db)
    await db.refresh(event)
    return event.archived_at is not None


async def test_an_untouched_ereignis_goes_to_the_archive(db_session: AsyncSession):
    event = await _opened_and_quiet(db_session)
    by_hand = _event(created_at=QUIET, last_activity_at=QUIET)
    db_session.add(by_hand)
    await db_session.commit()
    assert await _archived(db_session, event)
    await db_session.refresh(by_hand)
    assert by_hand.archived_at is None


async def test_one_that_is_still_running_stays(db_session: AsyncSession):
    alarm = await _take_in(db_session)
    assert not await _archived(db_session, await db_session.get_one(Event, alarm.attached_to_event_id))


async def test_a_gps_status_change_is_nobody(db_session: AsyncSession):
    event = await _opened_and_quiet(db_session)
    card = (await db_session.scalars(select(Incident).where(Incident.event_id == event.id))).one()
    await _set_status(db_session, card.id, await _gps_user(db_session))
    await _go_quiet(db_session, event)
    assert await _archived(db_session, event)


async def test_a_deleted_card_somebody_worked_on_counts(db_session: AsyncSession, test_user: User):
    event = await _opened_and_quiet(db_session)
    card = (await db_session.scalars(select(Incident).where(Incident.event_id == event.id))).one()
    await _set_status(db_session, card.id, test_user)
    await db_session.execute(update(Incident).where(Incident.id == card.id).values(deleted_at=NOW))
    await _go_quiet(db_session, event)
    assert not await _archived(db_session, event)


@pytest.mark.parametrize("more", [False, True], ids=["the only alarm", "another card"])
async def test_undo_of_the_alarm_that_opened_it_archives_the_empty_ereignis(
    editor_client: AsyncClient, db_session: AsyncSession, more: bool
):
    alarm = await _take_in(db_session)
    if more:
        await _take_in(db_session, title="Brand, Musterweg 9", address="Musterweg 9")
    event = await db_session.get_one(Event, alarm.attached_to_event_id)
    response = await editor_client.post(
        f"/api/divera/emergencies/{alarm.id}/detach", json={"incident_id": str(alarm.created_incident_id)}
    )
    assert response.status_code == 204, response.text
    await db_session.refresh(event)
    assert (event.archived_at is None) is more


@pytest.mark.usefixtures("real_commits")
async def test_a_check_in_during_the_undo_keeps_the_ereignis(test_engine):
    sessions = async_sessionmaker(test_engine, class_=AppSession, expire_on_commit=False, autoflush=False)
    alarm, person = _alarm(), Personnel(id=uuid4(), name="Muster Eva", status="available")
    user = User(id=uuid4(), username="undo-race", password_hash="", role="editor")
    async with sessions() as db:
        db.add_all([alarm, person, user])
        await db.commit()
        await try_auto_attach(db, alarm)
        await db.commit()
        await db.refresh(alarm)
    event_id, card_id = alarm.attached_to_event_id, alarm.created_incident_id
    assert event_id is not None and card_id is not None

    async def undo() -> None:
        async with sessions() as db:
            await detach_emergency_from_event(
                alarm.id,
                DetachEmergencyRequest(incident_id=card_id, event_id=event_id),
                Request({"type": "http", "method": "POST", "path": "/", "headers": [], "client": None}),
                BackgroundTasks(),
                db,
                user,
            )
            await db.commit()

    async with sessions() as desk:
        # A check-in takes the numbering lock first and stamps the Ereignis last.
        await events_crud.ensure_event_open(desk, event_id)
        undoing = asyncio.create_task(undo())
        await wait_until_blocked(sessions)
        desk.add(EventAttendance(event_id=event_id, personnel_id=person.id, checked_in=True, checked_in_at=NOW))
        await desk.flush()
        await asyncio.wait_for(events_crud.update_event_activity(desk, event_id), timeout=10)
        await desk.commit()
        await asyncio.wait_for(undoing, timeout=10)

    async with sessions() as db:
        event = await db.get_one(Event, event_id)
        assert event.archived_at is None
        assert (await db.get_one(Incident, card_id)).deleted_at is not None


@pytest.mark.parametrize("touch", ["status", "person", "rename"])
async def test_one_that_somebody_touched_stays(db_session: AsyncSession, test_user, touch: str):
    event = await _opened_and_quiet(db_session)
    if touch == "status":
        card_id = await db_session.scalar(select(Incident.id).where(Incident.event_id == event.id))
        # Without a user: a crew on /feld.
        db_session.add(StatusTransition(incident_id=card_id, from_status="incoming", to_status="active"))
    elif touch == "person":
        person = Personnel(id=uuid4(), name="Muster Eva", status="available")
        db_session.add(person)
        await db_session.flush()
        db_session.add(EventAttendance(event_id=event.id, personnel_id=person.id, checked_in=True))
    else:
        db_session.add(
            AuditLog(
                user_id=test_user.id, action_type="update", resource_type="event", resource_id=event.id, changes_json={}
            )
        )
    await _go_quiet(db_session, event)
    assert not await _archived(db_session, event)


async def test_later_on_the_start_panel_is_kept_and_counts_as_touched(
    editor_client: AsyncClient, db_session: AsyncSession
):
    event = await _opened_and_quiet(db_session)
    response = await editor_client.put(f"/api/events/{event.id}", json={"start_panel_closed": True})
    assert response.json()["start_panel_closed"] is True
    await _go_quiet(db_session, event)
    assert not await _archived(db_session, event)
