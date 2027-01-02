"""Scheduler for the copies from KP Front (app/services/map_layers.py).

At startup and every 6 hours: the list of layers, and the offline map, so that both are here before
the internet is gone. The utility layers are fetched by the first board that shows them. Without
KP_FRONT_LAYERS_* nothing is scheduled and the copies are deleted.
"""

from datetime import UTC, datetime

from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.interval import IntervalTrigger

from app.config import settings
from app.database import async_session_maker
from app.services import map_layers
from app.services.settings import MAP_UTILITY_LAYERS, read

INTERVAL_HOURS = 6


async def poll() -> None:
    async with async_session_maker() as db:
        keep_utility = await read(db, MAP_UTILITY_LAYERS)
    map_layers.tidy(keep_utility=keep_utility)
    await map_layers.refresh()
    await map_layers.fetch_own_maps()


def schedule(scheduler: AsyncIOScheduler) -> None:
    """Add the round to the app's scheduler (background/jobs.py)."""
    if not settings.kp_front_layers_configured:
        map_layers.tidy(keep_utility=False)
        return
    scheduler.add_job(
        poll,
        IntervalTrigger(hours=INTERVAL_HOURS),
        id="map_layers",
        max_instances=1,
        coalesce=True,
        next_run_time=datetime.now(UTC),
    )
