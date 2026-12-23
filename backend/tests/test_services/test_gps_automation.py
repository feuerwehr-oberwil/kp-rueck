"""Tests for the GPS-driven status automation service (plan 10).

Covers the master/rule gating, the silent arrival auto-advance (Rule A) with its hard
anti-jitter safeguards (debounce count, freshness window, speed gate, one-shot,
gap-reset), and the confirm-release prompt (Rule B).
"""

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, patch

import pytest
import pytest_asyncio
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    AuditLog,
    Event,
    EventLead,
    Incident,
    IncidentAssignment,
    IncidentGroup,
    IncidentGroupAssignment,
    Notification,
    Setting,
    StatusTransition,
    User,
    Vehicle,
)
from app.schemas import NotificationSettings
from app.services import gps_automation
from app.services.notification_service import _check_geofence_alerts
from app.services.vehicle_facts import record_vehicle_fact


@dataclass
class FakePos:
    """Minimal stand-in for traccar.VehiclePosition."""

    device_name: str
    latitude: float
    longitude: float
    speed: float | None
    last_update: datetime


# Incident location used across tests (matches test fixtures' Basel coords).
INC_LAT = 47.5596
INC_LNG = 7.5886
STATION_LAT = 47.5000
STATION_LNG = 7.6000


@pytest_asyncio.fixture(autouse=True)
def _reset_state():
    """Each test starts with empty debounce stores."""
    gps_automation._state.arrival.clear()
    gps_automation._state.returns.clear()
    yield
    gps_automation._state.arrival.clear()
    gps_automation._state.returns.clear()


async def _set(db: AsyncSession, key: str, value: str) -> None:
    db.add(Setting(key=key, value=value))
    await db.commit()


async def _enable_arrival(db: AsyncSession, *, silent: bool = True) -> None:
    await _set(db, "gps.automation_enabled", "true")
    await _set(db, "gps.rule_arrival_enabled", "true")
    # Default behaviour is confirm-by-default; most existing tests assert the silent
    # auto-advance path, so they opt into it explicitly.
    await _set(db, "gps.rule_arrival_silent", "true" if silent else "false")
    await _set(db, "geofence_radius_meters", "200")
    await _set(db, "gps.debounce_count", "3")
    await _set(db, "gps.freshness_seconds", "60")
    await _set(db, "gps.min_dwell_seconds", "60")
    await _set(db, "gps.speed_gate_kmh", "5")


async def _enable_return(db: AsyncSession) -> None:
    await _set(db, "gps.automation_enabled", "true")
    await _set(db, "gps.rule_return_enabled", "true")
    await _set(db, "gps.station_lat", str(STATION_LAT))
    await _set(db, "gps.station_lng", str(STATION_LNG))
    await _set(db, "gps.station_radius_meters", "120")
    await _set(db, "gps.debounce_count", "3")
    await _set(db, "gps.freshness_seconds", "60")
    await _set(db, "gps.min_dwell_seconds", "60")
    await _set(db, "gps.speed_gate_kmh", "5")


@pytest_asyncio.fixture
async def enroute_incident(db_session: AsyncSession, test_user: User, test_event: Event) -> Incident:
    incident = Incident(
        id=uuid.uuid4(),
        title="Test Brand",
        type="brandbekaempfung",
        priority="high",
        location_address="Hauptstrasse 1",
        location_lat=INC_LAT,
        location_lng=INC_LNG,
        status="enroute",
        event_id=test_event.id,
        created_by=test_user.id,
    )
    db_session.add(incident)
    await db_session.commit()
    await db_session.refresh(incident)
    return incident


@pytest_asyncio.fixture
async def assigned_vehicle(db_session: AsyncSession, enroute_incident: Incident, test_user: User):
    vehicle = Vehicle(id=uuid.uuid4(), name="TLF-1", type="TLF", status="available")
    db_session.add(vehicle)
    await db_session.flush()
    assignment = IncidentAssignment(
        id=uuid.uuid4(),
        incident_id=enroute_incident.id,
        resource_type="vehicle",
        resource_id=vehicle.id,
        assigned_by=test_user.id,
    )
    db_session.add(assignment)
    await db_session.commit()
    await db_session.refresh(vehicle)
    await db_session.refresh(assignment)
    return vehicle, assignment


def _fresh_at_incident(now: datetime, speed: float = 0.0) -> list[FakePos]:
    return [FakePos("TLF-1", INC_LAT, INC_LNG, speed, now)]


def _fresh_at_station(now: datetime, speed: float = 0.0) -> list[FakePos]:
    return [FakePos("TLF-1", STATION_LAT, STATION_LNG, speed, now)]


async def _status(db: AsyncSession, incident_id) -> str:
    result = await db.execute(select(Incident.status).where(Incident.id == incident_id))
    return result.scalar_one()


class _Clock:
    """Controllable wall-clock for the automation, so we can simulate dwell time.

    Each tick, the GPS fix is timestamped at the clock's current value (a realistic
    fresh fix), and the clock advances between ticks to simulate seconds passing.
    """

    def __init__(self, start: datetime):
        self.t = start

    def now(self) -> datetime:
        return self.t

    def advance(self, seconds: float) -> None:
        self.t += timedelta(seconds=seconds)


