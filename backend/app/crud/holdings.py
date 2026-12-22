"""«Who has what» – one question over both assignment tables.

A person, a vehicle or a unit of material belongs to one Einsatz (``IncidentAssignment``) or to an
Auftrag, a route with several stops (``IncidentGroupAssignment``). Code that reads only the first
table misses everything on a route: the Restliste never listed an Auftrag's pump. Readers ask here
instead of joining the tables themselves. A module that still has its own queries moves over with
its next change (``planned_assignments.jetzt_holders`` is one).
"""

import uuid
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..models import Incident, IncidentAssignment, IncidentGroup, IncidentGroupAssignment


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
