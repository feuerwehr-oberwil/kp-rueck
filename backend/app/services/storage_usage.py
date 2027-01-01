"""Measured on-disk usage behind the operator's storage limits.

Two numbers, deliberately measured two different ways because they live in two different
places on a station box:

* **Database** — ``pg_database_size(current_database())``. That is what Postgres itself has
  written for this database (heap, indexes, TOAST), on whatever volume PGDATA sits on. It is
  NOT the free space of that volume, and it does not include WAL or other databases on the
  same cluster.
* **Photos** — the byte sum of the tree under ``photo_storage.photos_dir``. In the compose
  stack that is a bind/volume mount which may well be a different filesystem than PGDATA, so
  the two numbers must not be added together and are reported separately.

Both are read by the notification evaluation (the watch loop, once a minute for every open
Ereignis), so both are cached process-wide for ``CACHE_TTL_SECONDS``: a photo tree walk is one
``stat`` per file and ``pg_database_size`` stats every relation file of the database. Disk
usage moves in minutes, not seconds — measuring it per Ereignis per tick would be pure waste.
A single lock keeps concurrent readers from stampeding into the same measurement.

``disk_status`` is the other question: how much room the photo volume has LEFT, whatever fills it.
"""

from __future__ import annotations

import asyncio
import logging
import os
import shutil
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings

logger = logging.getLogger(__name__)

#: Binary GB — the unit the settings inputs are labelled in.
BYTES_PER_GB = 1024**3

#: How long a measurement stays fresh. Long enough that the evaluation of every open Ereignis
#: costs one measurement per five minutes, short enough that an operator who just deleted
#: an event sees the alarm clear within a coffee break.
CACHE_TTL_SECONDS = 300.0


@dataclass(frozen=True)
class StorageUsage:
    """Measured bytes, or ``None`` where the measurement was not possible.

    ``None`` is not zero: an unreadable photo directory or a non-Postgres bind must not read
    as «plenty of room left», so callers skip the comparison entirely rather than compare
    against 0.
    """

    database_bytes: int | None
    photo_bytes: int | None


_cache: tuple[float, StorageUsage] | None = None
_lock = asyncio.Lock()


async def _measure_database_bytes(db: AsyncSession) -> int | None:
    """Size of the connected Postgres database, or ``None`` if it cannot be determined."""
    dialect = getattr(db.bind, "dialect", None)
    if dialect is None or dialect.name != "postgresql":
        # Guarded rather than attempted: a failing statement aborts the surrounding
        # transaction, and this runs in the middle of notification evaluation.
        return None

    try:
        result = await db.execute(text("SELECT pg_database_size(current_database())"))
        return int(result.scalar_one())
    except Exception as e:  # pragma: no cover - depends on server permissions
        logger.debug("pg_database_size failed: %s", e)
        return None


def _measure_tree_bytes(root: Path) -> int | None:
    """Sum the file sizes under ``root``. Blocking — call from a worker thread.

    Symlinked directories are not followed (``os.walk`` default), so a stray link cannot
    make the photo volume look like the whole host. Files that vanish mid-walk — an upload
    being replaced, a deleted incident's folder – are skipped rather than raised on. Hidden
    directories are not photos: the off-site backup keeps second names of them there for a night.
    """
    if not root.is_dir():
        # No photos yet is a legitimate zero, not a failure.
        return 0 if not root.exists() else None

    total = 0
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [name for name in dirnames if not name.startswith(".")]
        for name in filenames:
            try:
                total += os.lstat(os.path.join(dirpath, name)).st_size
            except OSError:
                continue
    return total


async def _measure_photo_bytes() -> int | None:
    """Byte sum of the photo storage tree, resolved from the photo storage service."""
    from .photo_storage import photo_storage

    try:
        return await asyncio.to_thread(_measure_tree_bytes, photo_storage.photos_dir)
    except OSError as e:
        logger.debug("Photo storage measurement failed: %s", e)
        return None


async def get_storage_usage(db: AsyncSession, *, max_age_seconds: float = CACHE_TTL_SECONDS) -> StorageUsage:
    """Return measured storage usage, re-measuring only once per ``max_age_seconds``.

    Pass ``max_age_seconds=0`` to force a fresh measurement.
    """
    global _cache

    now = time.monotonic()
    cached = _cache
    if cached is not None and now - cached[0] < max_age_seconds:
        return cached[1]

    async with _lock:
        # Another poll may have measured while we waited for the lock.
        cached = _cache
        now = time.monotonic()
        if cached is not None and now - cached[0] < max_age_seconds:
            return cached[1]

        usage = StorageUsage(
            database_bytes=await _measure_database_bytes(db),
            photo_bytes=await _measure_photo_bytes(),
        )
        _cache = (time.monotonic(), usage)
        return usage


def reset_storage_usage_cache() -> None:
    """Drop the cached measurement (tests, and after a bulk delete)."""
    global _cache
    _cache = None


def format_gb(num_bytes: int) -> str:
    """German-formatted GB with one decimal, e.g. ``4,7``."""
    return f"{num_bytes / BYTES_PER_GB:.1f}".replace(".", ",")


#: Below this share of free disk, /health reports «low» and the heartbeat tells the monitor
#: (background/heartbeat.py). Chosen so there is room to act — Postgres stops writing when the
#: volume actually fills, and on a station box the database, the photos and the pre-migration
#: dumps all share one disk.
DISK_WARN_FREE_RATIO = 0.10


def disk_status() -> dict[str, Any]:
    """
    Free space on the volume holding uploaded photos (the same disk as the database on a
    single-box deployment).

    Deliberately advisory in /health: it never changes the HTTP status. A nearly-full disk is a
    problem that has not happened yet, and failing the health check over it would take the board
    down during an operation to warn about a disk that still works.
    """
    probe = os.path.abspath(settings.photos_dir)
    # disk_usage needs an existing path; climb to the nearest existing ancestor.
    while probe and not os.path.exists(probe):
        parent = os.path.dirname(probe)
        if parent == probe:
            break
        probe = parent
    try:
        usage = shutil.disk_usage(probe or os.sep)
    except OSError:
        logger.warning("disk_usage failed for %s", probe, exc_info=True)
        return {"status": "unknown"}

    free_ratio = usage.free / usage.total if usage.total else 0.0
    return {
        "status": "low" if free_ratio < DISK_WARN_FREE_RATIO else "ok",
        "free_bytes": usage.free,
        "total_bytes": usage.total,
        "free_percent": round(free_ratio * 100, 1),
    }
