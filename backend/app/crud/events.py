"""Event CRUD operations."""

import uuid
from collections.abc import Collection
from datetime import UTC, datetime

from fastapi import Request
from sqlalchemy import ColumnElement, delete, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from .. import schemas
from ..database import after_commit
from ..models import (
    Closure,
    DiveraEmergency,
    Event,
    EventAttendance,
    EventSpecialFunction,
    Incident,
    IncidentGroup,
    IncidentGroupAssignment,
    JournalEntry,
    PrintJob,
    User,
)
from ..services.audit import log_action
from ..services.photo_storage import photo_storage
from ..utils.error_codes import DomainError, ErrorCode
from . import auftrag_templates as auftrag_templates_crud
from .locking import lock_incident_numbering


def active_at() -> ColumnElement[datetime]:
    """When an alarm came or a person last worked on the Ereignis, for a query on ``Event``.

    Worked out on reading: a check-in or a Verlauf line does not write the Ereignis row, which is the
    last lock of every writer (``crud/locking.py``). What the GPS automation does is not work.
    """
    from ..services.gps_automation import GPS_SYSTEM_USER_ID  # circular: it writes through crud

    journal, crew = JournalEntry, IncidentGroupAssignment
    lately = (
        select(func.max(journal.occurred_at)).where(
            journal.event_id == Event.id,
            journal.occurred_at <= func.clock_timestamp(),  # `now()` is when this transaction began
            journal.created_by.is_distinct_from(GPS_SYSTEM_USER_ID),
        ),
        select(func.max(func.greatest(EventAttendance.checked_in_at, EventAttendance.checked_out_at))).where(
            EventAttendance.event_id == Event.id
        ),
        select(func.max(EventSpecialFunction.assigned_at)).where(EventSpecialFunction.event_id == Event.id),
        select(func.max(func.greatest(crew.assigned_at, crew.unassigned_at)))
        .join(IncidentGroup, IncidentGroup.id == crew.incident_group_id)
        .where(IncidentGroup.event_id == Event.id),
        select(func.max(Closure.created_at)).where(Closure.event_id == Event.id),
    )
    return func.greatest(Event.last_activity_at, *(query.correlate(Event).scalar_subquery() for query in lately))


async def get_event_active_at_batch(db: AsyncSession, event_ids: Collection[uuid.UUID]) -> dict[uuid.UUID, datetime]:
    """``active_at`` of these Ereignisse."""
    rows = await db.execute(select(Event.id, active_at()).where(Event.id.in_(event_ids)))
    return dict(rows.tuples().all())


async def get_events(
    db: AsyncSession,
    include_archived: bool = False,
    skip: int = 0,
    limit: int = 100,
) -> list[Event]:
    """
    Get all events, optionally including archived.

    Args:
        db: Database session
        include_archived: Whether to include archived events
        skip: Pagination offset
        limit: Max results

    Returns:
        List of events ordered by their last activity (``active_at``), newest first
    """
    query = select(Event)

    if not include_archived:
        query = query.where(Event.archived_at.is_(None))

    query = query.order_by(active_at().desc())
    query = query.offset(skip).limit(limit)

    result = await db.execute(query)
    return list(result.scalars().all())


async def count_events(db: AsyncSession, include_archived: bool = False) -> int:
    """How many events `get_events` would list without paging."""
    query = select(func.count()).select_from(Event)
    if not include_archived:
        query = query.where(Event.archived_at.is_(None))
    return await db.scalar(query) or 0


async def get_event_by_id(db: AsyncSession, event_id: uuid.UUID) -> Event | None:
    """Get a single event by ID."""
    query = select(Event).where(Event.id == event_id)
    result = await db.execute(query)
    return result.scalar_one_or_none()


async def ensure_event_open(db: AsyncSession, event_id: uuid.UUID) -> None:
    """Refuse new open work on an archived Ereignis (Astra hunt 2026-12-12, kp-rueck-12): a new
    Einsatz or Auftrag, a reopened, restored or unmerged card, a check-in, a Pendenz, a new
    Abholung. Another desk can still show the board it had open. Editing what is there stays
    allowed – a correction after the archive is deliberate. A missing Ereignis is the caller's
    404.

    Takes the Ereignis' numbering lock first (``lock_incident_numbering``), which
    ``archive_event`` takes too: an archive running at the same time is either committed and
    seen here, or waits for this writer's commit. Call it where a card INSERT would take that
    lock anyway – after the writer's row locks, right before its insert (``crud/locking.py``)."""
    await lock_incident_numbering(db, event_id)
    archived_at = await db.scalar(select(Event.archived_at).where(Event.id == event_id))
    if archived_at is not None:
        raise DomainError(
            ErrorCode.EVENT_ARCHIVED_NO_NEW, "Das Ereignis ist archiviert – es kommt nichts Neues mehr dazu."
        )


