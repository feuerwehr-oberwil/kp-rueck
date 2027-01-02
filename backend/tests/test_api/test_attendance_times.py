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


def _rec(stints: list, planned_from: str | None = None, planned_until: str | None = None) -> dict:
    """A whole record as the Appell sends it: the stints and the plan."""
    return {"stints": stints, "planned_from": planned_from, "planned_until": planned_until}


def _write(expected: list | dict, stints: list, **plan: str | None) -> dict:
    """The body of a record write: what to store, and the record the Appell showed."""
    return {"expected": expected if isinstance(expected, dict) else _rec(expected), **_rec(stints, **plan)}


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
    response = await editor_client.put(url, json=_write(SHOWN, wanted))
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
    assert (await editor_client.put(url, json=_write(SHOWN, SHOWN))).status_code == 409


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
    response = await editor_client.put(_url(attendance), json=_write(SHOWN, stints))
    assert response.status_code == 400, response.text


@pytest.mark.asyncio
@pytest.mark.api
async def test_a_viewer_may_not_correct_times(viewer_client: AsyncClient, attendance: EventAttendance):
    response = await viewer_client.put(_url(attendance), json=_write(SHOWN, SHOWN))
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
    response = await editor_client.put(url, json=_write(SHOWN, gone))
    assert response.status_code == 200, response.text
    assert response.json()["checked_in"] is False
    row = await _row(db_session, attendance)
    assert row is not None and not row.checked_in and row.checked_out_at == _ago(1)

    # The undo is the same write the other way, and only from the record it left.
    assert (await editor_client.put(url, json=_write(SHOWN, SHOWN))).status_code == 409
    response = await editor_client.put(url, json=_write(gone, SHOWN))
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
    assert (await editor_client.put(url, json=_write(SHOWN, only_first))).status_code == 200
    row = await _row(db_session, attendance)
    assert row is not None and row.stints() == [(_ago(10), _ago(8))] and not row.checked_in

    assert (await editor_client.put(url, json=_write(only_first, []))).status_code == 200
    assert await _row(db_session, attendance) is None

    # From nothing: the redo of the tick writes the stint back. A plan is part of the record:
    # «war nie da» keeps it when the write says so, and the row stays for it.
    assert (await editor_client.put(url, json=_write([], only_first))).status_code == 200
    comes = _ago(-1).isoformat()
    assert (await editor_client.put(url, json=_write(only_first, only_first, planned_from=comes))).status_code == 200
    with_plan = _rec(only_first, planned_from=comes)
    assert (await editor_client.put(url, json=_write(with_plan, [], planned_from=comes))).status_code == 200
    row = await _row(db_session, attendance)
    assert row is not None and row.stints() == [] and row.planned_from == _ago(-1)
    # A plan that ends before it starts is refused.
    backwards = _write(_rec([], planned_from=comes), [], planned_from=comes, planned_until=_ago(-0.5).isoformat())
    assert (await editor_client.put(url, json=backwards)).status_code == 400


@pytest.mark.asyncio
@pytest.mark.api
async def test_nobody_arrives_at_an_archived_ereignis_by_a_correction(
    editor_client: AsyncClient, db_session: AsyncSession, attendance: EventAttendance
):
    url = _url(attendance)
    gone = [_stint(10, 8), _stint(2, 1)]
    assert (await editor_client.put(url, json=_write(SHOWN, gone))).status_code == 200
    event = await db_session.get(Event, attendance.event_id)
    assert event is not None
    event.archived_at = NOW
    await db_session.commit()

    # A time is still corrected after the archive; an end is not opened again.
    later = [_stint(10, 8), _stint(3, 1)]
    assert (await editor_client.put(url, json=_write(gone, later))).status_code == 200
    response = await editor_client.put(url, json=_write(later, SHOWN))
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


BASE = "/api/personnel/check-in"


@pytest.mark.asyncio
@pytest.mark.api
async def test_two_operators_on_one_person_the_second_writes_nothing(
    editor_client: AsyncClient, db_session: AsyncSession, attendance: EventAttendance
):
    """Both Appell pages show the same record. The first write lands; every write the second
    sends from the record it still shows – a tick, a time – is refused, and the record stays the
    first operator's."""
    event_id, personnel_id = attendance.event_id, attendance.personnel_id
    query = f"?event_id={event_id}"
    first = [_stint(10, 8), _stint(1.5, None)]
    assert (await editor_client.put(_url(attendance), json=_write(SHOWN, first))).status_code == 200

    out = await editor_client.post(f"{BASE}/{personnel_id}/out{query}", json={"expected": _rec(SHOWN)})
    assert (out.status_code, out.json()["code"]) == (409, "attendance_changed")
    times = await editor_client.put(_url(attendance), json=_write(SHOWN, [_stint(10, 8)]))
    assert times.status_code == 409
    row = await _row(db_session, attendance)
    assert row is not None and row.checked_in and row.stints() == [(_ago(10), _ago(8)), (_ago(1.5), None)]

    # With the record as it is, the tick lands.
    out = await editor_client.post(f"{BASE}/{personnel_id}/out{query}", json={"expected": _rec(first)})
    assert out.status_code == 200 and out.json()["changed"] is True


