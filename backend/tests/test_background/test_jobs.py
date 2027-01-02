"""Which background jobs run where (app/background/jobs.py).

A job that writes into the mirrored tables must never run on a standby box: its write is
overwritten by the replication, or stops it with a duplicate key. (The notification watch runs
there: it writes only in an Ereignis the box leads.) And the public demo sleeps
when nobody uses it, so it runs only jobs that go quiet then. These sets are the gate, spelled
out – a new job, or a changed row, changes them on purpose.
"""

from unittest.mock import AsyncMock

import pytest
from apscheduler.schedulers.asyncio import AsyncIOScheduler

from app.background.jobs import Job, lifespan_jobs, start_jobs, stop_jobs

#: Memory only, or idle while nobody is connected (app/demo_activity.py).
DEMO_SAFE = {
    "scheduler",
    "telemetry_flush",
    "weather",
    "websocket_cleanup",
    "alarm_pin",
    "traccar_poller",
    "login_throttle_cleanup",
}
EVERYWHERE = DEMO_SAFE | {"heartbeat", "token_blocklist_cleanup", "map_layers"}


def _running(*, standby: bool, demo: bool) -> set[str]:
    return {job.name for job in lifespan_jobs(AsyncIOScheduler()) if job.runs(standby=standby, demo=demo)}


def test_a_standby_mirror_runs_exactly_these_jobs():
    # The Traccar poll (with the GPS automation) and the fallback print ran on a mirror before
    # the job table too; whether they should is an open question, not this table's to settle.
    # The notification watch is the only evaluator (the bell's GET just reads). What keeps its
    # writes out of a mirrored Ereignis is pinned in tests/test_services/test_notification_service.py.
    assert _running(standby=True, demo=False) == EVERYWHERE | {
        "fallback_print",
        "standby_watch",
        "notification_watch",
    }


def test_the_hosted_board_runs_every_job_but_the_mirror_watch_and_the_demo_reset():
    assert _running(standby=False, demo=False) == EVERYWHERE | {
        "divera_retention",
        "untouched_events",
        "kp_front_link",
        "roster_snapshot",
        "offsite_backup",
        "audit_cleanup",
        "divera_poller",
        "training_autogen",
        "regie_autopilot",
        "fallback_print",
        "notification_watch",
    }


def test_the_demo_runs_only_jobs_that_let_it_sleep_and_generates_nothing_unattended():
    # No heartbeat, no hourly DELETEs, no external polls: each one would keep the demo and
    # its database awake around the clock. The reset empties the tables they would sweep.
    assert _running(standby=False, demo=True) == DEMO_SAFE | {"demo_reset", "notification_watch"}


def test_only_the_demo_reset_ends_a_boot_that_cannot_start_it():
    # Every other job is logged and skipped: a station must boot with a monitor or a feed down.
    assert {job.name for job in lifespan_jobs(AsyncIOScheduler()) if job.required} == {"demo_reset"}


def _three_jobs_the_second_broken(calls: list[str], *, required: bool) -> list[Job]:
    """«first», «broken» (its start raises) and «last»; each start and stop is written to `calls`."""

    def step(name: str) -> AsyncMock:
        return AsyncMock(side_effect=lambda: calls.append(name))

    return [
        Job(name="first", start=step("start first"), stop=step("stop first"), standby="also", demo="also"),
        Job(
            name="broken",
            start=AsyncMock(side_effect=RuntimeError("down")),
            stop=step("stop broken"),
            standby="also",
            demo="also",
            required=required,
        ),
        Job(name="last", start=step("start last"), stop=step("stop last"), standby="also", demo="also"),
    ]


@pytest.mark.asyncio
async def test_a_job_that_fails_to_start_is_skipped_and_the_rest_stop_in_reverse():
    calls: list[str] = []

    started = await start_jobs(_three_jobs_the_second_broken(calls, required=False), standby=False, demo=False)
    await stop_jobs(started)

    assert calls == ["start first", "start last", "stop last", "stop first"]


@pytest.mark.asyncio
async def test_a_required_job_that_fails_to_start_ends_the_boot_and_stops_what_ran():
    calls: list[str] = []

    with pytest.raises(RuntimeError, match="down"):
        await start_jobs(_three_jobs_the_second_broken(calls, required=True), standby=False, demo=False)

    assert calls == ["start first", "stop first"]