async def create_event(
    db: AsyncSession,
    event_data: schemas.EventCreate,
    created_by: uuid.UUID | None = None,
    *,
    opened_by_alarm: bool = False,
) -> Event:
    """
    Create a new event, opening the station's automatic Standard-Aufträge with it.

    The templates are the whole reason this is not a two-line insert: a station
    that has switched «Sturmholz» and «Absperren» on expects them on the board
    the moment the Lage exists, not after somebody remembers to type them. One
    transaction, so a board never appears with half its standing Aufträge.

    Args:
        db: Database session
        event_data: Event creation data
        created_by: Who is opening the Lage — recorded on the auto-created Aufträge
        opened_by_alarm: No person opened it (``services/alarm_event.py``)

    Returns:
        Created event
    """
    event = Event(
        name=event_data.name,
        training_flag=event_data.training_flag,
        auto_attach_divera=event_data.auto_attach_divera if event_data.auto_attach_divera is not None else False,
        last_activity_at=datetime.now(UTC),
        opened_by_alarm=opened_by_alarm,
    )
    db.add(event)
    await db.flush()
    await auftrag_templates_crud.instantiate_auto_templates(db, event.id, created_by)
    await db.flush()
    await db.refresh(event)
    return event


async def update_event(db: AsyncSession, event_id: uuid.UUID, event_data: schemas.EventUpdate) -> Event | None:
    """
    Update an event.

    Args:
        db: Database session
        event_id: Event ID to update
        event_data: Event update data

    Returns:
        Updated event or None if not found
    """
    event = await get_event_by_id(db, event_id)
    if not event:
        return None

    update_data = event_data.model_dump(exclude_unset=True)
    for field, value in update_data.items():
        setattr(event, field, value)

    event.updated_at = datetime.now(UTC)
    await db.flush()
    await db.refresh(event)
    return event


async def archive_event(
    db: AsyncSession, event_id: uuid.UUID, *, revision: str | None = None, by: str | None = None
) -> Event | None:
    """
    Archive an event (soft delete). Idempotent — archiving twice does not move the timestamp.

    ``archived_at`` is when the Ereignis was closed, and a second archive used to overwrite it
    with "now": a double-click, a retried request or two operators on the same card silently
    rewrote history, and the archive list is sorted and read by that timestamp.

    The re-stamp is prevented by the ``archived_at IS NULL`` predicate on the UPDATE rather
    than by the read above. Postgres re-evaluates that predicate after the row lock is
    granted, so a *concurrent* second archive matches zero rows instead of overwriting the
    winner — the early return only covers the sequential case. Either way the row is re-read
    afterwards, so the caller is told the truth about when it was actually archived.

    Args:
        db: Database session
        event_id: Event ID to archive
        revision: The Restliste ``revision`` the archive dialog showed. Compared again after
            the lock: anything committed since (a new card, a late check-in) refuses the
            archive with ``event_archive_check_changed`` and the dialog checks again. None
            (older clients, scripts) archives without the comparison. These wait for the
            lock (``ensure_event_open``): a new, reopened, restored or unmerged card, an Auftrag,
            a check-in, a Pendenz and a newly raised Abholung. Other writes do not – a
            Schadenplatz-Rapport can still name material left on site, a check-out or a plain
            Verlauf line lands. An alarm attached while the archive waited refuses it with
            the same 409.
        by: Who archives, as the board names them (`Event.archived_by`). Kept with the first
            archive only, like its timestamp.

    Returns:
        Archived event (with its original timestamp if it was already archived), or None if
        not found
    """
    event = await get_event_by_id(db, event_id)
    if not event:
        return None

    if event.archived_at is not None:
        return event

    # Lock order (`crud/locking.py`): the alarm rows the purge below writes come before the
    # numbering lock – a bulk attach holds its alarms while it waits for that lock.
    from .divera import lock_divera_emergencies

    attached_query = select(DiveraEmergency.id).where(DiveraEmergency.attached_to_event_id == event_id)
    attached = set((await db.scalars(attached_query)).all())
    await lock_divera_emergencies(db, attached)
    # The lock every new card and Auftrag takes (`ensure_event_open`): one created at the same
    # moment is either committed before the archive, or sees it.
    await lock_incident_numbering(db, event_id)
    # An alarm attached in between is not locked, and the purge must not wait for it while it
    # holds the numbering lock (a bulk attach holding that alarm waits for this lock – Sol
    # review): the dialog checks again instead.
    if set((await db.scalars(attached_query)).all()) - attached:
        raise DomainError(
            ErrorCode.EVENT_ARCHIVE_CHECK_CHANGED, "Seit der Prüfung hat sich etwas geändert – bitte erneut prüfen."
        )
    # A second archive that waited here for the first finds it done: no stale-check 409.
    archived_at = await db.scalar(select(Event.archived_at).where(Event.id == event_id))
    if archived_at is not None:
        await db.refresh(event)
        return event
    if revision is not None:
        from . import feld as feld_crud

        current = await feld_crud.event_restliste(db, event_id)
        if current["revision"] != revision:
            raise DomainError(
                ErrorCode.EVENT_ARCHIVE_CHECK_CHANGED, "Seit der Prüfung hat sich etwas geändert – bitte erneut prüfen."
            )
    now = datetime.now(UTC)
    await db.execute(
        update(Event)
        .where(Event.id == event_id, Event.archived_at.is_(None))
        .values(archived_at=now, archived_by=by, updated_at=now)
    )
    # The Ereignis is closed: its Divera Rückmeldungen (personal data) go with the same commit.
    from ..services.divera_responses import purge_event

    await purge_event(db, event_id)
    if event.training_flag:
        # «Übung beendet»: its drives, ⏸, Autopilot, Automatik and check-in trickle stop too.
        from ..services.training_end import end_uebung

        await end_uebung(db, event_id)
    await db.flush()
    await db.refresh(event)
    return event