# ---------------------------------------------------------------------------
# Rule A — arrival auto-advance
# ---------------------------------------------------------------------------


async def _tick(db, clock: _Clock, positions, advance: float = 30.0):
    """Run one automation tick at the clock's current time, then advance the clock."""
    with patch("app.services.gps_automation._now", clock.now):
        await gps_automation.run_automation_tick(db, positions)
    clock.advance(advance)


@pytest.mark.asyncio
@patch("app.services.gps_automation.broadcast_incident_update", new_callable=AsyncMock)
async def test_arrival_advances_after_n_fixes(
    _bc, db_session: AsyncSession, enroute_incident: Incident, assigned_vehicle
):
    await _enable_arrival(db_session)
    clock = _Clock(datetime.now(UTC))

    # Two confirming fixes within 30s: not yet enough (need N=3 spanning >=60s).
    await _tick(db_session, clock, _fresh_at_incident(clock.now()), advance=30)
    await _tick(db_session, clock, _fresh_at_incident(clock.now()), advance=35)
    assert await _status(db_session, enroute_incident.id) == "enroute"

    # Third fix past the 60s span -> fires.
    await _tick(db_session, clock, _fresh_at_incident(clock.now()))
    assert await _status(db_session, enroute_incident.id) == "active"

    # A status transition attributed to the system actor exists.
    tx = await db_session.execute(select(StatusTransition).where(StatusTransition.incident_id == enroute_incident.id))
    transitions = list(tx.scalars().all())
    assert any(t.to_status == "active" and t.notes == gps_automation.ARRIVAL_NOTE for t in transitions)
    actor = await db_session.execute(select(User).where(User.id == gps_automation.GPS_SYSTEM_USER_ID))
    assert actor.scalar_one().username == gps_automation.GPS_SYSTEM_USERNAME


@pytest.mark.asyncio
@patch("app.services.gps_automation.broadcast_incident_update", new_callable=AsyncMock)
async def test_arrival_confirm_default_prompts_without_advancing(
    _bc, db_session: AsyncSession, enroute_incident: Incident, assigned_vehicle
):
    """Default (silent=false): arrival asks and does NOT change status."""
    _vehicle, _assignment = assigned_vehicle
    await _enable_arrival(db_session, silent=False)
    clock = _Clock(datetime.now(UTC))

    await _tick(db_session, clock, _fresh_at_incident(clock.now()), advance=30)
    await _tick(db_session, clock, _fresh_at_incident(clock.now()), advance=35)
    assert await _arrival_todos(db_session) == 0
    await _tick(db_session, clock, _fresh_at_incident(clock.now()))

    # Asked once; status untouched (operator must confirm).
    assert await _arrival_todo_incidents(db_session) == [enroute_incident.id]
    assert await _status(db_session, enroute_incident.id) == "enroute"
    # Owner rule 24.11.2026: the question is ONE «Zu erledigen» row in the bell, not a popup;
    # a later tick does not stack a copy while it is open.
    await _tick(db_session, clock, _fresh_at_incident(clock.now()), advance=35)
    todos = (await db_session.scalars(select(Notification).where(Notification.type == "gps_arrival"))).all()
    assert [(t.incident_id, t.params["vehicle_id"]) for t in todos] == [(enroute_incident.id, str(_vehicle.id))]


@pytest.mark.asyncio
@pytest.mark.parametrize("broken_down", [False, True])
async def test_a_vehicle_that_broke_down_near_the_address_has_not_arrived(
    db_session: AsyncSession, enroute_incident: Incident, assigned_vehicle, test_event: Event, broken_down: bool
):
    """In the Übung it stays parked where it broke down, here within the radius: no arrival
    question, no «vor Ort» in the bell, no fact (owner sign-off 22.12.2026, question 4)."""
    vehicle, assignment = assigned_vehicle
    incident_id, event_id = enroute_incident.id, test_event.id
    test_event.training_flag = True
    if broken_down:
        await record_vehicle_fact(
            db_session,
            incident_id=incident_id,
            fact="vehicle_down",
            vehicle_name=vehicle.name,
            source="training",
            assignment_id=assignment.id,
        )
    await _enable_arrival(db_session, silent=False)
    clock = _Clock(datetime.now(UTC))
    for _ in range(3):
        await _tick(db_session, clock, _fresh_at_incident(clock.now()), advance=35)
    fixes = _fresh_at_incident(clock.now())
    with patch("app.services.traccar_poller.traccar_poller.cached_positions", return_value=fixes):
        bells = await _check_geofence_alerts(db_session, event_id, NotificationSettings())

    arrived = [] if broken_down else [incident_id]
    assert await _arrival_todo_incidents(db_session) == arrived
    assert [bell.incident_id for bell in bells] == arrived
    facts = await db_session.scalars(select(AuditLog.resource_id).where(AuditLog.action_type == "vehicle_on_site"))
    assert list(facts) == arrived


