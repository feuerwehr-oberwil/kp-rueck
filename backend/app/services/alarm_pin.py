"""The pin of a new alarm that came with an address and without a usable position.

Every door of an alarm (Divera webhook and poll, ``POST /api/alarms``, FireHub) calls
``look_up_after_commit`` once for a NEW alarm, and a repeat with another address once more. The alarm never waits for it: the lookup starts
after the commit, in a task of its own, holds no transaction while it asks the address service,
and writes like a late position (``alarm_attach.fill_pin``), for the address it asked about only. Only the one ``exact`` hit of the
address search counts. Anything else – no hit, a busy or failed service, a restart – leaves the
card without a pin; nothing is repeated later.

The address service takes one request per ``DISPATCH_INTERVAL`` for the whole installation, and
the people who type an address share it. So the lookups go one by one, and after each the gate
stays free for them for a while.

No address and no coordinate goes into the log, and so no error text either: it may quote them.
"""

import asyncio
import logging
import uuid

from sqlalchemy.ext.asyncio import AsyncSession

from .. import models
from ..config import settings
from ..database import after_commit, async_session_maker
from ..schemas.geocoding import AddressSearch, AddressSuggestion
from .address_display import own_town_address
from .alarm_attach import fill_pin
from .divera_intake import pin
from .geocoding import DISPATCH_INTERVAL, GeocodingBusyError, geocoder, station_viewbox
from .settings import HOME_CITY, read

logger = logging.getLogger(__name__)

#: How often one alarm asks for a slot of the shared gate, one interval apart, before it gives up.
SLOT_TRIES = 5
#: After a lookup the next alarm waits this many intervals: one is the lookup's own slot, the
#: others are for the people who type.
INTERVALS_PER_ALARM = 3

# Strong references: asyncio keeps only a weak one, and `stop_lookups` ends what still runs.
_lookups: set[asyncio.Task[None]] = set()
_one_at_a_time = asyncio.Lock()
_pause = asyncio.sleep


def look_up_after_commit(db: AsyncSession, emergency: models.DiveraEmergency) -> None:
    """Look up the pin of this new alarm once ``db`` commits, if it needs one."""
    if (
        settings.geocoding_provider == "disabled"
        or emergency.is_training
        or not (emergency.address or "").strip()
        or pin(emergency.latitude, emergency.longitude)
    ):
        return
    after_commit(db, _start, emergency.id)


def _start(emergency_id: uuid.UUID) -> None:
    task = asyncio.create_task(_look_up(emergency_id))
    _lookups.add(task)
    task.add_done_callback(_lookups.discard)


async def stop_lookups() -> None:
    """End the lookups that still run or wait (shutdown): their cards stay without a pin."""
    running = list(_lookups)
    for task in running:
        task.cancel()
    await asyncio.gather(*running, return_exceptions=True)


async def _look_up(emergency_id: uuid.UUID) -> None:
    async with _one_at_a_time:
        try:
            await _set_pin(emergency_id)
        except Exception as e:
            logger.warning("Alarm %s: no pin from its address (%s)", emergency_id, type(e).__name__)
        await _pause(INTERVALS_PER_ALARM * DISPATCH_INTERVAL.total_seconds())


async def _set_pin(emergency_id: uuid.UUID) -> None:
    async with async_session_maker() as db:
        emergency = await db.get(models.DiveraEmergency, emergency_id)
        home_city = await read(db, HOME_CITY)
        has_box = await station_viewbox(db) is not None
    # The sender's own position may have come while this alarm waited for its turn.
    if emergency is None or pin(emergency.latitude, emergency.longitude):
        return
    # Nobody looks at this hit before it is pinned, so it needs more than `exact`: an address
    # that says street and own town only, and the box around the Magazin, which rules out a town
    # of the same name elsewhere.
    asked_for = emergency.address
    address = own_town_address(asked_for or "", home_city) if has_box else None
    if address is None:
        logger.info("Alarm %s: no lookup, its address is not a plain one in the station's town", emergency_id)
        return
    hit = await _exact_hit(AddressSearch(q=address))
    if hit is None:
        logger.info("Alarm %s: its address names no single place in the station's area", emergency_id)
        return
    async with async_session_maker() as db:
        await fill_pin(db, emergency_id, asked_for, hit.lat, hit.lon)
        await db.commit()  # this task owns the transaction


async def _exact_hit(query: AddressSearch) -> AddressSuggestion | None:
    """The one hit that may be pinned unasked. Waits for a slot of the shared gate, not for ever."""
    for tries_left in reversed(range(SLOT_TRIES)):
        try:
            async with async_session_maker() as db:
                hits = await geocoder.search(db, query)
            return next((hit for hit in hits if hit.exact), None)
        except GeocodingBusyError:
            if not tries_left:
                raise
        await _pause(DISPATCH_INTERVAL.total_seconds())
    return None