async def unarchive_event(db: AsyncSession, event_id: uuid.UUID) -> Event | None:
    """
    Unarchive an event (restore from archive).

    Args:
        db: Database session
        event_id: Event ID to unarchive

    Returns:
        Unarchived event or None if not found
    """
    event = await get_event_by_id(db, event_id)
    if not event:
        return None

    event.archived_at = None
    event.archived_by = None
    event.updated_at = datetime.now(UTC)
    await db.flush()
    await db.refresh(event)
    return event


async def delete_event(
    db: AsyncSession,
    event_id: uuid.UUID,
    current_user: User | None = None,
    request: Request | None = None,
) -> bool:
    """
    Permanently delete an event (only if archived).

    The cascade is intentional and the dialog says so ("dauerhaft", "kann nicht rückgängig
    gemacht werden", plus the incident count). What was missing is the record OF it: this is
    the most destructive operation in the application — every incident under the event, with
    its assignments, Reko- and Schadenplatz-Rapporte, status transitions and notifications —
    and it used to leave nothing behind saying it happened. Unlike an incident deletion it
    has no Undo to fall back on, so the audit entry is the only thing that can answer "the
    Ereignis from the storm week is gone, who deleted it and what went with it".

    The entry is written BEFORE the delete, while the counts can still be read, and survives
    it: ``audit_log.resource_id`` carries no foreign key, so nothing cascades into it. It is
    only flushed, not committed (``services/audit.log_action``), so the entry and the cascade
    share the single commit at the end: either the Ereignis is gone and the deletion is
    recorded exactly once, or neither happened.

    Two concurrent calls used to both pass the read below, both write that entry and both
    report success — the loser's cascade matched no rows and said so only as a SQLAlchemy
    warning. Two entries for one deletion is precisely the thing somebody would be reading
    while trying to work out what went wrong. The ``SELECT … FOR UPDATE`` — the same row-lock
    pattern as ``crud/assignments.py`` and ``crud/groups.py`` — makes the loser wait on the
    winner's row lock instead; under READ COMMITTED it re-evaluates the row once the lock is
    released, finds it deleted, and returns False. So the second caller gets an honest 404,
    with no second audit entry and no cascade running against a row that is already gone.

    Args:
        db: Database session
        event_id: Event ID to delete
        current_user: Who asked for it — recorded in the audit entry
        request: FastAPI request, for IP/user-agent capture

    Returns:
        True if deleted, False if not found

    Raises:
        DomainError: ``event_not_archived`` – the event is not archived
    """
    event = await db.scalar(select(Event).where(Event.id == event_id).with_for_update())
    if not event:
        return False

    # Require event to be archived before deletion
    if event.archived_at is None:
        raise DomainError(ErrorCode.EVENT_NOT_ARCHIVED, "Das Ereignis muss vor dem Löschen archiviert werden.")

    doomed_incidents = (
        await db.execute(select(Incident.id, Incident.title).where(Incident.event_id == event_id))
    ).all()

    await log_action(
        db=db,
        action_type="delete",
        resource_type="event",
        resource_id=event_id,
        user=current_user,
        changes={
            "name": event.name,
            "archived_at": event.archived_at.isoformat() if event.archived_at else None,
            "incident_count": len(doomed_incidents),
            # Titles as well as ids: after the cascade the ids resolve to nothing, and
            # "Wasser im Keller, Hauptstrasse 4" is what somebody will be asking about.
            "incidents": [{"id": str(row.id), "title": row.title} for row in doomed_incidents],
        },
        request=request,
    )

    await purge_events(db, [event_id])
    # Their photo files, once the delete stands: each Einsatz has a directory of its own.
    after_commit(db, photo_storage.delete_incident_photos, [row.id for row in doomed_incidents])
    return True