@pytest.mark.asyncio
@patch("app.services.gps_automation.broadcast_incident_update", new_callable=AsyncMock)
async def test_arrival_silent_opt_in_advances(
    _bc, db_session: AsyncSession, enroute_incident: Incident, assigned_vehicle
):
    """Opt-in (silent=true): arrival advances enroute -> active with no prompt."""
    await _enable_arrival(db_session, silent=True)
    clock = _Clock(datetime.now(UTC))
    for _ in range(3):
        await _tick(db_session, clock, _fresh_at_incident(clock.now()), advance=35)
    assert await _status(db_session, enroute_incident.id) == "active"
    assert await _arrival_todos(db_session) == 0


@pytest.mark.asyncio
@patch("app.services.gps_automation.broadcast_message", new_callable=AsyncMock)
@patch("app.services.gps_automation.broadcast_incident_update", new_callable=AsyncMock)
async def test_silent_arrival_marks_the_crew_arrived(
    _bc, _bc_msg, db_session: AsyncSession, enroute_incident: Incident, assigned_vehicle
):
    """§18.24: the board just concluded the crew is there — `/feld` must not ask.

    Stamped as the automation, never as a person: `arrived_by_personnel_id`
    stays NULL and `arrived_by_user_id` is the `gps-automation` system user,
    which is what `crud.feld.is_automation_user` reads back as the third
    provenance.
    """
    from app.crud import feld as feld_crud
    from app.models import SchadenplatzReport

    incident_id = enroute_incident.id
    await _enable_arrival(db_session, silent=True)
    clock = _Clock(datetime.now(UTC))
    for _ in range(3):
        await _tick(db_session, clock, _fresh_at_incident(clock.now()), advance=35)
    assert await _status(db_session, incident_id) == "active"

    db_session.expire_all()
    report = (
        await db_session.execute(select(SchadenplatzReport).where(SchadenplatzReport.incident_id == incident_id))
    ).scalar_one()
    assert report.arrived_at is not None
    assert report.arrived_by_personnel_id is None
    assert report.arrived_by_user_id == gps_automation.GPS_SYSTEM_USER_ID
    assert feld_crud.is_automation_user(report.arrived_by_user_id) is True

    incident = (await db_session.execute(select(Incident).where(Incident.id == incident_id))).scalar_one()
    state = await feld_crud.field_report_state(db_session, incident)
    assert state["arrived_by_automation"] is True
    # …and NOT "im KP erfasst": no operator did anything.
    assert state["arrived_in_kp"] is False


@pytest.mark.asyncio
@patch("app.services.gps_automation.broadcast_message", new_callable=AsyncMock)
@patch("app.services.gps_automation.broadcast_incident_update", new_callable=AsyncMock)
async def test_the_prompt_path_stamps_nothing(
    _bc, _bc_msg, db_session: AsyncSession, enroute_incident: Incident, assigned_vehicle
):
    """The GPS rules ask rather than act by design, and asking is not arriving.

    Rule A prompts by default; an operator confirming a prompt is a status
    decision, not an arrival report. Nothing may be written on this path.
    """
    from app.models import SchadenplatzReport

    incident_id = enroute_incident.id
    await _enable_arrival(db_session, silent=False)
    clock = _Clock(datetime.now(UTC))
    for _ in range(3):
        await _tick(db_session, clock, _fresh_at_incident(clock.now()), advance=35)

    db_session.expire_all()
    report = (
        await db_session.execute(select(SchadenplatzReport).where(SchadenplatzReport.incident_id == incident_id))
    ).scalar_one_or_none()
    assert report is None


@pytest.mark.asyncio
@patch("app.services.gps_automation.broadcast_message", new_callable=AsyncMock)
@patch("app.services.gps_automation.broadcast_incident_update", new_callable=AsyncMock)
async def test_the_automation_never_overwrites_a_crews_own_arrival(
    _bc, _bc_msg, db_session: AsyncSession, enroute_incident: Incident, assigned_vehicle
):
    """A crew that already tapped keeps its own name on the arrival."""
    from app.crud import feld as feld_crud
    from app.models import Personnel, SchadenplatzReport

    incident_id = enroute_incident.id
    person_id = uuid.uuid4()
    person = Personnel(id=person_id, name="Muster Hans", role="Feuerwehrmann", status="available")
    db_session.add(person)
    await db_session.commit()

    incident = (await db_session.execute(select(Incident).where(Incident.id == incident_id))).scalar_one()
    tapped_at = datetime.now(UTC) - timedelta(minutes=5)
    await feld_crud.record_arrival(
        db_session,
        incident,
        actor=feld_crud.FieldActor(personnel_id=person_id, personnel_name="Muster Hans"),
        at=tapped_at,
        only_if_unset=True,
    )

    await _enable_arrival(db_session, silent=True)
    clock = _Clock(datetime.now(UTC))
    for _ in range(3):
        await _tick(db_session, clock, _fresh_at_incident(clock.now()), advance=35)

    db_session.expire_all()
    report = (
        await db_session.execute(select(SchadenplatzReport).where(SchadenplatzReport.incident_id == incident_id))
    ).scalar_one()
    assert report.arrived_by_personnel_id == person_id
    assert report.arrived_by_user_id is None
    assert report.arrived_at == tapped_at


