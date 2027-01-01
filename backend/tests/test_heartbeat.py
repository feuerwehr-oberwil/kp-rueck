"""The dead-man's switch must be genuinely absent when unconfigured, and must never be able
to take the app down with it.

The failure it exists to catch (kp-front, 2026-08-03) was a healthy container stopped with
nothing replacing it — 25 minutes of 502 found by a person, not by monitoring. The failure it
must not CAUSE is the mirror image: a station whose board stops working because a monitoring
endpoint is unreachable would be a strictly worse bug than the one being fixed.
"""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.background import heartbeat
from app.models import Setting
from app.utils.failure_latch import FailureLatch


@pytest.fixture
def database(db_session: AsyncSession) -> async_sessionmaker[AsyncSession]:
    """A session maker on the test database – one that answers."""
    return async_sessionmaker(bind=db_session.bind, join_transaction_mode="create_savepoint")


@pytest.fixture(autouse=True)
def roomy_disk(monkeypatch: pytest.MonkeyPatch) -> None:
    """The machine that runs the tests may be full itself."""
    monkeypatch.setattr("shutil.disk_usage", lambda _path: SimpleNamespace(free=50, total=100))


@pytest.mark.asyncio
async def test_no_url_configured_does_not_ping():
    """Unset → not merely a silent failure, but no outbound request at all."""
    with patch.object(heartbeat.settings, "healthcheck_ping_url", ""), patch("httpx.AsyncClient") as client:
        assert await heartbeat.ping() is False
        client.assert_not_called()


@pytest.mark.asyncio
async def test_pings_the_configured_url(database):
    url = "https://hc-ping.com/deadbeef"
    with patch.object(heartbeat.settings, "healthcheck_ping_url", url):
        get = AsyncMock()
        with patch("httpx.AsyncClient") as client:
            client.return_value.__aenter__.return_value.get = get
            assert await heartbeat.ping(database) is True
        get.assert_awaited_once_with(url)


@pytest.mark.asyncio
async def test_a_dead_monitor_never_raises(database):
    """The whole point of fail-open: healthchecks.io being down is not our outage."""
    with (
        patch.object(heartbeat.settings, "healthcheck_ping_url", "https://hc-ping.com/x"),
        patch("httpx.AsyncClient") as client,
    ):
        client.return_value.__aenter__.return_value.get = AsyncMock(side_effect=OSError("network unreachable"))
        assert await heartbeat.ping(database) is False  # swallowed, not raised


def _refusing_database() -> async_sessionmaker[AsyncSession]:
    """Postgres is down: nothing listens on the port."""
    return async_sessionmaker(create_async_engine("postgresql+asyncpg://kprueck:x@127.0.0.1:1/kprueck"))


class _HangingSession:
    """Postgres neither answers nor refuses – a pool with no free connection, a stalled disk."""

    async def __aenter__(self) -> "_HangingSession":
        return self

    async def __aexit__(self, *exc: object) -> None:
        return None

    async def execute(self, _statement: object) -> None:
        await asyncio.sleep(3600)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "broken_database",
    [pytest.param(_refusing_database, id="refuses"), pytest.param(lambda: _HangingSession, id="hangs")],
)
async def test_a_database_that_does_not_answer_withholds_the_ping(broken_database, monkeypatch, caplog):
    """The board is dead when its database is, whatever the process says: no ping goes out, so
    the monitor alerts. The tick says why once, and does not raise."""
    monkeypatch.setattr(heartbeat, "DB_CHECK_TIMEOUT_SECONDS", 0.2)
    monkeypatch.setattr(heartbeat, "_database_failures", FailureLatch(heartbeat.logger, "Heartbeat withheld"))
    maker = broken_database()
    with (
        patch.object(heartbeat.settings, "healthcheck_ping_url", "https://hc-ping.com/x"),
        patch("httpx.AsyncClient") as client,
        caplog.at_level("ERROR", logger=heartbeat.logger.name),
    ):
        assert await heartbeat.ping(maker) is False
        assert await heartbeat.ping(maker) is False
        client.assert_not_called()
    assert len(caplog.records) == 1


@pytest.mark.asyncio
async def test_a_read_only_database_withholds_the_ping(database, db_session, monkeypatch):
    """It still answers every question, and loses every change the board makes."""
    monkeypatch.setattr(heartbeat, "_database_failures", FailureLatch(heartbeat.logger, "Heartbeat withheld"))
    db_session.add(Setting(key="station_name", value="Musterwil"))
    await db_session.flush()
    assert await heartbeat._database_answers(database) is True
    await db_session.execute(text("SET TRANSACTION READ ONLY"))
    assert await heartbeat._database_answers(database) is False


@pytest.mark.asyncio
async def test_a_low_disk_reports_failed_until_there_is_room_again(database, monkeypatch):
    """The monitor alerts on a change, so a disk at the limit must not go back and forth."""
    monkeypatch.setattr(heartbeat, "_disk_low", False)
    url = "https://hc-ping.com/deadbeef"
    sent: list[str] = []
    with patch.object(heartbeat.settings, "healthcheck_ping_url", url), patch("httpx.AsyncClient") as client:
        http = client.return_value.__aenter__.return_value
        http.get = AsyncMock(side_effect=lambda _url: sent.append("ok"))
        http.post = AsyncMock(side_effect=lambda _url, content: sent.append(content.decode()))
        for free in (11, 8, 11, 13, 11):
            with patch("shutil.disk_usage", return_value=SimpleNamespace(free=free, total=100)):
                assert await heartbeat.ping(database) is True
    assert sent == ["ok", "Speicherplatz knapp: noch 8 % frei", "Speicherplatz knapp: noch 11 % frei", "ok", "ok"]
    assert http.post.await_args.args == (f"{url}/fail",)


def test_no_job_without_a_url():
    """No URL → no job, rather than a job that pings nothing every 60 s forever."""
    scheduler = AsyncIOScheduler()
    with patch.object(heartbeat.settings, "healthcheck_ping_url", ""):
        heartbeat.schedule(scheduler)
    assert scheduler.get_jobs() == []


def test_a_url_schedules_the_ping():
    scheduler = AsyncIOScheduler()
    with patch.object(heartbeat.settings, "healthcheck_ping_url", "https://hc-ping.com/x"):
        heartbeat.schedule(scheduler)
    assert [job.id for job in scheduler.get_jobs()] == ["heartbeat"]