@pytest.mark.asyncio
@pytest.mark.api
async def test_a_tick_never_acts_on_a_stint_the_operator_did_not_see(
    editor_client: AsyncClient, db_session: AsyncSession, attendance: EventAttendance
):
    """The link checks somebody in first: the Appell's tick of «nicht anwesend» is refused, not
    answered as its own check-in. And a check-out from an old list does not close the stint of
    somebody who left and came back meanwhile."""
    from app.services import share_links

    event_id, returning_id = attendance.event_id, attendance.personnel_id
    by_link = Personnel(id=uuid4(), name="Meier Urs", role="AdF", status="available")
    db_session.add(by_link)
    token = await share_links.issue(db_session, "checkin", event_id)
    await db_session.commit()
    by_link_id = by_link.id

    assert (await editor_client.post(f"{BASE}/{by_link_id}/in?token={token}")).status_code == 200
    tick = await editor_client.post(
        f"{BASE}/{by_link_id}/in?event_id={event_id}&from_start=true", json={"expected": _rec([])}
    )
    assert (tick.status_code, tick.json()["code"]) == (409, "attendance_changed")

    query = f"?event_id={event_id}"
    await editor_client.post(f"{BASE}/{returning_id}/out{query}")
    await editor_client.post(f"{BASE}/{returning_id}/in{query}")
    stale = await editor_client.post(f"{BASE}/{returning_id}/out{query}", json={"expected": _rec(SHOWN)})
    assert stale.status_code == 409
    row = await _row(db_session, attendance)
    assert row is not None and row.checked_in and len(row.stints()) == 3


@pytest.mark.asyncio
@pytest.mark.api
async def test_several_people_in_one_step_and_a_changed_one_is_left_alone_and_named(
    editor_client: AsyncClient, db_session: AsyncSession, attendance: EventAttendance
):
    """The undo of «Alle auschecken»: the sweep's answer is the `expected`, and a person whose
    record changed after the sweep keeps it."""
    event_id, changed_id = attendance.event_id, attendance.personnel_id
    other = Personnel(id=uuid4(), name="Keller Anna", role="AdF", status="available")
    db_session.add(other)
    await db_session.commit()
    other_id = other.id
    await editor_client.post(f"{BASE}/{other_id}/in?event_id={event_id}")

    swept = (await editor_client.post(f"{BASE}/event/{event_id}/out-all")).json()
    assert {row["id"] for row in swept} == {str(changed_id), str(other_id)}

    def stints(row: dict) -> list[dict]:
        return [
            *row["earlier_stints"],
            {"checked_in_at": row["checked_in_at"], "checked_out_at": row["checked_out_at"]},
        ]

    # Somebody corrects one departure after the sweep.
    mine = next(row for row in swept if row["id"] == str(changed_id))
    corrected = [*stints(mine)[:-1], _stint(2, 1)]
    url = _url(attendance)
    assert (await editor_client.put(url, json=_write(stints(mine), corrected))).status_code == 200

    people = [
        {
            "personnel_id": row["id"],
            **_write(stints(row), [*stints(row)[:-1], {**stints(row)[-1], "checked_out_at": None}]),
        }
        for row in swept
    ]
    response = await editor_client.put(f"{BASE}/event/{event_id}/times", json={"people": people})
    assert response.status_code == 200, response.text
    body = response.json()
    assert [row["id"] for row in body["written"]] == [str(other_id)]
    assert body["written"][0]["checked_in"] is True
    assert body["skipped"] == [str(changed_id)]
    row = await _row(db_session, attendance)
    assert row is not None and not row.checked_in and row.checked_out_at == _ago(1)


@pytest.mark.asyncio
@pytest.mark.api
async def test_no_hours_after_the_ereignisende(
    editor_client: AsyncClient, db_session: AsyncSession, attendance: EventAttendance
):
    """The Ereignis ended an hour ago with one person still in. A «Bis» after the end is
    refused, one up to it is taken, and a check-out is stamped with the end, not the clock."""
    event = await db_session.get(Event, attendance.event_id)
    assert event is not None
    event.archived_at = _ago(1)
    await db_session.commit()
    url = _url(attendance)

    late = await editor_client.put(url, json=_write(SHOWN, [_stint(10, 8), _stint(2, 0.5)]))
    assert (late.status_code, late.json()["code"]) == (400, "feld_plan_invalid")

    out = await editor_client.post(
        f"{BASE}/{attendance.personnel_id}/out?event_id={attendance.event_id}", json={"expected": _rec(SHOWN)}
    )
    assert out.status_code == 200, out.text
    assert datetime.fromisoformat(out.json()["checked_out_at"]) == _ago(1)

    at_end = [_stint(10, 8), _stint(2, 1)]
    earlier = [_stint(10, 8), _stint(2, 1.5)]
    assert (await editor_client.put(url, json=_write(at_end, earlier))).status_code == 200


