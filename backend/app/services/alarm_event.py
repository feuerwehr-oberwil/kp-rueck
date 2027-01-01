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
from sqlalchemy import ColumnElement, and_, exists, func, or_, select, tuple_, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute, aliased

from .. import models, schemas
from ..config import settings
from ..crud import divera as divera_crud
from ..crud import events as events_crud
from ..crud.locking import lock_event_opening, lock_incident, lock_incident_numbering
from ..database import after_commit
from ..environment import ROLE_STANDBY, deployment_role
from ..schemas.events import EVENT_ACTIVE_FOR
from ..websocket_manager import broadcast_divera_responses_update, broadcast_event_update, broadcast_incident_update
from . import incident_display
from .audit import log_action
from .gps_automation import GPS_SYSTEM_USER_ID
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
#: The audit action of a card that moved to another Ereignis.
MOVED_ACTION = "moved_event"
#: The longest Einsatzart the name of an Ereignis takes over.
_NAME_MAX = 60


def _running(now: datetime) -> ColumnElement[bool]:
    return and_(
        models.Event.training_flag.is_(False),
        models.Event.archived_at.is_(None),
        events_crud.active_at() > now - EVENT_ACTIVE_FOR,
    )


async def running_event(db: AsyncSession) -> uuid.UUID | None:
    """The newest Ereignis that takes alarms now."""
    event_id: uuid.UUID | None = await db.scalar(
        select(models.Event.id)
        .where(models.Event.auto_attach_divera.is_(True), _running(datetime.now(UTC)))
        .order_by(models.Event.created_at.desc())
        .limit(1)
    )
    return event_id


async def open_event(db: AsyncSession, emergency: models.DiveraEmergency) -> uuid.UUID | None:
    """Open an Ereignis for this alarm; the caller holds the alarm's row lock and attaches it.

    None while the only running Ereignisse take no alarms by themselves (that was somebody's choice),
    on a standby box (the hosted board opens it, and the two would not be the same one) and on the
    public demo (an Ereignis there belongs to a visitor). Flushes; the caller commits.
    """
    if settings.demo_mode or deployment_role() == ROLE_STANDBY:
        return None
    await lock_event_opening(db)
    # Another alarm may have opened one while this one waited.
    if (running := await running_event(db)) is not None:
        return running
    if await db.scalar(select(models.Event.id).where(_running(datetime.now(UTC))).limit(1)) is not None:
        return None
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
    """Somebody signed in changed this row. Making it and moving it to another Ereignis do not count."""
    return exists().where(
        models.AuditLog.resource_type == resource_type,
        models.AuditLog.resource_id == resource_id,
        models.AuditLog.user_id != GPS_SYSTEM_USER_ID,
        models.AuditLog.action_type.not_in(("create", MOVED_ACTION)),
    )