@pytest.mark.asyncio
@patch("app.services.gps_automation.broadcast_incident_update", new_callable=AsyncMock)
async def test_route_level_vehicle_advances_stop_on_arrival(
    _bc, db_session: AsyncSession, enroute_incident: Incident, test_user: User, test_event: Event
):
    """A vehicle assigned to the AUFTRAG (not the stop) still advances each stop it reaches.

    No per-incident IncidentAssignment exists here — only a route-level
    IncidentGroupAssignment — so this proves the group expansion feeds Rule A.
    """
    await _enable_arrival(db_session, silent=True)

    # Auftrag containing the enroute stop, carrying a route-level vehicle.
    group = IncidentGroup(id=uuid.uuid4(), event_id=test_event.id, name="Route", created_by=test_user.id)
    db_session.add(group)
    await db_session.flush()
    enroute_incident.group_id = group.id

    vehicle = Vehicle(id=uuid.uuid4(), name="TLF-1", type="TLF", status="available")
    db_session.add(vehicle)
    await db_session.flush()
    db_session.add(
        IncidentGroupAssignment(
            id=uuid.uuid4(),
            incident_group_id=group.id,
            resource_type="vehicle",
            resource_id=vehicle.id,
            assigned_by=test_user.id,
        )
    )
    await db_session.commit()

    clock = _Clock(datetime.now(UTC))
    for _ in range(3):
        await _tick(db_session, clock, _fresh_at_incident(clock.now()), advance=35)
    assert await _status(db_session, enroute_incident.id) == "active"


@pytest.mark.asyncio
@patch("app.services.gps_automation.broadcast_incident_update", new_callable=AsyncMock)
async def test_one_shot_does_not_refire(
    _bc, db_session: AsyncSession, enroute_incident: Incident, assigned_vehicle, test_user: User
):
    """After auto-advancing once, the incident must not be re-acted on."""
    await _enable_arrival(db_session)
    clock = _Clock(datetime.now(UTC))
    for _ in range(3):
        await _tick(db_session, clock, _fresh_at_incident(clock.now()), advance=35)
    assert await _status(db_session, enroute_incident.id) == "active"

    # Operator drags it back to enroute (reversibility). The latch is still set, so
    # automation must NOT re-advance even though the vehicle is still on site.
    enroute_incident.status = "enroute"
    await db_session.commit()
    for _ in range(4):
        await _tick(db_session, clock, _fresh_at_incident(clock.now()), advance=35)
    assert await _status(db_session, enroute_incident.id) == "enroute"


@pytest.mark.asyncio
@patch("app.services.gps_automation.broadcast_incident_update", new_callable=AsyncMock)
async def test_stale_fix_resets_debounce(_bc, db_session: AsyncSession, enroute_incident: Incident, assigned_vehicle):
    await _enable_arrival(db_session)
    clock = _Clock(datetime.now(UTC))

    await _tick(db_session, clock, _fresh_at_incident(clock.now()), advance=30)
    await _tick(db_session, clock, _fresh_at_incident(clock.now()), advance=30)
    # A stale fix (last_update 5 min old) must NOT count and must reset the counter.
    stale = [FakePos("TLF-1", INC_LAT, INC_LNG, 0.0, clock.now() - timedelta(minutes=5))]
    await _tick(db_session, clock, stale, advance=30)
    assert await _status(db_session, enroute_incident.id) == "enroute"

    # Missing position (empty list) also resets.
    await _tick(db_session, clock, [], advance=30)
    assert await _status(db_session, enroute_incident.id) == "enroute"

    # After the reset it takes a full fresh streak again.
    await _tick(db_session, clock, _fresh_at_incident(clock.now()), advance=30)
    await _tick(db_session, clock, _fresh_at_incident(clock.now()), advance=35)
    assert await _status(db_session, enroute_incident.id) == "enroute"
    await _tick(db_session, clock, _fresh_at_incident(clock.now()))
    assert await _status(db_session, enroute_incident.id) == "active"


@pytest.mark.asyncio
@patch("app.services.gps_automation.broadcast_incident_update", new_callable=AsyncMock)
async def test_moving_vehicle_does_not_advance(
    _bc, db_session: AsyncSession, enroute_incident: Incident, assigned_vehicle
):
    await _enable_arrival(db_session)
    clock = _Clock(datetime.now(UTC))
    # In radius but driving (speed > gate) -> never confirms.
    for _ in range(4):
        await _tick(db_session, clock, _fresh_at_incident(clock.now(), speed=30.0), advance=40)
    assert await _status(db_session, enroute_incident.id) == "enroute"


@pytest.mark.asyncio
@patch("app.services.gps_automation.broadcast_incident_update", new_callable=AsyncMock)
async def test_disabled_master_switch_noop(_bc, db_session: AsyncSession, enroute_incident: Incident, assigned_vehicle):
    # Rule enabled but master off -> nothing happens.
    await _set(db_session, "gps.automation_enabled", "false")
    await _set(db_session, "gps.rule_arrival_enabled", "true")
    clock = _Clock(datetime.now(UTC))
    for _ in range(4):
        await _tick(db_session, clock, _fresh_at_incident(clock.now()), advance=40)
    assert await _status(db_session, enroute_incident.id) == "enroute"


