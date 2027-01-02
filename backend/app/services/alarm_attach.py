"""Attach a pool alarm to an Ereignis: its card, the link, and what the boards are told.

Four callers keep their own policy:

- single (``POST /divera/emergencies/{id}/attach``): the operator may merge the alarm into an
  open card; otherwise the new card is flagged as a possible duplicate. A refusal is an HTTP error.
- bulk (``POST /divera/emergencies/bulk-attach``): up to 100 at once, always flagged, never
  merged. A refusal is a German line in ``errors``, and the other alarms carry on.
- automatic (``try_auto_attach`` below, for the webhooks and the Divera poll): picks the
  Ereignis itself or opens one (``alarm_event.py``), only real alarms on real Ereignisse, the
  system is the actor, and it never raises into the webhook.
- a new Ereignis that takes alarms along (``alarm_event.take_alarms``).

Each caller holds the alarm's row lock (``crud.divera.lock_divera_emergency``) and has decided
that it may attach. What they share is ``attach``, once: the card from the alarm, flag or merge,
the link, and – after the commit – the board broadcasts, «Anrückend», and the end of every
simulated GPS drive when the alarm is real.
"""

import contextlib
import logging
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal

from fastapi import Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import live_link, models, schemas
from ..crud import divera as divera_crud
from ..crud import events as events_crud
from ..crud import incidents as incidents_crud
from ..crud.locking import lock_incident, lock_incident_numbering
from ..database import after_commit, after_rollback
from ..websocket_manager import broadcast_divera_responses_update, broadcast_event_update, broadcast_incident_update
from . import alarm_event, duplicates, incident_display, kp_front_link
from .board_cards import board_response, broadcast_repointed
from .divera_alarm import OWN_PREFIX
from .divera_intake import incident_create_from_emergency, pin
from .kp_front_handoff import alarm_sent_at
from .settings import ALARM_DESCRIPTION_FILTER_PREFIXES, ALARM_DESCRIPTION_LABEL_PREFIXES, read
from .training_end import stop_all_drives_after_commit

logger = logging.getLogger(__name__)

# An alarm that went out longer ago than this is not auto-attached: Divera keeps an alarm open
# for days, and the poll would drop last week's onto tonight's Ereignis (sign-off q31, 13.12.).
# It stays in the Alarmeingang for a manual attach. Measured from the sender's alarm time.
AUTO_ATTACH_MAX_AGE = timedelta(hours=24)


@dataclass(frozen=True)
class Attached:
    """The alarm's own card, and the card the board shows for it (the merge target, if merged)."""

    incident: models.Incident
    card: schemas.IncidentResponse


async def attach(
    db: AsyncSession,
    emergency: models.DiveraEmergency,
    event_id: uuid.UUID,
    *,
    actor: models.User | None,
    request: Request | None = None,
    merge_into: models.Incident | None = None,
    touch_event: bool = True,
) -> Attached:
    """Make the alarm's card on `event_id`, flag or merge it, link the alarm. Flushes; the caller commits.

    ``merge_into`` (single attach only) must be locked (``crud.locking.lock_incident``); a
    refused merge raises ``duplicates.MergeRefusedError``. ``actor=None`` is the system, the
    auto-attach. The broadcasts are queued last, so a failed attach queues none – a caller that
    wraps it in a savepoint must not fail after it inside that savepoint. ``touch_event=False``
    (bulk attach): the caller stamps the Ereignis row once, after its last alarm – see below.
    """
    previous_event_id = emergency.attached_to_event_id
    card_data = incident_create_from_emergency(
        emergency,
        event_id,
        description_filter_prefixes=list(await read(db, ALARM_DESCRIPTION_FILTER_PREFIXES)),
        description_label_prefixes=list(await read(db, ALARM_DESCRIPTION_LABEL_PREFIXES)),
    )
    duplicate_of: uuid.UUID | None = None
    if merge_into is None:
        # Nobody looked at a duplicate hint for this card (or it had not loaded before the
        # click): the card itself says so and offers the one-click merge. Looked up before the
        # card exists and stored with its INSERT, so the flag's foreign key takes the other
        # card's lock before create_incident writes the Ereignis row – a status update holds a
        # card and then writes the Ereignis, and the reverse order could deadlock with it.
        # Under the numbering lock, so a second alarm for the same place sees the first's card.
        await lock_incident_numbering(db, event_id)
        candidates = await duplicates.find_duplicate_candidates(
            db,
            event_id,
            lat=card_data.location_lat,
            lng=card_data.location_lng,
            address=card_data.location_address,
            limit=None,
        )
        sent_at = alarm_sent_at(emergency)
        for near in candidates:
            # One of KP Front is the double of an Einsatz opened by hand in both apps: same place and same time.
            if (
                emergency.source != live_link.FRONT
                or sent_at is None
                or await kp_front_link.same_time(db, near.incident, sent_at)
            ):
                duplicate_of = near.incident.id
                break
    audit_extra: dict[str, object] = {"auto_attach_divera": True} if actor is None else {}
    if duplicate_of is not None:
        audit_extra["possible_duplicate_of_id"] = str(duplicate_of)
    incident = await incidents_crud.create_incident(
        db=db,
        incident=card_data,
        current_user=actor,
        request=request,
        source=emergency.source or "divera",
        source_ref=emergency.source_id,
        possible_duplicate_of_id=duplicate_of,
        audit_extra=audit_extra,
        touch_event=touch_event,
    )
    merged: duplicates.MergeResult | None = None
    if merge_into is not None:
        # The alarm's report becomes a Nachtrag on the open card. Its own row is still written
        # and linked: it keeps source/source_ref, and it is what «Trennen» brings back.
        merged = await duplicates.merge_report(db, report=incident, target=merge_into, user=actor, request=request)
    await divera_crud.attach_emergency_to_event(
        db=db, emergency_id=emergency.id, event_id=event_id, incident_id=incident.id
    )

    if merge_into is not None and merged is not None:
        await db.refresh(merge_into)
        card = await board_response(db, merge_into)
        after_commit(db, broadcast_incident_update, card.model_dump(mode="json"), "update")
        await broadcast_repointed(db, merged.repointed_ids)
    else:
        await db.refresh(incident)
        card = await incident_display.incident_with_display(db, incident)
        after_commit(db, broadcast_incident_update, card.model_dump(mode="json"), "create")

    # «Anrückend» on this Ereignis now counts the alarm's Rückmeldungen – and no longer on the
    # Ereignis a re-attach took it from.
    announce_link_change(db, event_id, card.id)
    if previous_event_id is not None and previous_event_id != event_id:
        announce_link_change(db, previous_event_id, None)

    # Reality preempts the drill. Simulated drives are global: they mask the real Traccar
    # position of their vehicle for EVERY consumer (map, GPS automation, geofences), and they
    # outlive the Übung that started them (30 min, in memory). A real alarm just put a real card
    # on the board, so the map has to show where the vehicles really are. Once per commit: a
    # bulk attach must not stop a drive started between two of its stops.
    if not emergency.is_training:
        stop_all_drives_after_commit(db, f"real alarm attached to Ereignis {event_id}")

    logger.info("Alarm %s attached to Ereignis %s (card %s)", emergency.id, event_id, card.id)
    return Attached(incident=incident, card=card)


