"""Which rows belong to an Ereignis: the table map two session filters share.

`demo_scope` (a visitor of the public demo reaches only the Ereignisse of their login) and
`archive_scope` (a reading login does not reach archived ones) both hide Ereignisse with
everything under them. `rows_of_events` gives the criteria for a condition on `Event`,
`named_events` the Ereignisse a live update is about.
"""

import uuid
from collections import defaultdict
from collections.abc import Iterator
from typing import Any

from sqlalchemy import ColumnElement, and_, false, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute, with_loader_criteria
from sqlalchemy.sql.base import ExecutableOption

from .database import Base
from .models import Event, Incident, IncidentGroup, Personnel, RekoReport

#: The rows everything else belongs to.
type OwnerModel = type[Event] | type[Incident] | type[IncidentGroup] | type[RekoReport]
OWNER_MODELS: tuple[OwnerModel, ...] = (Event, Incident, IncidentGroup, RekoReport)


def _owner_columns() -> dict[type[Base], list[tuple[InstrumentedAttribute[Any], OwnerModel]]]:
    """Per model, its foreign keys into an owner model (a self-reference does not decide)."""
    by_table = {model.__table__: model for model in OWNER_MODELS}
    owners: dict[type[Base], list[tuple[InstrumentedAttribute[Any], OwnerModel]]] = {}
    for mapper in Base.registry.mappers:
        for column in mapper.local_table.columns:
            for key in column.foreign_keys:
                owner = by_table.get(key.column.table)
                if owner is not None and owner is not mapper.class_:
                    attribute = mapper.get_property_by_column(column).class_attribute
                    owners.setdefault(mapper.class_, []).append((attribute, owner))
    return owners


OWNERS = _owner_columns()


def rows_of_events(shown: ColumnElement[bool]) -> Iterator[ExecutableOption]:
    """Statement options: only the Ereignisse that meet ``shown``, and the rows under them."""
    events = select(Event.id).where(shown)
    incidents = select(Incident.id).where(Incident.event_id.in_(events))
    ids = {
        Event: events,
        Incident: incidents,
        IncidentGroup: select(IncidentGroup.id).where(IncidentGroup.event_id.in_(events)),
        RekoReport: select(RekoReport.id).where(RekoReport.incident_id.in_(incidents)),
    }
    yield with_loader_criteria(Event, shown, include_aliases=True)
    for model, columns in OWNERS.items():
        # A NULL owner is no Ereignis's row (a roster person, a global notification).
        visible = [or_(column.is_(None), column.in_(ids[owner])) for column, owner in columns]
        yield with_loader_criteria(model, and_(*visible), include_aliases=True)


#: A payload key ending in one of these names a row of that owner model (`source_incident_id`,
#: `guest_event_id`, `event_ids`, …).
_PAYLOAD_KEYS: dict[str, OwnerModel] = {
    "event_id": Event,
    "event_ids": Event,
    "incident_id": Incident,
    "incident_ids": Incident,
    "incident_group_id": IncidentGroup,
}
#: The broadcasts whose `data.id` is itself the row they are about.
_PAYLOAD_ROWS: dict[str, OwnerModel] = {"incident_update": Incident, "group_update": IncidentGroup}


def _named_rows(ws_event: str, payload: dict[str, Any]) -> dict[OwnerModel, set[uuid.UUID]]:
    """The owner rows a broadcast names: in its top level and one level down (`data`, an
    alarm's `emergency`, the Automatik's `run` – a row, or a list of rows)."""
    named: dict[OwnerModel, set[uuid.UUID]] = defaultdict(set)
    data = payload.get("data")
    parts: list[object] = [payload]
    for value in payload.values():
        parts.extend(value if isinstance(value, list) else [value])
    for part in parts:
        if not isinstance(part, dict):
            continue
        for key, value in part.items():
            model = next((m for suffix, m in _PAYLOAD_KEYS.items() if key.endswith(suffix)), None)
            if model is not None:
                named[model].update(_uuids(value))
    if (model := _PAYLOAD_ROWS.get(ws_event)) is not None and isinstance(data, dict):
        named[model].update(_uuids(data.get("id")))
    return named


def _uuids(value: object) -> set[uuid.UUID]:
    values = value if isinstance(value, list) else [value]
    found = set()
    for item in values:
        try:
            found.add(uuid.UUID(str(item)))
        except ValueError:
            continue
    return found


async def named_events(db: AsyncSession, ws_event: str, payload: object) -> ColumnElement[bool] | None:
    """The Ereignisse this broadcast is about, as a condition on `Event`. None when it is about
    none (the roster, the vehicles, a «refresh» for everyone); a condition nothing meets when it
    is about a person who is gone."""
    if not isinstance(payload, dict):
        return None
    named = _named_rows(ws_event, payload)
    if ws_event == "personnel_update" and not named[Event]:
        guests = await _guest_events(db, payload)
        if guests is None:
            return false()
        named[Event].update(guests)
    if not any(named.values()):
        return None
    return or_(
        Event.id.in_(named[Event]),
        Event.id.in_(select(Incident.event_id).where(Incident.id.in_(named[Incident]))),
        Event.id.in_(select(IncidentGroup.event_id).where(IncidentGroup.id.in_(named[IncidentGroup]))),
    )


async def _guest_events(db: AsyncSession, payload: dict[str, Any]) -> set[uuid.UUID] | None:
    """The Ereignisse of the guests a `personnel_update` is about (`Personnel.guest_event_id`),
    or None when a person it names is gone.

    A roster person names none: their push stays shared. A create or update about a person who
    is gone reaches nobody – it may have been a guest, and its delete push follows. A delete push
    cannot look its row up, so a guest's names the Ereignis itself (`guest_event_id`).
    """
    data = payload.get("data")
    if not isinstance(data, dict) or not (ids := _uuids(data.get("id"))):
        return set()
    rows = (await db.execute(select(Personnel.id, Personnel.guest_event_id).where(Personnel.id.in_(ids)))).all()
    if len(rows) < len(ids) and payload.get("action") != "delete":
        return None
    return {event_id for _, event_id in rows if event_id is not None}