@pytest.mark.asyncio
@patch("app.services.gps_automation.broadcast_incident_update", new_callable=AsyncMock)
async def test_training_event_included(
    _bc, db_session: AsyncSession, enroute_incident: Incident, assigned_vehicle, test_event: Event
):
    # Training events are deliberately NOT excluded — they're the natural place
    # to exercise the GPS rules (Übungen with real vehicles in the field).
    await _enable_arrival(db_session)
    test_event.training_flag = True
    await db_session.commit()
    clock = _Clock(datetime.now(UTC))
    for _ in range(4):
        await _tick(db_session, clock, _fresh_at_incident(clock.now()), advance=40)
    assert await _status(db_session, enroute_incident.id) == "active"


@pytest.mark.asyncio
@patch("app.services.gps_automation.broadcast_message", new_callable=AsyncMock)
async def test_sparse_parked_fixes_still_fire(
    bc_msg, db_session: AsyncSession, enroute_incident: Incident, assigned_vehicle
):
    """Regression (2026-07-06 field test): a parked Traccar client throttles to one fix
    every ~30-100s. With freshness decoupled from dwell, ticks that re-see the SAME
    still-fresh fix must neither reset the counter nor double-count, and two fixes 90s
    apart must satisfy count=2/dwell=40."""
    _vehicle, _assignment = assigned_vehicle
    await _set(db_session, "gps.automation_enabled", "true")
    await _set(db_session, "gps.rule_return_enabled", "true")
    await _set(db_session, "gps.station_lat", str(STATION_LAT))
    await _set(db_session, "gps.station_lng", str(STATION_LNG))
    await _set(db_session, "gps.station_radius_meters", "120")
    await _set(db_session, "gps.debounce_count", "2")
    await _set(db_session, "gps.freshness_seconds", "180")
    await _set(db_session, "gps.min_dwell_seconds", "40")
    await _set(db_session, "gps.speed_gate_kmh", "10")

    clock = _Clock(datetime.now(UTC))
    first_fix = _fresh_at_station(clock.now())

    # Fix 1 at t0; the tracker then goes quiet. The tick at t0+45 re-sees the SAME fix
    # (still fresh under 180s) — count must stay at 1, no reset, no double-count.
    await _tick(db_session, clock, first_fix, advance=45)
    await _tick(db_session, clock, first_fix, advance=35)
    bc_msg.assert_not_called()

    # Fix 2 arrives at t0+80 (past dwell=40) and the next tick sees it -> fires.
    await _tick(db_session, clock, _fresh_at_station(clock.now()))
    bc_msg.assert_awaited_once()
    assert bc_msg.await_args.args[0] == "gps_release_prompt"


@pytest.mark.asyncio
@patch("app.services.gps_automation.broadcast_message", new_callable=AsyncMock)
async def test_return_skips_completed_incident(
    bc_msg, db_session: AsyncSession, enroute_incident: Incident, assigned_vehicle
):
    # Operator already closed the incident out -> no release modal, only the
    # regular bell notification path.
    await _enable_return(db_session)
    enroute_incident.status = "complete"
    await db_session.commit()
    clock = _Clock(datetime.now(UTC))
    for _ in range(4):
        await _tick(db_session, clock, _fresh_at_station(clock.now()), advance=40)
    bc_msg.assert_not_called()


# ---------------------------------------------------------------------------
# Rule B — return-to-station prompt
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
@patch("app.services.gps_automation.broadcast_message", new_callable=AsyncMock)
async def test_return_emits_prompt_not_release(
    bc_msg, db_session: AsyncSession, enroute_incident: Incident, assigned_vehicle
):
    _vehicle, assignment = assigned_vehicle
    await _enable_return(db_session)
    clock = _Clock(datetime.now(UTC))

    await _tick(db_session, clock, _fresh_at_station(clock.now()), advance=30)
    await _tick(db_session, clock, _fresh_at_station(clock.now()), advance=35)
    bc_msg.assert_not_called()
    await _tick(db_session, clock, _fresh_at_station(clock.now()))

    # Prompt broadcast once, with the assignment to release; assignment still ACTIVE.
    bc_msg.assert_awaited_once()
    event, payload = bc_msg.await_args.args
    assert event == "gps_release_prompt"
    assert payload["assignment_id"] == str(assignment.id)
    assert payload["vehicle_name"] == "TLF-1"

    fresh = await db_session.execute(select(IncidentAssignment).where(IncidentAssignment.id == assignment.id))
    assert fresh.scalar_one().unassigned_at is None  # never silent-released


