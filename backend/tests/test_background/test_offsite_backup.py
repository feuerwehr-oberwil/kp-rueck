"""KP Rück's half of the off-site backup: who may run it, what a night contains, and what shows when
it does not work. The engine: tests/test_offsite_store.py. With real tools: scripts/offsite-drill.sh."""

import asyncio
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from pydantic import ValidationError
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app import offsite_store
from app.background import heartbeat, jobs, offsite_backup
from app.config import Settings, settings
from app.models import Event, Incident, RekoReport, Setting
from app.offsite_store import BackupError

PUBLIC = "age1" + "q" * 58
COMPLETE = {
    "tenant_id": "tenant",
    "client_id": "client",
    "client_secret": "an-app-secret",
    "drive_id": "drive",
    "folder_id": "folder",
    "age_recipient": PUBLIC,
}


@pytest.fixture
def live(monkeypatch):
    """The live board with a complete configuration."""
    for name in ("RAILWAY_ENVIRONMENT_NAME", "RAILWAY_ENVIRONMENT", "DEPLOYMENT_ROLE"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("ENVIRONMENT", "production")
    for name, value in COMPLETE.items():
        monkeypatch.setattr(settings, f"offsite_backup_{name}", value)


def test_a_half_set_group_stops_the_start_and_names_what_is_missing_without_a_value():
    def configure(**changes: str) -> Settings:
        return Settings(_env_file=None, **{f"offsite_backup_{k}": v for k, v in {**COMPLETE, **changes}.items()})

    assert configure(**dict.fromkeys(COMPLETE, "")).offsite_backup_folder_id == ""
    assert configure().offsite_backup_folder_id == "folder"
    with pytest.raises(ValidationError, match=r"Missing: OFFSITE_BACKUP_DRIVE_ID, OFFSITE_BACKUP_FOLDER_ID") as half:
        configure(drive_id="", folder_id=" ")
    with pytest.raises(ValidationError, match="must be a public age key") as private:
        configure(age_recipient="AGE-SECRET-KEY-1ABC")
    for refused in (half, private):
        assert "an-app-secret" not in str(refused.value) and "AGE-SECRET" not in str(refused.value)


@pytest.mark.parametrize(
    ("variable", "value"),
    [
        ("ENVIRONMENT", "development"),
        ("DEPLOYMENT_ROLE", "staging"),
        ("DEPLOYMENT_ROLE", "standby"),
        ("RAILWAY_ENVIRONMENT_NAME", "staging"),
        ("RAILWAY_ENVIRONMENT_NAME", "pr-12"),
    ],
)
async def test_a_copy_with_the_live_settings_never_touches_the_folder(live, monkeypatch, variable, value):
    scheduler = AsyncIOScheduler()
    offsite_backup.schedule(scheduler)
    assert [job.id for job in scheduler.get_jobs()] == ["offsite_backup"]
    monkeypatch.setenv(variable, value)
    attempt = AsyncMock()
    monkeypatch.setattr(offsite_backup, "attempt", attempt)
    await offsite_backup.tick()
    attempt.assert_not_awaited()
    copy = AsyncIOScheduler()
    offsite_backup.schedule(copy)
    assert copy.get_jobs() == []


async def test_the_public_demo_never_touches_the_folder(live, monkeypatch):
    monkeypatch.setattr(settings, "demo_mode", True)
    attempt = AsyncMock()
    monkeypatch.setattr(offsite_backup, "attempt", attempt)
    await offsite_backup.tick()
    attempt.assert_not_awaited()


@pytest.mark.usefixtures("real_commits")
async def test_a_night_holds_every_photo_its_dump_names(live, test_engine, tmp_path, monkeypatch):
    """While the dump runs another session takes a photo off its report and deletes it, adds one, and
    a merge replaces a copy that was cut off. The dump still names the first, so it is in."""
    photos = tmp_path / "photos"
    monkeypatch.setattr(settings, "photos_dir", str(photos))
    sessions = async_sessionmaker(test_engine, expire_on_commit=False)
    async with sessions() as db:
        event = Event(name="Brand", archived_at=datetime.now(UTC))
        db.add(event)
        await db.flush()
        incident = Incident(
            event_id=event.id, title="Dachstock", type="brandbekaempfung", priority="high", status="incoming"
        )
        db.add(incident)
        await db.flush()
        db.add(RekoReport(incident_id=incident.id, token="t", photos_json=["old.jpg", "merged.jpg"]))
        await db.commit()
    folder = photos / str(incident.id)
    folder.mkdir(parents=True)
    (folder / "half.part").write_bytes(b"a copy that still runs")
    dumped: list[str] = []

    async def change_and_read(snapshot: str) -> None:
        other = create_async_engine(test_engine.url, poolclass=NullPool)
        async with other.begin() as db:
            (folder / "new.jpg").write_bytes(b"new")
            await db.execute(text("""UPDATE reko_reports SET photos_json = '["new.jpg", "merged.jpg"]'"""))
        (folder / "old.jpg").unlink()
        (folder / "merged.jpg.part").write_bytes(b"whole")
        (folder / "merged.jpg.part").replace(folder / "merged.jpg")
        async with other.connect() as db:  # what pg_dump reads
            await db.execution_options(isolation_level="REPEATABLE READ")
            await db.execute(text(f"SET TRANSACTION SNAPSHOT '{snapshot}'"))
            dumped.extend((await db.execute(text("SELECT photos_json FROM reko_reports"))).scalar_one())

    def pg_dump(connection, environment, snapshot, recipient, destination):  # in its own thread
        asyncio.run(change_and_read(snapshot))
        destination.write_bytes(b"dump")

    async def upload(client, *, dump, files: Path, **given) -> dict:
        taken = {p.relative_to(files).name: p.read_bytes() for p in files.rglob("*") if p.is_file()}
        return {"named": dump.named, "taken": taken}

    monkeypatch.setattr(offsite_store, "_pg_dump", pg_dump)
    monkeypatch.setattr(offsite_backup, "upload_set", upload)
    for _night in (1, 2):  # the second finds the first one's hidden directory and does not back it up
        dumped.clear()
        (folder / "new.jpg").unlink(missing_ok=True)
        (folder / "old.jpg").write_bytes(b"old")
        (folder / "merged.jpg").write_bytes(b"cut")
        async with sessions() as db:
            await db.execute(text("""UPDATE reko_reports SET photos_json = '["old.jpg", "merged.jpg"]'"""))
            await db.commit()
        night = await offsite_backup.run(test_engine, sessions, None)
        assert dumped == ["old.jpg", "merged.jpg"]
        assert night["named"] == {f"{incident.id}/{name}" for name in dumped}
        assert night["taken"] == {"old.jpg": b"old", "new.jpg": b"new", "merged.jpg": b"whole"}


async def test_the_first_copy_does_not_even_start_while_an_ereignis_runs(live, session_factory, tmp_path, monkeypatch):
    """Later nights do: their dump and new photos are small."""
    monkeypatch.setattr(settings, "photos_dir", str(tmp_path / "photos"))
    monkeypatch.setattr(offsite_backup, "_einsatz_running", AsyncMock(return_value=True))
    dump = AsyncMock(side_effect=BackupError("the dump was asked for"))
    monkeypatch.setattr(offsite_backup, "dump_database", dump)
    with pytest.raises(BackupError, match="the first copy waits for a running Einsatz"):
        await offsite_backup.run(None, session_factory, None)
    dump.assert_not_awaited()
    (tmp_path / "photos/.offsite-backup").mkdir(parents=True, exist_ok=True)
    (tmp_path / "photos/.offsite-backup/index.complete").touch()
    with pytest.raises(BackupError, match="the dump was asked for"):
        await offsite_backup.run(None, session_factory, None)


async def test_only_a_real_ereignis_with_recent_activity_holds_the_first_copy_back(db_session, test_event):
    for training, archived, hours, running in (
        (False, False, 1, True),
        (True, False, 1, False),
        (False, True, 1, False),
        (False, False, 4, False),
    ):
        test_event.training_flag = training
        test_event.archived_at = datetime.now(UTC) if archived else None
        test_event.last_activity_at = datetime.now(UTC) - timedelta(hours=hours)
        await db_session.flush()
        assert await offsite_backup._einsatz_running(db_session) is running


async def test_a_success_ends_the_night_and_a_failure_is_tried_again(live, session_factory, monkeypatch):
    outcomes: list = [BackupError("SharePoint answered 403"), OSError("/secret/path"), {"files": 3}]

    async def run(engine, sessions, client):
        outcome = outcomes.pop(0)
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    async def status() -> dict:
        async with session_factory() as db:
            return json.loads((await db.get(Setting, offsite_backup.STATUS_KEY)).value)

    monkeypatch.setattr(offsite_backup, "run", run)
    await offsite_backup.attempt(None, session_factory)
    assert (await status())["error"] == "SharePoint answered 403" and "last_success" not in await status()
    await offsite_backup.attempt(None, session_factory)
    assert (await status())["error"] == "OSError"
    await offsite_backup.attempt(None, session_factory)
    assert (await status())["error"] is None and (await status())["report"] == {"files": 3}
    await offsite_backup.attempt(None, session_factory)  # fresh: `outcomes` is empty and is not asked
    assert (await status())["error"] is None


async def test_two_days_without_a_success_turn_the_monitor_red(live, session_factory, monkeypatch):
    monkeypatch.setattr(settings, "healthcheck_ping_url", "https://hc-ping.com/check")

    async def ping(**status: str) -> tuple[list, list]:
        async with session_factory() as db:
            await db.merge(Setting(key=offsite_backup.STATUS_KEY, value=json.dumps({"error": "403 id", **status})))
            await db.commit()
        with patch("httpx.AsyncClient") as client:
            monitor = client.return_value.__aenter__.return_value
            monitor.get, monitor.post = AsyncMock(), AsyncMock()
            assert await heartbeat.ping(session_factory) is True
        return monitor.get.await_args_list, monitor.post.await_args_list

    def ago(hours: int) -> str:
        return (datetime.now(UTC) - timedelta(hours=hours)).isoformat()

    async def note_switch() -> dict:
        await offsite_backup.note_switch(session_factory)
        async with session_factory() as db:
            return json.loads((await db.get(Setting, offsite_backup.STATUS_KEY)).value)

    def said(monitor: tuple[list, list]) -> str:
        got, [failed] = monitor
        assert got == [] and failed.args == ("https://hc-ping.com/check/fail",)
        return failed.kwargs["content"].decode()

    # Not even the switch-on was noted: the job never ran.
    assert said(await ping()) == "Externe Sicherung: überfällig (noch keine erfolgreich)"
    assert (await note_switch())["since"] == (await note_switch())["since"]  # a restart changes nothing
    assert (await ping(since=ago(40)))[1] == []
    assert (await ping(since=ago(90), last_success=ago(47)))[1] == []
    assert (await ping(since=ago(1), last_success=ago(900)))[1] == []  # on again after months
    for overdue in ({"since": ago(50)}, {"since": ago(90), "last_success": ago(49)}):
        body = said(await ping(**overdue))
        assert body.startswith("Externe Sicherung: überfällig") and "403" not in body
    kept = {"since": ago(90), "last_success": ago(1), "report": {"cleanupError": "the object list of x"}}
    assert said(await ping(**kept)) == "Externe Sicherung: alte Sicherungen nicht gelöscht"

    monkeypatch.setattr(offsite_backup, "_status", AsyncMock(side_effect=OSError))
    assert said(await ping()) == "Externe Sicherung: Stand nicht lesbar"
    monkeypatch.setattr(settings, "offsite_backup_folder_id", "")
    assert (await ping())[1] == []


async def test_the_app_notes_the_switch_when_it_starts(live, session_factory, monkeypatch):
    monkeypatch.setattr("app.database.async_session_maker", session_factory)
    [job] = [job for job in jobs.lifespan_jobs(AsyncIOScheduler()) if job.name == "offsite_backup"]
    for folder, noted in (("folder", True), ("", False)):
        monkeypatch.setattr(settings, "offsite_backup_folder_id", folder)
        await jobs.start_jobs([job], standby=False, demo=False)
        async with session_factory() as db:
            row = await db.get(Setting, offsite_backup.STATUS_KEY)
            assert row is not None and bool(json.loads(row.value)["since"]) is noted
