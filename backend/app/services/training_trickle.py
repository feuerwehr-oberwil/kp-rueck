"""The trickled check-in of an Übung: people arrive one by one over a window.

`POST /api/training/events/{id}/simulate/checkin` with `over_minutes` starts it (`start`),
`DELETE` on the same path stops it (`stop`), and so does the end of the Übung
(`services/training_end.py`). One trickle per Ereignis at most. In memory only: a backend
restart drops pending arrivals, which is fine for an exercise aid. The Regie's ⏸ holds it
(`sleep_unpaused`).
"""

import asyncio
import logging
import random
from uuid import UUID

from app.crud import personnel_checkin as checkin_crud
from app.database import async_session_maker
from app.services.training_regie import sleep_unpaused
from app.utils.error_codes import DomainError, ErrorCode
from app.websocket_manager import broadcast_personnel_update

logger = logging.getLogger(__name__)

# Module-level so requests share the guard and the task isn't garbage-collected mid-run.
# `_pending` counts who has not arrived yet, for the stop's answer.
_tasks: dict[UUID, asyncio.Task[None]] = {}
_pending: dict[UUID, int] = {}


def running(event_id: UUID) -> bool:
    task = _tasks.get(event_id)
    return task is not None and not task.done()


def start(event_id: UUID, people: list[tuple[UUID, str]], window_seconds: float) -> None:
    """Check `people` (id, name) in at random offsets across the window. The caller checks `running` first."""
    _pending[event_id] = len(people)
    _tasks[event_id] = asyncio.create_task(_trickle(event_id, people, window_seconds))


def stop(event_id: UUID) -> int:
    """Stop the trickle: whoever has not arrived yet stays away. Returns how many; 0 when none runs."""
    task = _tasks.pop(event_id, None)
    pending = _pending.pop(event_id, 0)
    if not task or task.done():
        return 0
    task.cancel()
    return pending


async def _trickle(event_id: UUID, people: list[tuple[UUID, str]], window_seconds: float) -> None:
    offsets = sorted(random.uniform(window_seconds * 0.05, window_seconds) for _ in people)
    elapsed = 0.0
    for (person_id, name), offset in zip(people, offsets, strict=False):
        await sleep_unpaused(max(0.0, offset - elapsed), event_id)  # the Regie's ⏸ holds the trickle
        elapsed = offset
        _pending[event_id] -= 1
        try:
            async with async_session_maker() as db:
                result = await checkin_crud.check_in_personnel(db, event_id, person_id)
                await db.commit()
            if result:
                await broadcast_personnel_update(
                    {"id": str(person_id), "name": name, "checked_in": True, "event_id": str(event_id)}, "checkin"
                )
        except DomainError as e:
            if e.code != ErrorCode.EVENT_ARCHIVED_NO_NEW:
                logger.error("Trickle check-in failed for %s: %s", name, e)
                continue
            # The Übung was archived: nobody else arrives either.
            _pending[event_id] = 0
            return
        except Exception as e:
            logger.error("Trickle check-in failed for %s: %s", name, e)
