"""«Who has what» – one question over both assignment tables.

A person, a vehicle or a unit of material belongs to one Einsatz (``IncidentAssignment``) or to an
Auftrag, a route with several stops (``IncidentGroupAssignment``). Code that reads only the first
table misses everything on a route: the Restliste never listed an Auftrag's pump. Readers ask here
instead of joining the tables themselves; ``active_resources`` is the same question as a subquery. A
module that still has its own queries moves over with its next change
(``planned_assignments.jetzt_holders`` is one).
"""

import uuid
from collections.abc import Collection
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..models import Incident, IncidentAssignment, IncidentGroup, IncidentGroupAssignment, Vehicle


@dataclass(frozen=True)
class Holding:
    """One open assignment and who holds it: ``incident`` for an Einsatz, ``group`` for an Auftrag –
    exactly one of them is set."""

    row: IncidentAssignment | IncidentGroupAssignment
    incident: Incident | None = None
    group: IncidentGroup | None = None


async def open_holdings(db: AsyncSession, event_id: uuid.UUID, resource_type: str) -> list[Holding]:
    """Every open assignment of ``resource_type`` in the Ereignis, on live Einsätze and live
    Aufträge, Reko rows included. A resource can be in it twice: a `/feld` takeover puts a stop's
    unit on the route as well (``group_assignments.mirror_to_auftrag``)."""
    on_incidents = await db.execute(
        select(IncidentAssignment, Incident)
        .join(Incident, Incident.id == IncidentAssignment.incident_id)
        .where(
            Incident.event_id == event_id,
            Incident.deleted_at.is_(None),
            IncidentAssignment.resource_type == resource_type,
            IncidentAssignment.unassigned_at.is_(None),
        )
    )
    on_groups = await db.execute(
        select(IncidentGroupAssignment, IncidentGroup)
        .join(IncidentGroup, IncidentGroup.id == IncidentGroupAssignment.incident_group_id)
        .where(
            IncidentGroup.event_id == event_id,
            IncidentGroup.deleted_at.is_(None),
            IncidentGroupAssignment.resource_type == resource_type,
            IncidentGroupAssignment.unassigned_at.is_(None),
        )
    )
    return [
        *(Holding(row, incident=incident) for row, incident in on_incidents.tuples()),
        *(Holding(row, group=group) for row, group in on_groups.tuples()),
    ]


async def vehicles_at(
    db: AsyncSession, incidents: Collection[Incident]
) -> dict[uuid.UUID, list[tuple[Vehicle, IncidentAssignment | IncidentGroupAssignment]]]:
    """Per Einsatz the vehicles at it now, each with the row that puts it there: the Einsatz's own
    first, then its Auftrag's, which covers every stop – both in board order. A vehicle at both
    levels is in the list twice (``group_assignments.mirror_to_auftrag``); the caller says which row
    counts."""
    found: dict[uuid.UUID, list[tuple[Vehicle, IncidentAssignment | IncidentGroupAssignment]]] = {
        incident.id: [] for incident in incidents
    }
    own = await db.execute(
        select(Vehicle, IncidentAssignment)
        .join(IncidentAssignment, IncidentAssignment.resource_id == Vehicle.id)
        .where(
            IncidentAssignment.incident_id.in_(found),
            IncidentAssignment.resource_type == "vehicle",
            IncidentAssignment.unassigned_at.is_(None),
        )
        .order_by(Vehicle.display_order, Vehicle.name)
    )
    for vehicle, row in own.tuples():
        found[row.incident_id].append((vehicle, row))
    on_route = await db.execute(
        select(Vehicle, IncidentGroupAssignment)
        .join(IncidentGroupAssignment, IncidentGroupAssignment.resource_id == Vehicle.id)
        .where(
            IncidentGroupAssignment.incident_group_id.in_({i.group_id for i in incidents if i.group_id}),
            IncidentGroupAssignment.resource_type == "vehicle",
            IncidentGroupAssignment.unassigned_at.is_(None),
        )
        .order_by(Vehicle.display_order, Vehicle.name)
    )
    for vehicle, route_row in on_route.tuples():
        for incident in incidents:
            if incident.group_id == route_row.incident_group_id:
                found[incident.id].append((vehicle, route_row))
    return found
