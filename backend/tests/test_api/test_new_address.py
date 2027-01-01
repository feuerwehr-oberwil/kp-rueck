"""«Neue Adresse»: a known Divera alarm comes again with another address, and its card offers it."""

from datetime import UTC, datetime
from unittest.mock import AsyncMock, patch

import pytest
import pytest_asyncio
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.database import AppSession
from app.models import DiveraEmergency, Event, Incident, Setting, User
from app.schemas import DiveraWebhookPayload
from app.services.address_display import same_place
from app.services.divera_poller import _take_polled_repeats
from app.standby_sync import _merge_row

SECRET = "test_secret"
OLD, NEW, THIRD = (f"Oberwil (BL), Teststrasse {n}" for n in (28, 82, 90))
OLD_PLACE, NEW_PLACE = {"lat": 47.51, "lng": 7.55}, {"lat": 47.52, "lng": 7.56}

pytestmark = [pytest.mark.asyncio, pytest.mark.api]


@pytest_asyncio.fixture(autouse=True)
async def _station(db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch) -> None:
    db_session.add_all(
        [Setting(key="alarm_webhook_secret", value=SECRET), Setting(key="home_city", value="Oberwil, BL")]
    )
    await db_session.commit()
    monkeypatch.setattr(
        "app.services.divera_poller.async_session_maker",
        async_sessionmaker(
            bind=db_session.bind, class_=AppSession, expire_on_commit=False, join_transaction_mode="create_savepoint"
        ),
    )


@pytest_asyncio.fixture
async def board(db_session: AsyncSession, test_user: User) -> Event:
    event = Event(name="Unwetter", auto_attach_divera=True, created_at=datetime.now(UTC))
    db_session.add(event)
    await db_session.commit()
    return event


async def _deliver(client: AsyncClient, address: str | None, via: str = "webhook", **place: float) -> None:
    payload = {"id": 4711, "title": "FEUER Dachstock", "address": address} | place
    if via == "poll":
        await _take_polled_repeats([DiveraWebhookPayload(**payload)])
        return
    with patch("app.api.divera.broadcast_emergency_received", new_callable=AsyncMock):
        response = await client.post("/api/divera/webhook", json=payload, params={"secret": SECRET})
    assert response.status_code == 200, response.text


async def _card(db: AsyncSession) -> Incident:
    return (await db.scalars(select(Incident).execution_options(populate_existing=True))).one()


async def _alarm(db: AsyncSession) -> DiveraEmergency:
    return (await db.scalars(select(DiveraEmergency).execution_options(populate_existing=True))).one()


async def _shown(client: AsyncClient, card: Incident) -> str | None:
    return (await client.get(f"/api/incidents/{card.id}")).json()["new_address"]


async def _answer(client: AsyncClient, card: Incident, address: str, *, take: bool) -> int:
    response = await client.post(f"/api/incidents/{card.id}/new-address", json={"address": address, "take": take})
    if response.status_code == 409:
        assert response.json()["code"] == "new_address_changed"
    return response.status_code


@pytest.mark.parametrize("via", ["webhook", "poll"])
async def test_the_card_offers_it_and_taking_it_moves_the_point(editor_client, db_session, board, via):
    await _deliver(editor_client, OLD, **OLD_PLACE)
    with patch("app.services.new_address.broadcast_incident_update", new_callable=AsyncMock) as told:
        await _deliver(editor_client, NEW, via, **NEW_PLACE)
    card = await _card(db_session)
    assert (card.location_address, float(card.location_lat)) == (OLD, 47.51)
    sent = told.await_args.args[0]
    assert (sent["new_address"], sent["new_address_display"]) == (NEW, "Teststrasse 82")

    assert await _answer(editor_client, card, NEW, take=True) == 200
    card = await _card(db_session)
    assert (card.location_address, float(card.location_lat), float(card.location_lng)) == (NEW, 47.52, 7.56)
    assert await _shown(editor_client, card) is None


async def test_a_refused_address_does_not_ask_again_and_a_third_one_does(editor_client, db_session, board):
    await _deliver(editor_client, OLD, **OLD_PLACE)
    await _deliver(editor_client, NEW, **NEW_PLACE)
    card = await _card(db_session)
    assert await _answer(editor_client, card, NEW, take=False) == 200
    for via in ("webhook", "poll"):
        await _deliver(editor_client, NEW, via, **NEW_PLACE)
        assert await _shown(editor_client, card) is None
    await _deliver(editor_client, THIRD)
    assert await _shown(editor_client, card) == THIRD
    card = await _card(db_session)
    assert (card.location_address, float(card.location_lat)) == (OLD, 47.51)

    # No place came with the third one: the old point would be wrong there.
    assert await _answer(editor_client, card, THIRD, take=True) == 200
    assert (await _card(db_session)).location_lat is None


async def test_back_to_the_address_of_the_card_takes_the_offer_away(editor_client, db_session, board):
    for address in (OLD, NEW, OLD):
        await _deliver(editor_client, address)
    assert await _shown(editor_client, await _card(db_session)) is None


@pytest.mark.parametrize(("by_hand", "asks"), [("Teststrasse 82, 4104 Oberwil", None), ("Teststrasse 30", NEW)])
async def test_corrected_by_hand_before_the_repeat(editor_client, db_session, board, by_hand, asks):
    await _deliver(editor_client, OLD)
    card = await _card(db_session)
    await editor_client.patch(f"/api/incidents/{card.id}", json={"location_address": by_hand})
    await _deliver(editor_client, NEW)
    assert await _shown(editor_client, card) == asks
    assert (await _card(db_session)).location_address == by_hand


