"""KP Rück's half of the nightly encrypted off-site backup: when it runs, what it takes, what it reports.

The engine (dump, encryption, SharePoint, retention) is ``app/offsite_store.py``, shared with KP Front.

The scheduler asks several times a night; :func:`tick` does nothing once a backup of the last
``FRESH`` hours exists, so a restart or a SharePoint outage costs an hour, not the night. The photos
are pinned (a second name of the same file, no copy) BEFORE the dump and again AFTER it: the first
holds a photo that is deleted while the dump runs, the second one that arrives before its row is
read, and the whole photo where a merge replaced a cut copy. Only a photo that comes and goes within
those seconds can be missing; the backup is made then too, and names it.

The last result is the ``settings`` row ``offsite_backup.status``. ``background/heartbeat.py`` turns
the external monitor red when it is older than ``OVERDUE``.
"""

import asyncio
import contextlib
import fcntl
import json
import os
import shutil
import tempfile
from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import httpx
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.cron import CronTrigger
from sqlalchemy import exists, select, text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, AsyncSession

from app.config import settings
from app.environment import offsite_backup_allowed
from app.logging_config import get_logger
from app.models import Event, Setting
from app.offsite_store import BackupError, Target, dump_database, refuse_first_copy_while_busy, upload_set

logger = get_logger(__name__)

Sessions = Callable[[], AsyncSession]

APP = "kp-rueck"
STATUS_KEY = "offsite_backup.status"
#: How long a backup counts as «tonight's»: less than a day, more than the night's own window.
FRESH = timedelta(hours=20)
OVERDUE = timedelta(days=2)
#: A real Ereignis with activity this recent is running; one that nobody archived is not.
ACTIVE = timedelta(hours=3)


def enabled() -> bool:
    """Configured, and this is the live board: never staging, a mirror, a dev machine or the demo."""
    return bool(settings.offsite_backup_folder_id) and offsite_backup_allowed() and not settings.demo_mode


def _target() -> Target:
    return Target(
        tenant_id=settings.offsite_backup_tenant_id,
        client_id=settings.offsite_backup_client_id,
        client_secret=settings.offsite_backup_client_secret,
        drive_id=settings.offsite_backup_drive_id,
        folder_id=settings.offsite_backup_folder_id,
        recipient=settings.offsite_backup_age_recipient,
    )


async def named_photos(db: AsyncConnection) -> set[str]:
    """Every photo a report names, as its path below the photo directory."""
    rows = await db.execute(
        text(
            "SELECT incident_id || '/' || jsonb_array_elements_text(photos_json) FROM reko_reports "
            "WHERE jsonb_typeof(photos_json) = 'array' UNION "
            "SELECT incident_id || '/' || jsonb_array_elements_text(photos_json) FROM schadenplatz_reports "
            "WHERE jsonb_typeof(photos_json) = 'array' UNION "
            "SELECT incident_id || '/' || photo_id || '.jpg' FROM kp_front_photos"
        )
    )
    return set(rows.scalars())


async def _einsatz_running(db: AsyncSession) -> bool:
    active = (
        Event.archived_at.is_(None)
        & Event.training_flag.is_(False)
        & (Event.last_activity_at > datetime.now(UTC) - ACTIVE)
    )
    return bool(await db.scalar(select(exists().where(active))))


