"""Einsatztagebuch API — read the Ereignis' journal, append a manual line, correct one.

Append-only, like KP Front's Verlauf: there is no PUT and no DELETE. A correction is a new
row pointing at the line it corrects; the original stays readable on screen and on paper.
The automatic rows are written by the flush hook in `services/journal.py`, never here.

A Pendenz (block 27) is a manual line with `due_at`. It is ticked off by a NEW row
(`POST …/{id}/done`, `resolves_id`) that repeats its wording; the bell's warning for it goes
with that row.

`client_id` is the write's identity. The same id again is a retry (the answer was lost),
and gets the row already written — also when the two copies race each other into the
unique index. The same id with a DIFFERENT line is not a retry but a client bug, and is
refused with 409 rather than silently answered with the old text.
"""

import uuid
from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from .. import schemas
from ..auth.dependencies import CurrentEditor, CurrentUser
from ..crud import events as events_crud
from ..database import after_commit, get_db
from ..models import Event, Incident, JournalEntry, Notification, User
from ..services.board_cards import board_response
from ..services.journal import entry_out, event_open_pendenzen, journal_rows
from ..storable_body import StorableRoute
from ..utils.answers import NO_EVENT, refusals
from ..utils.error_codes import DomainError
from ..utils.errors import ErrorMessages
from ..websocket_manager import (
    broadcast_incident_update,
    broadcast_journal_update,
    broadcast_notification_update,
)

router = APIRouter(prefix="/events", tags=["journal"], route_class=StorableRoute)

EVENT_NOT_FOUND = "Ereignis nicht gefunden"
INCIDENT_GONE = "Dieser Einsatz wurde gelöscht. Der Eintrag wurde nicht gespeichert."
CLIENT_ID_REUSED = "Diese Eintrags-ID ist bereits mit einem anderen Text vergeben"


def _author(user: User) -> str:
    return (user.display_name or user.username)[:100]


async def _event_or_404(db: AsyncSession, event_id: uuid.UUID) -> Event:
    event = await db.get(Event, event_id)
    if event is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=EVENT_NOT_FOUND)
    return event


async def _by_client_id(db: AsyncSession, event_id: uuid.UUID, client_id: str) -> JournalEntry | None:
    return (
        await db.execute(
            select(JournalEntry).where(JournalEntry.event_id == event_id, JournalEntry.client_id == client_id)
        )
    ).scalar_one_or_none()


async def _out(db: AsyncSession, entry: JournalEntry) -> schemas.JournalEntryOut:
    title, deleted_at = None, None
    if entry.incident_id is not None:
        row = (
            await db.execute(select(Incident.title, Incident.deleted_at).where(Incident.id == entry.incident_id))
        ).one_or_none()
        if row is not None:
            title, deleted_at = row
    return entry_out(entry, title, deleted_at is not None)


async def _redraw_card(db: AsyncSession, entry: JournalEntry) -> None:
    """A line on an Einsatz is one of its Notizen (`services/incident_notes.py`): every board
    redraws the card after the commit."""
    if entry.incident_id is None:
        return
    incident = await db.get(Incident, entry.incident_id)
    if incident is None or incident.deleted_at is not None:
        return
    card = await board_response(db, incident)
    after_commit(db, broadcast_incident_update, card.model_dump(mode="json"), "update")


def _same_write(existing: JournalEntry, entry: JournalEntry) -> bool:
    return (
        existing.text == entry.text
        and existing.incident_id == entry.incident_id
        and existing.corrects_id == entry.corrects_id
        and existing.due_at == entry.due_at
        and existing.resolves_id == entry.resolves_id
    )


#: How far ahead a Pendenz may be due: the entry line offers «in 1h» or a clock time, and a
#: time not later than now means tomorrow – so at most a day; 25 hours on the night the clocks
#: go back, and a little slack for clock skew. No lower bound: a retry of a line whose answer
#: was lost must still find its row, however late.
DUE_AHEAD = timedelta(hours=25, minutes=5)


def _checked_due(due_at: datetime | None) -> datetime | None:
    """A due time the entry line could have sent, or 422."""
    if due_at is None:
        return None
    if due_at.tzinfo is None:
        raise HTTPException(status_code=422, detail="Fällig-Zeit ohne Zeitzone")
    if due_at > datetime.now(UTC) + DUE_AHEAD:
        raise HTTPException(status_code=422, detail="Fällig-Zeit muss in den nächsten 24 Stunden liegen")
    return due_at


