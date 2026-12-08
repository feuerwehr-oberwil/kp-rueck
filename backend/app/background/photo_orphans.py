"""Remove stored photos no report points at – the files a crash left behind.

A photo upload writes the JPEG first and commits the report row after it. A refused commit
removes its file (`after_rollback`), but a process killed between the two leaves a file no
row names (hunt 2026-11-24, R4). This job finds those and removes them, every six hours and
once shortly after start.

Never a file a row points at. A file counts as referenced when any of these name it under
its incident's folder: a Reko report, a Schadenplatz-Rapport (KP and /feld), or a Reko row
the one-report migration parked in `reko_reports_folded` (its downgrade puts them back).
A name an open standby conflict holds (`event_conflicts`: the lost row, or a clashing
`photos_json`) is kept in every folder: «Wiederherstellen» or «die andere» puts it back on a
report, whose Einsatz may have changed since.
The folder of a card merged into another (`incidents.merged_into_id`) is never swept: its
photos are the originals «Trennen» copies back – and after a merge by an older build the
only complete ones.
Only files at least `MIN_AGE` old by BOTH their modification and their inode-change time
are candidates: an upload whose commit is still on its way is seconds old, and a copy
(`copy2` keeps the source's mtime) is new by its change time.
A merge attaches existing files under the shared photo-files lock, held to its commit
(`photo_storage.PHOTO_FILES_LOCK`). The sweep takes it exclusively before it lists the files
and holds it to the removal, then reads every reference in ONE statement: under READ
COMMITTED each statement has its own snapshot, and with three reads a change committed
between them (a «Wiederherstellen» that resolves its conflict and writes the report back, a
«Trennen» the standby sync applies) could be missed by both. Not REPEATABLE READ either: its
snapshot would date from the lock wait and miss the rows a merge committed meanwhile. Folders that are not an
incident id, and files at the top of the photo folder, are not touched. A standby box does
not run it: its photos follow the mirrored rows. Nor does the demo: its reset clears the
photo folder. Never raises.
"""

import asyncio
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path

from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.date import DateTrigger
from apscheduler.triggers.interval import IntervalTrigger
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import async_session_maker
from app.logging_config import get_logger
from app.services.photo_storage import lock_photo_files, photo_storage

logger = get_logger(__name__)

#: How old a file must be before it may go – far past any request still on its way.
MIN_AGE = timedelta(hours=24)

#: Every reference, in one statement (one snapshot, see the module header). `kind`:
#: `report` – a file a report names under its incident's folder; `conflict` – a name an open
#: standby conflict can put back (`api/standby._resolution`), kept in every folder; `merged` –
#: the folder of a card merged into another.
_REFERENCES = text(
    """
    SELECT 'report' AS kind, incident_id::text AS folder, jsonb_array_elements_text(photos_json) AS name
      FROM reko_reports WHERE jsonb_typeof(photos_json) = 'array'
    UNION ALL
    SELECT 'report', incident_id::text, jsonb_array_elements_text(photos_json)
      FROM schadenplatz_reports WHERE jsonb_typeof(photos_json) = 'array'
    UNION ALL
    SELECT 'report', incident_id::text, jsonb_array_elements_text(row_json -> 'photos_json')
      FROM reko_reports_folded WHERE jsonb_typeof(row_json -> 'photos_json') = 'array'
    UNION ALL
    SELECT 'conflict', NULL, jsonb_array_elements_text(c."row" -> 'photos_json') FROM event_conflicts c
      WHERE c.resolved_at IS NULL AND jsonb_typeof(c."row" -> 'photos_json') = 'array'
    UNION ALL
    SELECT 'conflict', NULL, jsonb_array_elements_text(c.columns -> 'photos_json' -> side.name)
      FROM event_conflicts c, (VALUES ('kept'), ('lost')) AS side(name)
      WHERE c.resolved_at IS NULL AND jsonb_typeof(c.columns -> 'photos_json' -> side.name) = 'array'
    UNION ALL
    SELECT 'merged', id::text, NULL FROM incidents WHERE merged_into_id IS NOT NULL
    """
)


def _is_old(path: Path, cutoff: float) -> bool:
    """Older than `cutoff` by both modification and change time; False once it is gone."""
    try:
        stat = path.stat()
    except FileNotFoundError:
        return False
    return max(stat.st_mtime, stat.st_ctime) < cutoff


def _old_files(photos_dir: Path, cutoff: float) -> list[tuple[str, Path]]:
    """(incident folder, file) for every file older than `cutoff` in an incident folder."""
    found: list[tuple[str, Path]] = []
    if not photos_dir.is_dir():
        return found
    for folder in photos_dir.iterdir():
        try:
            uuid.UUID(folder.name)
        except ValueError:
            continue
        if not folder.is_dir() or folder.is_symlink():
            continue
        try:
            for path in folder.iterdir():
                if path.is_file() and not path.is_symlink() and _is_old(path, cutoff):
                    found.append((folder.name, path))
        except FileNotFoundError:
            continue  # the folder went while it was read
    return found


async def sweep_orphan_photos(db: AsyncSession, *, now: datetime | None = None) -> int:
    """Remove every old photo file no row names (see the module header). Returns how many."""
    cutoff = ((now or datetime.now(UTC)) - MIN_AGE).timestamp()
    # Until `db`'s transaction ends: no merge attaches a file between the listing and the unlink.
    await lock_photo_files(db, exclusive=True)
    # Files first, references second: a report committed after the listing names an old file
    # only when a merge attached it – and a merge waits for this lock.
    candidates = await asyncio.to_thread(_old_files, photo_storage.photos_dir, cutoff)
    if not candidates:
        return 0
    referenced: set[tuple[str, str]] = set()
    held_by_conflict: set[str] = set()
    merged_away: set[str] = set()
    for kind, folder, name in (await db.execute(_REFERENCES)).all():
        if kind == "report":
            referenced.add((folder, name))
        elif kind == "conflict":
            held_by_conflict.add(name)
        else:
            merged_away.add(folder)
    removed = 0
    for incident_id, path in candidates:
        if incident_id in merged_away or (incident_id, path.name) in referenced or path.name in held_by_conflict:
            continue
        try:
            path.unlink()
            removed += 1
        except FileNotFoundError:
            continue
        except OSError:
            logger.warning("Orphan photo %s/%s could not be removed", incident_id, path.name)
    return removed


async def run_photo_sweep() -> int:
    try:
        async with async_session_maker() as db:
            removed = await sweep_orphan_photos(db)
        if removed:
            logger.info("Photos: removed %d file(s) no report points at", removed)
        return removed
    except Exception as e:
        logger.warning("Orphan photo sweep failed (non-fatal): %s", type(e).__name__)
        return 0


def schedule(scheduler: AsyncIOScheduler) -> None:
    """Add the six-hourly sweep and one run 5 min after boot to the app's scheduler (background/jobs.py)."""
    scheduler.add_job(run_photo_sweep, IntervalTrigger(hours=6), id="photo_sweep", replace_existing=True)
    scheduler.add_job(
        run_photo_sweep,
        DateTrigger(run_date=datetime.now(UTC) + timedelta(minutes=5)),
        id="photo_sweep_startup",
        replace_existing=True,
    )
