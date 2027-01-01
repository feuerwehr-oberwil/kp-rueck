"""The Appell's sheet: an editor writes when a person came and went (`PUT …/times`), and the
Appell's tick starts a first arrival at the Ereignisbeginn."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
import pytest_asyncio
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AuditLog, Event, EventAttendance, Personnel

NOW = datetime.now(UTC).replace(microsecond=0)


def _ago(hours: float) -> datetime:
    return NOW - timedelta(hours=hours)


def _stint(start: float, end: float | None) -> dict[str, str | None]:
    return {
        "checked_in_at": _ago(start).isoformat(),
        "checked_out_at": None if end is None else _ago(end).isoformat(),
    }


@pytest_asyncio.fixture
async def attendance(db_session: AsyncSession) -> EventAttendance:
    """Here from 10 to 8 hours ago, and again since 2 hours ago."""
    event = Event(id=uuid4(), name="Sturm", training_flag=False, created_at=_ago(12))
    person = Personnel(id=uuid4(), name="Baumann Michael", role="Wm", status="available")
    db_session.add_all([event, person])
    await db_session.flush()
    row = EventAttendance(
        event_id=event.id,
        personnel_id=person.id,
        checked_in=True,
        checked_in_at=_ago(2),
        earlier_stints=[[_ago(10).isoformat(), _ago(8).isoformat()]],
    )
    db_session.add(row)
    await db_session.commit()
    return row


SHOWN = [_stint(10, 8), _stint(2, None)]


def _url(row: EventAttendance) -> str:
    return f"/api/personnel/check-in/{row.personnel_id}/times?event_id={row.event_id}"


@pytest.mark.asyncio
@pytest.mark.api
async def test_every_time_can_be_corrected_and_the_audit_keeps_both(
    editor_client: AsyncClient, db_session: AsyncSession, attendance: EventAttendance
):
    url, personnel_id = _url(attendance), attendance.personnel_id
    wanted = [_stint(11, 7), _stint(5, None)]
    response = await editor_client.put(url, json={"expected": SHOWN, "stints": wanted})
    assert response.status_code == 200, response.text
    assert response.json()["checked_in"] is True

    row = await db_session.scalar(
        select(EventAttendance)
        .where(EventAttendance.personnel_id == personnel_id)
        .execution_options(populate_existing=True)
    )
    assert row is not None
    assert row.stints() == [(_ago(11), _ago(7)), (_ago(5), None)]
    entry = await db_session.scalar(select(AuditLog).where(AuditLog.action_type == "attendance_times"))
    assert entry is not None and entry.changes_json is not None
    assert len(entry.changes_json["before"]) == len(entry.changes_json["after"]) == 2

    # The editor that still shows the old times writes nothing.
    assert (await editor_client.put(url, json={"expected": SHOWN, "stints": SHOWN})).status_code == 409


@pytest.mark.asyncio
@pytest.mark.api
@pytest.mark.parametrize(
    "stints",
    [
        pytest.param([_stint(8, 10), _stint(2, None)], id="backwards"),
        pytest.param([_stint(10, 1), _stint(2, None)], id="overlap"),
        pytest.param([_stint(10, 8), _stint(-1, None)], id="future"),
        pytest.param([_stint(10, None), _stint(2, None)], id="two open stints"),
    ],
)
async def test_impossible_times_are_refused(
    editor_client: AsyncClient, attendance: EventAttendance, stints: list[dict[str, str | None]]
):
    response = await editor_client.put(_url(attendance), json={"expected": SHOWN, "stints": stints})
    assert response.status_code == 400, response.text


@pytest.mark.asyncio
@pytest.mark.api
async def test_a_viewer_may_not_correct_times(viewer_client: AsyncClient, attendance: EventAttendance):
    response = await viewer_client.put(_url(attendance), json={"expected": SHOWN, "stints": SHOWN})
    assert response.status_code == 403


async def _row(db_session: AsyncSession, attendance: EventAttendance) -> EventAttendance | None:
    return await db_session.scalar(
        select(EventAttendance)
        .where(EventAttendance.personnel_id == attendance.personnel_id)
        .execution_options(populate_existing=True)
    )


@pytest.mark.asyncio
@pytest.mark.api
async def test_a_bis_on_the_running_stint_sends_the_person_home_and_the_undo_brings_them_back(
    editor_client: AsyncClient, db_session: AsyncSession, attendance: EventAttendance
):
    url = _url(attendance)
    gone = [_stint(10, 8), _stint(2, 1)]
    response = await editor_client.put(url, json={"expected": SHOWN, "stints": gone})
    assert response.status_code == 200, response.text
    assert response.json()["checked_in"] is False
    row = await _row(db_session, attendance)
    assert row is not None and not row.checked_in and row.checked_out_at == _ago(1)

    # The undo is the same write the other way, and only from the record it left.
    assert (await editor_client.put(url, json={"expected": SHOWN, "stints": SHOWN})).status_code == 409
    response = await editor_client.put(url, json={"expected": gone, "stints": SHOWN})
    assert response.status_code == 200, response.text
    row = await _row(db_session, attendance)
    assert row is not None and row.checked_in and row.checked_out_at is None


@pytest.mark.asyncio
@pytest.mark.api
async def test_a_stint_can_go_and_the_last_one_takes_the_row_but_not_the_plan(
    editor_client: AsyncClient, db_session: AsyncSession, attendance: EventAttendance
):
    url = _url(attendance)
    only_first = [_stint(10, 8)]
    assert (await editor_client.put(url, json={"expected": SHOWN, "stints": only_first})).status_code == 200
    row = await _row(db_session, attendance)
    assert row is not None and row.stints() == [(_ago(10), _ago(8))] and not row.checked_in

    assert (await editor_client.put(url, json={"expected": only_first, "stints": []})).status_code == 200
    assert await _row(db_session, attendance) is None

    # From nothing: the redo of the tick writes the stint back, and a plan survives «war nie da».
    assert (await editor_client.put(url, json={"expected": [], "stints": only_first})).status_code == 200
    row = await _row(db_session, attendance)
    assert row is not None
    row.planned_from = _ago(-1)
    await db_session.commit()
    assert (await editor_client.put(url, json={"expected": only_first, "stints": []})).status_code == 200
    row = await _row(db_session, attendance)
    assert row is not None and row.stints() == [] and row.planned_from == _ago(-1)


@pytest.mark.asyncio
@pytest.mark.api
async def test_nobody_arrives_at_an_archived_ereignis_by_a_correction(
    editor_client: AsyncClient, db_session: AsyncSession, attendance: EventAttendance
):
    url = _url(attendance)
    gone = [_stint(10, 8), _stint(2, 1)]
    assert (await editor_client.put(url, json={"expected": SHOWN, "stints": gone})).status_code == 200
    event = await db_session.get(Event, attendance.event_id)
    assert event is not None
    event.archived_at = NOW
    await db_session.commit()

    # A time is still corrected after the archive; an end is not opened again.
    later = [_stint(10, 8), _stint(3, 1)]
    assert (await editor_client.put(url, json={"expected": gone, "stints": later})).status_code == 200
    response = await editor_client.put(url, json={"expected": later, "stints": SHOWN})
    assert response.status_code == 409, response.text
    assert response.json()["code"] == "event_archived_no_new"


@pytest.mark.asyncio
@pytest.mark.api
async def test_the_appells_tick_starts_a_first_arrival_at_the_ereignisbeginn(
    editor_client: AsyncClient, db_session: AsyncSession, attendance: EventAttendance
):
    """`from_start`: the first arrival is the Ereignisbeginn, a return is the clock, and the
    check-in link keeps its clock whatever it sends."""
    from app.services import share_links

    event_id = attendance.event_id
    fresh = Personnel(id=uuid4(), name="Keller Anna", role="AdF", status="available")
    by_link = Personnel(id=uuid4(), name="Meier Urs", role="AdF", status="available")
    db_session.add_all([fresh, by_link])
    await db_session.commit()
    fresh_id, by_link_id, returning_id = fresh.id, by_link.id, attendance.personnel_id

    base = "/api/personnel/check-in"
    response = await editor_client.post(f"{base}/{fresh_id}/in?event_id={event_id}&from_start=true")
    assert response.status_code == 200, response.text
    assert datetime.fromisoformat(response.json()["checked_in_at"]) == _ago(12)

    # Somebody who went home and comes back: the clock.
    await editor_client.post(f"{base}/{returning_id}/out?event_id={event_id}")
    response = await editor_client.post(f"{base}/{returning_id}/in?event_id={event_id}&from_start=true")
    assert datetime.fromisoformat(response.json()["checked_in_at"]) > _ago(0.1)

    token = await share_links.issue(db_session, "checkin", event_id)
    await db_session.commit()
    response = await editor_client.post(f"{base}/{by_link_id}/in?token={token}&from_start=true")
    assert response.status_code == 200, response.text
    assert datetime.fromisoformat(response.json()["checked_in_at"]) > _ago(0.1)
