"""The fixed check-in poster: one QR on the wall that checks a person in to the open real Ereignis.

Its link never ends, so a photo of it works from anywhere. Therefore it opens very little:

- it answers only while a real Ereignis (no Übung, not archived) is open;
- it never lists names: a person types their own, and only a full match is checked in. A name
  that matches nobody, several people or somebody unavailable gets one and the same answer;
- it checks in the station's own people and nothing else: no check-out, no guest, no count, no
  time. Somebody who already is checked in gets the same answer; only the audit log tells them apart.

What stays possible for somebody with a photo: to learn that an Ereignis is open (with two open
ones also their names), to try names one by one, and to check in a person whose name they know.

The link is a signed token that carries the id of the poster; the database keeps only that id.
A new id ends every earlier poster at once.
"""

import unicodedata
import uuid

from fastapi import Request
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from .. import schemas
from ..crud import events as events_crud
from ..crud import personnel_checkin as crud
from ..models import Event, Personnel, Setting
from ..utils.error_codes import DomainError, ErrorCode
from .audit import log_action
from .tokens import generate_poster_token, poster_id_of

#: The settings row with the id of the poster that is valid now.
POSTER_KEY = "checkin_poster.id"


def link_of(poster: Setting) -> str:
    return f"/check-in?poster={generate_poster_token(uuid.UUID(poster.value))}"


async def current(db: AsyncSession) -> Setting | None:
    return await db.get(Setting, POSTER_KEY)


async def replace(db: AsyncSession, user_id: uuid.UUID | None) -> Setting:
    """A new poster. Waits for a check-in in flight through the old one (`is_valid(lock=True)`)."""
    values = {"value": str(uuid.uuid4()), "updated_by": user_id, "updated_at": func.clock_timestamp()}
    statement = insert(Setting).values(key=POSTER_KEY, **values)
    written = await db.scalars(
        statement.on_conflict_do_update(index_elements=[Setting.key], set_=values).returning(Setting),
        execution_options={"populate_existing": True},
    )
    return written.one()


async def is_valid(db: AsyncSession, token: str, *, lock: bool = False) -> bool:
    """Is this the poster that hangs now? ``lock``: for the check-in, until its commit no
    replacement can end the poster. Take it before any other lock."""
    poster_id = poster_id_of(token)
    if poster_id is None:
        return False
    query = select(Setting.value).where(Setting.key == POSTER_KEY)
    return await db.scalar(query.with_for_update(read=True) if lock else query) == str(poster_id)


async def open_events(db: AsyncSession) -> list[Event]:
    """The real Ereignisse that are open, the newest first."""
    rows = await db.scalars(
        select(Event)
        .where(Event.archived_at.is_(None), Event.training_flag.is_(False))
        .order_by(Event.created_at.desc(), Event.id)
    )
    return list(rows)


async def check_in(
    db: AsyncSession, *, name: str, event_id: uuid.UUID | None, request: Request
) -> tuple[schemas.PersonnelCheckInResponse, Event]:
    """Check in the person of exactly this name.

    ``event_id`` is the choice where several Ereignisse are open. Without it, and for an Ereignis
    that is not open any more, this refuses instead of guessing.
    """
    events = await open_events(db)
    if not events:
        raise DomainError(ErrorCode.CHECKIN_POSTER_NONE_OPEN, "Zurzeit ist kein Ereignis offen.")
    chosen = [event for event in events if event_id is None or event.id == event_id]
    if len(chosen) != 1:
        raise DomainError(ErrorCode.CHECKIN_POSTER_CHOOSE, "Bitte das Ereignis wählen.")
    event = chosen[0]

    wanted = _words(name)
    # One answer for every refusal: it must not tell a stranger who is on the roster.
    ask_kp = DomainError(
        ErrorCode.CHECKIN_POSTER_ASK_KP, "Diesen Namen kann die Liste nicht zuordnen. Bitte beim KP melden."
    )
    listed = await db.execute(select(Personnel.id, Personnel.name).where(Personnel.in_scope(None)))
    matches = [person_id for person_id, listed_name in listed if _words(listed_name) == wanted]
    if not wanted or len(matches) != 1:
        raise ask_kp

    # The person as they are now, in the lock order of `check_in_personnel`: the Ereignis first.
    await events_crud.ensure_event_open(db, event.id)
    found = await db.scalar(
        select(Personnel).where(Personnel.id == matches[0]).with_for_update().execution_options(populate_existing=True)
    )
    if found is None or _words(found.name) != wanted or found.status == "unavailable":
        raise ask_kp

    person = await crud.check_in_personnel(db, event_id=event.id, personnel_id=found.id)
    if person is None:  # unreachable: the person is locked and on the roster
        raise ask_kp
    if person.changed:
        await log_action(
            db=db,
            action_type="check_in",
            resource_type="personnel",
            resource_id=person.id,
            user=None,
            changes={"name": person.name, "event_id": str(event.id), "checked_in": True, "via": "checkin_poster"},
            request=request,
        )
    return person, event


def _words(name: str) -> list[str]:
    """The name's words without accents, case, hyphens and order: «petra muster» and
    «Muster Pétra» are the same person."""
    plain = "".join(c for c in unicodedata.normalize("NFKD", name) if not unicodedata.combining(c))
    return sorted(plain.casefold().replace("-", " ").split())
