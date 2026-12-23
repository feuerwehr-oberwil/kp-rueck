"""Vehicle facts on an Einsatz that only a bell used to carry (owner round 23.11.2026, #1).

«TLF 1 am Einsatzort» (GPS geofence), «TLF 1 zurück im Magazin» (GPS return) and the
Übung's «Fahrzeug fällt aus» were notifications and nothing else: dismissed, they were
gone. Each one is now also an audit row on the incident, which the Einsatztagebuch turns
into a `field` line (`services/journal.FIELD_AUDIT_ACTIONS`) and the incident's Chronik
reads back (`services/incident_history.timeline`).

The rule: a bell that carries a fact writes that fact, where the bell is made and in its
transaction (`notification_service._check_geofence_alerts`,
`create_vehicle_returned_notification`, `api/training_simulate`). The GPS status
automation writes none: its prompts and silent advances are not bells.

Once per incident, assignment and fact: the geofence is re-evaluated on every tick of
the notification watch and the return rule re-fires after a restart, but a vehicle
reaches a Schadenplatz once per stint. The check is in the database, under the caller's
transaction – no process cache, so a rolled-back write is written again on the next
tick. The caller commits.
"""

import uuid
from collections.abc import Collection
from datetime import datetime
from typing import Literal

from sqlalchemy import ColumnElement, String, cast, func, select
from sqlalchemy import text as sa_text
from sqlalchemy.ext.asyncio import AsyncSession

from ..models import AuditLog, Event, Incident, IncidentAssignment, User, Vehicle
from .audit import log_action

VehicleFact = Literal["vehicle_on_site", "vehicle_returned", "vehicle_down"]


def assignment_has_fact(fact: VehicleFact) -> ColumnElement[bool]:
    """True for an `IncidentAssignment` row whose vehicle has `fact` on that assignment.

    «vehicle_down»: the Übung's «Fahrzeug fällt aus» never touches the shared vehicle's
    readiness (Astra hunt 2026-12-12); this fact, keyed by the assignment, is what marks it
    down – the next breakdown and the simulated drives skip it. «vehicle_on_site»: the vehicle
    reached the Schadenplatz on this stint – the Übung does not drive it out again.
    """
    return (
        select(AuditLog.id)
        .where(AuditLog.resource_type == "incident")
        .where(AuditLog.resource_id == IncidentAssignment.incident_id)
        .where(AuditLog.action_type == fact)
        .where(AuditLog.changes_json["assignment_id"].astext == cast(IncidentAssignment.id, String))
        .exists()
    )


async def assignments_with_fact(
    db: AsyncSession, incident_ids: Collection[uuid.UUID], fact: VehicleFact
) -> set[uuid.UUID]:
    """The assignment ids on these incidents with `fact` – the same rule as
    `assignment_has_fact`, read once for a whole Regie state."""
    if not incident_ids:
        return set()
    result = await db.execute(
        select(AuditLog.changes_json["assignment_id"].astext)
        .where(AuditLog.resource_type == "incident")
        .where(AuditLog.resource_id.in_(incident_ids))
        .where(AuditLog.action_type == fact)
    )
    return {uuid.UUID(value) for value in result.scalars() if value}


async def vehicles_down_in(db: AsyncSession, event_ids: Collection[uuid.UUID]) -> list[tuple[uuid.UUID, Vehicle]]:
    """(event id, vehicle) for every vehicle that broke down in these Übungen, on any Einsatz and
    any stint; nothing for a real Ereignis.

    Such a vehicle takes no new assignment in the same Übung (`crud.assignments`): unassigning and
    assigning it again gave a fresh assignment key, and the vehicle drove again – «repaired»
    within one click. And it arrives nowhere (`_check_geofence_alerts`, `gps_automation`): it is
    parked where it broke down, which can be a few houses from the address.
    """
    result = await db.execute(
        select(Incident.event_id, Vehicle)
        .select_from(AuditLog)
        .join(Incident, Incident.id == AuditLog.resource_id)
        .join(Event, Event.id == Incident.event_id)
        .join(IncidentAssignment, AuditLog.changes_json["assignment_id"].astext == cast(IncidentAssignment.id, String))
        .join(Vehicle, Vehicle.id == IncidentAssignment.resource_id)
        .where(Event.id.in_(event_ids), Event.training_flag.is_(True))
        .where(AuditLog.resource_type == "incident", AuditLog.action_type == "vehicle_down")
    )
    return list(result.tuples())


async def latest_breakdown_at(db: AsyncSession, incident_ids: Collection[uuid.UUID]) -> dict[uuid.UUID, datetime]:
    """When a vehicle last broke down in the Übung, per incident – the Regie's «wartet» clock
    for «KP: Ersatz disponieren»."""
    if not incident_ids:
        return {}
    result = await db.execute(
        select(AuditLog.resource_id, func.max(AuditLog.timestamp))
        .where(AuditLog.resource_type == "incident")
        .where(AuditLog.resource_id.in_(incident_ids))
        .where(AuditLog.action_type == "vehicle_down")
        .group_by(AuditLog.resource_id)
    )
    return {incident_id: at for incident_id, at in result.tuples() if incident_id is not None}


async def exercise_breakdown_names(db: AsyncSession, incident_id: uuid.UUID) -> set[str]:
    """The names of the vehicles that broke down in the Übung on this incident (any stint)."""
    result = await db.execute(
        select(AuditLog.changes_json["vehicle_name"].astext)
        .where(AuditLog.resource_type == "incident")
        .where(AuditLog.resource_id == incident_id)
        .where(AuditLog.action_type == "vehicle_down")
    )
    return {name for name in result.scalars() if name}


async def record_vehicle_fact(
    db: AsyncSession,
    *,
    incident_id: uuid.UUID,
    fact: VehicleFact,
    vehicle_name: str,
    source: Literal["gps", "training"],
    assignment_id: uuid.UUID | None = None,
    user: User | None = None,
) -> bool:
    """Write the fact once; True when it was new.

    ``assignment_id`` makes it once per stint on this incident (incident or Auftrag
    assignment row); without one every call writes.
    """
    if assignment_id is not None:
        # Every board polls the geofence and the GPS tick sees the same arrival: two
        # writers at once must not both write it. Held until the caller's commit.
        await db.execute(
            sa_text("SELECT pg_advisory_xact_lock(hashtext(:key))"),
            {"key": f"vehicle_fact:{fact}:{incident_id}:{assignment_id}"},
        )
        existing = await db.execute(
            select(AuditLog.id)
            .where(
                AuditLog.resource_type == "incident",
                AuditLog.resource_id == incident_id,
                AuditLog.action_type == fact,
                AuditLog.changes_json["assignment_id"].astext == str(assignment_id),
            )
            .limit(1)
        )
        if existing.first() is not None:
            return False
    await log_action(
        db=db,
        action_type=fact,
        resource_type="incident",
        resource_id=incident_id,
        user=user,
        changes={
            "vehicle_name": vehicle_name,
            "source": source,
            "assignment_id": str(assignment_id) if assignment_id else None,
        },
    )
    return True
