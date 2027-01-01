"""Divera emergency CRUD operations."""

from collections.abc import Iterable
from datetime import UTC, datetime
from typing import Any, NamedTuple
from uuid import UUID

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from .. import models, schemas
from ..schemas.divera import alarm_version
from ..utils.error_codes import DomainError, ErrorCode


async def create_divera_emergency(
    db: AsyncSession,
    payload: schemas.DiveraWebhookPayload,
) -> models.DiveraEmergency:
    """
    Create a new Divera emergency from webhook payload.

    Args:
        db: Database session
        payload: Validated Divera webhook payload

    Returns:
        Created DiveraEmergency instance

    Raises:
        IntegrityError: If divera_id already exists (duplicate webhook)
    """
    emergency = models.DiveraEmergency(
        divera_id=payload.id,
        divera_number=payload.number,
        source="divera",
        source_id=str(payload.id),
        title=payload.title,
        text=payload.text,
        address=payload.address,
        latitude=payload.lat,
        longitude=payload.lng,
        ts_update=payload.version,
        # Note: priority is inferred from title/text when creating incidents
        raw_payload_json=payload.model_dump(),
    )

    db.add(emergency)
    await db.flush()
    await db.refresh(emergency)

    return emergency


async def create_alarm_emergency(
    db: AsyncSession,
    alarm: schemas.AlarmIn,
) -> models.DiveraEmergency:
    """Create a pool alarm from the generic webhook (POST /api/alarms).

    Raises:
        IntegrityError: If (source, source_id) already exists (concurrent redelivery)
    """
    emergency = models.DiveraEmergency(
        divera_id=None,
        divera_number=alarm.number,
        source=alarm.source,
        source_id=alarm.source_id,
        title=alarm.title,
        text=alarm.text,
        address=alarm.address,
        latitude=alarm.lat,
        longitude=alarm.lng,
        # mode="json", not the default: the payload now carries `started_at`, and a raw
        # datetime is not JSON-serialisable — psycopg's JSONB encoder raises and the whole
        # alarm 500s. Everything in here has to survive a round trip through the column.
        raw_payload_json=alarm.model_dump(mode="json"),
    )

    db.add(emergency)
    await db.flush()
    await db.refresh(emergency)

    return emergency


async def get_emergency_by_source(
    db: AsyncSession,
    source: str,
    source_id: str,
) -> models.DiveraEmergency | None:
    """Get a pool alarm by its provider-neutral identity (for deduplication)."""
    result = await db.execute(
        select(models.DiveraEmergency)
        .where(models.DiveraEmergency.source == source)
        .where(models.DiveraEmergency.source_id == source_id)
    )
    return result.scalar_one_or_none()


async def get_divera_emergency_by_id(
    db: AsyncSession,
    emergency_id: UUID,
) -> models.DiveraEmergency | None:
    """Get Divera emergency by UUID."""
    result = await db.execute(select(models.DiveraEmergency).where(models.DiveraEmergency.id == emergency_id))
    return result.scalar_one_or_none()


