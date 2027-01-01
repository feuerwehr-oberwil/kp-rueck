"""Divera247 API polling service for alarm fallback.

This service polls the Divera API for recent alarms as a fallback mechanism
when webhooks might be missed. It runs from boot whenever DIVERA_ACCESS_KEY is set
(`start_divera_polling`, a job of the lifespan table in background/jobs.py), so an
alarm is taken in and auto-attached even when no board is open.

The same answer also carries each alarm's Rückmeldungen (who was alarmed, who
answered «Komme» / «Komme nicht»); those are handed to `responses_sink`
(services/divera_responses.py) — no extra Divera request per poll.
"""

import asyncio
import contextlib
import logging
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from typing import Any

import httpx

from .. import schemas
from ..config import settings
from ..crud import divera as divera_crud
from ..database import async_session_maker
from ..websocket_manager import broadcast_divera_responses_update
from . import divera_responses
from .address_display import same_place
from .alarm_attach import try_auto_attach
from .alarm_pin import look_up_after_commit
from .divera_intake import broadcast_emergency_received, pin
from .kp_front_handoff import alarm_sent_at
from .new_address import store_or_take_repeat, take_repeat
from .settings import HOME_CITY, read

logger = logging.getLogger(__name__)

# The alarm sink the poller hands each parsed alarm to; returns True when the alarm
# was new (False = already seen via webhook).
_AlarmCallback = Callable[[schemas.DiveraWebhookPayload], Awaitable[bool]]
# Where the parsed Rückmeldungen go: {divera alarm id: parse_alarm(...)}; classified and
# reduced to yes/no by services/divera_responses.store_snapshots.
_ResponsesSink = Callable[[dict[int, dict[str, Any]]], Awaitable[None]]
# Which of these Divera alarm ids are in the pool already – one query for the whole list.
_KnownIds = Callable[[list[int]], Awaitable[set[int]]]
# Where the listed alarms that are in the pool already go: their place may be new.
_TakeRepeats = Callable[[list[schemas.DiveraWebhookPayload]], Awaitable[None]]


#: How long one request to Divera may take.
HTTP_TIMEOUT_SECONDS = 30.0
# How many tried alarms the poller remembers – far more than Divera lists at once.
_TRIED_KEPT = 10_000


class DiveraRefusedError(Exception):
    """Divera answered 200 with ``success: false``: a refused or blocked access key. No alarm
    came through, so the poll counts as failed – not as an empty, healthy one (Astra hunt
    2026-12-12, kp-rueck-5)."""


def _failure_detail(exc: BaseException) -> str:
    """What the log says about a failed poll: the HTTP status, or the error type and host.
    Never the exception text – an `HTTPStatusError` renders the URL with the access key in its
    query – and never Divera's refusal message, which may echo the key (Sol review)."""
    if isinstance(exc, httpx.HTTPStatusError):
        return f"HTTP {exc.response.status_code}"
    if isinstance(exc, httpx.RequestError):
        return f"{type(exc).__name__} ({httpx.URL(settings.divera_api_url).host})"
    return type(exc).__name__


