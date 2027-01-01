"""The Appell's pencil: an editor corrects when a person came and went (`PUT …/times`)."""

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
        pytest.param([_stint(10, 8), _stint(2, 1)], id="a check-out"),
        pytest.param([_stint(2, None)], id="a stint dropped"),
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
