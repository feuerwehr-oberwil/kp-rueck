"""The public demo's visitor isolation: a visitor reaches only the Ereignisse of their own login.

Every demo visitor logs in as the same demo-editor or demo-viewer account, so the user cannot
tell two visitors apart. The login session can: the refresh-token family
(`auth.security.session_family`) stays the same through every refresh. In demo mode
`get_current_user` stamps it on the request's database session (`scope_to_login`), and two
hooks on every ORM session then hold the line:

- Every statement (SELECT, ORM UPDATE and DELETE, lazy loads) sees only the Ereignisse that
  login owns and the rows under them – incidents, Aufträge, assignments, Reko, journal, guests.
  A foreign id answers like an unknown one: not found.
- Every flush gives a new Ereignis to the login and refuses a row that points into a foreign
  one.

The same flush hook holds the demo's cap of Einsätze per Ereignis (`INCIDENTS_PER_EVENT`), for
every session: the board, the intake form, /feld and the training generator all write their new
row through it.

The live updates follow the same line: `demo_owners` tells the WebSocket broadcast which
logins own the Ereignis a payload is about (`websocket_manager.broadcast_update`).

Outside the demo nothing is stamped and both hooks return at once. Requests without a login
(share links, the intake form) and the background jobs are not stamped either: a link is its
own capability. A demo-wide count (the sandbox and photo caps) opts out with `UNSCOPED`.
"""

import uuid
from collections import Counter, defaultdict
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import Select, and_, event, func, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute, ORMExecuteState, Session, UOWTransaction, with_loader_criteria
from sqlalchemy.orm.attributes import get_history
from sqlalchemy.sql.base import ExecutableOption

from .config import settings
from .database import Base, async_session_maker
from .demo_activity import visit_began, visitor_seen
from .models import Event, Incident, IncidentGroup, Personnel, RekoReport
from .utils.error_codes import DomainError, ErrorCode
from .utils.errors import ErrorMessages

#: Where `scope_to_login` keeps the login in `Session.info`.
LOGIN_KEY = "demo_login"
#: And when that login's session ends, on the session of a request of the login.
LOGIN_ENDS_KEY = "demo_login_ends"

#: `statement.execution_options(**UNSCOPED)`: this one statement sees the whole demo.
UNSCOPED = {"demo_unscoped": True}

#: How many Ereignisse one demo login may own: its Demo-Lage and a few of «Neues Ereignis».
#: Archived ones count too – a visitor can archive but not delete.
EVENTS_PER_LOGIN = 5

#: How many Einsätze one Ereignis of the demo holds (its Demo-Lage starts with about 21).
#: Every row counts – a merged report is a row too, so «Zusammenführen» cannot write past it.
INCIDENTS_PER_EVENT = 50

#: The rows everything else belongs to.
type OwnerModel = type[Event] | type[Incident] | type[IncidentGroup] | type[RekoReport]
_OWNER_MODELS: tuple[OwnerModel, ...] = (Event, Incident, IncidentGroup, RekoReport)


def _owner_columns() -> dict[type[Base], list[tuple[InstrumentedAttribute[Any], OwnerModel]]]:
    """Per model, its foreign keys into an owner model (a self-reference does not decide)."""
    by_table = {model.__table__: model for model in _OWNER_MODELS}
    owners: dict[type[Base], list[tuple[InstrumentedAttribute[Any], OwnerModel]]] = {}
    for mapper in Base.registry.mappers:
        for column in mapper.local_table.columns:
            for key in column.foreign_keys:
                owner = by_table.get(key.column.table)
                if owner is not None and owner is not mapper.class_:
                    attribute = mapper.get_property_by_column(column).class_attribute
                    owners.setdefault(mapper.class_, []).append((attribute, owner))
    return owners


_OWNERS = _owner_columns()


def scope_to_login(db: AsyncSession, login: str, session_ends: float | None = None) -> None:
    """Scope the request's session to one demo login, and note that the login is here
    (app/demo_activity.py). A request of the login also says when its session ends
    (`auth.security.SessionFamily`): the age of the login, for an Ereignis it makes
    (`_keep_to_own_events`). Does nothing outside demo mode."""
    if settings.demo_mode:
        db.info[LOGIN_KEY] = login
        db.info[LOGIN_ENDS_KEY] = session_ends
        visitor_seen(login)


def release_scope(db: AsyncSession) -> str | None:
    """End the request's scoping and return its login, for a route whose door is not the login."""
    login: str | None = db.info.pop(LOGIN_KEY, None)
    return login


@contextmanager
def unscoped(db: AsyncSession) -> Iterator[None]:
    """Let the statements inside see the whole demo, then scope the session again."""
    login = release_scope(db)
    try:
        yield
    finally:
        if login is not None:
            db.info[LOGIN_KEY] = login


async def refuse_past_login_cap(db: AsyncSession) -> None:
    """Before a new Ereignis: a coded 409 when the request's demo login owns `EVENTS_PER_LOGIN`.

    Holds a lock per login until the commit, so two parallel requests cannot both pass.
    Does nothing for a session without a login – outside the demo always.
    """
    login = db.info.get(LOGIN_KEY)
    if login is None:
        return
    await db.execute(text("SELECT pg_advisory_xact_lock(hashtext(:key))"), {"key": f"demo_events:{login}"})
    owned = await db.scalar(select(func.count(Event.id)).where(Event.demo_session == login))
    if (owned or 0) >= EVENTS_PER_LOGIN:
        raise DomainError(
            ErrorCode.DEMO_EVENT_LIMIT,
            f"In der Demo sind höchstens {EVENTS_PER_LOGIN} Ereignisse pro Besuch möglich.",
            params={"max": EVENTS_PER_LOGIN},
        )