class DiveraPoller:
    """Polls Divera API for alarms when users are connected.

    `stats` feeds the Verbindung indicator (`GET /api/divera/polling/status`): the last
    successful poll, whether the loop runs, and the failed polls since the last success. A
    failing poll is logged once, and once more when it recovers.
    """

    def __init__(self) -> None:
        self._polling_task: asyncio.Task[None] | None = None
        self._should_poll = False
        self._http_client: httpx.AsyncClient | None = None
        self._last_poll_time: datetime | None = None
        # When `start_polling` ran: the clock for «gestört» before the first success.
        self._started_at: datetime | None = None
        self._poll_count = 0
        self._error_count = 0
        # Failed polls since the last successful one; 0 while healthy.
        # True once `start_polling` ran: a loop stopped before its first result is not «noch kein Abruf».
        self._started = False
        self._consecutive_failures = 0
        # Set by `start_divera_polling`; None = Rückmeldungen are not stored (tests, scripts).
        self.responses_sink: _ResponsesSink | None = None
        # Set by `start_divera_polling`; None = every listed alarm is tried against the cap.
        self.known_alarm_ids: _KnownIds | None = None
        # Set by `start_divera_polling`; None = a repeat changes nothing.
        self.take_repeats: _TakeRepeats | None = None
        # Per unknown alarm, the poll that last tried it: the least recently tried go first.
        self._tried_in_poll: dict[int, int] = {}
        self._poll_number = 0

    @property
    def is_configured(self) -> bool:
        """Check if Divera polling is configured."""
        return bool(settings.divera_access_key)

    @property
    def is_polling(self) -> bool:
        """Check if polling is currently active."""
        return self._polling_task is not None and not self._polling_task.done()

    @property
    def stats(self) -> dict[str, Any]:
        """Get polling statistics."""
        return {
            "configured": self.is_configured,
            "polling": self.is_polling,
            "last_poll": self._last_poll_time.isoformat() if self._last_poll_time else None,
            "poll_count": self._poll_count,
            "error_count": self._error_count,
            "consecutive_failures": self._consecutive_failures,
            "started": self._started,
            "stale": self._stale(),
        }

    def _stale(self) -> bool:
        """No success for the regular gap plus two missed polls – one pause plus one request
        each, and each request may run into the timeout. On the server clock: a board whose
        clock is off by minutes would otherwise judge a fresh poll «gestört» (Sol review)."""
        since = self._last_poll_time or self._started_at
        if since is None or not self.is_polling:
            return False
        deadline = 3 * (settings.divera_poll_interval_seconds + HTTP_TIMEOUT_SECONDS)
        return (datetime.now(UTC) - since).total_seconds() > deadline

    async def start_polling(self, on_alarm_callback: _AlarmCallback) -> None:
        """
        Start polling for alarms.

        Args:
            on_alarm_callback: Async function to call for each new alarm.
                               Signature: async def callback(payload: DiveraWebhookPayload) -> bool
                               Returns True if alarm was new, False if duplicate.
        """
        if not self.is_configured:
            logger.debug("Divera polling not configured (no access key)")
            return

        if self.is_polling:
            logger.debug("Divera polling already active")
            return

        self._should_poll = True
        self._started = True
        self._started_at = datetime.now(UTC)
        self._http_client = httpx.AsyncClient(timeout=HTTP_TIMEOUT_SECONDS)
        self._polling_task = asyncio.create_task(self._poll_loop(on_alarm_callback))
        logger.info(f"Started Divera polling (interval: {settings.divera_poll_interval_seconds}s)")

    async def stop_polling(self) -> None:
        """Stop polling for alarms."""
        if not self.is_polling:
            return

        self._should_poll = False

        if self._polling_task:
            self._polling_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._polling_task
            self._polling_task = None

        if self._http_client:
            await self._http_client.aclose()
            self._http_client = None

        logger.info("Stopped Divera polling")

    async def _poll_loop(self, on_alarm_callback: _AlarmCallback) -> None:
        """Main polling loop."""
        while self._should_poll:
            try:
                await self._fetch_and_process_alarms(on_alarm_callback)
                self._succeeded()
            except asyncio.CancelledError:
                break
            except Exception as e:
                self._failed(e)

            # Wait for next poll interval
            try:
                await asyncio.sleep(settings.divera_poll_interval_seconds)
            except asyncio.CancelledError:
                break

    def _succeeded(self) -> None:
        self._last_poll_time = datetime.now(UTC)
        self._poll_count += 1
        if self._consecutive_failures:
            logger.info("Divera poll recovered after %d failed poll(s)", self._consecutive_failures)
        self._consecutive_failures = 0

    def _failed(self, exc: BaseException) -> None:
        if not self._consecutive_failures:
            logger.error("Divera poll failing: %s (logged once until it recovers)", _failure_detail(exc))
        self._error_count += 1
        self._consecutive_failures += 1

    async def _fetch_and_process_alarms(self, on_alarm_callback: _AlarmCallback) -> None:
        """Fetch alarms from Divera API and process new ones."""
        if not self._http_client:
            return

        url = f"{settings.divera_api_url}/alarms"
        params = {"accesskey": settings.divera_access_key}

        # A failure is logged by the loop once, when polls start failing – not on every poll.
        response = await self._http_client.get(url, params=params)
        response.raise_for_status()
        data = response.json()
        if not data.get("success"):
            raise DiveraRefusedError

        # Parse and process alarms
        alarms = self._parse_alarms_response(data)
        new_count = 0

        # Newest first; the cap counts the alarms TRIED, so a poll after an outage does not
        # replay a whole shift at once. Known ones (one query for the list) cost no budget: with
        # more open alarms than the cap, the oldest one a webhook missed still gets in (Astra hunt
        # 2026-12-12, kp-rueck-21). A failed try costs budget too – it may have committed before
        # it failed, and the cap bounds the database work of one poll (Sol review).
        # An alarm still unknown after a try failed, however it failed (the intake catches its own
        # errors): untried ones go first, then the least recently tried. An alarm that fails every
        # poll cannot keep the others out for good.
        known = await self.known_alarm_ids([a.id for a in alarms]) if self.known_alarm_ids else set()
        self._poll_number += 1
        unknown = sorted((a for a in alarms if a.id not in known), key=lambda a: self._tried_in_poll.get(a.id, 0))
        for alarm in unknown[: settings.divera_poll_max_alarms]:
            self._tried_in_poll[alarm.id] = self._poll_number
            try:
                is_new = await on_alarm_callback(alarm)
                if is_new:
                    new_count += 1
            except Exception as e:
                logger.error(f"Error processing polled alarm {alarm.id}: {e}")
        if len(self._tried_in_poll) > _TRIED_KEPT:
            newest = sorted(self._tried_in_poll.items(), key=lambda item: item[1])[-_TRIED_KEPT:]
            self._tried_in_poll = dict(newest)

        if new_count > 0:
            logger.info(f"Divera poll: found {new_count} new alarm(s)")

        if self.take_repeats is not None:
            try:
                await self.take_repeats([a for a in alarms if a.id in known])
            except Exception as e:
                logger.error("Error taking in repeated Divera alarms: %s", type(e).__name__)

        # After the intake, so an alarm this poll just took into the pool gets its answers too.
        if self.responses_sink is not None:
            try:
                await self._store_responses(data)
            except Exception as e:
                logger.error("Error storing Divera responses: %s", type(e).__name__)

    async def _store_responses(self, data: dict[str, Any]) -> None:
        """Normalise every alarm's Rückmeldungen out of the `/alarms` answer we already have."""
        if self.responses_sink is None or self._http_client is None:
            return
        items = divera_responses.alarm_items(data)
        needed: set[int] = set()
        for item in items:
            needed |= divera_responses.answered_status_ids(item)
        # At most once per 6 h, and only when some alarm carries answers.
        catalogue = await divera_responses.status_catalogue.ensure(self._http_client, needed)
        parsed: dict[int, dict[str, Any]] = {}
        for item in items:
            alarm_id = divera_responses.as_int(item.get("id"))
            answers = divera_responses.parse_alarm(item, catalogue)
            if alarm_id and answers is not None:
                parsed[alarm_id] = answers
        if parsed:
            await self.responses_sink(parsed)

    def _parse_alarms_response(self, data: dict[str, Any]) -> list[schemas.DiveraWebhookPayload]:
        """
        Parse Divera API response into webhook payload format.

        The API returns alarms in format:
        {
            "success": true,
            "data": {
                "items": {
                    "123": { alarm data },
                    "456": { alarm data }
                }
            }
        }
        """
        alarms: list[schemas.DiveraWebhookPayload] = []

        if not data.get("success"):
            logger.warning("Divera API returned success=false")
            return alarms

        items = data.get("data", {}).get("items", {})

        # Items can be dict or list depending on Divera API version
        if isinstance(items, dict):
            items = list(items.values())

        for item in items:
            try:
                # Skip closed/archived alarms
                if item.get("closed") or item.get("archived"):
                    continue

                sent_as = item.get("foreign_id")
                # A bool is an int too.
                is_number = type(sent_as) in (str, int) and len(str(sent_as)) <= schemas.DIVERA_NUMBER_MAX
                alarm = schemas.DiveraWebhookPayload(
                    id=int(item.get("id", 0)),
                    number=(sent_as if is_number else None) or item.get("number") or "",
                    foreign_id=sent_as,
                    title=item.get("title", ""),
                    text=item.get("text", ""),
                    address=item.get("address", ""),
                    lat=item.get("lat"),
                    lng=item.get("lng"),
                    cluster=item.get("cluster", []),
                    group=item.get("group", []),
                    vehicle=item.get("vehicle", []),
                    ts_create=item.get("ts_create") or item.get("date"),
                    ts_update=item.get("ts_update"),
                )
                alarms.append(alarm)
            except Exception as e:
                logger.warning(f"Failed to parse alarm: {e}")

        # Sort by creation time, newest first
        alarms.sort(key=lambda a: a.ts_create or 0, reverse=True)

        return alarms


