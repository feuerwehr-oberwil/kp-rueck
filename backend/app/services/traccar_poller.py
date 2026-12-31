"""Traccar GPS polling service for real-time vehicle position broadcasts.

Polls Traccar server-side and broadcasts positions/trails via WebSocket,
replacing N independent client-side polls with a single server-side poll.
Runs from boot (a job of background/jobs.py) whenever there is anything to poll, board
open or not: the GPS automation it drives must not pause when nobody is looking.
"""

import asyncio
import contextlib
import logging
from datetime import UTC, datetime, timedelta

from ..traccar import VehiclePosition, traccar_client
from ..utils.failure_latch import FailureLatch

logger = logging.getLogger(__name__)
_positions_failures = FailureLatch(logger, "Traccar position poll")
_automation_failures = FailureLatch(logger, "GPS automation run")
_match_failures = FailureLatch(logger, "Count of the vehicles with a tracker")
_trails_failures = FailureLatch(logger, "Traccar trails poll")
#: One latch per Traccar device, dropped when its history reads again.
_trail_device_failures: dict[int, FailureLatch] = {}

POSITIONS_INTERVAL_SECONDS = 10
TRAILS_INTERVAL_SECONDS = 30
TRAILS_HISTORY_MINUTES = 30

#: How old the cached positions may be before a reader stops trusting them. Positions are polled
#: every 10 s, so this is six missed rounds: long enough to ride out a blip, short enough that
#: nothing decides anything on a position from a different phase of the incident.
POSITION_CACHE_MAX_AGE_SECONDS = 60
MATCH_TIMEOUT_SECONDS = 2


def _positions_data(positions: list[VehiclePosition]) -> list[dict[str, object]]:
    """The `vehicle_positions_update` payload."""
    return [
        {
            "device_id": p.device_id,
            "device_name": p.device_name,
            "unique_id": p.unique_id,
            "status": p.status,
            "latitude": p.latitude,
            "longitude": p.longitude,
            "speed": p.speed,
            "course": p.course,
            "last_update": p.last_update.isoformat(),
            "address": p.address,
        }
        for p in positions
    ]