def _owned_ids(login: str) -> dict[OwnerModel, Select[tuple[uuid.UUID]]]:
    """Per owner model, the ids this login owns."""
    events = select(Event.id).where(Event.demo_session == login)
    incidents = select(Incident.id).where(Incident.event_id.in_(events))
    return {
        Event: events,
        Incident: incidents,
        IncidentGroup: select(IncidentGroup.id).where(IncidentGroup.event_id.in_(events)),
        RekoReport: select(RekoReport.id).where(RekoReport.incident_id.in_(incidents)),
    }


def _criteria(login: str) -> Iterator[ExecutableOption]:
    owned = _owned_ids(login)
    yield with_loader_criteria(Event, Event.demo_session == login, include_aliases=True)
    for model, columns in _OWNERS.items():
        # A NULL owner is no Ereignis's row (a roster person, a global notification).
        visible = [or_(column.is_(None), column.in_(owned[owner])) for column, owner in columns]
        yield with_loader_criteria(model, and_(*visible), include_aliases=True)


@event.listens_for(Session, "do_orm_execute")
def _scope_statement(state: ORMExecuteState) -> None:
    login = state.session.info.get(LOGIN_KEY)
    if login is None or state.execution_options.get("demo_unscoped"):
        return
    if state.is_select or state.is_update or state.is_delete:
        state.statement = state.statement.options(*_criteria(login))


@event.listens_for(Session, "before_flush")
def _guard_writes(session: Session, _flush: UOWTransaction, _instances: object) -> None:
    login = session.info.get(LOGIN_KEY)
    if login is not None:
        _keep_to_own_events(session, login)
    if settings.demo_mode:
        _refuse_past_incident_cap(session)


def _keep_to_own_events(session: Session, login: str) -> None:
    """A new Ereignis becomes the login's, whose visit holds room from then on
    (app/demo_activity.py); a row that points into a foreign one is not found."""
    for row in session.new:
        if isinstance(row, Event) and row.demo_session is None:
            row.demo_session = login
            if (session_ends := session.info.get(LOGIN_ENDS_KEY)) is not None:
                visit_began(login, session_ends)
    # A row created in this same flush is the login's own (its owners are checked here too).
    pending = {(type(row), row.id) for row in session.new if isinstance(row, _OWNER_MODELS)}
    for row in (*session.new, *session.dirty):
        for column, owner in _OWNERS.get(type(row), ()):
            if row not in session.new and not get_history(row, column.key).has_changes():
                continue
            target = getattr(row, column.key)
            if target is None or (owner, target) in pending:
                continue
            with session.no_autoflush:
                visible = session.execute(select(owner.id).where(owner.id == target)).first()
            if visible is None:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ErrorMessages.NOT_FOUND)


def _refuse_past_incident_cap(session: Session) -> None:
    """403 when the new Einsätze of this flush take their Ereignis past `INCIDENTS_PER_EVENT`.

    It counts under the lock that the numbering trigger takes for the insert anyway
    (`models.INCIDENT_NUMBER_TRIGGER_SQL`): of two creates of the last free Einsatz, the second
    waits for the first one's commit and then counts its row.
    """
    adding = Counter(row.event_id for row in session.new if isinstance(row, Incident))
    with session.no_autoflush:
        for event_id in sorted(adding, key=str):
            session.execute(
                text("SELECT pg_advisory_xact_lock(hashtext(:key))"), {"key": f"incident_number:{event_id}"}
            )
            held = select(func.count(Incident.id)).where(Incident.event_id == event_id).execution_options(**UNSCOPED)
            if (session.scalar(held) or 0) + adding[event_id] > INCIDENTS_PER_EVENT:
                raise DomainError(
                    ErrorCode.DEMO_INCIDENT_LIMIT,
                    f"Demo-Modus: Maximale Anzahl Einsätze ({INCIDENTS_PER_EVENT}) erreicht. "
                    "Die Demo wird regelmässig zurückgesetzt.",
                    status_code=status.HTTP_403_FORBIDDEN,
                    params={"max": INCIDENTS_PER_EVENT},
                )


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


async def demo_owners(ws_event: str, payload: object) -> set[str | None] | None:
    """The demo logins that may hear this broadcast, or None when it is about no Ereignis.

    None means shared data (the roster, the vehicles, a «refresh» for everyone). A payload that
    names a row nobody owns – deleted already, or never committed – reaches nobody.
    """
    if not isinstance(payload, dict):
        return None
    named = _named_rows(ws_event, payload)
    async with async_session_maker() as db:
        if ws_event == "personnel_update" and not named[Event]:
            guests = await _guest_events(db, payload)
            if guests is None:
                return set()
            named[Event].update(guests)
        if not any(named.values()):
            return None
        events = or_(
            Event.id.in_(named[Event]),
            Event.id.in_(select(Incident.event_id).where(Incident.id.in_(named[Incident]))),
            Event.id.in_(select(IncidentGroup.event_id).where(IncidentGroup.id.in_(named[IncidentGroup]))),
        )
        return set((await db.scalars(select(Event.demo_session).where(events))).all())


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
