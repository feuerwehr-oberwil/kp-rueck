"""A save the database cancelled is repeated once – and never one that did something already."""

import asyncio
import contextlib
import logging
from collections.abc import AsyncGenerator, Awaitable, Callable
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import patch

import pytest
import pytest_asyncio
from fastapi import Depends, FastAPI, HTTPException, Request
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.database import AppSession, commit_request, get_db, never_repeat
from app.middleware.deadlock_replay import DeadlockReplayMiddleware
from app.models import DiveraEmergency, Event, Incident
from tests.conftest import wait_until_blocked

CANCELLED = text("DO $$ BEGIN RAISE EXCEPTION 'deadlock detected' USING ERRCODE = '40P01'; END $$")
LOCK = text("SELECT pg_advisory_xact_lock(:key)")

Save = Callable[[AsyncSession, int], Awaitable[None]]


@pytest_asyncio.fixture
async def board(test_engine) -> AsyncGenerator[SimpleNamespace]:
    """A small app with one save, `/save`: `board.save(db, attempt)` is what it does, `board.bodies`
    what each attempt read. Its sessions and commits are the app's own."""
    sessions = async_sessionmaker(test_engine, class_=AppSession, expire_on_commit=False)
    app = FastAPI(dependencies=[Depends(commit_request, scope="function")])
    app.add_middleware(DeadlockReplayMiddleware)
    state = SimpleNamespace(sessions=sessions, save=None, bodies=[])

    async def own_session() -> AsyncGenerator[AsyncSession]:
        async with sessions() as session:
            try:
                yield session
            except Exception:
                await session.rollback()
                raise

    async def save(request: Request, db: AsyncSession = Depends(get_db)) -> dict[str, int]:
        state.bodies.append(await request.body())
        await state.save(db, len(state.bodies))
        return {"attempt": len(state.bodies)}

    app.dependency_overrides[get_db] = own_session
    app.post("/save")(save)
    app.post("/api/standby/sync")(save)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        state.client = client
        yield state


@pytest.mark.asyncio
async def test_a_save_that_lost_a_deadlock_is_repeated_and_answers(board, caplog):
    async def rival() -> None:
        """Another request: holds 2, wants 1. It never gives up first."""
        async with board.sessions() as db:
            await db.execute(text("SET LOCAL deadlock_timeout = '30s'"))
            await db.execute(LOCK, {"key": 2})
            holds.set()
            await db.execute(LOCK, {"key": 1})

    holds = asyncio.Event()
    other: list[asyncio.Task[None]] = []

    async def save(db: AsyncSession, attempt: int) -> None:
        await db.execute(LOCK, {"key": 1})
        if attempt == 1:
            other.append(asyncio.create_task(rival()))
            await holds.wait()
            await wait_until_blocked(board.sessions)
        await db.execute(LOCK, {"key": 2})

    board.save = save
    with caplog.at_level(logging.WARNING, logger="app.middleware.deadlock_replay"):
        response = await board.client.post("/save", content=b'{"text": "Keller unter Wasser"}')
    await other[0]

    assert (response.status_code, response.json()) == (200, {"attempt": 2})
    assert board.bodies == [b'{"text": "Keller unter Wasser"}'] * 2
    assert [record.getMessage() for record in caplog.records] == [
        "POST /save: cancelled by a database deadlock, repeating it once"
    ]


async def _answers_its_own_500(db: AsyncSession, _attempt: int) -> None:
    try:  # as the alarm intake and the Divera webhook do
        await db.execute(CANCELLED)
    except DBAPIError:
        raise HTTPException(500, "Alarm konnte nicht verarbeitet werden") from None


async def _goes_on(db: AsyncSession, _attempt: int) -> None:
    with contextlib.suppress(DBAPIError):  # as the automatic print does: the save must not fail for it
        await db.execute(CANCELLED)
    await db.execute(text("SELECT 1"))  # «current transaction is aborted»


@pytest.mark.asyncio
@pytest.mark.parametrize("save", [_answers_its_own_500, _goes_on])
async def test_a_deadlock_the_route_caught_is_repeated_too(board, save: Save):
    async def once(db: AsyncSession, attempt: int) -> None:
        if attempt == 1:
            await save(db, attempt)

    board.save = once
    response = await board.client.post("/save")
    assert (response.status_code, response.json()) == (200, {"attempt": 2})


