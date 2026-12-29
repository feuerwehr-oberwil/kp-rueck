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

from collections import Counter
from collections.abc import Iterator
from contextlib import contextmanager

from fastapi import HTTPException, status
from sqlalchemy import event, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import ORMExecuteState, Session, UOWTransaction
from sqlalchemy.orm.attributes import get_history

from .config import settings
from .database import async_session_maker
from .demo_activity import visit_began, visitor_seen
from .event_rows import OWNER_MODELS, OWNERS, named_events, rows_of_events
from .models import Event, Incident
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


@event.listens_for(Session, "do_orm_execute")
def _scope_statement(state: ORMExecuteState) -> None:
    login = state.session.info.get(LOGIN_KEY)
    if login is None or state.execution_options.get("demo_unscoped"):
        return
    if state.is_select or state.is_update or state.is_delete:
        state.statement = state.statement.options(*rows_of_events(Event.demo_session == login))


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
    pending = {(type(row), row.id) for row in session.new if isinstance(row, OWNER_MODELS)}
    for row in (*session.new, *session.dirty):
        for column, owner in OWNERS.get(type(row), ()):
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


async def demo_owners(ws_event: str, payload: object) -> set[str | None] | None:
    """The demo logins that may hear this broadcast, or None when it is about no Ereignis.

    None means shared data (the roster, the vehicles, a «refresh» for everyone). A payload that
    names a row nobody owns – deleted already, or never committed – reaches nobody.
    """
    async with async_session_maker() as db:
        events = await named_events(db, ws_event, payload)
        if events is None:
            return None
        return set((await db.scalars(select(Event.demo_session).where(events))).all())