async def lock_divera_emergency(
    db: AsyncSession,
    emergency_id: UUID,
) -> models.DiveraEmergency | None:
    """Get a Divera emergency with a row lock (`SELECT … FOR UPDATE`) held to the next commit.

    The attach paths read `attached_to_event_id`, create an incident, and only then write the
    link. Without the lock two attaches of the same alarm (a double click, two operators, the
    auto-attach next to a manual one) both read "not attached here" and each created an
    incident — two cards for one call. With it the second waits for the first's commit and
    then sees the link. `populate_existing` because the row may already sit in the session's
    identity map from an earlier read, and a stale copy would defeat the point.

    ⚠️ The lock ends at the first commit, so incident and link must land in the SAME commit –
    the request's; nothing between this call and `attach_emergency_to_event` may commit.
    """
    result = await db.execute(
        select(models.DiveraEmergency)
        .where(models.DiveraEmergency.id == emergency_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return result.scalar_one_or_none()


async def lock_divera_emergencies(db: AsyncSession, emergency_ids: Iterable[UUID]) -> None:
    """Row-lock several alarms in ascending id order, held to the next commit (a bulk attach).

    Taken before the first card: a card's INSERT takes the Ereignis' numbering lock, and a
    single attach holds its alarm while it waits for that lock. A bulk attach that took its
    alarms one by one held the numbering lock while it waited for such an alarm – a deadlock.
    Outside a savepoint, so a failed alarm's rollback keeps the others locked. One query: Postgres
    locks the rows as the sort hands them out.
    """
    await db.execute(
        select(models.DiveraEmergency.id)
        .where(models.DiveraEmergency.id.in_(list(emergency_ids)))
        .order_by(models.DiveraEmergency.id)
        .with_for_update()
    )


#: Ids per query: asyncpg takes at most 32767 bind parameters.
_KNOWN_IDS_CHUNK = 5000


async def known_divera_ids(db: AsyncSession, divera_ids: Iterable[int]) -> set[int]:
    """Which of these Divera ids are in the pool already – one query per 5000 ids of a poll."""
    ids = list(divera_ids)
    known: set[int] = set()
    for start in range(0, len(ids), _KNOWN_IDS_CHUNK):
        rows = await db.scalars(
            select(models.DiveraEmergency.divera_id).where(
                models.DiveraEmergency.divera_id.in_(ids[start : start + _KNOWN_IDS_CHUNK])
            )
        )
        known.update(divera_id for divera_id in rows.all() if divera_id is not None)
    return known


def newest_version(ts_update: int | None, raw: dict[str, Any] | None) -> int | None:
    """The newest version the pool has of an alarm. A row stored without the column has it in its payload."""
    return ts_update if ts_update is not None else alarm_version((raw or {}).get("ts_update"))


class PoolVersion(NamedTuple):
    """What the pool holds of an alarm, to tell whether a repeat brings anything."""

    address: str | None
    has_pin: bool  # a place on the map (``divera_intake.pin``)
    version: int | None


async def pool_versions(db: AsyncSession, divera_ids: Iterable[int]) -> dict[int, PoolVersion]:
    """Per Divera id in the pool, its version there – one query per 5000 ids of a poll."""
    alarm = models.DiveraEmergency
    ids = list(divera_ids)
    versions: dict[int, PoolVersion] = {}
    for start in range(0, len(ids), _KNOWN_IDS_CHUNK):
        rows = await db.execute(
            select(
                alarm.divera_id, alarm.address, alarm.latitude, alarm.longitude, alarm.ts_update, alarm.raw_payload_json
            ).where(alarm.divera_id.in_(ids[start : start + _KNOWN_IDS_CHUNK]))
        )
        for divera_id, address, lat, lng, ts_update, raw in rows:
            has_pin = lat is not None and lng is not None and not (lat == 0 and lng == 0)
            versions[divera_id] = PoolVersion(address, has_pin, newest_version(ts_update, raw))
    return versions


async def get_divera_emergency_by_divera_id(
    db: AsyncSession,
    divera_id: int,
) -> models.DiveraEmergency | None:
    """Get Divera emergency by Divera's internal ID (for deduplication)."""
    result = await db.execute(select(models.DiveraEmergency).where(models.DiveraEmergency.divera_id == divera_id))
    return result.scalar_one_or_none()


async def get_divera_emergencies(
    db: AsyncSession,
    attached: bool | None = None,
    event_id: UUID | None = None,
    include_archived: bool = False,
    skip: int = 0,
    limit: int = 100,
) -> list[models.DiveraEmergency]:
    """
    Get list of Divera emergencies with filters.

    Args:
        db: Database session
        attached: Filter by attachment status (None = all, True = attached, False = unattached)
        event_id: Filter by specific event ID
        include_archived: Include archived emergencies
        skip: Pagination offset
        limit: Max results

    Returns:
        List of DiveraEmergency instances
    """
    query = select(models.DiveraEmergency)

    # Filter by attachment status
    if attached is True:
        query = query.where(models.DiveraEmergency.attached_to_event_id.is_not(None))
    elif attached is False:
        query = query.where(models.DiveraEmergency.attached_to_event_id.is_(None))

    # Filter by specific event
    if event_id is not None:
        query = query.where(models.DiveraEmergency.attached_to_event_id == event_id)

    # Filter archived
    if not include_archived:
        query = query.where(models.DiveraEmergency.is_archived.is_(False))

    # Order by received time (newest first)
    query = query.order_by(models.DiveraEmergency.received_at.desc())

    # Pagination
    query = query.offset(skip).limit(limit)

    result = await db.execute(query)
    return list(result.scalars().all())


async def count_divera_emergencies(
    db: AsyncSession,
    attached: bool | None = None,
    event_id: UUID | None = None,
    include_archived: bool = False,
) -> int:
    """Count Divera emergencies with filters."""
    query = select(func.count()).select_from(models.DiveraEmergency)

    # Apply same filters as get_divera_emergencies
    if attached is True:
        query = query.where(models.DiveraEmergency.attached_to_event_id.is_not(None))
    elif attached is False:
        query = query.where(models.DiveraEmergency.attached_to_event_id.is_(None))

    if event_id is not None:
        query = query.where(models.DiveraEmergency.attached_to_event_id == event_id)

    if not include_archived:
        query = query.where(models.DiveraEmergency.is_archived.is_(False))

    result = await db.execute(query)
    return result.scalar_one()


async def attach_emergency_to_event(
    db: AsyncSession,
    emergency_id: UUID,
    event_id: UUID,
    incident_id: UUID | None = None,
) -> models.DiveraEmergency:
    """
    Attach a Divera emergency to an Event (and optionally link created Incident).

    Allows re-attachment to different events - each attachment creates a new incident.

    Args:
        db: Database session
        emergency_id: Divera emergency UUID
        event_id: Event UUID to attach to
        incident_id: Optional UUID of created Incident

    Returns:
        Updated DiveraEmergency instance

    Raises:
        ValueError: If emergency not found
    """
    emergency = await get_divera_emergency_by_id(db, emergency_id)
    if not emergency:
        raise DomainError(ErrorCode.ALARM_NOT_FOUND, "Divera-Alarm nicht gefunden", status_code=404)

    # Allow re-attachment - update to new event and incident
    await db.execute(
        update(models.DiveraEmergency)
        .where(models.DiveraEmergency.id == emergency_id)
        .values(
            attached_to_event_id=event_id,
            attached_at=datetime.now(UTC),
            created_incident_id=incident_id,
        )
    )
    await db.flush()
    await db.refresh(emergency)

    return emergency


async def detach_emergency(db: AsyncSession, emergency: models.DiveraEmergency) -> None:
    """Put an alarm back into the pool: no Ereignis, no card. The caller holds the row lock
    (``lock_divera_emergency``) and has dealt with the card."""
    emergency.attached_to_event_id = None
    emergency.attached_at = None
    emergency.created_incident_id = None
    await db.flush()


async def archive_divera_emergency(
    db: AsyncSession,
    emergency_id: UUID,
) -> models.DiveraEmergency:
    """Archive a Divera emergency (soft delete)."""
    emergency = await get_divera_emergency_by_id(db, emergency_id)
    if not emergency:
        raise DomainError(ErrorCode.ALARM_NOT_FOUND, "Divera-Alarm nicht gefunden", status_code=404)

    await db.execute(
        update(models.DiveraEmergency)
        .where(models.DiveraEmergency.id == emergency_id)
        .values(
            is_archived=True,
            archived_at=datetime.now(UTC),
        )
    )
    await db.flush()
    await db.refresh(emergency)

    return emergency