async def _write_once(db: AsyncSession, event_id: uuid.UUID, entry: JournalEntry) -> JournalEntry:
    """Insert `entry`, or hand back the row its `client_id` already wrote."""
    client_id = entry.client_id or ""
    existing = await _by_client_id(db, event_id, client_id)
    if existing is None:
        try:
            # A savepoint, not a commit: the request's commit is the one commit, so nothing is
            # durable before the answer can no longer fail (hunt 2026-11-24).
            async with db.begin_nested():
                db.add(entry)
                await db.flush()
        except IntegrityError:
            # the same line raced in twice (double tap, retry overtaking the original)
            existing = await _by_client_id(db, event_id, client_id)
            if existing is None:
                raise
        else:
            await db.refresh(entry)
            return entry
    if not _same_write(existing, entry):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=CLIENT_ID_REUSED)
    return existing


@router.get(
    "/{event_id}/journal/pendenzen", response_model=list[schemas.JournalEntryOut], responses=refusals({404: NO_EVENT})
)
async def read_open_pendenzen(
    event_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    _user: CurrentUser,
) -> list[schemas.JournalEntryOut]:
    """The Pendenzen nobody has ticked off yet, soonest due first, in their newest wording –
    the count on the board's «Verlauf» button, without reading the whole log."""
    await _event_or_404(db, event_id)
    return await event_open_pendenzen(db, event_id)


@router.get("/{event_id}/journal", response_model=schemas.JournalPage, responses=refusals({404: NO_EVENT}))
async def read_journal(
    event_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    _user: CurrentUser,
    since_seq: int = 0,
) -> schemas.JournalPage:
    """The Einsatztagebuch. `since_seq=0` → all of it; a polling client passes the
    `latest_seq` it last saw and gets what was written since — plus the last two minutes
    again (services/journal.OVERLAP), so a row a long transaction committed late is not
    lost behind the cursor. Rows are merged by id on the client."""
    await _event_or_404(db, event_id)
    entries = await journal_rows(db, event_id, since_seq)
    latest = max([since_seq, *(e.seq for e in entries)])
    return schemas.JournalPage(entries=entries, latest_seq=latest)


@router.post(
    "/{event_id}/journal",
    response_model=schemas.JournalEntryOut,
    status_code=status.HTTP_201_CREATED,
    responses=refusals(
        {
            404: NO_EVENT,
            409: "The Ereignis is archived, the Einsatz is deleted, or the client id belongs to another entry.",
            422: "The text is empty, «due» has no time zone or is not in the next 24 hours, or the Einsatz is not in this Ereignis.",
        }
    ),
)
async def append_journal_line(
    event_id: uuid.UUID,
    payload: schemas.JournalEntryCreate,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db)],
    user: CurrentEditor,
) -> schemas.JournalEntryOut:
    """A manual line — something that happened and belongs to no card, or a Notiz of one
    Einsatz (`incident_id`, `services/incident_notes.py`). Idempotent on `client_id`.
    A Pendenz (`due_at`) is open work: an archived Ereignis refuses it with 409
    `event_archived_no_new`; a plain line stays allowed."""
    text = payload.text.strip()
    if not text:
        raise HTTPException(status_code=422, detail="Leerer Eintrag")
    await _event_or_404(db, event_id)
    if payload.incident_id is not None:
        # The insert's key-share of the card, taken first: before the numbering lock
        # (`crud/locking.py`: an Abholung or reopen holds the card while it waits for that lock),
        # and so that a delete of the card is either committed and seen below, or waits.
        await db.execute(
            select(Incident.id).where(Incident.id == payload.incident_id).with_for_update(read=True, key_share=True)
        )
    if payload.due_at is not None:
        try:
            await events_crud.ensure_event_open(db, event_id)
        except DomainError:
            # A retry of a Pendenz written before the archive (seen now, under the lock) gets its row.
            if await _by_client_id(db, event_id, payload.client_id) is None:
                raise
    if payload.incident_id is not None:
        incident = await db.get(Incident, payload.incident_id, populate_existing=True)
        if incident is None or incident.event_id != event_id:
            raise HTTPException(status_code=422, detail=ErrorMessages.INCIDENT_NOT_IN_EVENT)
        # A card that is gone takes no new line (a stale board can still show it). The retry of a
        # line written before the delete gets its row.
        if incident.deleted_at is not None and await _by_client_id(db, event_id, payload.client_id) is None:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=INCIDENT_GONE)
    entry = await _write_once(
        db,
        event_id,
        JournalEntry(
            event_id=event_id,
            incident_id=payload.incident_id,
            kind="manual",
            text=text,
            author_name=_author(user),
            created_by=user.id,
            client_id=payload.client_id,
            due_at=_checked_due(payload.due_at),
        ),
    )
    background_tasks.add_task(broadcast_journal_update, {"event_id": str(event_id), "seq": entry.seq})
    await _redraw_card(db, entry)
    return await _out(db, entry)


