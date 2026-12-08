"""The rules are evaluated on a clock, and only there: a board reads what the loop stored."""

import asyncio
import logging
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import DEFAULT, AsyncMock
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.background import notification_watch
from app.models import Event, Incident, Notification
from app.utils.failure_latch import FailureLatch


def _einsatz(event: Event, created_by: UUID, *, age: timedelta = timedelta(0)) -> Incident:
    """An incoming Einsatz of that age (the default «too long in a status» threshold is 60 minutes)."""
    return Incident(
        id=uuid4(),
        title="Keller",
        type="elementarereignis",
        priority="high",
        status="incoming",
        event_id=event.id,
        created_by=created_by,
        created_at=datetime.now(UTC) - age,
    )


@pytest.fixture
def told(monkeypatch) -> AsyncMock:
    """What the loop sent to the boards. Starts with a loop that has evaluated nothing yet."""
    sent = AsyncMock()
    monkeypatch.setattr(notification_watch, "broadcast_notification_update", sent)
    monkeypatch.setattr(notification_watch, "_seen", {})
    return sent


@pytest.mark.asyncio
async def test_an_einsatz_that_becomes_overdue_is_noticed_and_the_boards_are_told_once(
    db_session: AsyncSession, test_editor, told
):
    event = Event(id=uuid4(), name="Unwetter", training_flag=False)
    incident = _einsatz(event, test_editor.id)
    db_session.add_all([event, incident])
    await db_session.commit()
    maker = async_sessionmaker(bind=db_session.bind, expire_on_commit=False, join_transaction_mode="create_savepoint")

    # The first look finds nothing to warn about: nothing to tell.
    assert await notification_watch.evaluate_open_events(maker) == []

    # Two hours pass with nobody touching the board.
    await db_session.execute(
        update(Incident).where(Incident.id == incident.id).values(created_at=datetime.now(UTC) - timedelta(hours=2))
    )
    await db_session.commit()

    assert await notification_watch.evaluate_open_events(maker) == [event.id]
    told.assert_awaited_once_with({"event_id": str(event.id)}, "refresh")
    overdue = await db_session.scalars(
        select(Notification).where(Notification.event_id == event.id, Notification.type == "time_overdue")
    )
    assert [n.incident_id for n in overdue] == [incident.id]

    # Nothing new: nobody is told again.
    assert await notification_watch.evaluate_open_events(maker) == []
    told.assert_awaited_once()


@pytest.mark.asyncio
async def test_the_first_look_at_an_ereignis_tells_the_boards_what_it_found(
    db_session: AsyncSession, test_editor, told
):
    """A board only reads the stored rows, so the first evaluation of an Ereignis is news to it."""
    event = Event(id=uuid4(), name="Unwetter", training_flag=False)
    db_session.add_all([event, _einsatz(event, test_editor.id, age=timedelta(hours=2))])
    await db_session.commit()
    maker = async_sessionmaker(bind=db_session.bind, expire_on_commit=False, join_transaction_mode="create_savepoint")

    assert await notification_watch.evaluate_open_events(maker) == [event.id]
    told.assert_awaited_once_with({"event_id": str(event.id)}, "refresh")


@pytest.mark.asyncio
async def test_a_grouped_row_that_names_other_people_under_the_same_text_is_news(
    db_session: AsyncSession, told, monkeypatch
):
    """The bell sends the version it showed with a dismissal; one it was never told about is refused."""
    event = Event(id=uuid4(), name="Unwetter", training_flag=False)
    db_session.add(event)
    await db_session.commit()
    maker = async_sessionmaker(bind=db_session.bind, expire_on_commit=False, join_transaction_mode="create_savepoint")
    row_id = uuid4()

    def the_row_names(*shifts: str) -> None:
        row = Notification(id=row_id, dismissed=False, message="4 Personen über 6 h", subject_keys=list(shifts))
        monkeypatch.setattr(
            notification_watch.notification_service, "evaluate_notifications", AsyncMock(return_value=[row])
        )

    the_row_names("anna", "beat", "carla", "dario")
    await notification_watch.evaluate_open_events(maker)
    told.reset_mock()

    the_row_names("anna", "beat", "carla", "elena")
    assert await notification_watch.evaluate_open_events(maker) == [event.id]
    told.assert_awaited_once_with({"event_id": str(event.id)}, "refresh")


@pytest.mark.asyncio
async def test_between_the_minutes_only_a_new_ereignis_is_evaluated(db_session: AsyncSession, test_editor, told):
    known = Event(id=uuid4(), name="Seit gestern", training_flag=False)
    db_session.add(known)
    await db_session.commit()
    maker = async_sessionmaker(bind=db_session.bind, expire_on_commit=False, join_transaction_mode="create_savepoint")
    await notification_watch.evaluate_open_events(maker)

    # Both get an overdue Einsatz; only one of them is new to the loop.
    new = Event(id=uuid4(), name="Eben eröffnet", training_flag=False)
    db_session.add_all([new, *(_einsatz(event, test_editor.id, age=timedelta(hours=2)) for event in (known, new))])
    await db_session.commit()

    assert await notification_watch.evaluate_open_events(maker, new_only=True) == [new.id]
    # The known one waits for its minute.
    assert await notification_watch.evaluate_open_events(maker) == [known.id]