def _worked_on() -> ColumnElement[bool]:
    """Somebody has worked on this card, at the KP or in the field."""
    folded = aliased(models.Incident)
    return or_(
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
        # Without a user: a crew moved it on /feld.
        exists().where(
            models.StatusTransition.incident_id == models.Incident.id,
            models.StatusTransition.user_id.is_distinct_from(GPS_SYSTEM_USER_ID),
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
        models.Incident.status == "incoming",
        ~_worked_on(),
    )


async def takeable_alarms(db: AsyncSession) -> list[schemas.TakeableAlarms]:
    """The fresh alarms on open Ereignisse whose card nobody has worked on, per Ereignis."""
    now = datetime.now(UTC)
    rows = await db.execute(
        select(models.Event.id, models.Event.name, models.DiveraEmergency, models.Incident)
        .join(models.DiveraEmergency, models.DiveraEmergency.attached_to_event_id == models.Event.id)
        .join(models.Incident, models.Incident.id == models.DiveraEmergency.created_incident_id)
        .where(_takeable(now))
        .order_by(models.Event.created_at.desc(), models.Incident.created_at, models.Incident.id)
    )
    offers: dict[uuid.UUID, schemas.TakeableAlarms] = {}
    for event_id, event_name_, alarm, card in rows.tuples():
        # An old alarm can have come in only now: its sender's time counts.
        if (sent_at := alarm_sent_at(alarm)) is not None and sent_at <= now - EVENT_ACTIVE_FOR:
            continue
        offer = offers.setdefault(
            event_id, schemas.TakeableAlarms(event_id=event_id, event_name=event_name_, alarms=[])
        )
        offer.alarms.append(schemas.TakeableAlarm(alarm_id=alarm.id, title=card.title, address=card.location_address))
    return list(offers.values())


async def lock_takeable(db: AsyncSession, offers: Collection[schemas.TakeAlarms]) -> list[uuid.UUID]:
    """Lock these alarms and their cards (``crud/locking.py``: before the new Ereignis) and answer
    the ones that may still move, oldest card first: somebody may have started on one meanwhile, or
    another desk may have moved it."""
    stood_on = {(alarm_id, offer.event_id) for offer in offers for alarm_id in offer.alarm_ids}
    if not stood_on:
        return []
    alarm_ids = {alarm_id for alarm_id, _ in stood_on}
    await divera_crud.lock_divera_emergencies(db, alarm_ids)
    alarm = models.DiveraEmergency
    cards = select(alarm.created_incident_id).where(alarm.id.in_(alarm_ids))
    # With the cards that are flagged as a duplicate of one: the move takes that flag off.
    touched = select(models.Incident.id).where(
        or_(models.Incident.id.in_(cards), models.Incident.possible_duplicate_of_id.in_(cards))
    )
    for card_id in sorted(await db.scalars(touched)):
        await lock_incident(db, card_id, folded_away=True)
    takeable = await db.scalars(
        select(alarm.id)
        .join(models.Incident, models.Incident.id == alarm.created_incident_id)
        .join(models.Event, models.Event.id == alarm.attached_to_event_id)
        .where(tuple_(alarm.id, alarm.attached_to_event_id).in_(stood_on), _takeable(datetime.now(UTC)))
        .order_by(models.Incident.created_at, models.Incident.id)
    )
    return list(takeable)


async def take_alarms(
    db: AsyncSession, event: models.Event, alarm_ids: Collection[uuid.UUID], *, user: models.User, request: Request
) -> None:
    """Move the alarms of ``lock_takeable`` to a new Ereignis. The card itself moves, with all that is
    on it, and gets the next number there; both Verläufe say so. Flushes; the caller commits."""
    from .alarm_attach import announce_link_change

    if not alarm_ids:
        return
    await lock_incident_numbering(db, event.id)
    last_number = await db.scalar(select(func.max(models.Incident.number)).where(models.Incident.event_id == event.id))
    moved: dict[uuid.UUID, models.Incident] = {}
    for number, alarm_id in enumerate(alarm_ids, start=(last_number or 0) + 1):
        alarm = await db.get_one(models.DiveraEmergency, alarm_id, populate_existing=True)
        card = await db.get_one(models.Incident, alarm.created_incident_id, populate_existing=True)
        source = await db.get_one(models.Event, card.event_id)
        card.event_id, card.number, card.position = event.id, number, 0
        moved[card.id] = card
        await divera_crud.attach_emergency_to_event(db, alarm_id, event.id, card.id)
        _log_move(db, card, source, event, user)
        await log_action(
            db=db,
            action_type=MOVED_ACTION,
            resource_type="incident",
            resource_id=card.id,
            user=user,
            changes={"from_event_id": str(source.id), "to_event_id": str(event.id)},
            request=request,
        )
        announce_link_change(db, source.id, None)
        announce_link_change(db, event.id, card.id)
        after_commit(db, broadcast_event_update, source.id)
    # «Mögliches Duplikat» only says something about two cards of one Ereignis.
    flag = models.Incident.possible_duplicate_of_id
    await db.execute(
        update(models.Incident)
        .where(
            or_(models.Incident.id.in_(moved) & flag.not_in(moved), models.Incident.id.not_in(moved) & flag.in_(moved))
        )
        .values(possible_duplicate_of_id=None)
        .execution_options(synchronize_session=False)
    )
    await db.execute(
        update(models.Notification).where(models.Notification.incident_id.in_(moved)).values(event_id=event.id)
    )
    for card in moved.values():
        await db.refresh(card)
        shown = await incident_display.incident_with_display(db, card)
        after_commit(db, broadcast_incident_update, shown.model_dump(mode="json"), "update")


def _log_move(
    db: AsyncSession, card: models.Incident, source: models.Event, target: models.Event, user: models.User
) -> None:
    """The move in both Verläufe. The line of the old one names the card and does not link to it."""
    author = (user.display_name or user.username)[:100]
    for event_id, incident_id, action, other in (
        (source.id, None, "moved_to", target.name),
        (target.id, card.id, "moved_from", source.name),
    ):
        db.add(
            models.JournalEntry(
                event_id=event_id,
                incident_id=incident_id,
                kind="incident",
                data={"action": action, "title": card.location_address or card.title, "other_event": other},
                author_name=author,
                created_by=user.id,
            )
        )


def _used() -> ColumnElement[bool]:
    """Somebody did something in this Ereignis besides its cards."""
    event_id = models.Event.id
    return or_(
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
    )


def _touched() -> ColumnElement[bool]:
    """Somebody did something in this Ereignis, also if the card is deleted by now: it has to be
    closed by hand."""
    return or_(
        _by_a_person("event", models.Event.id),
        _used(),
        exists().where(
            models.Incident.event_id == models.Event.id,
            or_(
                # Typed in or reported by phone, not an alarm.
                models.Incident.source_ref.is_(None) & models.Incident.created_by.is_not(None),
                models.Incident.source == "intake",
                _worked_on(),
            ),
        ),
    )


async def close_if_emptied(db: AsyncSession, event_id: uuid.UUID, alarm: models.DiveraEmergency, *, by: str) -> bool:
    """Archive the Ereignis that this alarm opened, once the alarm is taken off it again and nothing
    else is there: the next call would stand under its name. One with a name of its own stays.
    Flushes; the caller commits."""
    empty = select(models.Event.id).where(
        models.Event.id == event_id,
        models.Event.opened_by_alarm.is_(True),
        models.Event.archived_at.is_(None),
        models.Event.name == event_name(alarm),
        ~_used(),
        ~exists().where(models.Incident.event_id == models.Event.id, models.Incident.deleted_at.is_(None)),
        ~exists().where(models.DiveraEmergency.attached_to_event_id == models.Event.id),
    )
    if await db.scalar(empty) is None:
        return False
    await events_crud.archive_event(db, event_id, by=by)
    after_commit(db, broadcast_event_update, event_id)
    return True


def _untouched(now: datetime) -> ColumnElement[bool]:
    return and_(models.Event.opened_by_alarm.is_(True), events_crud.active_at() <= now - EVENT_ACTIVE_FOR, ~_touched())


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