@pytest.mark.asyncio
@pytest.mark.api
async def test_one_guard_for_the_whole_record_a_plan_change_refuses_the_tick_and_the_return(
    editor_client: AsyncClient, db_session: AsyncSession, attendance: EventAttendance
):
    """Two operators. One sets «geht um» (from the board's popover, unguarded); the other still
    shows the person without it and ticks them out: refused – the tick would act on a record
    the operator did not see. The same for a return, which would clear a plan unseen."""
    event_id, personnel_id = attendance.event_id, attendance.personnel_id
    query = f"?event_id={event_id}"
    plan = f"{BASE}/{personnel_id}/plan{query}"
    until = _ago(-2).isoformat()
    assert (await editor_client.put(plan, json={"planned_until": until})).status_code == 200

    out = await editor_client.post(f"{BASE}/{personnel_id}/out{query}", json={"expected": _rec(SHOWN)})
    assert (out.status_code, out.json()["code"]) == (409, "attendance_changed")
    seen = _rec(SHOWN, planned_until=until)
    out = await editor_client.post(f"{BASE}/{personnel_id}/out{query}", json={"expected": seen})
    assert out.status_code == 200, out.text
    gone = [*SHOWN[:-1], {"checked_in_at": SHOWN[-1]["checked_in_at"], "checked_out_at": out.json()["checked_out_at"]}]

    # Gone, with the plan still on the row. Somebody changes the plan; the return from the old
    # record is refused, the one from the record as it is lands and clears the plan.
    later = _ago(-3).isoformat()
    assert (await editor_client.put(plan, json={"planned_until": later})).status_code == 200
    back = f"{BASE}/{personnel_id}/in{query}&from_start=true"
    assert (await editor_client.post(back, json={"expected": _rec(gone, planned_until=until)})).status_code == 409
    returned = await editor_client.post(back, json={"expected": _rec(gone, planned_until=later)})
    assert returned.status_code == 200, returned.text
    assert returned.json()["planned_until"] is None

    # The undo of the return puts the whole record back: the stints AND the plan it cleared.
    now = [*gone, {"checked_in_at": returned.json()["checked_in_at"], "checked_out_at": None}]
    undo = await editor_client.put(_url(attendance), json=_write(now, gone, planned_until=later))
    assert undo.status_code == 200, undo.text
    row = await _row(db_session, attendance)
    assert row is not None and not row.checked_in and len(row.stints()) == 2
    assert row.planned_until == datetime.fromisoformat(later)


@pytest.mark.asyncio
@pytest.mark.api
async def test_alle_auschecken_after_the_ereignisende_stores_the_end(
    editor_client: AsyncClient, db_session: AsyncSession, attendance: EventAttendance
):
    event = await db_session.get(Event, attendance.event_id)
    assert event is not None
    event.archived_at = _ago(1)
    await db_session.commit()

    swept = await editor_client.post(f"{BASE}/event/{attendance.event_id}/out-all")
    assert swept.status_code == 200, swept.text
    assert [datetime.fromisoformat(row["checked_out_at"]) for row in swept.json()] == [_ago(1)]


@pytest.mark.asyncio
@pytest.mark.api
async def test_a_guest_is_added_and_checked_in_in_one_step(
    editor_client: AsyncClient, db_session: AsyncSession, attendance: EventAttendance
):
    """The Appell's «Neue Person hinzufügen»: one request, at the clock, and the answer is the
    row. At an archived Ereignis nobody is created."""
    event_id = attendance.event_id
    guest = {"name": "Techniker Gemeinde", "status": "available", "guest_event_id": str(event_id)}
    response = await editor_client.post("/api/personnel/?check_in=true", json=guest)
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["checked_in"] is True and datetime.fromisoformat(body["checked_in_at"]) > _ago(0.1)

    event = await db_session.get(Event, event_id)
    assert event is not None
    event.archived_at = NOW
    await db_session.commit()
    refused = await editor_client.post("/api/personnel/?check_in=true", json={**guest, "name": "Zu spät"})
    assert refused.status_code == 409
    assert await db_session.scalar(select(Personnel).where(Personnel.name == "Zu spät")) is None
