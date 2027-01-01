"""The fixed check-in poster: its link never ends, so these hold how little it opens."""

import asyncio
from base64 import urlsafe_b64encode
from datetime import UTC, datetime
from uuid import uuid4

import pytest
import pytest_asyncio
from httpx import AsyncClient
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.middleware.rate_limit import RateLimits, limiter
from app.models import AuditLog, Event, EventAttendance, Personnel, Setting
from app.services import checkin_poster
from app.services.tokens import generate_link_token, generate_poster_token, poster_id_of

URL = "/api/check-in-poster"


@pytest_asyncio.fixture
async def token(db_session: AsyncSession, test_admin) -> str:
    poster = await checkin_poster.replace(db_session, test_admin.id)
    await db_session.commit()
    return checkin_poster.link_of(poster).partition("=")[2]


@pytest_asyncio.fixture
async def people(db_session: AsyncSession) -> dict[str, Personnel]:
    rows = {
        "petra": Personnel(name="Muster Pétra", status="available"),
        "away": Personnel(name="Fern Urs", status="unavailable"),
        "twin_a": Personnel(name="Doppel Jan", kennung="1985", status="available"),
        "twin_b": Personnel(name="Doppel Jan", kennung="1990", status="available"),
    }
    db_session.add_all(rows.values())
    await db_session.commit()
    return rows


async def open_event(db: AsyncSession, name: str, **fields: object) -> Event:
    event = Event(id=uuid4(), name=name, **({"training_flag": False} | fields))
    db.add(event)
    await db.commit()
    return event


async def check_in(client: AsyncClient, token: str, name: str, event: Event | None = None):
    body = {"name": name, "event_id": str(event.id) if event else None}
    return await client.post(f"{URL}/in", params={"token": token}, json=body)


async def present(db: AsyncSession) -> set[tuple]:
    rows = await db.execute(
        select(EventAttendance.event_id, EventAttendance.personnel_id).where(EventAttendance.checked_in)
    )
    return {tuple(row) for row in rows}


@pytest.mark.parametrize("fields", [None, {"training_flag": True}, {"archived_at": datetime.now(UTC)}])
async def test_without_an_open_real_ereignis_it_says_only_that(client, db_session, token, people, fields):
    if fields:
        await open_event(db_session, "Geheim", **fields)
    state = await client.get(f"{URL}/open", params={"token": token})
    assert state.json() == {"open": False, "choices": []}
    known, unknown = [await check_in(client, token, name) for name in ("Petra Muster", "Niemand Hier")]
    assert (known.status_code, known.json()["code"]) == (409, "checkin_poster_none_open")
    # The same answer for a name on the roster and one that is not.
    assert known.json() == unknown.json()


@pytest.mark.parametrize("typed", ["Muster Pétra", "  petra   MUSTER ", "Petra-Muster"])
async def test_a_person_checks_in_with_their_own_name(client, db_session, token, people, typed):
    event = await open_event(db_session, "Sturm")
    # One open Ereignis: a phone that only looks does not learn its name.
    assert (await client.get(f"{URL}/open", params={"token": token})).json() == {"open": True, "choices": []}

    first = await check_in(client, token, typed)
    assert first.json() == {"name": "Muster Pétra", "event_name": "Sturm", "already": False}
    assert await present(db_session) == {(event.id, people["petra"].id)}
    assert (await check_in(client, token, typed)).json()["already"] is True

    audits = list(await db_session.scalars(select(AuditLog).where(AuditLog.resource_id == people["petra"].id)))
    assert [(a.action_type, a.user_id, a.changes_json["via"]) for a in audits] == [("check_in", None, "checkin_poster")]


async def test_a_name_it_cannot_settle_gets_one_answer_whatever_the_reason(client, db_session, token, people):
    await open_event(db_session, "Sturm")
    answers = [
        await check_in(client, token, name) for name in ("Niemand Hier", "Muster", "Fern Urs", "Doppel Jan", "-")
    ]
    assert {a.status_code for a in answers} == {409}
    assert {a.json()["code"] for a in answers} == {"checkin_poster_ask_kp"}
    assert len({a.text for a in answers}) == 1
    assert await present(db_session) == set()
    # And nobody is created, unlike at the guest door.
    assert len(list(await db_session.scalars(select(Personnel)))) == len(people)


