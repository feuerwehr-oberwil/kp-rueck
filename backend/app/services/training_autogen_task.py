"""Background task for training emergency auto-generation.

Started once from the app lifespan (skipped in demo mode) and idles until the
Automatik is switched on. The switch is ``PUT /api/training/events/{id}/autogen``
(``switch_autogen`` below): it sets ``training_autogen_enabled`` and records the
run – which Übung to feed and since when – in the ``training_autogen.run`` row.
The «heisse Phase» (boost) counts from that start. At the max the task switches
itself off and says so (``stopped="max"``), so the page never shows «an» while
nothing comes. A run-less ``enabled=true`` (from before the run row existed)
feeds the newest active training event and boosts from its creation.

The public demo keeps the switch and the run per Ereignis (`settings.event_state_key`), so a
visitor's Automatik is their own. The task does not run there.

Two intake modes (``training_autogen_mode``):
- ``board``  — incidents materialize directly on the board (classic behaviour)
- ``divera`` — simulated alarms drop into the Divera pool so trainees run the
  real alarm-intake workflow (sound, toast, attach) before anything hits the board
"""

import asyncio
import contextlib
import logging
import uuid
from datetime import UTC, datetime, timedelta

from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.database import async_session_maker
from app.models import DiveraEmergency, Event, Incident, Setting
from app.schemas.training import AutogenRun, AutogenStateResponse, RegieRun
from app.services.settings import (
    TRAINING_AUTOGEN_ENABLED,
    TRAINING_AUTOGEN_INTERVAL_MIN,
    TRAINING_AUTOGEN_MAX_EMERGENCIES,
    TRAINING_AUTOGEN_MODE,
    TRAINING_BOOST_DURATION_MIN,
    TRAINING_BOOST_MULTIPLICATOR,
    event_state_key,
    read,
    update_setting,
)
from app.services.training import TrainingGenerator
from app.services.training_lifecycle import TEMPO_FACTOR, all_pauses, shift_past_pauses
from app.websocket_manager import broadcast_message

logger = logging.getLogger(__name__)

ENABLED_KEY = TRAINING_AUTOGEN_ENABLED.key
RUN_KEY = "training_autogen.run"


async def read_autogen_state(db: AsyncSession, event_id: uuid.UUID | None) -> AutogenStateResponse:
    """The switch and the current run – of this Übung in the public demo, else the installation's
    (`event_state_key`; the task passes None). An unreadable run row counts as no run."""
    enabled_key, run_key = event_state_key(ENABLED_KEY, event_id), event_state_key(RUN_KEY, event_id)
    # One query, so a switch-on committed in between cannot pair the new switch with the old run.
    result = await db.execute(select(Setting).where(Setting.key.in_([enabled_key, run_key])))
    rows = {s.key: s.value for s in result.scalars().all()}
    run = None
    if raw := rows.get(run_key):
        with contextlib.suppress(ValidationError):
            run = AutogenRun.model_validate_json(raw)
    enabled = rows.get(enabled_key)
    return AutogenStateResponse(
        enabled=TRAINING_AUTOGEN_ENABLED.default if enabled is None else TRAINING_AUTOGEN_ENABLED.parse(enabled),
        run=run,
    )


