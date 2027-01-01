"""Which Ereignis an alarm goes to, the one it opens itself, and the alarms a new one takes along."""

import asyncio
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.config import settings
from app.database import AppSession
from app.environment import ROLE_STANDBY
from app.models import (
    AuditLog,
    DiveraEmergency,
    Event,
    EventAttendance,
    Incident,
    IncidentAssignment,
    Personnel,
    Vehicle,
)
from app.schemas.events import EVENT_ACTIVE_FOR
from app.services import alarm_event
from app.services.alarm_attach import AUTO_ATTACH_MAX_AGE, try_auto_attach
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


async def _create(client: AsyncClient, alarms: list[UUID], **more: Any) -> dict[str, Any]:
    response = await client.post(
        "/api/events/", json={"name": "Neue Lage", "take_alarm_ids": [str(alarm) for alarm in alarms]} | more
    )
    assert response.status_code == 201, response.text
    return response.json()


async def test_a_move_leaves_one_card_with_its_alarm_and_its_time(editor_client: AsyncClient, db_session: AsyncSession):
    old, first, _ = await _board_with_two_cards(db_session)
    came_in = NOW - timedelta(minutes=16)
    old_card = first.created_incident_id
    await db_session.execute(update(Incident).where(Incident.id == old_card).values(created_at=came_in))
    await db_session.commit()

    new = await _create(editor_client, [first.id])

    assert new["alarm_count"] == new["incident_count"] == 1
    cards = (await db_session.scalars(select(Incident).where(Incident.deleted_at.is_(None)))).all()
    assert sorted(str(card.event_id) for card in cards) == sorted([new["id"], str(old.id)])
    await db_session.refresh(first)
    assert str(first.attached_to_event_id) == new["id"]
    moved = await db_session.get_one(Incident, first.created_incident_id)
    assert moved.id != old_card and str(moved.event_id) == new["id"]
    assert moved.created_at == came_in
    assert moved.title == (await db_session.get_one(Incident, old_card)).title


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
    new = await _create(editor_client, [first.id, second.id])
    assert new["alarm_count"] == 1
    await db_session.refresh(second)
    assert second.attached_to_event_id == old.id


async def test_an_uebung_takes_no_real_alarm(editor_client: AsyncClient, db_session: AsyncSession):
    old, first, _ = await _board_with_two_cards(db_session)
    new = await _create(editor_client, [first.id], training_flag=True)
    assert new["incident_count"] == 0
    await db_session.refresh(first)
    assert first.attached_to_event_id == old.id


# --- the archive of an untouched one ------------------------------------------


async def _opened_and_quiet(db: AsyncSession) -> Event:
    alarm = await _take_in(db)
    await db.execute(update(Event).where(Event.id == alarm.attached_to_event_id).values(last_activity_at=QUIET))
    await db.commit()
    return await db.get_one(Event, alarm.attached_to_event_id, populate_existing=True)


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


@pytest.mark.parametrize("touch", ["status", "person", "rename"])
async def test_one_that_somebody_touched_stays(db_session: AsyncSession, test_user, touch: str):
    event = await _opened_and_quiet(db_session)
    if touch == "status":
        await db_session.execute(update(Incident).where(Incident.event_id == event.id).values(status="active"))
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
    await db_session.commit()
    assert not await _archived(db_session, event)


async def test_later_on_the_start_panel_is_kept_and_counts_as_touched(
    editor_client: AsyncClient, db_session: AsyncSession
):
    event = await _opened_and_quiet(db_session)
    response = await editor_client.put(f"/api/events/{event.id}", json={"start_panel_closed": True})
    assert response.json()["start_panel_closed"] is True
    await db_session.execute(update(Event).where(Event.id == event.id).values(last_activity_at=QUIET))
    await db_session.commit()
    assert not await _archived(db_session, event)