async def purge_events(db: AsyncSession, event_ids: Collection[uuid.UUID]) -> None:
    """Delete these Ereignisse with everything under them, at once (no flush is pending after
    it). The caller holds their rows: ``delete_event`` the one it checked, the demo's reclaim
    all of ``lock_events_for_delete``.

    Their print jobs go with them. The foreign keys only set NULL, which left a queued slip to
    print for an Ereignis that is gone, and kept its crew, Feld link and Feld-Code in the
    queue. A job not yet claimed is cancelled: the print agent takes a vanished job as «not
    ours» (404 on claim). One it claimed already still prints; its report then gets a 404.
    """
    doomed = select(Incident.id).where(Incident.event_id.in_(event_ids))
    await db.execute(delete(PrintJob).where(or_(PrintJob.event_id.in_(event_ids), PrintJob.incident_id.in_(doomed))))

    # One statement, and the database removes the rows under each Ereignis: every foreign key
    # on the way down is ON DELETE CASCADE (its Einsätze with their assignments, Rapporte and
    # transitions, its Aufträge, its attendance, its journal). `session.delete(event)` loaded
    # four relations of each Einsatz and deleted row by row: the time grew with the Einsätze,
    # under the row lock of the Ereignis.
    await db.execute(delete(Event).where(Event.id.in_(event_ids)))


async def get_event_incident_counts_batch(db: AsyncSession, event_ids: list[uuid.UUID]) -> dict[uuid.UUID, int]:
    """
    Get incident counts for multiple events in a single query, without deleted and merged
    (soft-deleted) Einsätze – the number the board shows.

    Args:
        db: Database session
        event_ids: List of event IDs

    Returns:
        Dictionary mapping event_id to incident count
    """
    if not event_ids:
        return {}

    query = (
        select(Incident.event_id, func.count(Incident.id).label("incident_count"))
        .where(Incident.event_id.in_(event_ids), Incident.deleted_at.is_(None))
        .group_by(Incident.event_id)
    )
    result = await db.execute(query)

    # Create map with default count of 0 for events with no incidents
    counts_map: dict[uuid.UUID, int] = dict.fromkeys(event_ids, 0)
    for row in result:
        counts_map[row.event_id] = row.incident_count

    return counts_map


async def get_event_alarm_counts_batch(db: AsyncSession, event_ids: Collection[uuid.UUID]) -> dict[uuid.UUID, int]:
    """Per Ereignis, its real alarms whose card stands on the board. An Ereignis without one is absent."""
    rows = await db.execute(
        select(DiveraEmergency.attached_to_event_id, func.count(DiveraEmergency.id))
        .join(Incident, Incident.id == DiveraEmergency.created_incident_id)
        .where(
            DiveraEmergency.attached_to_event_id.in_(event_ids),
            DiveraEmergency.is_training.is_(False),
            # A card merged into another one is soft-deleted, its alarm is still on the board.
            or_(Incident.deleted_at.is_(None), Incident.merged_into_id.is_not(None)),
        )
        .group_by(DiveraEmergency.attached_to_event_id)
    )
    return {event_id: count for event_id, count in rows if event_id is not None}


async def update_event_activity(db: AsyncSession, event_id: uuid.UUID) -> None:
    """
    Update last_activity_at timestamp for an event.

    This should be called whenever an incident in the event is modified.

    Flushes only — the calling operation owns the single commit, so a crash
    mid-operation can't leave a half-committed status change (audit H3).

    Args:
        db: Database session
        event_id: Event ID to update
    """
    await db.execute(update(Event).where(Event.id == event_id).values(last_activity_at=datetime.now(UTC)))
    await db.flush()
