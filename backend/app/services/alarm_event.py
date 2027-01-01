"""Which Ereignis an alarm goes to, and the Ereignis an alarm opens itself.

A real alarm joins the running Ereignis (``running_event``): open, no Übung, takes alarms, active in
the last ``EVENT_ACTIVE_FOR``. Without one it opens an Ereignis (``open_event``) – during an Übung
too. One that an alarm opened and nobody touched goes to the archive by itself
(``archive_untouched``, hourly from ``background/untouched_events.py``).

``takeable_alarms`` / ``take_alarms``: a person opens a new Ereignis while fresh alarms stand on
another one, and takes them along.
"""

import logging
import uuid
from collections.abc import Collection
from datetime import UTC, datetime

from fastapi import Request
from sqlalchemy import ColumnElement, and_, exists, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute, aliased

from .. import models, schemas
from ..config import settings
from ..crud import divera as divera_crud
from ..crud import events as events_crud
from ..crud import incidents as incidents_crud
from ..crud.locking import lock_event_opening, lock_incident
from ..database import after_commit
from ..environment import ROLE_STANDBY, deployment_role
from ..schemas.events import EVENT_ACTIVE_FOR
from ..websocket_manager import broadcast_divera_responses_update, broadcast_event_update, broadcast_incident_update
from .kp_front_handoff import alarm_sent_at
from .rapport_rows import LOCAL_TZ

logger = logging.getLogger(__name__)

_MONTHS = (
    "Januar",
    "Februar",
    "März",
    "April",
    "Mai",
    "Juni",
    "Juli",
    "August",
    "September",
    "Oktober",
    "November",
    "Dezember",
)
#: The longest Einsatzart the name of an Ereignis takes over.
_NAME_MAX = 60


async def running_event(db: AsyncSession) -> uuid.UUID | None:
    """The newest Ereignis that takes alarms now."""
    event_id: uuid.UUID | None = await db.scalar(
        select(models.Event.id)
        .where(
            models.Event.auto_attach_divera.is_(True),
            models.Event.training_flag.is_(False),
            models.Event.archived_at.is_(None),
            models.Event.last_activity_at > datetime.now(UTC) - EVENT_ACTIVE_FOR,
        )
        .order_by(models.Event.created_at.desc())
        .limit(1)
    )
    return event_id


async def open_event(db: AsyncSession, emergency: models.DiveraEmergency) -> uuid.UUID | None:
    """Open an Ereignis for this alarm; the caller holds the alarm's row lock and attaches it.

    None on a standby box (the hosted board opens it, and the two would not be the same one) and on
    the public demo (an Ereignis there belongs to a visitor). Flushes; the caller commits.
    """
    if settings.demo_mode or deployment_role() == ROLE_STANDBY:
        return None
    await lock_event_opening(db)
    # Another alarm may have opened one while this one waited.
    if (running := await running_event(db)) is not None:
        return running
    event = await events_crud.create_event(
        db, schemas.EventCreate(name=event_name(emergency), auto_attach_divera=True), opened_by_alarm=True
    )
    logger.info("Alarm %s opened Ereignis %s", emergency.id, event.id)
    return event.id


def event_name(emergency: models.DiveraEmergency) -> str:
    """«Elementarereignis, 1. Januar»: the Einsatzart (an alarm title is «Einsatzart, street») and
    the day of the alarm at the station."""
    day = (alarm_sent_at(emergency) or datetime.now(UTC)).astimezone(LOCAL_TZ)
    what = emergency.title.partition(",")[0].strip() or "Alarm"
    if len(what) > _NAME_MAX:
        what = what[: _NAME_MAX - 1].rstrip() + "…"
    return f"{what}, {day.day}. {_MONTHS[day.month - 1]}"


def _by_a_person(resource_type: str, resource_id: InstrumentedAttribute[uuid.UUID]) -> ColumnElement[bool]:
    """Somebody signed in changed this row (making it does not count)."""
    return exists().where(
        models.AuditLog.resource_type == resource_type,
        models.AuditLog.resource_id == resource_id,
        models.AuditLog.user_id.is_not(None),
        models.AuditLog.action_type != "create",
    )


def _worked_on() -> ColumnElement[bool]:
    """Somebody has worked on this card, at the KP or in the field."""
    folded = aliased(models.Incident)
    return or_(
        models.Incident.status != "incoming",
        models.Incident.group_id.is_not(None),
        *(
            exists().where(model.incident_id == models.Incident.id)
            for model in (
                models.IncidentAssignment,
                models.PlannedAssignment,
                models.RekoReport,
                models.SchadenplatzReport,
                models.IncidentFieldMessage,
                models.FieldRequest,
            )
        ),
        exists().where(models.JournalEntry.incident_id == models.Incident.id, models.JournalEntry.kind == "manual"),
        exists().where(folded.merged_into_id == models.Incident.id),
        _by_a_person("incident", models.Incident.id),
    )


def _takeable(now: datetime) -> ColumnElement[bool]:
    return and_(
        models.DiveraEmergency.is_training.is_(False),
        models.DiveraEmergency.is_archived.is_(False),
        models.DiveraEmergency.received_at > now - EVENT_ACTIVE_FOR,
        models.Event.archived_at.is_(None),
        models.Incident.event_id == models.Event.id,
        models.Incident.deleted_at.is_(None),
        ~_worked_on(),
    )