async def relink(db: AsyncSession, emergency: models.DiveraEmergency, event_id: uuid.UUID) -> models.Incident | None:
    """Link the alarm to the card it already has on `event_id` from an earlier attach, if that card
    still stands: an alarm that went on to another Ereignis and comes back gets no second one.
    The caller holds the alarm's row lock. Flushes; the caller commits."""
    if emergency.source_id is None:
        return None
    # Read without a lock: a bulk attach may hold the numbering lock by now (crud/locking.py), and a
    # card deleted in the same instant leaves what a delete after the attach leaves.
    card: models.Incident | None = await db.scalar(
        select(models.Incident)
        .where(
            models.Incident.event_id == event_id,
            models.Incident.source == (emergency.source or "divera"),
            models.Incident.source_ref == emergency.source_id,
            models.Incident.deleted_at.is_(None),
        )
        .order_by(models.Incident.created_at)
        .limit(1)
    )
    if card is None:
        return None
    await events_crud.ensure_event_open(db, event_id)
    previous_event_id = emergency.attached_to_event_id
    await divera_crud.attach_emergency_to_event(
        db=db, emergency_id=emergency.id, event_id=event_id, incident_id=card.id
    )
    announce_link_change(db, event_id, card.id)
    if previous_event_id is not None:
        announce_link_change(db, previous_event_id, None)
    return card


async def try_auto_attach(
    db: AsyncSession, emergency: models.DiveraEmergency, *, may_open: bool = True
) -> models.Incident | None:
    """Attach a fresh emergency to the running Ereignis, or (``may_open``) to one that it opens itself.

    Only real emergencies attach to real events: simulated training alarms are
    skipped entirely (trainees attach them by hand — that's the exercise), and
    training events never receive auto-attached incidents. Nor does an alarm older
    than ``AUTO_ATTACH_MAX_AGE``, or one that KP Rück sent out itself. Returns the created
    incident, or None when the alarm stays in the pool.

    Never raises: a failed auto-attach must not fail the webhook ACK back to
    Divera — the emergency is already stored and stays manually attachable.
    """
    # Read now: the savepoint's rollback expires the row, and a lazy load here is a MissingGreenlet.
    provider_id = emergency.divera_id
    try:
        # A savepoint: the caller's transaction holds the emergency itself, which a failed
        # attach must not take down with it.
        async with db.begin_nested():
            return await _auto_attach(db, emergency, may_open=may_open)
    except Exception:
        logger.exception("Auto-attach failed for Divera emergency %s", provider_id)
        # Leave the session usable for the caller's response handling. The
        # rollback expires loaded attributes, so re-load the emergency before
        # the caller serializes it (sync attribute access on an expired object
        # would blow up in the async session).
        with contextlib.suppress(Exception):  # already on the error path; a failed refresh changes nothing
            await db.refresh(emergency)
        return None


