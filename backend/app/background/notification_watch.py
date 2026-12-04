"""Evaluates the notification rules on a clock – the one place that evaluates them.

The rules (Einsatz too long in a status, no Mannschaft, Dienstzeit, a vehicle arrived, storage)
run here once a minute for every open Ereignis. `GET /notifications/` only reads the rows this
loop stored; a board fetches them when it connects, and again when this loop sends the
`notification_update` that says the list changed. An Ereignis the loop has not evaluated yet –
a new one, or every open one after a start – gets its first look on the loop's next turn (the
turns start `NEW_EVENT_SECONDS` apart), and what that look finds is sent too.

On a standby box the loop runs as well. It writes only in an Ereignis the box leads
(`notification_service.evaluate_notifications`); a mirrored one keeps the hosted board's rows,
and the boards on the box are told when replication changed them.
On an unused demo the loop does nothing, so the demo can sleep (app/demo_activity.py).
"""

import asyncio
import contextlib
import time
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ..database import async_session_maker
from ..demo_activity import demo_idle
from ..logging_config import get_logger
from ..models import Event
from ..services import notification_service
from ..utils.failure_latch import FailureLatch
from ..websocket_manager import broadcast_notification_update

logger = get_logger(__name__)
#: A turn that cannot list the open Ereignisse (no database): logged once, not every five seconds.
_failures = FailureLatch(logger, "Notification watch")

#: Every open Ereignis is evaluated this often.
INTERVAL_SECONDS = 60.0
#: From the start of one turn of the loop to the start of the next. A turn asks one small
#: question (which Ereignisse are open) and evaluates the ones it has not evaluated yet; the
#: rules for the others stay on the minute. A new Ereignis waits at most this long for its first
#: evaluation – longer only while evaluations that began before it opened still run (they run
#: one at a time).
NEW_EVENT_SECONDS = 5.0
_task: asyncio.Task[None] | None = None

#: What each open Ereignis's list looked like after its last evaluation – (id, dismissed, message,
#: version), so a new row, a resolved one and a text kept up to date in place (Dienstzeit) all
#: count. `version` is what the bell sends with a dismissal: a grouped row can name other people
#: under the same text, and a board that was not told would have its dismissal refused.
#: No entry: no evaluation of it has worked yet.
Fingerprint = frozenset[tuple[UUID, bool, str, str]]
_seen: dict[UUID, Fingerprint] = {}


async def evaluate_open_events(
    session_maker: async_sessionmaker[AsyncSession] | None = None, *, new_only: bool = False
) -> list[UUID]:
    """One tick. Returns the Ereignisse whose list changed since their last evaluation (and were told).

    `new_only` leaves out the Ereignisse evaluated before; one whose first evaluation failed
    is not among them, so the next turn tries it again. `session_maker` is for tests; the loop
    uses the app's own.
    """
    maker = async_session_maker if session_maker is None else session_maker
    async with maker() as db:
        event_ids = list(await db.scalars(select(Event.id).where(Event.archived_at.is_(None))))
    for gone in set(_seen) - set(event_ids):
        del _seen[gone]

    changed: list[UUID] = []
    for event_id in event_ids:
        if new_only and event_id in _seen:
            continue
        # A first look compares with an empty list: the boards only read, so every row it finds
        # is sent.
        before = _seen.get(event_id, frozenset())
        try:
            # One session and one commit per Ereignis: a failure in one leaves the others alone.
            async with maker() as db:
                notifications = await notification_service.evaluate_notifications(db, event_id)
                fingerprint: Fingerprint = frozenset((n.id, n.dismissed, n.message, n.version) for n in notifications)
                await db.commit()  # this loop owns the transaction – there is no request to commit it
        except Exception:
            logger.exception("Notification evaluation failed for Ereignis %s", event_id)
            continue
        _seen[event_id] = fingerprint
        if before != fingerprint:
            changed.append(event_id)
            await broadcast_notification_update({"event_id": str(event_id)}, "refresh")
    return changed


async def _watch() -> None:
    next_full = time.monotonic()  # every open Ereignis at once after a start
    while True:
        started = time.monotonic()
        if not demo_idle():
            full = started >= next_full
            if full:
                next_full = started + INTERVAL_SECONDS
            try:
                await evaluate_open_events(new_only=not full)
            except Exception as exc:  # a failed turn must never end the loop
                _failures.failed(exc)
            else:
                _failures.ok()
        # Counted from the start of the turn: the time the evaluations took is not added on top.
        await asyncio.sleep(max(0.0, started + NEW_EVENT_SECONDS - time.monotonic()))


def start_notification_watch() -> None:
    """Start the loop (once). Called from the lifespan."""
    global _task
    if _task is None or _task.done():
        _task = asyncio.create_task(_watch())


async def stop_notification_watch() -> None:
    """Cancel the loop on shutdown."""
    global _task
    if _task is not None:
        _task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await _task
        _task = None
    _seen.clear()