async def test_corrected_by_hand_while_the_band_stands(editor_client, db_session, board):
    await _deliver(editor_client, OLD)
    await _deliver(editor_client, NEW)
    card = await _card(db_session)
    answer = await editor_client.patch(f"/api/incidents/{card.id}", json={"location_address": "teststrasse 82"})
    assert answer.json()["new_address"] is None


@pytest.mark.parametrize("gone", ["complete", "deleted", "merged"])
async def test_a_closed_deleted_or_merged_card_asks_nothing(editor_client, db_session, board, gone):
    await _deliver(editor_client, OLD)
    card = await _card(db_session)
    if gone == "complete":
        card.status = "complete"
    else:
        card.deleted_at = datetime.now(UTC)
    if gone == "merged":
        other = Incident(event_id=board.id, title="x", type="oelwehr", priority="low", status="incoming")
        db_session.add(other)
        await db_session.flush()
        card.merged_into_id = other.id
    await db_session.commit()
    with patch("app.services.new_address.broadcast_incident_update", new_callable=AsyncMock) as told:
        await _deliver(editor_client, NEW)
    assert card.new_address is None
    assert all(call.args[0]["new_address"] is None for call in told.await_args_list)
    assert (await _alarm(db_session)).address == NEW


async def test_two_boards_answer_at_once(editor_client, db_session, board):
    await _deliver(editor_client, OLD)
    await _deliver(editor_client, NEW)
    card = await _card(db_session)
    assert await _answer(editor_client, card, NEW, take=True) == 200
    assert await _answer(editor_client, card, NEW, take=True) == 200  # the same answer
    assert await _answer(editor_client, card, NEW, take=False) == 409  # the other one
    assert (await _card(db_session)).location_address == NEW

    # An answer to an address the alarm has replaced since changes nothing.
    await _deliver(editor_client, THIRD)
    assert await _answer(editor_client, card, OLD, take=False) == 409
    assert await _shown(editor_client, card) == THIRD


async def test_a_viewer_reads_it_and_cannot_answer(viewer_client, db_session, board):
    await _deliver(viewer_client, OLD)
    await _deliver(viewer_client, NEW)
    card = await _card(db_session)
    assert await _shown(viewer_client, card) == NEW
    assert await _answer(viewer_client, card, NEW, take=True) == 403


async def test_the_chronik_says_who_answered(editor_client, db_session, board):
    await _deliver(editor_client, OLD)
    for address, take in ((NEW, False), (THIRD, True)):
        await _deliver(editor_client, address)
        assert await _answer(editor_client, await _card(db_session), address, take=take) == 200
    card = await _card(db_session)
    events = (await editor_client.get(f"/api/incidents/{card.id}/timeline")).json()["events"]
    answers = {e["journal_data"]["action"]: e for e in events if "address_to" in (e["journal_data"] or {})}
    assert {a: (e["journal_data"]["address_from"], e["journal_data"]["address_to"]) for a, e in answers.items()} == {
        "new_address_refused": (OLD, NEW),
        "new_address_taken": (OLD, THIRD),
    }
    assert all(e["actor_name"] for e in answers.values())


async def test_an_alarm_without_a_card_takes_it_at_once(editor_client, db_session):
    await _deliver(editor_client, OLD, **OLD_PLACE)
    await _deliver(editor_client, NEW, **NEW_PLACE)
    alarm = await _alarm(db_session)
    assert (alarm.address, float(alarm.latitude)) == (NEW, 47.52)


async def test_a_repeat_without_an_address_changes_nothing(editor_client, db_session, board):
    await _deliver(editor_client, OLD)
    await _deliver(editor_client, None)
    assert await _shown(editor_client, await _card(db_session)) is None
    assert (await _alarm(db_session)).address == OLD


@pytest.mark.parametrize(
    ("a", "b", "same"),
    [
        ("Teststrasse 28", "teststrasse  28 ", True),
        ("Teststrasse 28", "Oberwil (BL), Teststrasse 28", True),
        ("Teststrasse 28, 4104 Oberwil", "Oberwil BL, Teststrasse 28", True),
        ("Teststrasse 28", "Teststrasse 82", False),
        ("Teststrasse 28, Oberwil", "Teststrasse 28, Therwil", False),
        ("Oberwil", "Oberwil, Teststrasse 28", False),
        (None, " ", True),
        (None, "Oberwil", False),
    ],
)
async def test_what_counts_as_the_same_place(a, b, same):
    assert same_place(a, b, "Oberwil, BL") is same


async def test_the_notebook_sync_keeps_an_answer_and_an_offer_whole():
    offered = {"offered_address": NEW, "offered_lat": "47.52", "offered_lng": "7.56"}
    nothing = dict.fromkeys(offered)
    third = {"offered_address": THIRD, "offered_lat": None, "offered_lng": None}
    # Answered on the notebook while the hosted board still asks: the answer stands.
    assert _merge_row(offered, nothing, offered) == (nothing, {})
    # A third address reached the hosted board: its missing point comes along, not the second one's.
    assert _merge_row(offered, offered, third) == (third, {})