async def takeable_alarms(db: AsyncSession) -> list[schemas.TakeableAlarms]:
    """The fresh alarms on open Ereignisse whose card nobody has worked on, per Ereignis."""
    rows = await db.execute(
        select(models.Event.id, models.Event.name, models.DiveraEmergency.id, models.Incident)
        .join(models.DiveraEmergency, models.DiveraEmergency.attached_to_event_id == models.Event.id)
        .join(models.Incident, models.Incident.id == models.DiveraEmergency.created_incident_id)
        .where(_takeable(datetime.now(UTC)))
        .order_by(models.Event.created_at.desc(), models.Incident.created_at, models.Incident.id)
    )
    offers: dict[uuid.UUID, schemas.TakeableAlarms] = {}
    for event_id, event_name_, alarm_id, card in rows.tuples():
        offer = offers.setdefault(
            event_id, schemas.TakeableAlarms(event_id=event_id, event_name=event_name_, alarms=[])
        )
        offer.alarms.append(schemas.TakeableAlarm(alarm_id=alarm_id, title=card.title, address=card.location_address))
    return list(offers.values())


async def lock_takeable(db: AsyncSession, alarm_ids: Collection[uuid.UUID]) -> list[uuid.UUID]:
    """Lock these alarms and their cards (``crud/locking.py``: before the new Ereignis) and answer
    the ones that may still move, oldest card first: somebody may have started on one meanwhile."""
    if not alarm_ids:
        return []
    await divera_crud.lock_divera_emergencies(db, alarm_ids)
    alarm = models.DiveraEmergency
    cards = await db.scalars(select(alarm.created_incident_id).where(alarm.id.in_(alarm_ids)))
    for card_id in sorted(card_id for card_id in cards if card_id is not None):
        await lock_incident(db, card_id, folded_away=True)
    takeable = await db.scalars(
        select(alarm.id)
        .join(models.Incident, models.Incident.id == alarm.created_incident_id)
        .join(models.Event, models.Event.id == alarm.attached_to_event_id)
        .where(alarm.id.in_(alarm_ids), _takeable(datetime.now(UTC)))
        .order_by(models.Incident.created_at, models.Incident.id)
    )
    return list(takeable)


async def take_alarms(
    db: AsyncSession, event_id: uuid.UUID, alarm_ids: Collection[uuid.UUID], *, user: models.User, request: Request
) -> None:
    """Move the alarms of ``lock_takeable`` to a new Ereignis: each gets its card there, with the
    time it came in, and the card on the other Ereignis goes. Flushes; the caller commits."""
    from .alarm_attach import attach

    left: list[uuid.UUID] = []
    for alarm_id in alarm_ids:
        emergency = await divera_crud.lock_divera_emergency(db, alarm_id)
        if emergency is None or emergency.created_incident_id is None:
            continue
        old = await db.get_one(models.Incident, emergency.created_incident_id)
        attached = await attach(db, emergency, event_id, actor=user, request=request, touch_event=False)
        attached.incident.created_at = old.created_at
        left.append(old.id)
    # The cards go last: each stamps its Ereignis row, and that lock is the last in the order.
    for card_id in left:
        await incidents_crud.delete_incident(db, card_id, user, request)
        after_commit(db, broadcast_incident_update, {"id": str(card_id)}, "delete")
    await db.flush()


def _touched() -> ColumnElement[bool]:
    """Somebody did something in this Ereignis that is still there: it has to be closed by hand."""
    event_id = models.Event.id
    return or_(
        _by_a_person("event", event_id),
        *(
            exists().where(model.event_id == event_id)
            for model in (models.EventAttendance, models.EventSpecialFunction, models.Closure, models.FeldDeviceClaim)
        ),
        exists().where(models.JournalEntry.event_id == event_id, models.JournalEntry.kind == "manual"),
        exists().where(models.PrintJob.event_id == event_id, models.PrintJob.job_type == "qr_code"),
        exists().where(
            models.IncidentGroup.event_id == event_id,
            or_(models.IncidentGroup.created_by.is_not(None), _by_a_person("incident_group", models.IncidentGroup.id)),
        ),
        exists().where(
            models.Incident.event_id == event_id,
            models.Incident.deleted_at.is_(None),
            or_(
                # Typed in or reported by phone, not an alarm.
                models.Incident.source_ref.is_(None) & models.Incident.created_by.is_not(None),
                models.Incident.source == "intake",
                _worked_on(),
            ),
        ),
    )


def _untouched(now: datetime) -> ColumnElement[bool]:
    return and_(
        models.Event.opened_by_alarm.is_(True), models.Event.last_activity_at <= now - EVENT_ACTIVE_FOR, ~_touched()
    )


async def archive_untouched(db: AsyncSession) -> int:
    """Archive the Ereignisse an alarm opened and nobody touched, once they are no longer running.
    One transaction per Ereignis; commits."""
    now = datetime.now(UTC)
    found = (await db.scalars(select(models.Event.id).where(models.Event.archived_at.is_(None), _untouched(now)))).all()
    archived = 0
    for event_id in found:
        await events_crud.archive_event(db, event_id)
        # Under the archive's locks: somebody may have started on it since the look above.
        if await db.scalar(select(models.Event.id).where(models.Event.id == event_id, _untouched(now))) is None:
            await db.rollback()
            continue
        after_commit(db, broadcast_event_update, event_id)
        after_commit(db, broadcast_divera_responses_update, {event_id}, set())
        await db.commit()  # the job owns the transaction
        archived += 1
    return archived