async def _always_cancelled(db: AsyncSession, _attempt: int) -> None:
    await db.execute(CANCELLED)


async def _cancelled_after_a_commit(db: AsyncSession, _attempt: int) -> None:
    await db.execute(text("SELECT 1"))
    await db.commit()  # as the routes do that then call Divera or KP Front
    await db.execute(CANCELLED)


async def _cancelled_after_an_outside_effect(db: AsyncSession, _attempt: int) -> None:
    never_repeat()
    await db.execute(CANCELLED)


async def _another_error(db: AsyncSession, _attempt: int) -> None:
    await db.execute(text("SELECT 1 / 0"))


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("save", "request_args", "attempts"),
    [
        pytest.param(_always_cancelled, {"url": "/save"}, 2, id="cancelled again: only one repeat"),
        pytest.param(_cancelled_after_a_commit, {"url": "/save"}, 1, id="something was committed"),
        pytest.param(_cancelled_after_an_outside_effect, {"url": "/save"}, 1, id="something outside was done"),
        pytest.param(_another_error, {"url": "/save"}, 1, id="another database error"),
        pytest.param(_always_cancelled, {"url": "/save", "files": {"photo": b"jpg"}}, 1, id="an upload"),
        pytest.param(_always_cancelled, {"url": "/api/standby/sync"}, 1, id="the standby sync"),
    ],
)
async def test_the_error_stays_an_error(board, save: Save, request_args: dict, attempts: int):
    board.save = save
    with pytest.raises(DBAPIError):
        await board.client.post(**request_args)
    assert len(board.bodies) == attempts


@pytest.mark.asyncio
async def test_the_board_repeats_its_saves(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident
):
    """Mounted on the real app: an edit whose first try is cancelled is saved, once."""
    from app.crud import incidents as crud

    real, tries = crud.update_incident, []

    async def cancelled_once(db: AsyncSession, *args, **kwargs):
        tries.append(1)
        saved = await real(db, *args, **kwargs)
        if len(tries) == 1:
            await db.execute(CANCELLED)
        return saved

    with patch.object(crud, "update_incident", cancelled_once):
        response = await editor_client.patch(
            f"/api/incidents/{test_incident.id}", json={"description": "Zweiter Versuch"}
        )
    assert (response.status_code, len(tries)) == (200, 2)
    await db_session.refresh(test_incident)
    assert test_incident.description == "Zweiter Versuch"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("cancelled", "errors"),
    [
        pytest.param(1, [], id="once: the repeat attaches all of them"),
        pytest.param(2, ["«Baum auf Strasse»: Alarm konnte nicht angehängt werden"], id="again: the others stay"),
    ],
)
async def test_a_deadlock_on_one_of_several_alarms_repeats_them_all(
    editor_client: AsyncClient, db_session: AsyncSession, test_event: Event, cancelled: int, errors: list[str]
):
    """«Mehrere Alarme zuordnen» goes on after a failed alarm, so the request itself never fails."""
    from app.api import divera as api

    alarms = [
        DiveraEmergency(divera_id=41000 + i, title=title, received_at=datetime.now(UTC))
        for i, title in enumerate(["Keller unter Wasser", "Baum auf Strasse", "Dach abgedeckt"])
    ]
    db_session.add_all(alarms)
    await db_session.commit()
    real, tries = api.attach, []

    async def attach(db: AsyncSession, emergency: DiveraEmergency, *args, **kwargs):
        attached = await real(db, emergency, *args, **kwargs)
        if emergency.title == "Baum auf Strasse":
            tries.append(1)
            if len(tries) <= cancelled:
                await db.execute(CANCELLED)
        return attached

    body = {"event_id": str(test_event.id), "emergency_ids": [str(alarm.id) for alarm in alarms]}
    with patch.object(api, "attach", attach):
        response = await editor_client.post("/api/divera/emergencies/bulk-attach", json=body)

    assert (response.status_code, len(tries)) == (200, 2)
    assert response.json()["errors"] == errors
    cards = await db_session.scalar(select(func.count()).where(Incident.event_id == test_event.id))
    assert cards == len(response.json()["created"]) == 3 - len(errors)
