"""Who and what is on an Einsatz: its own rows and those of its Auftrag.

A person, a vehicle or a unit of material is assigned to the Einsatz itself, or to the Auftrag it
is a stop of – then the row covers every stop and no stop has a row of its own. A paper that reads
only the first kind prints an empty «Wer / Womit» for the whole route. Papers and exports ask here.

A resource can have both rows: `/feld` «Wir übernehmen» puts a stop's crew on the route as well
(``crud.group_assignments.mirror_to_auftrag``). It is one person: the Einsatz's own row wins, as
``driver_stay`` is set there.

Pure functions: the callers hold their rows already. For a query over an Ereignis see
``crud.holdings``.
"""

from collections.abc import Iterable

from ..models import IncidentAssignment, IncidentGroupAssignment

type ResourceRow = IncidentAssignment | IncidentGroupAssignment


def rows_now(own: Iterable[IncidentAssignment], route: Iterable[IncidentGroupAssignment]) -> list[ResourceRow]:
    """The open rows, one for each resource."""
    rows: dict[tuple[str, object], ResourceRow] = {}
    for row in (*own, *route):
        if row.unassigned_at is None:
            rows.setdefault((row.resource_type, row.resource_id), row)
    return list(rows.values())