@pytest.mark.asyncio
@patch("app.services.gps_automation.broadcast_message", new_callable=AsyncMock)
async def test_simulated_drive_prompts_without_station_opt_in(
    bc_msg, db_session: AsyncSession, enroute_incident: Incident, assigned_vehicle
):
    """A vehicle on a simulated Übungs drive gets the release prompt even when the
    station never opted into GPS automation (gps.automation_enabled=false) — the
    fix for «Rückfahrt Magazin does nothing» (testing sweep 2026-08-19 P1.7)."""
    from app.services.gps_simulation import SimulatedDrive, gps_simulation

    vehicle, assignment = assigned_vehicle
    # Only the geofence itself is configured; every automation opt-in stays OFF.
    await _set(db_session, "gps.station_lat", str(STATION_LAT))
    await _set(db_session, "gps.station_lng", str(STATION_LNG))
    await _set(db_session, "gps.station_radius_meters", "120")
    await _set(db_session, "gps.debounce_count", "3")
    await _set(db_session, "gps.freshness_seconds", "60")
    await _set(db_session, "gps.min_dwell_seconds", "60")
    await _set(db_session, "gps.speed_gate_kmh", "5")

    gps_simulation._drives["tlf-1"] = SimulatedDrive(
        vehicle_id=vehicle.id,
        vehicle_name="TLF-1",
        start_lat=INC_LAT,
        start_lng=INC_LNG,
        target_lat=STATION_LAT,
        target_lng=STATION_LNG,
        target_label="Magazin",
        kind="magazin",
        cruise_kmh=40.0,
        started_at=datetime.now(UTC),
    )
    try:
        clock = _Clock(datetime.now(UTC))
        for advance in (30, 35, 40):
            await _tick(db_session, clock, _fresh_at_station(clock.now()), advance=advance)
    finally:
        gps_simulation._drives.clear()

    prompts = [call.args[1] for call in bc_msg.await_args_list if call.args[0] == "gps_release_prompt"]
    assert len(prompts) == 1
    assert prompts[0]["assignment_id"] == str(assignment.id)

    fresh = await db_session.execute(select(IncidentAssignment).where(IncidentAssignment.id == assignment.id))
    assert fresh.scalar_one().unassigned_at is None  # prompt only, never silent-released


@pytest.mark.asyncio
async def test_route_vehicle_return_asks_to_release_from_the_auftrag(
    db_session: AsyncSession, enroute_incident: Incident, test_user: User, test_event: Event
):
    await _enable_return(db_session)
    group = IncidentGroup(id=uuid.uuid4(), event_id=test_event.id, name="Route", created_by=test_user.id)
    db_session.add(group)
    await db_session.flush()
    enroute_incident.group_id = group.id
    vehicle = Vehicle(id=uuid.uuid4(), name="TLF-1", type="TLF", status="available")
    db_session.add(vehicle)
    await db_session.flush()
    assignment = IncidentGroupAssignment(
        incident_group_id=group.id,
        resource_type="vehicle",
        resource_id=vehicle.id,
        assigned_by=test_user.id,
    )
    db_session.add(assignment)
    await db_session.commit()

    clock = _Clock(datetime.now(UTC))
    for _ in range(3):
        await _tick(db_session, clock, _fresh_at_station(clock.now()), advance=35)

    assert assignment.unassigned_at is None
    # The question is a «Zu erledigen» row whose button uses the Auftrag's unassign endpoint.
    todo = await db_session.scalar(
        select(Notification).where(Notification.event_id == test_event.id, Notification.type == "gps_release")
    )
    assert todo is not None
    assert todo.params["group_id"] == str(group.id)
    assert todo.params["assignment_id"] == str(assignment.id)
    # This row also comes for a vehicle that never left: no Chronik fact.
    assert await db_session.scalar(select(AuditLog.id).where(AuditLog.action_type == "vehicle_returned")) is None


@pytest.mark.asyncio
async def test_an_unassigned_return_bell_leaves_one_chronik_fact(
    db_session: AsyncSession, enroute_incident: Incident, assigned_vehicle
):
    """Rule C's bell «zurück im Magazin» writes its fact on the released incident, once per stint."""
    _vehicle, assignment = assigned_vehicle
    assignment.unassigned_at = datetime.now(UTC)
    await db_session.commit()
    await _enable_return(db_session)
    gps_automation._state.unassigned_returns.clear()
    gps_automation._state.unassigned_away.clear()
    clock = _Clock(datetime.now(UTC))
    try:
        for _ in range(2):  # away, home – twice
            await _tick(db_session, clock, _fresh_at_incident(clock.now()), advance=35)
            for _ in range(3):
                await _tick(db_session, clock, _fresh_at_station(clock.now()), advance=35)
    finally:
        gps_automation._state.unassigned_returns.clear()
        gps_automation._state.unassigned_away.clear()

    assert await db_session.scalar(select(Notification.id).where(Notification.type == "vehicle_arrived")) is not None
    facts = (
        await db_session.scalars(
            select(AuditLog).where(
                AuditLog.resource_id == enroute_incident.id, AuditLog.action_type == "vehicle_returned"
            )
        )
    ).all()
    assert [f.changes_json["assignment_id"] for f in facts] == [str(assignment.id)]


# ---------------------------------------------------------------------------
# Rule A — clustered-stop nearest-single-match guard (plan 12, Aufträge)
# ---------------------------------------------------------------------------

# A second route stop ~111 m north of the first (delta-lat 0.0010 * 111_320 m).
# Both sit inside the 200 m arrival radius from a position on the first stop.
INC2_LAT = INC_LAT + 0.0010
INC2_LNG = INC_LNG