def is_own_alarm(emergency: models.DiveraEmergency) -> bool:
    """KP Rück sent this one out itself: an Ausalarmierung, whose card is on a board already, or the
    test alarm of the settings. Only Divera sends our ``foreign_id`` back."""
    sent_as = (emergency.raw_payload_json or {}).get("foreign_id")
    return emergency.source == "divera" and isinstance(sent_as, str) and sent_as.startswith(OWN_PREFIX)


async def _auto_attach(
    db: AsyncSession, emergency: models.DiveraEmergency, *, may_open: bool
) -> models.Incident | None:
    # Row-locked like the manual attach (crud.divera.lock_divera_emergency): an operator who
    # pulls the fresh alarm onto a board in the same instant must not get a second card.
    # populate_existing refreshes `emergency` itself, so the check below sees the locked row.
    if await divera_crud.lock_divera_emergency(db, emergency.id) is None:
        return None
    if emergency.is_training or emergency.is_archived or emergency.attached_to_event_id is not None:
        return None
    if is_own_alarm(emergency):
        return None
    sent_at = alarm_sent_at(emergency)
    if sent_at is not None and datetime.now(UTC) - sent_at > AUTO_ATTACH_MAX_AGE:
        return None

    event_id = await alarm_event.running_event(db)
    if event_id is None and may_open:
        event_id = await alarm_event.open_event(db, emergency)
    if event_id is None:
        return None
    # The caller's commit stores card and link together – it is also what releases the row lock.
    incident = (await attach(db, emergency, event_id, actor=None)).incident
    # A screen on another Ereignis, or on none, learns from it that a call runs.
    after_commit(db, broadcast_event_update, event_id)
    return incident


async def fill_pin(
    db: AsyncSession, emergency_id: uuid.UUID, address: str | None, lat: float | str, lng: float | str
) -> None:
    """The place of ``address`` for an alarm that has none yet: from its sender's repeat
    (``new_address.take_repeat``) or from the address lookup (``alarm_pin``). Silently, under the
    alarm's lock. An alarm that names another address by now keeps what it has, and of two places
    the first one stays. Flushes; the caller commits, and the boards hear it then.

    The card gets it if it stands at that address and has no point: one that somebody set stays, and
    one they took off after this filled it stays off. A card whose address was changed since, and one
    that was deleted or merged away, keeps what it has. An open offer of the address keeps the place
    with it until the answer.
    """
    emergency = await divera_crud.lock_divera_emergency(db, emergency_id)
    if emergency is None or emergency.address != address or pin(emergency.latitude, emergency.longitude):
        return
    emergency.latitude, emergency.longitude = float(lat), float(lng)
    # An open Alarmeingang reads the pool again; no Ereignis or Einsatz has new Rückmeldungen.
    after_commit(db, broadcast_divera_responses_update, set(), set())
    card = await lock_incident(db, emergency.created_incident_id) if emergency.created_incident_id else None
    offer = card.address_offer if card else None
    if card is not None and offer and offer["answer"] is None and offer["address"] == address:
        card.address_offer = {**offer, "lat": float(lat), "lng": float(lng)}
        await db.flush()
        return
    if (
        card is None
        or card.deleted_at is not None
        or card.location_lat is not None
        or (card.location_address or "").strip() != (emergency.address or "").strip()
    ):
        await db.flush()
        return
    card.location_lat, card.location_lng = Decimal(str(lat)), Decimal(str(lng))
    card.updated_at = datetime.now(UTC)
    await db.flush()
    response = await board_response(db, card)
    after_commit(db, broadcast_incident_update, response.model_dump(mode="json"), "update")
    logger.info("Alarm %s: coordinates filled in on card %s", emergency.id, card.id)


_LINK_CHANGES = "kp_alarm_link_changes"


def announce_link_change(db: AsyncSession, event_id: uuid.UUID, incident_id: uuid.UUID | None) -> None:
    """«Anrückend» re-reads on these Ereignisse: ONE broadcast per commit, however many alarms
    the transaction attached – a bulk attach of 100 alarms is one summary reload per board."""
    pending: tuple[set[uuid.UUID], set[uuid.UUID]] | None = db.info.get(_LINK_CHANGES)
    if pending is None:
        pending = (set(), set())
        db.info[_LINK_CHANGES] = pending
        after_commit(db, _send_link_changes, db, pending)
        after_rollback(db, db.info.pop, _LINK_CHANGES, None)
    pending[0].add(event_id)
    if incident_id is not None:
        pending[1].add(incident_id)


async def _send_link_changes(db: AsyncSession, pending: tuple[set[uuid.UUID], set[uuid.UUID]]) -> None:
    if db.info.get(_LINK_CHANGES) is pending:
        del db.info[_LINK_CHANGES]
    await broadcast_divera_responses_update(*pending)