class TraccarPoller:
    """Polls Traccar for positions/trails and broadcasts via WebSocket."""

    def __init__(self) -> None:
        self._positions_task: asyncio.Task[None] | None = None
        self._trails_task: asyncio.Task[None] | None = None
        self._should_poll = False
        self._last_positions: list[VehiclePosition] = []
        self._last_positions_at: datetime | None = None
        self._matched: int | None = None

    @property
    def is_configured(self) -> bool:
        return traccar_client.is_configured

    @property
    def is_polling(self) -> bool:
        return self._positions_task is not None and not self._positions_task.done()

    async def start_polling(self) -> None:
        """Start polling for positions and trails."""
        from .demo_positions import demo_positions_active
        from .gps_simulation import gps_simulation

        if self.is_polling:
            return
        # Also run for simulation-only setups (no Traccar configured): the client
        # then serves purely simulated positions. And on the public demo, whose fixed
        # positions follow the board (services/demo_positions.py).
        if not self.is_configured and not gps_simulation.any_active() and not demo_positions_active():
            return

        self._should_poll = True
        self._positions_task = asyncio.create_task(self._poll_positions())
        self._trails_task = asyncio.create_task(self._poll_trails())
        logger.info(
            "Started Traccar polling (positions: %ds, trails: %ds)", POSITIONS_INTERVAL_SECONDS, TRAILS_INTERVAL_SECONDS
        )

    async def stop_polling(self) -> None:
        """Stop polling."""
        was_polling = self.is_polling
        self._should_poll = False
        for task in (self._positions_task, self._trails_task):
            if task and not task.done():
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await task
        self._positions_task = None
        self._trails_task = None
        # Drop the cache rather than let it age out: once polling stops there is nothing
        # refreshing it, and a reader restarting within the freshness window would otherwise
        # be handed positions from before the gap.
        self._last_positions = []
        self._last_positions_at = None
        self._matched = None
        if was_polling:
            logger.info("Stopped Traccar polling")

    def cached_positions(self, max_age_seconds: int = POSITION_CACHE_MAX_AGE_SECONDS) -> list[VehiclePosition]:
        """Positions from the last successful poll, or `[]` if none are recent enough.

        This is how code that holds a database connection reads positions — never
        `traccar_client` directly. Calling Traccar there means an unreachable GPS server parks a
        pooled connection for the length of its timeout; when the notification rules still ran
        inside every board's `GET /api/notifications/`, that emptied the pool (20 + 10 overflow)
        in well under a minute. The poller already fetches every 10 s for the WebSocket
        broadcast, so reading its result costs nothing and cannot block.
        """
        if self._last_positions_at is None:
            return []
        if (datetime.now(UTC) - self._last_positions_at).total_seconds() > max_age_seconds:
            return []
        return self._last_positions

    def vehicles_with_tracker(self) -> int | None:
        """How many vehicles of the board find their GPS tracker by name, for `GET /health`; None
        while that is not known (no recent answer from Traccar, or a simulated drive hides it).

        Vehicle and tracker are joined by name (services/gps_automation.py), so a rename on either
        side, or a tracker never shared with this app's Traccar user, ends the automation for that
        vehicle without an error. A monitor compares the number with what the station expects.
        """
        at = self._last_positions_at
        if at is None or (datetime.now(UTC) - at).total_seconds() > POSITION_CACHE_MAX_AGE_SECONDS:
            return None
        return self._matched

    async def _count_matched(self, positions: list[VehiclePosition]) -> None:
        """Count once per tick, so `GET /health` never waits for Traccar or for the vehicles table."""
        from sqlalchemy import select

        from ..database import async_session_maker
        from ..models import Vehicle

        # a simulated drive stands in for the real tracker of its vehicle, missing or not
        if not self.is_configured or any(p.unique_id.startswith("sim-") for p in positions):
            self._matched = None
            return
        trackers = {p.device_name.lower() for p in positions}
        try:
            # bounded: the next positions must not wait for a locked table
            async with asyncio.timeout(MATCH_TIMEOUT_SECONDS), async_session_maker() as db:
                names = (await db.execute(select(Vehicle.name).where(Vehicle.archived_at.is_(None)))).scalars()
                self._matched = sum(name.lower() in trackers for name in names)
        except Exception as e:
            self._matched = None
            _match_failures.failed(e)
        else:
            _match_failures.ok()

    async def _poll_positions(self) -> None:
        """Poll vehicle positions and broadcast."""
        from ..websocket_manager import broadcast_vehicle_positions, ws_manager
        from .demo_positions import demo_positions_active

        while self._should_poll:
            try:
                positions = await traccar_client.get_vehicle_positions()
                self._last_positions = positions
                self._last_positions_at = datetime.now(UTC)
                # The demo's boards see its fixed positions (a training drive overlaid); the cache
                # above and the automation below keep only real and simulated ones. Each demo
                # visitor's map follows their own board, so the demo pushes once per login.
                if demo_positions_active():
                    for login in ws_manager.connected_logins():
                        shown = await self._demo_positions(login)
                        await broadcast_vehicle_positions(_positions_data(shown), login=login)
                else:
                    await broadcast_vehicle_positions(_positions_data(positions))
                # GPS-driven status automation (plan 10) — opt-in, off by default. Runs
                # on the same positions we just fetched (no extra Traccar calls) and can
                # never break the broadcast above (it swallows its own errors).
                await self._run_automation(positions)
                await self._count_matched(positions)
            except asyncio.CancelledError:
                break
            except Exception as e:
                _positions_failures.failed(e)
            else:
                _positions_failures.ok()

            try:
                await asyncio.sleep(POSITIONS_INTERVAL_SECONDS)
            except asyncio.CancelledError:
                break

    async def _demo_positions(self, login: str) -> list[VehiclePosition]:
        """On the public demo: its fixed positions as `login`'s board places them (app/demo_scope.py),
        with any training drive overlaid; else none.

        None while no board is connected either: they are read from the database, and a read
        every 10 s would keep an unused demo awake (app/demo_activity.py). Without Traccar the
        rest of the tick touches memory only.
        """
        from ..database import async_session_maker
        from ..demo_activity import demo_unwatched
        from ..demo_scope import scope_to_login
        from .demo_positions import demo_positions_active, demo_vehicle_positions
        from .gps_simulation import gps_simulation

        if not demo_positions_active() or demo_unwatched():
            return []
        async with async_session_maker() as db:
            scope_to_login(db, login)
            return gps_simulation.overlay(await demo_vehicle_positions(db))

    async def _run_automation(self, positions: list[VehiclePosition]) -> None:
        """Run the GPS automation rules in their own DB session, per tick."""
        from ..database import async_session_maker
        from .gps_automation import run_automation_tick

        try:
            async with async_session_maker() as db:
                await run_automation_tick(db, positions)
        except Exception as e:  # the session itself (the tick swallows its own)
            _automation_failures.failed(e)
        else:
            _automation_failures.ok()

    async def _poll_trails(self) -> None:
        """Poll vehicle trails and broadcast."""
        from ..websocket_manager import broadcast_vehicle_trails

        while self._should_poll:
            try:
                now = datetime.now(UTC)
                from_time = now - timedelta(minutes=TRAILS_HISTORY_MINUTES)
                devices = await traccar_client.get_devices()

                trails_data = []
                for device in devices:
                    try:
                        positions = await traccar_client.get_position_history(device.id, from_time, now)
                        if (latch := _trail_device_failures.pop(device.id, None)) is not None:
                            latch.ok()
                        if not positions:
                            continue  # expected: no history in the window
                        trails_data.append(
                            {
                                "device_id": device.id,
                                "device_name": device.name,
                                "points": [
                                    {
                                        "latitude": p.latitude,
                                        "longitude": p.longitude,
                                        "speed": p.speed * 1.852 if p.speed is not None else None,
                                        "timestamp": p.deviceTime.isoformat(),
                                    }
                                    for p in positions
                                ],
                            }
                        )
                    except Exception as e:  # one device's failure must not cost the others their trail
                        _trail_device_failures.setdefault(
                            device.id, FailureLatch(logger, f"Traccar trail of device {device.name} ({device.id})")
                        ).failed(e)

                await broadcast_vehicle_trails(trails_data)
            except asyncio.CancelledError:
                break
            except Exception as e:
                _trails_failures.failed(e)
            else:
                _trails_failures.ok()

            try:
                await asyncio.sleep(TRAILS_INTERVAL_SECONDS)
            except asyncio.CancelledError:
                break


traccar_poller = TraccarPoller()
