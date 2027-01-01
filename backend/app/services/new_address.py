"""«Neue Adresse»: a known Divera alarm comes again and names another place.

The alarm always holds what its sender said last; so an address that was refused does not ask
again, and a third one does. The card never changes by itself: it gets the address as an offer
(``Incident.offered_address``), and somebody takes or refuses it on the board (``answer``). An
alarm without a card just has its new address.
"""

from datetime import UTC, datetime
from decimal import Decimal

from fastapi import Request
from sqlalchemy.ext.asyncio import AsyncSession

from .. import models, schemas
from ..crud import divera as divera_crud
from ..crud import events as events_crud
from ..crud.locking import lock_incident
from ..database import after_commit
from ..utils.error_codes import DomainError, ErrorCode
from ..websocket_manager import broadcast_divera_responses_update, broadcast_incident_update
from .address_display import same_place
from .alarm_attach import fill_late_pin, fill_pin
from .audit import log_action
from .board_cards import board_response
from .divera_intake import pin
from .settings import HOME_CITY, read

TAKEN_ACTION = "new_address_taken"
REFUSED_ACTION = "new_address_refused"


async def take_repeat(db: AsyncSession, payload: schemas.DiveraWebhookPayload) -> models.DiveraEmergency | None:
    """What a repeat of a known alarm brings: another address, or the place its first version did
    not have. For every repeat, webhook and poll. Returns the alarm when its address is a new one –
    the caller then looks up the pin (``alarm_pin.look_up_after_commit``). Flushes; the caller commits.
    """
    known = await divera_crud.get_divera_emergency_by_divera_id(db, payload.id)
    address = (payload.address or "").strip()
    if known is None:
        return None
    home_city = await read(db, HOME_CITY)
    if not address or same_place(known.address, address, home_city):
        await fill_late_pin(db, payload)
        return None

    place = pin(payload.lat, payload.lng)
    if place and not (known.address or "").strip():
        # The first version had no address at all: its card, without one too, gets the point now.
        await fill_pin(db, known.id, *place)
    emergency = await divera_crud.lock_divera_emergency(db, known.id)
    # Another delivery of the same repeat was first.
    if emergency is None or same_place(emergency.address, address, home_city):
        return None
    emergency.address = address
    emergency.latitude, emergency.longitude = (float(place[0]), float(place[1])) if place else (None, None)
    # An open Alarmeingang reads the pool again; no Ereignis or Einsatz has new Rückmeldungen.
    after_commit(db, broadcast_divera_responses_update, set(), set())

    card = await lock_incident(db, emergency.created_incident_id) if emergency.created_incident_id else None
    if card is not None:
        # Back to what the card says: nothing to ask, and an older offer is out of date.
        offer = None if same_place(card.location_address, address, home_city) else address
        _offer(card, offer, place if offer else None)
        await db.flush()
        await _tell_boards(db, card)
    await db.flush()
    return emergency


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
    home_city = await read(db, HOME_CITY)
    if incident.new_address != reply.address:
        has_it = same_place(incident.location_address, reply.address, home_city)
        if incident.new_address is None and has_it == reply.take:
            return
        raise DomainError(
            ErrorCode.NEW_ADDRESS_CHANGED,
            "Die Adresse wurde inzwischen anders beantwortet oder nochmals geändert – bitte neu prüfen.",
        )
    before = incident.location_address
    if reply.take:
        incident.location_address = incident.offered_address
        # Without a place of the new address the card has none: the old point would be wrong.
        incident.location_lat, incident.location_lng = incident.offered_lat, incident.offered_lng
    _offer(incident, None, None)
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


def _offer(card: models.Incident, address: str | None, place: tuple[str, str] | None) -> None:
    card.offered_address = address
    card.offered_lat, card.offered_lng = (Decimal(place[0]), Decimal(place[1])) if place else (None, None)
    card.updated_at = datetime.now(UTC)


async def _tell_boards(db: AsyncSession, card: models.Incident) -> None:
    if card.deleted_at is None:
        response = await board_response(db, card)
        after_commit(db, broadcast_incident_update, response.model_dump(mode="json"), "update")