@router.post(
    "/{event_id}/journal/{entry_id}/corrections",
    response_model=schemas.JournalEntryOut,
    status_code=status.HTTP_201_CREATED,
    responses=refusals(
        {
            404: "The Ereignis or the entry does not exist.",
            409: "The client id belongs to another entry.",
            422: "The text is empty, or this entry is not yours to correct.",
        }
    ),
)
async def correct_journal_line(
    event_id: uuid.UUID,
    entry_id: uuid.UUID,
    payload: schemas.JournalCorrectionCreate,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db)],
    user: CurrentEditor,
) -> schemas.JournalEntryOut:
    """Correct a MANUAL line by appending its new wording. Automatic rows are facts from
    the board — they are corrected on the board (the next status change, the release),
    which writes its own row."""
    text = payload.text.strip()
    if not text:
        raise HTTPException(status_code=422, detail="Leerer Eintrag")
    await _event_or_404(db, event_id)
    original = await db.get(JournalEntry, entry_id)
    if original is None or original.event_id != event_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Eintrag nicht gefunden")
    if original.kind != "manual":
        raise HTTPException(status_code=422, detail="Nur eigene Einträge können korrigiert werden")
    if original.resolves_id is not None:
        raise HTTPException(status_code=422, detail="Ein «Erledigt» kann nicht korrigiert werden")
    # Always against the ORIGINAL line, so a second correction does not chain.
    root_id = original.corrects_id or original.id
    root = original if root_id == original.id else await db.get(JournalEntry, root_id)
    entry = await _write_once(
        db,
        event_id,
        JournalEntry(
            event_id=event_id,
            incident_id=root.incident_id if root else original.incident_id,
            kind="manual",
            text=text,
            author_name=_author(user),
            created_by=user.id,
            client_id=payload.client_id,
            corrects_id=root_id,
        ),
    )
    background_tasks.add_task(broadcast_journal_update, {"event_id": str(event_id), "seq": entry.seq})
    await _redraw_card(db, entry)
    return await _out(db, entry)


async def _done_row(db: AsyncSession, pendenz_id: uuid.UUID) -> JournalEntry | None:
    return (await db.execute(select(JournalEntry).where(JournalEntry.resolves_id == pendenz_id))).scalar_one_or_none()


@router.post(
    "/{event_id}/journal/{entry_id}/done",
    response_model=schemas.JournalEntryOut,
    status_code=status.HTTP_201_CREATED,
    responses=refusals(
        {
            404: "The Ereignis or the entry does not exist.",
            409: "The client id belongs to another entry.",
            422: "The entry is not a Pendenz.",
        }
    ),
)
async def tick_off_pendenz(
    event_id: uuid.UUID,
    entry_id: uuid.UUID,
    payload: schemas.JournalDoneCreate,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db)],
    user: CurrentEditor,
) -> schemas.JournalEntryOut:
    """«Erledigt» on a Pendenz, from the Verlauf or the bell: a new manual row with the
    Pendenz's newest wording. A Pendenz is done once – a second tick (another board, a retry)
    answers with the row the first one wrote. Its bell warning is dismissed with it."""
    await _event_or_404(db, event_id)
    pendenz = await db.get(JournalEntry, entry_id)
    if pendenz is None or pendenz.event_id != event_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Eintrag nicht gefunden")
    if pendenz.due_at is None:
        raise HTTPException(status_code=422, detail="Dieser Eintrag ist keine Pendenz")
    entry = await _done_row(db, entry_id)
    if entry is None:
        corrections = await db.scalars(
            select(JournalEntry.text).where(JournalEntry.corrects_id == entry_id).order_by(JournalEntry.seq.desc())
        )
        try:
            entry = await _write_once(
                db,
                event_id,
                JournalEntry(
                    event_id=event_id,
                    incident_id=pendenz.incident_id,
                    kind="manual",
                    text=corrections.first() or pendenz.text,
                    author_name=_author(user),
                    created_by=user.id,
                    client_id=payload.client_id,
                    resolves_id=entry_id,
                ),
            )
        except IntegrityError:
            # another board ticked it in the same moment (unique `resolves_id`)
            entry = await _done_row(db, entry_id)
            if entry is None:
                raise
    if await _dismiss_due_warnings(db, entry_id, user.id):
        background_tasks.add_task(broadcast_notification_update, {"event_id": str(event_id)}, "refresh")
    background_tasks.add_task(broadcast_journal_update, {"event_id": str(event_id), "seq": entry.seq})
    return await _out(db, entry)


async def _dismiss_due_warnings(db: AsyncSession, pendenz_id: uuid.UUID, user_id: uuid.UUID) -> bool:
    """Dismiss the bell's open warning for this Pendenz; whether there was one."""
    rows = (
        await db.scalars(
            select(Notification)
            .where(Notification.type == "journal_due")
            .where(Notification.dismissed.is_(False))
            .where(Notification.params["entry_id"].astext == str(pendenz_id))
        )
    ).all()
    now = datetime.now(UTC)
    for notification in rows:
        notification.dismissed, notification.dismissed_at, notification.dismissed_by = True, now, user_id
    await db.flush()
    return bool(rows)
