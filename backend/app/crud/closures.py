"""Sperrungen on the Lagekarte (block 31 C): list, set, re-word and remove a point per Ereignis.

An archived Ereignis takes no new Sperrung and no change (409 ``event_archived``), like its
assignments. Every write goes into the audit log; the route broadcasts ``closure_update``.
"""

import uuid

from fastapi import Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..models import Closure, Event, User
from ..services.audit import log_action
from ..utils.error_codes import DomainError, ErrorCode


async def list_for_event(db: AsyncSession, event_id: uuid.UUID) -> list[Closure]:
    """The Ereignis's Sperrungen, oldest first (the order they were set)."""
    rows = await db.scalars(
        select(Closure).where(Closure.event_id == event_id).order_by(Closure.created_at, Closure.id)
    )
    return list(rows)


async def _open_event(db: AsyncSession, event_id: uuid.UUID) -> Event | None:
    event = await db.get(Event, event_id)
    if event is not None and event.archived_at is not None:
        raise DomainError(ErrorCode.EVENT_ARCHIVED, "Das Ereignis ist archiviert – die Karte ändert sich nicht mehr.")
    return event


async def create(
    db: AsyncSession,
    *,
    event_id: uuid.UUID,
    latitude: float,
    longitude: float,
    text: str,
    user: User,
    request: Request | None,
) -> Closure | None:
    """A new Sperrung. None when the Ereignis does not exist (the route answers 404)."""
    if await _open_event(db, event_id) is None:
        return None
    row = Closure(event_id=event_id, latitude=latitude, longitude=longitude, text=text, created_by=user.id)
    db.add(row)
    await db.flush()
    await log_action(
        db=db,
        action_type="create",
        resource_type="closure",
        resource_id=row.id,
        user=user,
        changes={"event_id": str(event_id), "text": text, "latitude": latitude, "longitude": longitude},
        request=request,
    )
    await db.refresh(row)
    return row


async def update_text(
    db: AsyncSession, closure_id: uuid.UUID, text: str, user: User, request: Request | None
) -> Closure | None:
    """«Text ändern». None when the Sperrung is gone."""
    row = await db.get(Closure, closure_id)
    if row is None:
        return None
    await _open_event(db, row.event_id)
    before = row.text
    row.text = text
    await db.flush()
    await log_action(
        db=db,
        action_type="update",
        resource_type="closure",
        resource_id=row.id,
        user=user,
        changes={"text": {"before": before, "after": text}},
        request=request,
    )
    return row


async def remove(db: AsyncSession, closure_id: uuid.UUID, user: User, request: Request | None) -> Closure | None:
    """«Entfernen». Returns the deleted row (for the broadcast), None when it was gone."""
    row = await db.get(Closure, closure_id)
    if row is None:
        return None
    await _open_event(db, row.event_id)
    await db.delete(row)
    await db.flush()
    await log_action(
        db=db,
        action_type="delete",
        resource_type="closure",
        resource_id=row.id,
        user=user,
        changes={"event_id": str(row.event_id), "text": row.text},
        request=request,
    )
    return row