@contextlib.contextmanager
def _work_directory(photos: Path) -> Iterator[Path]:
    """The one run's private directory, on the photos' own volume: a second name needs the same one."""
    directory = photos / ".offsite-backup"
    directory.mkdir(parents=True, exist_ok=True)
    with (directory / "run.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise BackupError("another backup is already running") from None
        for old in directory.glob("work-*"):  # a killed run may have left one
            shutil.rmtree(old)
        with tempfile.TemporaryDirectory(prefix="work-", dir=directory) as work:
            yield Path(work)


def _pin(photos: Path, destination: Path) -> None:
    """Give every photo a second name; a file that was replaced since the last call replaces its pin.
    Skips hidden directories and downloads that still run."""
    fresh = destination / ".new"
    for directory, subdirectories, names in os.walk(photos):
        subdirectories[:] = [name for name in subdirectories if not name.startswith(".")]
        for name in names:
            source = Path(directory, name)
            if name.startswith(".") or name.endswith(".part") or source.is_symlink():
                continue
            target = destination / source.relative_to(photos)
            target.parent.mkdir(parents=True, exist_ok=True)
            with contextlib.suppress(FileNotFoundError):  # just deleted
                os.link(source, fresh)
                fresh.replace(target)
                fresh.unlink(missing_ok=True)  # replacing a name of the same file does nothing


async def run(engine: AsyncEngine, sessions: Sessions, client: httpx.AsyncClient) -> dict[str, Any]:
    """Take and upload one backup. Raises when it is not complete."""
    target = _target()
    photos = Path(settings.photos_dir)

    async def busy() -> bool:
        async with sessions() as db:
            return await _einsatz_running(db)

    index = photos / ".offsite-backup" / "index.json"
    await refuse_first_copy_while_busy(index, busy)
    with _work_directory(photos) as work:
        files = work / "photos"
        files.mkdir()
        await asyncio.to_thread(_pin, photos, files)
        dump = await dump_database(engine, target.recipient, work / "db.dump.age", named_photos)
        await asyncio.to_thread(_pin, photos, files)
        return await upload_set(
            client,
            app=APP,
            target=target,
            dump=dump,
            files=files,
            index=index,
            work=work,
            busy=busy,
        )


async def _status(db: AsyncSession) -> dict[str, Any]:
    row = await db.get(Setting, STATUS_KEY)
    return json.loads(row.value) if row else {}


async def _record(sessions: Sessions, **changes: Any) -> None:
    async with sessions() as db:
        status = await _status(db) | changes
        row = await db.get(Setting, STATUS_KEY)
        if row is None:
            db.add(Setting(key=STATUS_KEY, value=json.dumps(status)))
        else:
            row.value = json.dumps(status)
        await db.commit()  # a job of its own, no request around it


async def note_switch(sessions: Sessions) -> None:
    """Keep the moment this backup was switched on (``since``), and drop it when it is off, so that
    :func:`overdue` also misses a backup whose job never runs."""
    async with sessions() as db:
        noted = bool((await _status(db)).get("since"))
    if enabled() and not noted:
        await _record(sessions, since=datetime.now(UTC).isoformat())
    elif noted and not enabled():
        await _record(sessions, since=None, report=None)


async def overdue(db: AsyncSession) -> str | None:
    """What the monitor's alert says when there was no backup for ``OVERDUE``, counted from the
    switch-on if that is later (never noted: at once), or when old sets could not be deleted."""
    if not enabled():
        return None
    status = await _status(db)
    succeeded = status.get("last_success")
    known = [datetime.fromisoformat(stamp) for stamp in (succeeded, status.get("since")) if stamp]
    # The reason stays in the log: the monitor is somebody else's server.
    if known and datetime.now(UTC) - max(known) <= OVERDUE:
        failed = (status.get("report") or {}).get("cleanupError")
        return "Externe Sicherung: alte Sicherungen nicht gelöscht" if failed else None
    last = f"letzte am {succeeded[:16].replace('T', ' ')} UTC" if succeeded else "noch keine erfolgreich"
    return f"Externe Sicherung: überfällig ({last})"


async def tick() -> None:
    """One attempt, unless tonight's backup exists. Never raises."""
    from app.database import async_session_maker, engine

    if enabled():
        await attempt(engine, async_session_maker)


async def attempt(engine: AsyncEngine, sessions: Sessions) -> None:
    now = datetime.now(UTC)
    try:
        async with sessions() as db:
            status = await _status(db)
        if (last := status.get("last_success")) and now - datetime.fromisoformat(last) < FRESH:
            return
        await _record(sessions, since=status.get("since") or now.isoformat(), last_attempt=now.isoformat())
        async with httpx.AsyncClient(timeout=120) as client:
            report = await run(engine, sessions, client)
        await _record(sessions, last_success=datetime.now(UTC).isoformat(), error=None, report=report)
    except Exception as error:
        logger.exception("BACKUP FAILED: the off-site backup did not complete")
        with contextlib.suppress(Exception):  # the database itself can be the failure
            await _record(sessions, error=str(error)[:400] if isinstance(error, BackupError) else type(error).__name__)
    else:
        logger.info("Off-site backup complete: %s", report)


async def start(scheduler: AsyncIOScheduler) -> None:
    """At the start of the app (background/jobs.py)."""
    from app.database import async_session_maker

    schedule(scheduler)
    await note_switch(async_session_maker)


def schedule(scheduler: AsyncIOScheduler) -> None:
    """Add the nightly attempts to the app's scheduler. Nothing when off."""
    if not enabled():
        logger.info("Off-site backup disabled (OFFSITE_BACKUP_* unset, or not the live board)")
        return
    scheduler.add_job(
        tick,
        CronTrigger(hour="1-4", minute=47, timezone=ZoneInfo("Europe/Zurich")),
        id="offsite_backup",
        max_instances=1,
        coalesce=True,
        misfire_grace_time=1800,
    )
    logger.info("Off-site backup scheduled (nightly)")
