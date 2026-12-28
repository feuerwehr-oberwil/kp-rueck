"""KP Rück's half of the off-site backup: who may run it, what a night contains, and what shows when
it does not work. The engine: tests/test_offsite_store.py. With real tools: scripts/offsite-drill.sh."""

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from pydantic import ValidationError

from app.background import heartbeat, offsite_backup
from app.config import Settings, settings
from app.models import RekoReport, Setting
from app.offsite_store import BackupError, Dump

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


def test_the_public_demo_never_touches_the_folder(live, monkeypatch):
    monkeypatch.setattr(settings, "demo_mode", True)
    assert not offsite_backup.enabled()


async def test_a_night_holds_every_photo_its_dump_names(live, session_factory, test_incident, tmp_path, monkeypatch):
    """While the dump runs a photo it names is deleted, and a new one arrives: both are in."""
    photos = tmp_path / "photos"
    monkeypatch.setattr(settings, "photos_dir", str(photos))
    (photos / "a").mkdir(parents=True)
    (photos / "a/named.jpg").write_bytes(b"named by the dump")
    (photos / "a/half.part").write_bytes(b"a copy that still runs")
    taken: dict[str, bytes] = {}

    async def dump(engine, recipient, destination: Path) -> Dump:
        (photos / "a/named.jpg").unlink()
        (photos / "a/new.jpg").write_bytes(b"new")
        destination.write_bytes(b"dump")
        return Dump(destination, "0" * 64, {})

    async def upload(client, *, files: Path, **given) -> dict:
        taken.update({p.relative_to(files).as_posix(): p.read_bytes() for p in files.rglob("*") if p.is_file()})
        return {}

    monkeypatch.setattr(offsite_backup, "dump_database", dump)
    monkeypatch.setattr(offsite_backup, "upload_set", upload)
    for _night in (1, 2):  # the second finds the first one's hidden directory and does not back it up
        taken.clear()
        (photos / "a/named.jpg").write_bytes(b"named by the dump")
        await offsite_backup.run(None, session_factory, None)
        assert taken == {"a/named.jpg": b"named by the dump", "a/new.jpg": b"new"}


async def test_the_photos_of_the_reports_are_the_ones_expected(db_session, test_incident):
    db_session.add(RekoReport(incident_id=test_incident.id, token="t", photos_json=["one.jpg", "two.jpg"]))
    await db_session.flush()
    assert await offsite_backup.named_photos(db_session) == {f"{test_incident.id}/{n}.jpg" for n in ("one", "two")}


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

    assert (await ping(since=ago(40)))[1] == []
    assert (await ping(since=ago(90), last_success=ago(47)))[1] == []
    for overdue in ({"since": ago(50)}, {"since": ago(90), "last_success": ago(49)}):
        got, [failed] = await ping(**overdue)
        assert got == [] and failed.args == ("https://hc-ping.com/check/fail",)
        body = failed.kwargs["content"].decode()
        assert body.startswith("Externe Sicherung: überfällig") and "403" not in body
    monkeypatch.setattr(settings, "offsite_backup_folder_id", "")
    assert (await ping(since=ago(50)))[1] == []
