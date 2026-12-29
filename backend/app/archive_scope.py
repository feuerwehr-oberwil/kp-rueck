"""Archived Ereignisse are for editors and administrators; a reading login has the running ones.

`get_current_user` calls `keep_to_running` for every login. For a viewer it refuses a request
that names an archived Ereignis, or an Einsatz of one, with a sentence that says why. Everything
else the request reads goes through the ORM hook below: archived Ereignisse and the rows under
them are not there – in a list, in a count, behind an id. So a new route is covered without a line
of its own. The live updates follow the same line (`about_archived`, read by
`websocket_manager.broadcast_update`).

A signed link is its own door and is not a login: the wall display's, the check-in's, a phone's.
"""

import uuid

from fastapi import Request
from sqlalchemy import ColumnElement, event, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import ORMExecuteState, Session

from .database import async_session_maker
from .event_rows import named_events, rows_of_events
from .models import Event, Incident, User
from .utils.error_codes import CodedHTTPException, ErrorCode

#: In `Session.info`: this session reads the running Ereignisse only.
RUNNING_ONLY_KEY = "running_events_only"

#: The one question that must see the archive: is this named Ereignis in it?
_ASKS_ARCHIVE = {"asks_archive": True}

#: Who sees an archived Ereignis.
ARCHIVE_ROLES = ("admin", "editor")

_RUNNING: ColumnElement[bool] = Event.archived_at.is_(None)


async def keep_to_running(db: AsyncSession, user: User, request: Request) -> None:
    """Close the archive for this request, unless the login may read it."""
    if user.role in ARCHIVE_ROLES:
        return
    names = {**request.query_params, **request.path_params}
    await refuse_archived(db, user, event_id=names.get("event_id"), incident_id=names.get("incident_id"))
    db.info[RUNNING_ONLY_KEY] = True


async def refuse_archived(db: AsyncSession, user: User, *, event_id: object = None, incident_id: object = None) -> None:
    """403 when a reading login asks for this Ereignis, or this Einsatz, and it is archived."""
    if user.role in ARCHIVE_ROLES:
        return
    named = []
    if (event_uuid := _uuid(event_id)) is not None:
        named.append(Event.id == event_uuid)
    if (incident_uuid := _uuid(incident_id)) is not None:
        named.append(Event.id.in_(select(Incident.event_id).where(Incident.id == incident_uuid)))
    if not named:
        return
    archived = select(Event.id).where(or_(*named), ~_RUNNING).limit(1).execution_options(**_ASKS_ARCHIVE)
    if await db.scalar(archived) is not None:
        raise CodedHTTPException(
            403,
            ErrorCode.EVENT_ARCHIVED_EDITORS_ONLY,
            "Dieses Ereignis ist archiviert. Archivierte Ereignisse sehen nur Bearbeiter und Administratoren. "
            "Bitte dort nachfragen oder das Ereignis wieder öffnen lassen.",
        )


def _uuid(value: object) -> uuid.UUID | None:
    """The id a request names. What is no id is the route's own 422."""
    try:
        return uuid.UUID(str(value))
    except ValueError:
        return None


def open_archive(db: AsyncSession) -> None:
    """End the filter, for a route whose door is not the login."""
    db.info.pop(RUNNING_ONLY_KEY, None)


@event.listens_for(Session, "do_orm_execute")
def _hide_archived(state: ORMExecuteState) -> None:
    if not state.session.info.get(RUNNING_ONLY_KEY) or state.execution_options.get("asks_archive"):
        return
    if state.is_select or state.is_update or state.is_delete:
        state.statement = state.statement.options(*rows_of_events(_RUNNING))


async def about_archived(ws_event: str, payload: object) -> bool:
    """Whether this live update carries something of an archived Ereignis.

    `event_update` never does: it only says which Ereignis changed, and that is how an open board
    learns of the archiving."""
    if ws_event == "event_update":
        return False
    async with async_session_maker() as db:
        events = await named_events(db, ws_event, payload)
        if events is None:
            return False
        return await db.scalar(select(Event.id).where(events, ~_RUNNING).limit(1)) is not None