@pytest.mark.asyncio
async def test_a_first_look_that_fails_is_tried_again_on_the_next_turn(
    db_session: AsyncSession, test_editor, told, monkeypatch
):
    event = Event(id=uuid4(), name="Eben eröffnet", training_flag=False)
    db_session.add_all([event, _einsatz(event, test_editor.id, age=timedelta(hours=2))])
    await db_session.commit()
    maker = async_sessionmaker(bind=db_session.bind, expire_on_commit=False, join_transaction_mode="create_savepoint")
    evaluate = notification_watch.notification_service.evaluate_notifications
    monkeypatch.setattr(
        notification_watch.notification_service,
        "evaluate_notifications",
        AsyncMock(side_effect=[ConnectionError("a moment without the database"), DEFAULT], wraps=evaluate),
    )

    assert await notification_watch.evaluate_open_events(maker, new_only=True) == []
    assert await notification_watch.evaluate_open_events(maker, new_only=True) == [event.id]


@pytest.mark.asyncio
async def test_an_outage_is_logged_once_not_on_every_turn(monkeypatch, caplog):
    turns = 0

    async def no_database(*, new_only: bool) -> list[UUID]:
        nonlocal turns
        turns += 1
        raise ConnectionError("the database is gone")

    monkeypatch.setattr(notification_watch, "evaluate_open_events", no_database)
    monkeypatch.setattr(notification_watch, "NEW_EVENT_SECONDS", 0)
    monkeypatch.setattr(notification_watch, "_failures", FailureLatch(notification_watch.logger, "Notification watch"))

    with caplog.at_level(logging.ERROR, logger=notification_watch.logger.name):
        notification_watch.start_notification_watch()
        await asyncio.sleep(0.05)
        await notification_watch.stop_notification_watch()

    assert turns > 1
    assert [record.getMessage() for record in caplog.records] == [
        "Notification watch failed (logged once until it recovers)"
    ]


@pytest.mark.asyncio
async def test_the_loop_evaluates_everything_at_its_start_and_then_looks_for_new_ereignisse(monkeypatch):
    ticks: list[bool] = []

    async def tick(*, new_only: bool) -> list[UUID]:
        ticks.append(new_only)
        return []

    monkeypatch.setattr(notification_watch, "evaluate_open_events", tick)
    monkeypatch.setattr(notification_watch, "NEW_EVENT_SECONDS", 0)

    notification_watch.start_notification_watch()
    await asyncio.sleep(0.05)
    await notification_watch.stop_notification_watch()

    assert ticks[0] is False
    assert len(ticks) > 1 and all(ticks[1:])


@pytest.mark.asyncio
async def test_the_turns_start_five_seconds_apart_however_long_an_evaluation_takes(monkeypatch):
    """A two-second pass is followed by a three-second pause, a long one by none."""
    clock = 1000.0
    passes = iter([2.0, 7.0])
    pauses: list[float] = []

    async def evaluate(*, new_only: bool) -> list[UUID]:
        nonlocal clock
        clock += next(passes)
        return []

    async def pause(seconds: float) -> None:
        nonlocal clock
        pauses.append(seconds)
        clock += seconds
        if len(pauses) == 2:
            raise asyncio.CancelledError  # how the loop ends: its task is cancelled in a pause

    monkeypatch.setattr(notification_watch, "evaluate_open_events", evaluate)
    # The module's own names, not the real clock and sleep of the test's event loop.
    monkeypatch.setattr(notification_watch, "time", SimpleNamespace(monotonic=lambda: clock))
    monkeypatch.setattr(notification_watch, "asyncio", SimpleNamespace(sleep=pause))

    with pytest.raises(asyncio.CancelledError):
        await notification_watch._watch()

    assert pauses == [3.0, 0.0]


@pytest.mark.asyncio
async def test_an_archived_ereignis_is_left_alone(db_session: AsyncSession, monkeypatch):
    event = Event(id=uuid4(), name="Alt", training_flag=False, archived_at=datetime.now(UTC))
    db_session.add(event)
    await db_session.commit()
    maker = async_sessionmaker(bind=db_session.bind, expire_on_commit=False, join_transaction_mode="create_savepoint")
    seen: dict = {}
    monkeypatch.setattr(notification_watch, "_seen", seen)

    await notification_watch.evaluate_open_events(maker)

    assert event.id not in seen


@pytest.mark.asyncio
async def test_a_failed_evaluation_keeps_nothing_it_wrote(
    db_session: AsyncSession, test_event, test_personnel, told, monkeypatch
):
    """The time-on-duty step no longer commits in the middle of an evaluation (hunt follow-up
    25.11.): an evaluation that fails after it leaves no half of its result behind."""
    from app.models import EventAttendance
    from app.services import notification_service
    from app.services.notification_service import NotificationSettings

    monkeypatch.setattr(
        notification_service, "get_notification_settings", AsyncMock(return_value=NotificationSettings(fatigue_hours=4))
    )
    db_session.add(
        EventAttendance(
            event_id=test_event.id,
            personnel_id=test_personnel.id,
            checked_in=True,
            checked_in_at=datetime.now(UTC) - timedelta(hours=8),
        )
    )
    await db_session.commit()
    maker = async_sessionmaker(bind=db_session.bind, expire_on_commit=False, join_transaction_mode="create_savepoint")
    fatigue = select(Notification.id).where(
        Notification.event_id == test_event.id, Notification.type == "personnel_fatigue"
    )

    with monkeypatch.context() as fault:
        fault.setattr(notification_service, "_deduplicate_and_save", AsyncMock(side_effect=RuntimeError("injected")))
        assert await notification_watch.evaluate_open_events(maker) == []
    assert (await db_session.scalars(fatigue)).all() == []

    assert await notification_watch.evaluate_open_events(maker) == [test_event.id]
    assert len((await db_session.scalars(fatigue)).all()) == 1