# Global poller instance
divera_poller = DiveraPoller()


async def _take_in_polled_alarm(payload: schemas.DiveraWebhookPayload) -> bool:
    """One polled alarm into the pool, auto-attached like a webhook's. True if it was new."""
    async with async_session_maker() as db:
        try:
            emergency = await store_or_take_repeat(db, payload)
            if emergency is None:  # the webhook was first
                await db.commit()  # this loop owns the transaction
                return False
            logger.info(
                "Divera poll: new emergency ID %s, Divera ID %s, Title: %s",
                emergency.id,
                emergency.divera_id,
                emergency.title,
            )
            # Divera lists an alarm for days: one that does not say when it went out may be an old
            # one. It joins a running call, but opens none.
            incident = await try_auto_attach(db, emergency, may_open=alarm_sent_at(emergency) is not None)
            look_up_after_commit(db, emergency)
            await db.commit()  # this loop owns the transaction; the boards refetch on the broadcasts
            await broadcast_emergency_received(
                schemas.DiveraEmergencyResponse.model_validate(emergency).model_dump(mode="json"),
                auto_attached=incident is not None,
                source="poll",
            )
            return True
        except Exception:
            # With the traceback: an alarm that failed here is one the board never showed.
            logger.exception("Error processing polled alarm %s", payload.id)
            return False


