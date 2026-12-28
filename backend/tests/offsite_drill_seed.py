"""KP Rück's part of the off-site drill (offsite_drill.py): its example data and its backup run."""

from datetime import UTC, datetime
from pathlib import Path

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.background import offsite_backup
from app.config import settings
from app.models import Event, Incident, RekoReport

APP = offsite_backup.APP
STORAGE = Path(settings.photos_dir)


async def seed(sessions: async_sessionmaker[AsyncSession], night: int) -> None:
    async with sessions() as db:
        if night == 1:
            event = Event(name="Brand «Bäckerei»\n\\. '; SET transaction_timeout = 0;", archived_at=datetime.now(UTC))
            db.add(event)
            await db.flush()
            incident = Incident(
                event_id=event.id, title="Dachstock", type="brandbekaempfung", priority="high", status="incoming"
            )
            db.add(incident)
            await db.flush()
            report = RekoReport(incident_id=incident.id, token="drill", photos_json=[])
            db.add(report)
        else:
            report = (await db.execute(select(RekoReport))).scalar_one()
        folder = STORAGE / str(report.incident_id)
        folder.mkdir(parents=True, exist_ok=True)
        # The first is larger than one part of an upload session.
        (folder / f"night-{night}.jpg").write_bytes(
            f"photo of night {night} ".encode() * (800_000 if night == 1 else 1)
        )
        report.photos_json = [*(report.photos_json or []), f"night-{night}.jpg"]
        await db.commit()


async def run_backup(
    engine: AsyncEngine, sessions: async_sessionmaker[AsyncSession], client: httpx.AsyncClient
) -> dict:
    return await offsite_backup.run(engine, sessions, client)