async def test_with_two_open_the_person_chooses_and_nothing_is_guessed(client, db_session, token, people):
    storm, fire = await open_event(db_session, "Sturm"), await open_event(db_session, "Brand")
    drill = await open_event(db_session, "Probe", training_flag=True)
    state = (await client.get(f"{URL}/open", params={"token": token})).json()
    assert {choice["name"] for choice in state["choices"]} == {"Sturm", "Brand"}

    for wrong in (None, drill):
        assert (await check_in(client, token, "Petra Muster", wrong)).json()["code"] == "checkin_poster_choose"
    assert await present(db_session) == set()
    assert (await check_in(client, token, "Petra Muster", storm)).json()["event_name"] == "Sturm"
    assert await present(db_session) == {(storm.id, people["petra"].id)}

    # The chosen one ends meanwhile: it is not swapped for the other one.
    storm.archived_at = datetime.now(UTC)
    await db_session.commit()
    assert (await check_in(client, token, "Petra Muster", storm)).json()["code"] == "checkin_poster_choose"
    assert fire.id not in {event for event, _ in await present(db_session)}


async def test_a_replaced_poster_ends_at_once(admin_client, db_session, people):
    await open_event(db_session, "Sturm")
    assert (await admin_client.get(URL)).json() is None
    old, new = [(await admin_client.post(URL)).json()["link"].partition("=")[2] for _ in range(2)]
    assert (await admin_client.get(URL)).json()["link"].endswith(new)
    assert (await admin_client.get(f"{URL}/open", params={"token": old})).status_code == 401
    assert (await check_in(admin_client, old, "Petra Muster")).status_code == 401
    assert (await check_in(admin_client, new, "Petra Muster")).status_code == 200


async def test_a_replacement_waits_for_a_check_in_on_its_way(test_engine):
    """The check-in holds the poster until its commit, so none lands after the replacement."""
    async with AsyncSession(test_engine) as phone, AsyncSession(test_engine) as desk:
        try:
            token = checkin_poster.link_of(await checkin_poster.replace(desk, None)).partition("=")[2]
            await desk.commit()
            assert await checkin_poster.is_valid(phone, token, lock=True)
            replacing = asyncio.create_task(checkin_poster.replace(desk, None))
            done, _ = await asyncio.wait({replacing}, timeout=0.3)
            assert not done
            await phone.rollback()
            await replacing
            await desk.commit()
            assert not await checkin_poster.is_valid(phone, token, lock=True)
        finally:
            await phone.rollback()
            await desk.execute(delete(Setting).where(Setting.key == checkin_poster.POSTER_KEY))
            await desk.commit()


async def test_only_an_admin_makes_or_reads_it(client, editor_client, token):
    assert (await editor_client.get(URL)).status_code == 403
    assert (await editor_client.post(URL)).status_code == 403


async def test_no_other_token_opens_it_and_it_opens_no_other_door(client, db_session, token):
    event = await open_event(db_session, "Sturm")
    never_printed = generate_poster_token(uuid4())
    # The right id with a signature made without the key, and one changed character.
    forged = urlsafe_b64encode(poster_id_of(token).bytes + bytes(16)).decode().rstrip("=")
    changed = ("A" if token[0] != "A" else "B") + token[1:]
    for wrong in (never_printed, forged, changed, "x", "é", generate_link_token("checkin", event.id)):
        assert (await client.get(f"{URL}/open", params={"token": wrong})).status_code == 401
        assert (await check_in(client, wrong, "Petra Muster")).status_code == 401
    for path in (
        "/api/personnel/check-in/list",
        "/api/personnel/check-in/stats",
        "/api/viewer/data",
        "/api/feld/context",
    ):
        assert (await client.get(path, params={"token": token})).status_code == 401


async def test_guessing_names_is_slowed_down(client, db_session, token, people):
    await open_event(db_session, "Sturm")
    allowed = int(RateLimits.CHECKIN_POSTER_PER_ADDRESS.split("/")[0])
    limiter.reset()
    limiter.enabled = True
    try:
        answers = [(await check_in(client, token, f"Versuch {i}")).status_code for i in range(allowed + 1)]
    finally:
        limiter.enabled = False
        limiter.reset()
    assert answers == [409] * allowed + [429]


async def test_not_in_the_public_demo(admin_client, token, monkeypatch):
    monkeypatch.setattr(settings, "demo_mode", True)
    assert (await admin_client.post(URL)).status_code == 403
    assert (await admin_client.get(URL)).json() is None