async def _known_polled_alarm_ids(divera_ids: list[int]) -> set[int]:
    """The listed Divera alarms already in the pool (webhook or an earlier poll)."""
    if not divera_ids:
        return set()
    async with async_session_maker() as db:
        return await divera_crud.known_divera_ids(db, divera_ids)


async def _take_polled_repeats(alarms: list[schemas.DiveraWebhookPayload]) -> None:
    """Addresses and coordinates that came after an alarm's first version (``take_repeat``). One
    query for the list; then a transaction per alarm that has something, because each one locks an
    alarm and then its card."""
    async with async_session_maker() as db:
        pool = await divera_crud.pool_versions(db, [alarm.id for alarm in alarms])
        home_city = await read(db, HOME_CITY)
    for alarm in alarms:
        known = pool.get(alarm.id)
        if known is None:
            continue
        newer = alarm.version is not None and (known.version is None or alarm.version > known.version)
        moved = bool((alarm.address or "").strip()) and not same_place(known.address, alarm.address, home_city)
        if newer or moved or (pin(alarm.lat, alarm.lng) and not known.has_pin):
            async with async_session_maker() as db:
                await take_repeat(db, alarm)
                await db.commit()  # this loop owns the transaction


async def _store_polled_responses(snapshots: dict[int, dict[str, Any]]) -> None:
    """Store the Rückmeldungen of the polled alarms; tell the boards when they changed."""
    async with async_session_maker() as db:
        event_ids, incident_ids = await divera_responses.store_snapshots(db, snapshots)
        # Committed before the purge: holding the stored alarms while the purge locks expired
        # ones of the same Ereignis inverted the ascending order an archive locks them in.
        await db.commit()  # this loop owns the transaction
        await divera_responses.purge_expired(db)
        await db.commit()
    if event_ids or incident_ids:
        await broadcast_divera_responses_update(event_ids, incident_ids)


async def start_divera_polling() -> None:
    """Start the poll with the app's sinks. A no-op without DIVERA_ACCESS_KEY (logged)."""
    if not divera_poller.is_configured:
        logger.info("Divera polling disabled (no DIVERA_ACCESS_KEY configured)")
        return
    divera_poller.responses_sink = _store_polled_responses
    divera_poller.known_alarm_ids = _known_polled_alarm_ids
    divera_poller.take_repeats = _take_polled_repeats
    await divera_poller.start_polling(_take_in_polled_alarm)