async def _add_second_stop(
    db: AsyncSession, event: Event, user: User, vehicle: Vehicle, *, lat: float = INC2_LAT, lng: float = INC2_LNG
) -> Incident:
    """Create a second enroute stop and assign the SAME vehicle to it.

    Models one squad ("Auftrag") assigned across multiple route stops.
    """
    incident = Incident(
        id=uuid.uuid4(),
        title="Test Brand 2",
        type="brandbekaempfung",
        priority="high",
        location_address="Hauptstrasse 3",
        location_lat=lat,
        location_lng=lng,
        status="enroute",
        event_id=event.id,
        created_by=user.id,
    )
    db.add(incident)
    await db.flush()
    db.add(
        IncidentAssignment(
            id=uuid.uuid4(),
            incident_id=incident.id,
            resource_type="vehicle",
            resource_id=vehicle.id,
            assigned_by=user.id,
        )
    )
    await db.commit()
    await db.refresh(incident)
    return incident


def _fresh_at_second(now: datetime, speed: float = 0.0) -> list[FakePos]:
    return [FakePos("TLF-1", INC2_LAT, INC2_LNG, speed, now)]


@pytest.mark.asyncio
@patch("app.services.gps_automation.broadcast_incident_update", new_callable=AsyncMock)
async def test_clustered_stops_only_nearest_advances_silent(
    _bc, db_session: AsyncSession, enroute_incident: Incident, assigned_vehicle, test_event: Event, test_user: User
):
    """Silent mode: two in-radius stops of one vehicle -> only the NEARER advances."""
    vehicle, _assignment = assigned_vehicle
    second = await _add_second_stop(db_session, test_event, test_user, vehicle)
    await _enable_arrival(db_session, silent=True)
    clock = _Clock(datetime.now(UTC))

    # Position sits exactly on the first stop -> it is the nearest of the two.
    for _ in range(3):
        await _tick(db_session, clock, _fresh_at_incident(clock.now()), advance=35)

    assert await _status(db_session, enroute_incident.id) == "active"
    assert await _status(db_session, second.id) == "enroute"

    # The farther stop's debounce never latched: once the vehicle sits on IT (now
    # the only in-radius enroute stop), it advances normally on a later tick.
    for _ in range(3):
        await _tick(db_session, clock, _fresh_at_second(clock.now()), advance=35)
    assert await _status(db_session, second.id) == "active"


@pytest.mark.asyncio
@patch("app.services.gps_automation.broadcast_incident_update", new_callable=AsyncMock)
async def test_clustered_stops_only_nearest_prompts_default(
    _bc,
    db_session: AsyncSession,
    enroute_incident: Incident,
    assigned_vehicle,
    test_event: Event,
    test_user: User,
):
    """Default mode: two in-radius stops -> exactly ONE arrival prompt (the nearer)."""
    vehicle, _assignment = assigned_vehicle
    second = await _add_second_stop(db_session, test_event, test_user, vehicle)
    await _enable_arrival(db_session, silent=False)
    clock = _Clock(datetime.now(UTC))

    for _ in range(3):
        await _tick(db_session, clock, _fresh_at_incident(clock.now()), advance=35)

    # Exactly one prompt, for the nearer stop; neither status changed.
    assert await _arrival_todo_incidents(db_session) == [enroute_incident.id]
    assert await _status(db_session, enroute_incident.id) == "enroute"
    assert await _status(db_session, second.id) == "enroute"

    # The farther stop did not latch: it prompts later when the vehicle sits on it.
    for _ in range(3):
        await _tick(db_session, clock, _fresh_at_second(clock.now()), advance=35)
    assert sorted(await _arrival_todo_incidents(db_session)) == sorted([enroute_incident.id, second.id])


@pytest.mark.asyncio
async def test_the_own_einsatz_comes_before_a_nearer_stop_of_the_auftrag(
    db_session: AsyncSession, enroute_incident: Incident, assigned_vehicle, test_event: Event, test_user: User
):
    """A /feld takeover leaves the vehicle on its Einsatz and puts it on the Auftrag too. The
    question names the same Einsatz as the «vor Ort» bell, not a stop next door."""
    vehicle, _assignment = assigned_vehicle
    route = IncidentGroup(id=uuid.uuid4(), event_id=test_event.id, name="Route", created_by=test_user.id)
    db_session.add(route)
    await db_session.flush()
    next_door = Incident(
        id=uuid.uuid4(),
        title="Nachbar",
        type="elementarereignis",
        priority="medium",
        location_lat=INC_LAT,
        location_lng=INC_LNG,
        status="enroute",
        event_id=test_event.id,
        group_id=route.id,
        group_position=1,
        created_by=test_user.id,
    )
    enroute_incident.group_id = route.id
    enroute_incident.location_lat = INC_LAT + 0.0005  # about 55 m further
    db_session.add_all(
        [
            next_door,
            IncidentGroupAssignment(incident_group_id=route.id, resource_type="vehicle", resource_id=vehicle.id),
        ]
    )
    await _enable_arrival(db_session, silent=False)
    own = enroute_incident.id
    clock = _Clock(datetime.now(UTC))
    for _ in range(3):
        await _tick(db_session, clock, _fresh_at_incident(clock.now()), advance=35)
    assert await _arrival_todo_incidents(db_session) == [own]


