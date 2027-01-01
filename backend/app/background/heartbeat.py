"""Dead-man's switch: ping an external monitor on a short cadence.

If this process or its event loop dies, the pings stop and the monitor alerts. That is the
class a plain HTTP probe of /health can miss — and the one that actually happened to the
sibling deployment on 2026-08-03, where a healthy container was stopped, nothing replaced it,
and the first thing that noticed was a person opening the app 25 minutes later.

The check is deliberately *outward*: a watchdog living inside the thing it watches dies with
it, which is exactly what makes the silence meaningful here. Absence of a ping is the signal.

A ping says «the board works», not «the process lives»: it goes out only when the database
takes a write. A live process on a dead or read-only Postgres keeps no board, so its pings stop too
and the monitor alerts.

Two things need a person although the board runs: an off-site backup that is overdue or cannot
delete its old sets (background/offsite_backup.py), and a disk that is nearly full. Then the ping
goes to ``<url>/fail`` with the reason as its body, the Healthchecks convention, so the alert says
why. The monitor alerts when the state changes: once when it starts, once when it is good again.

Fail-open towards the monitor. No URL configured → the job is never scheduled. A failed ping is
logged and swallowed: a monitoring outage must never disturb an operational deployment, and a
station whose board stops working because healthchecks.io is down would be a worse bug than
the one this exists to catch.

Mirrors kp-front's `scheduler.py::_heartbeat` — same env var name, same 60 s cadence, the ping
withheld when the data layer fails, `/fail` when something needs a person – so the two
deployments can be configured and reasoned
about identically.
"""

import asyncio
from collections.abc import Callable
from urllib.parse import urlsplit

import httpx
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.interval import IntervalTrigger
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.background import offsite_backup
from app.config import settings
from app.database import async_session_maker
from app.logging_config import get_logger
from app.services.storage_usage import disk_status
from app.utils.failure_latch import FailureLatch

logger = get_logger(__name__)

#: Matches kp-front. With a monitor period of 1 min and a few minutes of grace, a stopped
#: container surfaces in roughly the time it takes to walk to the tablet and find it dead.
PING_INTERVAL_SECONDS = 60

#: How long the database has to answer. Short on purpose: a Postgres that hangs and a pool with
#: no free connection are «down» for the operator too, and the pool alone would wait 30 s.
DB_CHECK_TIMEOUT_SECONDS = 3.0

#: A low disk counts as good again only from here, above the 10 % where it is «low»: a disk that
#: sits at the limit, or that the nightly backup fills for an hour, sends one alert and not ten.
DISK_GOOD_AGAIN_PERCENT = 12.0

_disk_low = False

_database_failures = FailureLatch(logger, "Heartbeat withheld: database check")


async def _database_answers(session_maker: Callable[[], AsyncSession]) -> bool:
    """One tiny write through the app's pool, bounded by `DB_CHECK_TIMEOUT_SECONDS`: a
    read-only database still answers a question. A row lock IS a write, and it leaves no row, no audit
    entry and nothing for a standby box to copy. It needs no new page, so it does not prove that there
    is room: that is `_disk_concern`. A failure is logged once until it recovers."""
    try:
        async with asyncio.timeout(DB_CHECK_TIMEOUT_SECONDS):
            async with session_maker() as db:
                await db.execute(text("SELECT 1 FROM settings LIMIT 1 FOR UPDATE SKIP LOCKED"))
                await db.commit()
    except Exception as exc:
        _database_failures.failed(exc)
        return False
    _database_failures.ok()
    return True


async def _backup_concern(session_maker: Callable[[], AsyncSession]) -> str | None:
    """What is wrong with the off-site backup. A status that cannot be read counts."""
    try:
        async with asyncio.timeout(DB_CHECK_TIMEOUT_SECONDS):
            async with session_maker() as db:
                return await offsite_backup.overdue(db)
    except Exception:
        logger.warning("Heartbeat: the backup status is unreadable", exc_info=True)
        return "Externe Sicherung: Stand nicht lesbar" if offsite_backup.enabled() else None


def _disk_concern() -> str | None:
    """What is wrong with the disk. An unreadable one keeps the last answer."""
    global _disk_low
    disk = disk_status()
    free = disk.get("free_percent")
    if free is not None:
        _disk_low = disk["status"] == "low" or (_disk_low and free < DISK_GOOD_AGAIN_PERCENT)
    if not _disk_low:
        return None
    return "Speicherplatz knapp" if free is None else f"Speicherplatz knapp: noch {free:.0f} % frei"


async def ping(session_maker: async_sessionmaker[AsyncSession] | None = None) -> bool:
    """One tick: ping the configured URL if the database takes a write. Returns whether the ping
    landed. Never raises.

    `session_maker` is for tests; the job uses the app's own.
    """
    if not settings.healthcheck_ping_url:
        return False
    if not await _database_answers(async_session_maker if session_maker is None else session_maker):
        return False
    concerns = (await _backup_concern(session_maker or async_session_maker), _disk_concern())
    concern = "; ".join(filter(None, concerns))
    # The session is closed again here: a monitor that answers slowly holds no pooled connection.
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            if concern:
                url = urlsplit(settings.healthcheck_ping_url)
                fail = url._replace(path=url.path.rstrip("/") + "/fail").geturl()
                await client.post(fail, content=concern.encode())
            else:
                await client.get(settings.healthcheck_ping_url)
        return True
    except Exception:
        logger.warning("Heartbeat ping failed (non-fatal)")
        return False


def schedule(scheduler: AsyncIOScheduler) -> None:
    """Add the ping to the app's scheduler (background/jobs.py). Nothing without a URL."""
    if not settings.healthcheck_ping_url:
        logger.info("Heartbeat disabled (HEALTHCHECK_PING_URL unset)")
        return
    scheduler.add_job(
        ping,
        IntervalTrigger(seconds=PING_INTERVAL_SECONDS),
        id="heartbeat",
        max_instances=1,
        coalesce=True,
    )
    logger.info("Heartbeat scheduled (%ds)", PING_INTERVAL_SECONDS)
