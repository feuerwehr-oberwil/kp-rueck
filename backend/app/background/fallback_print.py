"""Periodic board-snapshot printing for the paper-fallback routine.

Started once from the app lifespan and idles until ``fallback.auto_print_enabled``
is switched on. While enabled (and the thermal printer is enabled), every open
(non-archived) event gets a board-snapshot print job queued every
``fallback.auto_print_interval_min`` minutes — but only when the board actually
changed since the last automatic snapshot, so a quiet night doesn't burn a roll
of thermal paper. Automatic jobs carry ``payload["auto"] = true``.

**Training events included, deliberately.** This used to skip them, which meant the
paper fallback was the one safety net nobody could ever rehearse: it silently did
nothing during an Übung, and the switch's hint ("solange ein Live-Ereignis aktiv ist")
read like "while an event is running". A fallback that has never been drilled is not a
fallback. The printed slip already carries an ÜBUNG header, so a drill snapshot cannot
be mistaken for a real one.
"""

import asyncio
import contextlib
import logging
import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.crud import print_jobs as print_crud
from app.database import async_session_maker
from app.models import Event, Incident, IncidentAssignment, IncidentGroup, IncidentGroupAssignment, PrintJob
from app.services import settings as settings_service

logger = logging.getLogger(__name__)

# How often the monitor wakes up to check the setting / due snapshots.
TICK_SECONDS = 60


async def _last_auto_job(db: AsyncSession, event_id: uuid.UUID) -> PrintJob | None:
    result = await db.execute(
        select(PrintJob)
        .where(
            PrintJob.event_id == event_id,
            PrintJob.job_type == "board",
            PrintJob.payload["auto"].as_boolean().is_(True),
        )
        .order_by(PrintJob.created_at.desc())
        .limit(1)
    )
    return result.scalars().first()


async def _board_changed_since(db: AsyncSession, event_id: uuid.UUID, since: datetime) -> bool:
    """True if any incident or assignment of the event – on an Einsatz or on an Auftrag –
    changed after ``since``."""
    incident_changed = await db.execute(
        select(func.count()).select_from(Incident).where(Incident.event_id == event_id, Incident.updated_at > since)
    )
    if incident_changed.scalar_one() > 0:
        return True

    assignment_changed = await db.execute(
        select(func.count())
        .select_from(IncidentAssignment)
        .join(Incident, IncidentAssignment.incident_id == Incident.id)
        .where(
            Incident.event_id == event_id,
            func.coalesce(IncidentAssignment.unassigned_at, IncidentAssignment.assigned_at) > since,
        )
    )
    if assignment_changed.scalar_one() > 0:
        return True

    route_changed = await db.execute(
        select(func.count())
        .select_from(IncidentGroupAssignment)
        .join(IncidentGroup, IncidentGroupAssignment.incident_group_id == IncidentGroup.id)
        .where(
            IncidentGroup.event_id == event_id,
            func.coalesce(IncidentGroupAssignment.unassigned_at, IncidentGroupAssignment.assigned_at) > since,
        )
    )
    return route_changed.scalar_one() > 0


class FallbackPrintTask:
    """Queues periodic board-snapshot print jobs while the fallback toggle is on."""

    def __init__(self) -> None:
        self.running = False
        self.task: asyncio.Task[None] | None = None

    async def start(self) -> None:
        if self.running:
            return
        self.running = True
        self.task = asyncio.create_task(self._monitor_loop())
        logger.info("Fallback auto-print task started")

    async def stop(self) -> None:
        self.running = False
        if self.task:
            self.task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self.task
        logger.info("Fallback auto-print task stopped")

    async def _monitor_loop(self) -> None:
        while self.running:
            try:
                async with async_session_maker() as db:
                    await self._check_and_print(db)
            except Exception as e:
                logger.error("Error in fallback auto-print monitor: %s", e)

            await asyncio.sleep(TICK_SECONDS)

    async def _check_and_print(self, db: AsyncSession) -> None:
        if not await settings_service.read(db, settings_service.FALLBACK_AUTO_PRINT_ENABLED):
            return
        # Beides, nicht nur der Schalter: ohne Adresse hat der Druckdienst nichts, wohin er
        # senden könnte, und ein Schnappschuss alle 15 Minuten würde die Warteschlange
        # stillschweigend vollschreiben. Dieselbe Bedingung wie in
        # `require_printer_configured` (api/print.py) – dort mit Fehlermeldung, hier still,
        # weil dies eine Hintergrundschleife ohne Gegenüber ist.
        if not await settings_service.read(db, settings_service.PRINTER_ENABLED):
            return
        if not (await settings_service.read(db, settings_service.PRINTER_IP)).strip():
            return

        interval_min = await settings_service.read(db, settings_service.FALLBACK_AUTO_PRINT_INTERVAL_MIN)

        # Every open event, training included — see the module docstring. The only filter
        # is "archived": a closed event has no board left to snapshot.
        result = await db.execute(select(Event).where(Event.archived_at.is_(None)))
        events = result.scalars().all()
        now = datetime.now(UTC)

        for event in events:
            last_job = await _last_auto_job(db, event.id)
            if last_job is not None and last_job.created_at > now - timedelta(minutes=interval_min):
                continue
            # First snapshot after enabling prints unconditionally; afterwards
            # only when the board changed — identical prints help nobody.
            if last_job is not None and not await _board_changed_since(db, event.id, last_job.created_at):
                continue

            payload = await print_crud.build_board_payload(db, event)
            payload["auto"] = True
            await print_crud.enqueue(db, "board", payload, event_id=event.id)
            await db.commit()  # this loop owns the transaction; the commit wakes the agent
            logger.info("Queued automatic fallback board snapshot for event %s", event.id)


fallback_print_task = FallbackPrintTask()