async def lock_autogen_rows(db: AsyncSession, event_id: uuid.UUID | None) -> None:
    """Lock the switch and the run row, in key order, before reading or writing either: the switch,
    the end of an Übung (`services/training_end.py`) and the stop at the max then never wait on
    each other in turn. Re-reads them, so a later `read_autogen_state` sees what is committed."""
    keys = [event_state_key(ENABLED_KEY, event_id), event_state_key(RUN_KEY, event_id)]
    await db.execute(
        select(Setting)
        .where(Setting.key.in_(keys))
        .order_by(Setting.key)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


async def switch_autogen(
    db: AsyncSession, enabled: bool, *, event_id: uuid.UUID | None = None, user_id: uuid.UUID | None = None
) -> AutogenStateResponse:
    """Switch the Automatik. On = a new run for ``event_id``, starting now. Flushes, does not commit."""
    await lock_autogen_rows(db, event_id)
    await update_setting(db, event_state_key(ENABLED_KEY, event_id), "true" if enabled else "false", user_id)
    if enabled:
        if event_id is None:
            raise ValueError("switching the Automatik on needs the Übung it feeds")
        run = AutogenRun(event_id=event_id, started_at=datetime.now(UTC))
        await update_setting(db, event_state_key(RUN_KEY, event_id), run.model_dump_json(), user_id)
    return await read_autogen_state(db, event_id)


async def next_alarm_at(
    db: AsyncSession,
    event: Event,
    run: AutogenRun | None,
    regie: RegieRun | None,
    now: datetime,
) -> datetime:
    """When the Automatik's next alarm falls due; `now` when nothing was generated yet.

    The interval counts from the last alarm – board incidents and simulated pool alarms
    both count, so switching modes does not double-fire. Inside the «heisse Phase» (from the
    switch-on; a run-less legacy switch uses the event's creation) it is divided by the
    boost, and by the Regie's tempo factor; the Regie's pauses do not count.
    """
    last_times: list[datetime] = []
    last_incident_at = (
        await db.execute(select(func.max(Incident.created_at)).where(Incident.event_id == event.id))
    ).scalar_one_or_none()
    if last_incident_at:
        last_times.append(last_incident_at)
    last_pool_at = (
        await db.execute(select(func.max(DiveraEmergency.received_at)).where(DiveraEmergency.is_training.is_(True)))
    ).scalar_one_or_none()
    if last_pool_at:
        last_times.append(last_pool_at)
    if not last_times:
        return now  # nothing generated yet – start the exercise off

    interval_min = await read(db, TRAINING_AUTOGEN_INTERVAL_MIN)
    boost_mult = await read(db, TRAINING_BOOST_MULTIPLICATOR)
    boost_duration_min = await read(db, TRAINING_BOOST_DURATION_MIN)
    boost_from = run.started_at if run else event.created_at
    running_minutes = (now - boost_from).total_seconds() / 60
    if running_minutes < boost_duration_min:
        interval_min /= boost_mult

    if regie is None:
        return max(last_times) + timedelta(minutes=interval_min)
    seconds = interval_min * 60 / TEMPO_FACTOR[regie.tempo]
    return shift_past_pauses(max(last_times), seconds, all_pauses(regie.pauses, regie.paused_at, now))


async def automatik_next_at(db: AsyncSession, state: AutogenStateResponse, regie: RegieRun) -> datetime | None:
    """The next alarm for the Regie's timeline: None unless the Automatik is on and feeds this Übung."""
    if not state.enabled or state.run is None or state.run.event_id != regie.event_id:
        return None
    event = await db.get(Event, regie.event_id)
    if event is None:
        return None
    return await next_alarm_at(db, event, state.run, regie, datetime.now(UTC))


async def broadcast_autogen_state(state: AutogenStateResponse, event_id: uuid.UUID) -> None:
    """Tell every open Übungssteuerung that the Automatik of `event_id` changed (switch, or stop
    at the max). The pages refetch. In the public demo the payload names the Ereignis, so it
    reaches that visitor only (app/demo_scope.py)."""
    payload = state.model_dump(mode="json")
    if settings.demo_mode:
        payload["event_id"] = str(event_id)
    await broadcast_message("training_autogen", payload)


class TrainingAutoGenTask:
    """Manages auto-generation background task for training events."""

    def __init__(self) -> None:
        self.running = False
        self.task: asyncio.Task[None] | None = None
        self.current_event_id: uuid.UUID | None = None

    async def start(self) -> None:
        """Start the background task monitoring loop."""
        if self.running:
            return

        self.running = True
        self.task = asyncio.create_task(self._monitor_loop())
        logger.info("Training auto-generation task started")

    async def stop(self) -> None:
        """Stop the background task."""
        self.running = False
        if self.task:
            self.task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self.task
        logger.info("Training auto-generation task stopped")

    async def _monitor_loop(self) -> None:
        """Monitor settings and manage auto-generation."""
        while self.running:
            try:
                async with async_session_maker() as db:
                    await self._check_and_run(db)
            except Exception as e:
                logger.error("Error in training auto-gen monitor: %s", e)

            # Check every 5 seconds
            await asyncio.sleep(5)

    async def _check_and_run(self, db: AsyncSession) -> None:
        """Check if auto-gen is enabled and run generation if needed."""
        from app.services.training_regie import read_regie_run

        state = await read_autogen_state(db, None)
        if not state.enabled:
            self.current_event_id = None
            return

        event = await self._target_event(db, state.run)
        if not event:
            self.current_event_id = None
            return

        # The Regie's ⏸ freezes the Automatik too; its tempo and pauses pace the interval.
        regie = await read_regie_run(db, event.id)
        if regie and regie.paused_at:
            return

        # Check max emergencies limit: incidents on the board plus simulated
        # pool alarms the trainee hasn't attached yet — both are exercise load.
        max_emergencies = await read(db, TRAINING_AUTOGEN_MAX_EMERGENCIES)
        incident_count = (
            await db.execute(select(func.count()).select_from(Incident).where(Incident.event_id == event.id))
        ).scalar_one()
        pool_count = (
            await db.execute(
                select(func.count())
                .select_from(DiveraEmergency)
                .where(DiveraEmergency.is_training.is_(True))
                .where(DiveraEmergency.is_archived.is_(False))
                .where(DiveraEmergency.attached_to_event_id.is_(None))
            )
        ).scalar_one()

        if incident_count + pool_count >= max_emergencies:
            # Max reached: switch off for real, so the page shows «aus» and why.
            logger.info(
                "Training auto-gen stopped: max emergencies (%d) reached for event %s", max_emergencies, event.id
            )
            self.current_event_id = None
            await lock_autogen_rows(db, None)
            await update_setting(db, ENABLED_KEY, "false", None)
            if state.run:
                stopped = state.run.model_copy(update={"stopped": "max"})
                await update_setting(db, RUN_KEY, stopped.model_dump_json(), None)
            await db.commit()  # the task owns this session; the broadcast below must see the row
            await broadcast_autogen_state(await read_autogen_state(db, None), event.id)
            return

        now = datetime.now(UTC)
        if now < await next_alarm_at(db, event, state.run, regie, now):
            return
        self.current_event_id = event.id
        try:
            await self._generate(db, event)
        except Exception as e:
            logger.error("Failed to auto-generate emergency: %s", e)

    @staticmethod
    async def _target_event(db: AsyncSession, run: AutogenRun | None) -> Event | None:
        """The Übung to feed: the run's, while it is an open training event; without a run the newest one."""
        if run:
            event = await db.get(Event, run.event_id)
            return event if event and event.training_flag and event.archived_at is None else None
        result = await db.execute(
            select(Event)
            .where(Event.training_flag == True)  # noqa: E712
            .where(Event.archived_at.is_(None))
            .order_by(Event.created_at.desc())
            .limit(1)
        )
        return result.scalar_one_or_none()

    async def _generate(self, db: AsyncSession, event: Event) -> None:
        """Generate one alarm in the configured intake mode and broadcast it."""
        from app import schemas
        from app.services.divera_intake import broadcast_emergency_received
        from app.websocket_manager import broadcast_incident_update

        generator = TrainingGenerator(db)
        mode = await read(db, TRAINING_AUTOGEN_MODE)

        if mode == "divera":
            emergency = await generator.generate_pool_emergency(event.id)
            await db.commit()  # the boards refetch on the broadcast
            await broadcast_emergency_received(
                schemas.DiveraEmergencyResponse.model_validate(emergency).model_dump(mode="json"),
            )
            logger.info("Auto-generated simulated Divera alarm: %s", emergency.title)
        else:
            incident = await generator.generate_emergency(event.id)
            await db.commit()  # the boards refetch on the broadcast
            await broadcast_incident_update(
                schemas.IncidentResponse.model_validate(incident).model_dump(mode="json"), "create"
            )
            logger.info("Auto-generated training emergency: %s", incident.title)


# Global task instance
training_autogen_task = TrainingAutoGenTask()
