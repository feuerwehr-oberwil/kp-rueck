"""When an Übung's simulation ends – and when reality preempts it.

The Übung's simulation lives outside its rows: drives in memory (`services/gps_simulation.py`)
that mask the real tracker of their vehicle for every consumer, the Regie's pause clock and
Autopilot, the Automatik switch and the check-in trickle. None of it stops by itself when the
Übung does.

- `end_uebung`: «Übung beendet». `crud.events.archive_event` calls it for an archived Übung,
  and the Regie's `_save` when it moves to another Übung.
- `stop_all_drives_after_commit`: a real alarm on the board (`services/alarm_attach.py`), or a
  regular card sent «Unterwegs» with a simulated vehicle (`stop_drives_on_real_dispatch`).
  Reality wins: every drive stops, so the map shows where the vehicles really are.
"""

import logging
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import after_commit, after_rollback
from app.models import Event, Incident, IncidentAssignment, IncidentGroupAssignment, Vehicle
from app.schemas.training import AutogenRun
from app.services import training_trickle
from app.services.gps_simulation import gps_simulation
from app.services.training_autogen_task import (
    broadcast_autogen_state,
    lock_autogen_rows,
    read_autogen_state,
    switch_autogen,
)
from app.services.training_regie import switch_off_regie

logger = logging.getLogger(__name__)

_STOPPING_ALL = "kp_stops_simulations"


async def end_uebung(db: AsyncSession, event_id: UUID) -> None:
    """Stop the Übung's drives and check-in trickle, end its ⏸ and switch its Autopilot and
    Automatik off. Flushes; the in-memory effects run after the commit."""
    incident_ids = set((await db.scalars(select(Incident.id).where(Incident.event_id == event_id))).all())
    after_commit(db, gps_simulation.stop_incidents, incident_ids)
    after_commit(db, training_trickle.stop, event_id)
    # Locked, so an Automatik switched on for another Übung in the same moment is read, not
    # switched off. The Automatik's rows before the Regie's: the order of a switch-on (`api/training.py`).
    await lock_autogen_rows(db, event_id)
    automatik = await read_autogen_state(db, event_id)
    if automatik.enabled and await _automatik_feeds(db, automatik.run, event_id):
        after_commit(db, broadcast_autogen_state, await switch_autogen(db, False, event_id=event_id), event_id)
    await switch_off_regie(db, event_id)


async def _automatik_feeds(db: AsyncSession, run: AutogenRun | None, event_id: UUID) -> bool:
    """Whether the Automatik feeds this Übung: its run's, or without a run the newest open
    Übung (`TrainingAutogenTask._target_event`) – so ending it does not hand the alarms to the next."""
    if run is not None:
        return run.event_id == event_id
    created = select(Event.created_at).where(Event.id == event_id).scalar_subquery()
    newer = await db.scalar(
        select(Event.id)
        .where(Event.training_flag.is_(True), Event.archived_at.is_(None), Event.id != event_id)
        .where(Event.created_at > created)
        .limit(1)
    )
    return newer is None


def stop_all_drives_after_commit(db: AsyncSession, reason: str) -> None:
    """Once `db` commits, stop every simulated drive. Once per commit: a bulk write must not stop
    a drive started between two of its own calls."""
    if db.info.get(_STOPPING_ALL):
        return
    db.info[_STOPPING_ALL] = True
    after_commit(db, _stop_all, db, reason)
    after_rollback(db, db.info.pop, _STOPPING_ALL, None)


async def _stop_all(db: AsyncSession, reason: str) -> None:
    db.info.pop(_STOPPING_ALL, None)
    stopped = await gps_simulation.stop()
    if stopped:
        logger.info("Stopped %d simulated GPS drive(s): %s", stopped, reason)


async def stop_drives_on_real_dispatch(db: AsyncSession, incident: Incident, old_status: str) -> None:
    """A regular card just went «Unterwegs» with a vehicle that has a simulated drive: stop them all.

    Drives are keyed by vehicle name, so GPS automation would read the practice position for
    the real card (an arrival prompt from a parked or paused drive)."""
    if incident.status != "enroute" or old_status == "enroute" or not gps_simulation.any_active():
        return
    if await db.scalar(select(Event.training_flag).where(Event.id == incident.event_id)):
        return
    # Its own vehicles and, on an Auftrag stop, the route's: GPS automation reads both.
    own = select(IncidentAssignment.resource_id).where(
        IncidentAssignment.incident_id == incident.id,
        IncidentAssignment.resource_type == "vehicle",
        IncidentAssignment.unassigned_at.is_(None),
    )
    route = select(IncidentGroupAssignment.resource_id).where(
        IncidentGroupAssignment.incident_group_id == incident.group_id,
        IncidentGroupAssignment.resource_type == "vehicle",
        IncidentGroupAssignment.unassigned_at.is_(None),
    )
    vehicle_ids = own if incident.group_id is None else own.union(route)
    names = await db.scalars(select(Vehicle.name).where(Vehicle.id.in_(vehicle_ids)))
    simulated = {d.vehicle_name.lower() for d in gps_simulation.list_drives()}
    if any(name.lower() in simulated for name in names):
        stop_all_drives_after_commit(db, f"card {incident.id} sent «Unterwegs» with a simulated vehicle")
