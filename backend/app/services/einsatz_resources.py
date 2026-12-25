"""Who and what is on an Einsatz: its own rows and those of its Auftrag.

A person, a vehicle or a unit of material is assigned to the Einsatz itself, or to the Auftrag it
is a stop of – then the row covers every stop and no stop has a row of its own. A paper that reads
only the first kind prints an empty «Wer / Womit» for the whole route. Papers and exports ask here.

A resource can have both rows: `/feld` «Wir übernehmen» puts a stop's crew on the route as well
(``crud.group_assignments.mirror_to_auftrag``). It is one person: the Einsatz's own row wins, as
``driver_stay`` is set there. The leader is the exception (``leader_now``).

Pure functions: the callers hold their rows already. For a query over an Ereignis see
``crud.holdings``.
"""

import uuid
from collections.abc import Iterable
from datetime import datetime, timedelta

from ..models import Incident, IncidentAssignment, IncidentGroupAssignment

type ResourceRow = IncidentAssignment | IncidentGroupAssignment


def rows_now(own: Iterable[IncidentAssignment], route: Iterable[IncidentGroupAssignment]) -> list[ResourceRow]:
    """The open rows, one for each resource."""
    both: list[ResourceRow] = [*own, *route]
    rows: dict[tuple[str, object], ResourceRow] = {}
    for row in both:
        if row.unassigned_at is None:
            rows.setdefault((row.resource_type, row.resource_id), row)
    return list(rows.values())


def leader_now(own: Iterable[IncidentAssignment], route: Iterable[IncidentGroupAssignment]) -> set[uuid.UUID]:
    """The one Einsatzleiter, as on the board: the leader of the Auftrag leads its stops. The
    Einsatz's own one can be from before it joined, so it counts only when the Auftrag has none."""
    for rows in (route, own):
        leaders = {
            row.resource_id
            for row in rows
            if row.resource_type == "personnel" and row.is_leader and row.unassigned_at is None
        }
        if leaders:
            return leaders
    return set()


# The papers print minutes; two rows that one click ends can differ by less.
_SAME_MINUTE = timedelta(minutes=1)


def rows_ever(
    incident: Incident,
    own: Iterable[IncidentAssignment],
    route: Iterable[IncidentGroupAssignment],
    out_at: datetime | None,
) -> list[ResourceRow]:
    """Every row in the history of the Einsatz: its own, then those of its Auftrag.

    A route row counts from the first dispatch of the Einsatz (``out_at``, None when it has none:
    then from its creation) until it was closed: who left the Auftrag before, or came after, was
    never here. It is left out when a row of the Einsatz itself says the same (both rows of «Wir
    übernehmen»). After «Übertragen» both stay: the first half is on the Einsatz, the second on the
    Auftrag.
    """
    rows = list(own)
    closed = incident.completed_at

    def ends(row: ResourceRow) -> datetime | None:
        """When the row ended for this Einsatz, None while it runs."""
        return min((end for end in (row.unassigned_at, closed) if end is not None), default=None)

    def says_the_same(mine: IncidentAssignment, row: IncidentGroupAssignment) -> bool:
        if (mine.resource_type, mine.resource_id) != (row.resource_type, row.resource_id):
            return False
        until, until_route = ends(mine), ends(row)
        return mine.assigned_at <= max(row.assigned_at, incident.created_at) + _SAME_MINUTE and (
            until is None or (until_route is not None and until >= until_route - _SAME_MINUTE)
        )

    return [
        *rows,
        *(
            row
            for row in route
            if (row.unassigned_at is None or row.unassigned_at > (out_at or incident.created_at))
            and (closed is None or row.assigned_at < closed)
            and not any(says_the_same(mine, row) for mine in rows)
        ),
    ]