@pytest.mark.asyncio
@patch("app.services.gps_automation.broadcast_incident_update", new_callable=AsyncMock)
async def test_clustered_guard_noop_for_single_in_radius(
    _bc, db_session: AsyncSession, enroute_incident: Incident, assigned_vehicle, test_event: Event, test_user: User
):
    """Guard is a no-op when only one of the vehicle's stops is in radius.

    A vehicle with two assigned stops, but the second is far outside the arrival
    radius -> the single in-radius case behaves exactly as before (nearer fires).
    """
    vehicle, _assignment = assigned_vehicle
    # ~2.2 km north -> well outside the 200 m radius.
    far = await _add_second_stop(db_session, test_event, test_user, vehicle, lat=INC_LAT + 0.02, lng=INC_LNG)
    await _enable_arrival(db_session, silent=True)
    clock = _Clock(datetime.now(UTC))

    for _ in range(3):
        await _tick(db_session, clock, _fresh_at_incident(clock.now()), advance=35)

    assert await _status(db_session, enroute_incident.id) == "active"
    assert await _status(db_session, far.id) == "enroute"


@pytest.mark.asyncio
async def test_a_failing_tick_is_logged_once_with_its_traceback_until_it_recovers(caplog):
    """Production logs at INFO: a tick that fails every 10 s must say so – once, not 360 times an hour."""
    fail = AsyncMock(side_effect=RuntimeError("schema mismatch"))
    with caplog.at_level("INFO", logger="app.services.gps_automation"):
        with patch.object(gps_automation, "_run_tick", fail):
            await gps_automation.run_automation_tick(AsyncMock(), [])
            await gps_automation.run_automation_tick(AsyncMock(), [])
        with patch.object(gps_automation, "_run_tick", AsyncMock()):
            await gps_automation.run_automation_tick(AsyncMock(), [])

    records = [(r.levelname, r.getMessage(), r.exc_info is not None) for r in caplog.records]
    assert records == [
        ("ERROR", "GPS automation tick failed (logged once until it recovers)", True),
        ("INFO", "GPS automation tick recovered", False),
    ]


async def _arrival_todo_incidents(db: AsyncSession) -> list[uuid.UUID | None]:
    """The incidents the arrival rule asked about: its «Zu erledigen» rows."""
    return [n.incident_id for n in await db.scalars(select(Notification).where(Notification.type == "gps_arrival"))]


async def _arrival_todos(db: AsyncSession) -> int:
    return len(await _arrival_todo_incidents(db))


async def _three_fixes_at_the_incident(db: AsyncSession, clock: _Clock) -> None:
    for _ in range(3):
        await _tick(db, clock, _fresh_at_incident(clock.now()), advance=35)


@pytest.mark.asyncio
@patch("app.services.gps_automation.broadcast_message", new_callable=AsyncMock)
@patch("app.services.gps_automation.broadcast_incident_update", new_callable=AsyncMock)
async def test_a_standby_box_acts_only_where_it_leads_and_only_asks(
    _bc, _msg, monkeypatch, db_session: AsyncSession, enroute_incident: Incident, assigned_vehicle
):
    """Mirrored Ereignisse belong to the hosted board. In one the box took over it asks, even
    with silent advance on: the silent path needs the ``gps-automation`` user, which only the
    hosted board may create (the same id arriving by replication would stop the mirror)."""
    monkeypatch.setenv("DEPLOYMENT_ROLE", "standby")
    # Only the table the automation reads – app/standby.py's install_guards also moves sequences.
    await db_session.execute(text("CREATE SCHEMA IF NOT EXISTS standby"))
    await db_session.execute(text("CREATE TABLE IF NOT EXISTS standby.detached_events (event_id uuid PRIMARY KEY)"))
    await _enable_arrival(db_session, silent=True)
    clock = _Clock(datetime.now(UTC))
    event_id = enroute_incident.event_id

    async def after_three_fixes() -> tuple[str, int]:
        await _three_fixes_at_the_incident(db_session, clock)
        return await _status(db_session, enroute_incident.id), await _arrival_todos(db_session)

    # The lead row arrived by replication, but the box has not taken the Ereignis out of the stream.
    lead = EventLead(event_id=event_id, holder="standby", since=datetime.now(UTC))
    db_session.add(lead)
    await db_session.flush()
    assert await after_three_fixes() == ("enroute", 0)

    # Taken out of the stream, but the hosted board took it back («Hier übernehmen»).
    await db_session.execute(text("INSERT INTO standby.detached_events (event_id) VALUES (:id)"), {"id": event_id})
    lead.holder = "hosted"
    await db_session.flush()
    assert await after_three_fixes() == ("enroute", 0)

    lead.holder = "standby"
    await db_session.flush()
    assert await after_three_fixes() == ("enroute", 1)


@pytest.mark.asyncio
@patch("app.services.gps_automation.broadcast_message", new_callable=AsyncMock)
@patch("app.services.gps_automation.broadcast_incident_update", new_callable=AsyncMock)
async def test_the_hosted_board_leaves_an_ereignis_a_standby_box_leads_alone(
    _bc, _msg, db_session: AsyncSession, enroute_incident: Incident, assigned_vehicle
):
    """Both systems sync that Ereignis; only the leading one may raise the prompt."""
    db_session.add(EventLead(event_id=enroute_incident.event_id, holder="standby", since=datetime.now(UTC)))
    await db_session.flush()
    await _enable_arrival(db_session, silent=False)

    await _three_fixes_at_the_incident(db_session, _Clock(datetime.now(UTC)))

    assert await _arrival_todos(db_session) == 0
