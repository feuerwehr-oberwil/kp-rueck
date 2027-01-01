"""«Neue Adresse»: a known Divera alarm comes again and names another place.

The alarm always holds the newest version its sender sent: a version older than that one
(``ts_update``) changes nothing. The card never changes by itself. It carries ONE record,
``Incident.address_offer``: the address, the place that belongs to it, its version and the answer.
Nothing of it reaches the card's own address or map point before «Ändern».

The record never goes away again. An alarm that returns to the card's address withdraws its offer. So
a late answer meets what was decided, and the notebook sync sees what each side decided
(``standby_sync._merge_place``).

Who writes it: a repeat (``take_repeat``, under the alarm's and the card's lock), a place found for
its address (``alarm_attach.fill_pin``, both locks, only for the address it was found for), the
answer (``answer``) and a correction by hand (``crud.incidents.update_incident``), both under the
card's lock.
"""

from datetime import UTC, datetime
from decimal import Decimal

from fastapi import Request
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from .. import models, schemas
from ..crud import divera as divera_crud
from ..crud import events as events_crud
from ..crud.locking import lock_incident
from ..database import after_commit
from ..utils.error_codes import DomainError, ErrorCode
from ..websocket_manager import broadcast_divera_responses_update, broadcast_incident_update
from .address_display import same_place
from .alarm_attach import fill_pin
from .alarm_pin import look_up_after_commit
from .audit import log_action
from .board_cards import board_response
from .divera_intake import pin
from .settings import HOME_CITY, read

TAKEN_ACTION = "new_address_taken"
REFUSED_ACTION = "new_address_refused"


async def store_or_take_repeat(
    db: AsyncSession, payload: schemas.DiveraWebhookPayload, *, poll_follows: bool = False
) -> models.DiveraEmergency | None:
    """One Divera delivery, webhook or poll: the new pool alarm, or None for a repeat of a known one.

    Two first deliveries can meet: the unique ``divera_id`` lets one in, and the other is a repeat
    like any later one – it may be the corrected version. ``poll_follows``: see ``take_repeat``.
    Flushes; the caller commits.
    """
    if await divera_crud.get_divera_emergency_by_divera_id(db, payload.id) is None:
        try:
            async with db.begin_nested():
                return await divera_crud.create_divera_emergency(db, payload)
        except IntegrityError:
            if await divera_crud.get_divera_emergency_by_divera_id(db, payload.id) is None:
                raise
    await take_repeat(db, payload, poll_follows=poll_follows)
    return None


async def take_repeat(db: AsyncSession, payload: schemas.DiveraWebhookPayload, *, poll_follows: bool = False) -> None:
    """What a repeat of a known alarm brings: another address, or the place its first version did
    not have. A new address without a place is looked up after the commit. Flushes; the caller commits.

    A delivery without ``ts_update`` cannot be put in order. Once the alarm has a version it changes
    nothing when a poll brings the real state anyway (``poll_follows``). Otherwise its new address
    counts – a band too many costs one tap – but it takes nothing back: it may be a late copy.
    """
    known = await divera_crud.get_divera_emergency_by_divera_id(db, payload.id)
    emergency = await divera_crud.lock_divera_emergency(db, known.id) if known else None
    if emergency is None:
        return
    version, newest = payload.version, divera_crud.newest_version(emergency.ts_update, emergency.raw_payload_json)
    if version is not None:
        if newest is not None and version < newest:
            return
        emergency.ts_update = version
        await db.flush()  # `fill_pin` reads the row again
    elif newest is not None and poll_follows:
        return

    address = (payload.address or "").strip()
    place = pin(payload.lat, payload.lng)
    home_city = await read(db, HOME_CITY)
    confirms = same_place(emergency.address, address, home_city)
    if confirms:
        if place:
            await fill_pin(db, emergency.id, emergency.address, *place)
    elif not address:
        await db.flush()
        return

    card = await lock_incident(db, emergency.created_incident_id) if emergency.created_incident_id else None
    offer = card.address_offer if card else None
    if confirms:
        if card and offer and version and same_place(offer["address"], address, home_city):
            card.address_offer = {**offer, "revision": version}
        await db.flush()
        return
    back = card is not None and same_place(card.location_address, address, home_city)
    if back and version is None:
        await db.flush()
        return
    emergency.address = address
    emergency.latitude, emergency.longitude = (float(place[0]), float(place[1])) if place else (None, None)
    # An open Alarmeingang reads the pool again; no Ereignis or Einsatz has new Rückmeldungen.
    after_commit(db, broadcast_divera_responses_update, set(), set())
    look_up_after_commit(db, emergency)
    if card is not None and (offer or not back):
        card.address_offer = (
            {**offer, "revision": version, "answer": "withdrawn"}
            if back and offer
            else {
                "address": address,
                "lat": float(place[0]) if place else None,
                "lng": float(place[1]) if place else None,
                "revision": version,
                "answer": None,
            }
        )
        card.updated_at = datetime.now(UTC)
        await db.flush()
        await _tell_boards(db, card)
    await db.flush()


async def answer(
    db: AsyncSession,
    incident: models.Incident,
    reply: schemas.NewAddressAnswer,
    *,
    user: models.User,
    request: Request | None = None,
) -> None:
    """«Ändern» or × on the band. ``incident`` is locked (``crud.locking.lock_incident``). Flushes.

    Two boards may answer at once: the same answer twice is one, and a different one, or an answer
    to an address the alarm has replaced since, is a 409 that changes nothing.
    """
    offer = incident.address_offer
    if offer and offer["address"] == reply.address and offer["answer"] == ("taken" if reply.take else "refused"):
        return
    if offer is None or incident.new_address != reply.address:
        raise DomainError(
            ErrorCode.NEW_ADDRESS_CHANGED,
            "Die Adresse wurde inzwischen anders beantwortet oder nochmals geändert – bitte neu prüfen.",
        )
    before = incident.location_address
    if reply.take:
        place = offer["lat"], offer["lng"]
        # The card can be there already, with a point somebody set: that one stays.
        there = same_place(before, offer["address"], await read(db, HOME_CITY))
        if not there:
            incident.location_address = offer["address"]
        if not there or incident.location_lat is None:
            # Without a place of the new address the card has none: the old point would be wrong.
            incident.location_lat, incident.location_lng = (
                None if axis is None else Decimal(str(axis)) for axis in place
            )
    incident.address_offer = {**offer, "answer": "taken" if reply.take else "refused"}
    incident.updated_at = datetime.now(UTC)
    await log_action(
        db=db,
        action_type=TAKEN_ACTION if reply.take else REFUSED_ACTION,
        resource_type="incident",
        resource_id=incident.id,
        user=user,
        changes={"from": before, "to": reply.address},
        request=request,
    )
    await events_crud.update_event_activity(db, incident.event_id)
    await db.flush()
    await _tell_boards(db, incident)


async def _tell_boards(db: AsyncSession, card: models.Incident) -> None:
    if card.deleted_at is None:
        response = await board_response(db, card)
        after_commit(db, broadcast_incident_update, response.model_dump(mode="json"), "update")
