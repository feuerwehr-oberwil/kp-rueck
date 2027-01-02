"""Send the live link to KP Front what changed (services/kp_front_link.tick). Never raises."""

from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.interval import IntervalTrigger

from app.logging_config import get_logger

logger = get_logger(__name__)

TICK_SECONDS = 3


async def send_due() -> None:
    from app.services import kp_front_link

    try:
        await kp_front_link.tick()
    except Exception:
        logger.exception("The live link to KP Front failed (non-fatal)")


async def read_photos() -> None:
    from app.services import kp_front_link_fields

    try:
        await kp_front_link_fields.photo_tick()
    except Exception:
        logger.exception("Reading the photos of KP Front failed (non-fatal)")


def schedule(scheduler: AsyncIOScheduler) -> None:
    """Every few seconds while the link is on (background/jobs.py)."""
    from app.services.kp_front_link_view import enabled

    if not enabled():
        return
    logger.info("The live link to KP Front is on")
    # Two jobs: a slow photo holds up no state.
    for job_id, job in (("kp_front_link", send_due), ("kp_front_link_photos", read_photos)):
        scheduler.add_job(
            job,
            IntervalTrigger(seconds=TICK_SECONDS),
            id=job_id,
            max_instances=1,
            coalesce=True,
            misfire_grace_time=None,  # late on a busy machine is better than skipped
            replace_existing=True,
        )
