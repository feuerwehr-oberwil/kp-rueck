"""Archive an Ereignis that an alarm opened and nobody touched (services/alarm_event.py). Hourly; never raises."""

from datetime import UTC, datetime, timedelta

from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.date import DateTrigger
from apscheduler.triggers.interval import IntervalTrigger

from app.database import async_session_maker
from app.logging_config import get_logger

logger = get_logger(__name__)


async def archive_untouched_events() -> int:
    from app.services.alarm_event import archive_untouched

    try:
        async with async_session_maker() as db:
            archived = await archive_untouched(db)
        if archived:
            logger.info("Archived %d Ereignis(se) that an alarm opened and nobody touched", archived)
        return archived
    except Exception:
        logger.exception("Archiving untouched Ereignisse failed (non-fatal)")
        return 0


def schedule(scheduler: AsyncIOScheduler) -> None:
    """Add the hourly sweep and one run 3 min after boot to the app's scheduler (background/jobs.py)."""
    scheduler.add_job(archive_untouched_events, IntervalTrigger(hours=1), id="untouched_events", replace_existing=True)
    scheduler.add_job(
        archive_untouched_events,
        DateTrigger(run_date=datetime.now(UTC) + timedelta(minutes=3)),
        id="untouched_events_startup",
        replace_existing=True,
    )
