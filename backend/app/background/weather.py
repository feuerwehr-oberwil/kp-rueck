"""Scheduler for the map's weather layer (app/services/weather/service.py).

Radar every 5 minutes, offset 90 s past the slot (MeteoSwiss publishes a frame about a minute
after its nominal time); warnings and the river gauge every 10 minutes. All run once right at
startup so a freshly booted board has weather within seconds, not after the first interval.

Fail-open like the heartbeat: WEATHER_ENABLED=false → nothing is scheduled; a failed round is
recorded in the source's status and swallowed. The board never waits on any of it. On an unused
demo every poll skips its round, so it can sleep (app/demo_activity.py).
"""

from datetime import UTC, datetime

from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.cron import CronTrigger
from apscheduler.triggers.interval import IntervalTrigger

from app.config import settings
from app.database import async_session_maker
from app.demo_activity import demo_idle
from app.logging_config import get_logger
from app.services.settings import WEATHER_GAUGE_STATION, get_station_coordinates, read
from app.services.weather.gauge import STATION_ID
from app.services.weather.service import WARNINGS_INTERVAL_MINUTES, weather_service

logger = get_logger(__name__)


async def poll_radar() -> None:
    if demo_idle():
        return
    await weather_service.poll_radar()


async def poll_warnings() -> None:
    if demo_idle():
        return
    station: tuple[float, float] | None = None
    try:
        async with async_session_maker() as db:
            station = await get_station_coordinates(db)
    except Exception:
        # No database, no station – the warnings round still runs (and reports «no station»).
        logger.warning("Weather: could not read the station coordinates")
    await weather_service.poll_warnings(station)


async def poll_gauge() -> None:
    """The configured BAFU gauge; an empty (or malformed) setting switches it off."""
    if demo_idle():
        return
    station: str | None = None
    try:
        async with async_session_maker() as db:
            station = (await read(db, WEATHER_GAUGE_STATION)).strip() or None
    except Exception:
        logger.warning("Weather: could not read the gauge setting")
        return  # keep what the panel shows; the next round tries again
    if station is not None and not STATION_ID.fullmatch(station):
        logger.warning("Weather: gauge setting %r is not a BAFU station number – gauge off", station)
        station = None
    await weather_service.poll_gauge(station)


def schedule(scheduler: AsyncIOScheduler) -> None:
    """Add the polls to the app's scheduler (background/jobs.py). Nothing with WEATHER_ENABLED=false."""
    if not settings.weather_enabled:
        logger.info("Weather layer disabled (WEATHER_ENABLED=false)")
        return
    now = datetime.now(UTC)
    scheduler.add_job(
        poll_radar,
        # :01:30, :06:30, … – 90 s after each 5-minute slot.
        CronTrigger(minute="1-59/5", second=30),
        id="weather_radar",
        max_instances=1,
        coalesce=True,
        next_run_time=now,
    )
    scheduler.add_job(
        poll_warnings,
        IntervalTrigger(minutes=WARNINGS_INTERVAL_MINUTES),
        id="weather_warnings",
        max_instances=1,
        coalesce=True,
        next_run_time=now,
    )
    scheduler.add_job(
        poll_gauge,
        IntervalTrigger(minutes=WARNINGS_INTERVAL_MINUTES),
        id="weather_gauge",
        max_instances=1,
        coalesce=True,
        next_run_time=now,
    )
    logger.info("Weather scheduled (radar 5 min, warnings and gauge %d min)", WARNINGS_INTERVAL_MINUTES)
