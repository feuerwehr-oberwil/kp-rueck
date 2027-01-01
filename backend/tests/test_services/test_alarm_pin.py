"""A new alarm with an address and no position: its pin comes from the address lookup, after the answer."""

import asyncio
import logging
from collections.abc import AsyncGenerator, Awaitable, Callable
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import delete, func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.auth.dependencies import get_current_editor
from app.config import settings
from app.crud import divera as divera_crud
from app.database import AppSession, get_db
from app.environment import ROLE_STANDBY
from app.main import app
from app.models import AuditLog, DiveraEmergency, Event, Incident, Setting, User
from app.schemas import DiveraWebhookPayload
from app.schemas.geocoding import AddressSearch, AddressSuggestion
from app.services import alarm_attach, alarm_event, alarm_pin, divera_poller, geocoding
from app.services.geocoding import GeocodingBusyError, GeocodingUnavailableError
from app.services.new_address import take_repeat

SECRET = "test_secret"
ADDRESS = "Teststrasse 12, Oberwil"
PLACE = (47.51, 7.55)
STATION = {
    "alarm_webhook_secret": SECRET,
    "home_city": "Oberwil, BL",
    "firestation_latitude": "47.51",
    "firestation_longitude": "7.56",
}

pytestmark = pytest.mark.usefixtures("real_commits")

Sessions = async_sessionmaker[AppSession]


def _hit(*, exact: bool = True) -> AddressSuggestion:
    return AddressSuggestion(
        id="1",
        display_name=ADDRESS,
        lat=PLACE[0],
        lon=PLACE[1],
        formattedAddress=ADDRESS,
        attribution="",
        exact=exact,
        outside_area=False,
    )


class Provider:
    """Stands in for `geocoder.search`: `answers` in order, then the exact hit for good."""

    def __init__(self) -> None:
        self.asked: list[str] = []
        self.answers: list[list[AddressSuggestion] | Exception] = []
        self.meanwhile: Callable[[], Awaitable[None]] | None = None

    async def search(self, _db: AsyncSession, query: AddressSearch) -> list[AddressSuggestion]:
        self.asked.append(query.q)
        if self.meanwhile:
            await self.meanwhile()
        answer = self.answers.pop(0) if self.answers else [_hit()]
        if isinstance(answer, Exception):
            raise answer
        return answer


@pytest.fixture
def provider(monkeypatch: pytest.MonkeyPatch) -> Provider:
    provider = Provider()
    monkeypatch.setattr(alarm_pin.geocoder, "search", provider.search)
    monkeypatch.setattr(settings, "geocoding_provider", "swisstopo")
    monkeypatch.setattr(geocoding, "DISPATCH_INTERVAL", timedelta(0))
    monkeypatch.setattr(alarm_pin, "DISPATCH_INTERVAL", timedelta(0))
    return provider


@pytest_asyncio.fixture
async def sessions(test_engine, monkeypatch, start_alarm_lookups) -> AsyncGenerator[Sessions, None]:
    """Sessions that commit for real, as the lookup's own do; the lookups run as in production."""
    maker = async_sessionmaker(test_engine, class_=AppSession, expire_on_commit=False, autoflush=False)
    monkeypatch.setattr(alarm_pin, "async_session_maker", maker)
    monkeypatch.setattr(divera_poller, "async_session_maker", maker)
    monkeypatch.setattr(alarm_pin, "_start", start_alarm_lookups)
    async with maker() as db:
        db.add_all(Setting(key=key, value=value) for key, value in STATION.items())
        await db.commit()
    yield maker
    await alarm_pin.stop_lookups()


@pytest_asyncio.fixture
async def event(sessions: Sessions) -> Event:
    event = Event(id=uuid4(), name="Unwetter", auto_attach_divera=True, created_at=datetime.now(UTC))
    async with sessions() as db:
        db.add(event)
        await db.commit()
    return event


@pytest_asyncio.fixture
async def door(sessions: Sessions, monkeypatch) -> AsyncGenerator[AsyncClient, None]:
    async def request_db() -> AsyncGenerator[AsyncSession, None]:
        async with sessions() as db:
            yield db

    monkeypatch.setitem(app.dependency_overrides, get_db, request_db)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test", headers={"X-Webhook-Secret": SECRET}
    ) as client:
        yield client


async def _deliver(door: AsyncClient, via: str, address: str = ADDRESS, **more: Any) -> None:
    """One new alarm through one of the four doors."""
    title = "FEUER Schopf"
    divera = {"id": 777001, "title": title, "address": address} | more
    if via == "poll":
        divera |= {"ts_create": int(datetime.now(UTC).timestamp())}
        assert await divera_poller._take_in_polled_alarm(DiveraWebhookPayload(**divera))
        return
    street, _, city = address.partition(", ")
    path, body = {
        "divera": ("/api/divera/webhook", divera),
        "generic": ("/api/alarms", {"title": title, "source_id": "a", "address": address} | more),
        "firehub": (
            "/api/firehub/webhook",
            {
                "operation": {"opsID": 42, "title": title, "street": street, "city": city} | more,
                "trigger": {"action": "start"},
            },
        ),
    }[via]
    response = await door.post(path, json=body)
    assert response.status_code == 200, response.text


async def _lookups_done() -> None:
    async with asyncio.timeout(10):
        while alarm_pin._lookups:  # one may start another
            await asyncio.gather(*alarm_pin._lookups)


async def _pins(sessions: Sessions) -> tuple[tuple[float, float] | None, tuple[float, float] | None]:
    """The place of the one alarm in the pool, and of its card."""

    def place(lat: Any, lng: Any) -> tuple[float, float] | None:
        return None if lat is None or lng is None else (float(lat), float(lng))

    async with sessions() as db:
        alarm = (await db.scalars(select(DiveraEmergency))).one()
        card = (await db.scalars(select(Incident))).one_or_none()
        return place(alarm.latitude, alarm.longitude), place(card.location_lat, card.location_lng) if card else None


DOORS = ["divera", "poll", "generic", "firehub"]


@pytest.mark.parametrize("via", DOORS)
async def test_each_door_gets_the_pin_after_its_answer(door, sessions, event, provider, monkeypatch, via):
    told = AsyncMock()
    monkeypatch.setattr(alarm_attach, "broadcast_incident_update", told)
    waiting = asyncio.Event()
    provider.meanwhile = waiting.wait

    async with asyncio.timeout(5):
        await _deliver(door, via)  # answers although the lookup hangs
    assert await _pins(sessions) == (None, None)

    waiting.set()
    await _lookups_done()
    assert await _pins(sessions) == (PLACE, PLACE)
    assert provider.asked == [ADDRESS]
    assert [call.args[1] for call in told.await_args_list] == ["create", "update"]


@pytest.mark.parametrize(
    ("via", "address", "found"),
    [
        ("firehub", ADDRESS, True),
        ("divera", "Oberwil (BL), Teststrasse 12", True),  # Divera writes the town first
        ("divera", "9999 Oberwil, Teststrasse 12", False),  # another Oberwil, by its postcode
    ],
)
async def test_the_real_address_search_sets_it_and_holds_no_connection_while_it_asks(
    door, sessions, event, test_engine, monkeypatch, via, address, found
):
    held: list[int] = []

    def swisstopo(request: httpx.Request) -> httpx.Response:
        held.append(test_engine.pool.checkedout() - before)
        label = "Teststrasse 12 <b>4104 Oberwil BL</b>"
        attrs = {"origin": "address", "label": label, "lat": PLACE[0], "lon": PLACE[1]}
        return httpx.Response(200, json={"results": [{"attrs": attrs}]})

    real_client = httpx.AsyncClient
    monkeypatch.setattr(
        geocoding.httpx, "AsyncClient", lambda **kw: real_client(transport=httpx.MockTransport(swisstopo), **kw)
    )
    monkeypatch.setattr(alarm_pin, "geocoder", geocoding.Geocoder())
    monkeypatch.setattr(settings, "geocoding_provider", "swisstopo")
    # Somebody who types has just taken the slot: the alarm waits for the next one.
    monkeypatch.setattr(geocoding, "DISPATCH_INTERVAL", timedelta(seconds=0.2))
    monkeypatch.setattr(alarm_pin, "DISPATCH_INTERVAL", timedelta(seconds=0.2))
    async with sessions() as db:
        await geocoding.reserve_dispatch(db)
    before = test_engine.pool.checkedout()

    await _deliver(door, via, address)
    await _lookups_done()
    assert await _pins(sessions) == ((PLACE, PLACE) if found else (None, None))
    assert held and not any(held)


async def test_an_alarm_that_is_on_no_ereignis_gets_the_point_too(door, sessions, provider, monkeypatch):
    monkeypatch.setattr(alarm_event, "deployment_role", lambda: ROLE_STANDBY)  # opens no Ereignis
    await _deliver(door, "generic")
    await _lookups_done()
    assert await _pins(sessions) == (PLACE, None)


async def test_an_unusable_position_is_replaced_by_the_one_of_the_address(door, sessions, event, provider):
    await _deliver(door, "divera", lat=2611000, lng=1262000)
    await _lookups_done()
    assert await _pins(sessions) == (PLACE, PLACE)


async def test_an_alarm_with_a_position_or_without_an_address_asks_nothing(door, sessions, event, provider):
    await _deliver(door, "divera", lat=47.4, lng=7.4)
    await _deliver(door, "generic", address=" ")
    await _lookups_done()
    assert provider.asked == []


async def test_a_repeated_alarm_is_not_looked_up_again(door, sessions, event, provider):
    provider.answers = [[]]
    await _deliver(door, "divera")
    await _deliver(door, "divera")
    await _lookups_done()
    assert provider.asked == [ADDRESS]


@pytest.mark.parametrize("via", ["divera", "poll"])
async def test_a_new_address_without_a_place_is_looked_up_and_waits_with_the_offer(
    door, sessions, event, provider, via
):
    await _deliver(door, "divera", address="Teststrasse 21, Oberwil", lat=47.4, lng=7.4)
    if via == "poll":
        await divera_poller._take_polled_repeats(
            [DiveraWebhookPayload(id=777001, title="FEUER Schopf", address=ADDRESS)]
        )
    else:
        await _deliver(door, "divera")
    await _lookups_done()
    assert provider.asked == [ADDRESS]
    assert await _pins(sessions) == (PLACE, (47.4, 7.4))
    async with sessions() as db:
        card = (await db.scalars(select(Incident))).one()
        assert (card.address_offer["lat"], card.address_offer["lng"]) == PLACE


FIRST, THIRD = "Teststrasse 21, Oberwil", "Teststrasse 90, Oberwil"


@pytest_asyncio.fixture
async def editor(sessions: Sessions, monkeypatch) -> User:
    """Signed in on `door`, so it can answer the band."""
    editor = User(id=uuid4(), username="band-editor", password_hash=None, role="editor")
    async with sessions() as db:
        db.add(editor)
        await db.commit()
    monkeypatch.setitem(app.dependency_overrides, get_current_editor, lambda: editor)
    return editor


async def _answer(door: AsyncClient, sessions: Sessions, address: str, *, take: bool) -> int:
    async with sessions() as db:
        card_id = (await db.scalars(select(Incident.id))).one()
    reply = await door.post(f"/api/incidents/{card_id}/new-address", json={"address": address, "take": take})
    return reply.status_code


async def test_a_lookup_for_an_older_offer_does_not_place_the_newer_one(door, sessions, event, provider, editor):
    async def a_third_address() -> None:
        provider.meanwhile = None
        await _deliver(door, "divera", address=THIRD)

    await _deliver(door, "divera", address=FIRST, lat=47.4, lng=7.4)
    provider.meanwhile = a_third_address
    provider.answers = [[_hit()], []]  # the offered address has a place, the third one has none
    await _deliver(door, "divera")
    await _lookups_done()
    assert provider.asked == [ADDRESS, THIRD]
    assert await _answer(door, sessions, THIRD, take=True) == 200
    assert await _pins(sessions) == (None, None)


async def test_a_lookup_that_ends_after_the_answer_places_the_card(door, sessions, event, provider, editor):
    async def somebody_takes_it() -> None:
        assert await _answer(door, sessions, ADDRESS, take=True) == 200
        assert (await _pins(sessions))[1] is None

    await _deliver(door, "divera", address=FIRST, lat=47.4, lng=7.4)
    provider.meanwhile = somebody_takes_it
    await _deliver(door, "divera")
    await _lookups_done()
    assert await _pins(sessions) == (PLACE, PLACE)


@pytest.mark.parametrize("via", ["divera", "poll"])
async def test_two_first_deliveries_at_once_lose_no_corrected_address(
    door, sessions, event, provider, monkeypatch, via
):
    """The correction looks before the first version is stored, and then meets its unique key."""
    store = divera_crud.create_divera_emergency
    correction_looked, first_stored = asyncio.Event(), asyncio.Event()

    async def store_first_version_first(db: AsyncSession, payload: DiveraWebhookPayload) -> DiveraEmergency:
        if payload.address == ADDRESS:
            correction_looked.set()
            await first_stored.wait()  # written, not committed: the insert now waits for that transaction
            return await store(db, payload)
        await correction_looked.wait()
        alarm = await store(db, payload)
        first_stored.set()
        return alarm

    monkeypatch.setattr(divera_crud, "create_divera_emergency", store_first_version_first)
    provider.answers = [[], []]

    async def deliver(address: str, stamp: int) -> None:
        payload = {"id": 777001, "title": "FEUER Schopf", "address": address, "ts_update": stamp}
        if via == "poll":
            payload |= {"ts_create": int(datetime.now(UTC).timestamp())}
            await divera_poller._take_in_polled_alarm(DiveraWebhookPayload(**payload))
        else:
            assert (await door.post("/api/divera/webhook", json=payload)).status_code == 200

    async with asyncio.timeout(20):
        await asyncio.gather(deliver(FIRST, 100), deliver(ADDRESS, 101))
    await _lookups_done()
    async with sessions() as db:
        alarm = (await db.scalars(select(DiveraEmergency))).one()
        card = (await db.scalars(select(Incident))).one()
        assert (alarm.address, card.location_address, card.new_address) == (ADDRESS, FIRST, ADDRESS)


async def test_two_boards_answer_at_once(door, sessions, event, provider, editor):
    """Two requests with a connection each: the card's row lock lets one answer count."""
    await _deliver(door, "divera", address=FIRST, lat=47.4, lng=7.4)
    await _deliver(door, "divera", lat=PLACE[0], lng=PLACE[1])
    async with sessions() as held:
        # Both wait for the same card before either may look at the offer.
        await held.execute(select(Incident).with_for_update())
        answers = [asyncio.create_task(_answer(door, sessions, ADDRESS, take=take)) for take in (True, False)]
        async with asyncio.timeout(10), sessions() as watch:
            waiting = text(
                "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()"
            )
            while await watch.scalar(waiting) != 2:
                await watch.rollback()
                await asyncio.sleep(0.02)
        await held.rollback()
        codes = await asyncio.gather(*answers)
    assert sorted(codes) == [200, 409]
    taken = codes[0] == 200
    async with sessions() as db:
        card = (await db.scalars(select(Incident))).one()
        assert card.location_address == (ADDRESS if taken else FIRST)
        assert float(card.location_lat) == (PLACE[0] if taken else 47.4)
        logged = await db.scalars(select(AuditLog.action_type).where(AuditLog.action_type.like("new_address_%")))
        assert logged.all() == ["new_address_taken" if taken else "new_address_refused"]


async def test_switched_off_there_is_no_lookup(door, sessions, event, provider, monkeypatch):
    monkeypatch.setattr(settings, "geocoding_provider", "disabled")
    await _deliver(door, "generic")
    assert not alarm_pin._lookups
    assert provider.asked == []


@pytest.mark.parametrize(
    ("answer", "address", "asked"),
    [
        ([], ADDRESS, 1),
        ([_hit(exact=False)], ADDRESS, 1),
        (GeocodingUnavailableError(), ADDRESS, 1),
        (RuntimeError(f"kaputt bei {ADDRESS}"), ADDRESS, 1),
        # More words than the address search takes.
        ([_hit()], "Beim alten Schulhaus hinter dem grossen Parkplatz neben Teststrasse 12, Oberwil", 0),
    ],
)
async def test_without_the_one_exact_hit_there_is_no_pin_and_no_address_in_the_log(
    door, sessions, event, provider, caplog, answer, address, asked
):
    provider.answers = [answer]
    with caplog.at_level(logging.DEBUG, logger="app"):
        await _deliver(door, "generic", address=address)
        await _lookups_done()
    assert await _pins(sessions) == (None, None)
    assert len(provider.asked) == asked
    assert "Teststrasse" not in caplog.text


async def test_the_pin_that_was_set_is_not_in_the_log(door, sessions, event, provider, caplog):
    with caplog.at_level(logging.DEBUG, logger="app"):
        await _deliver(door, "generic")
        await _lookups_done()
    assert await _pins(sessions) == (PLACE, PLACE)
    assert not any(text in caplog.text for text in ("Teststrasse", "47.51", "7.55"))


async def test_a_busy_gate_is_asked_again_and_then_given_up(door, sessions, event, provider):
    provider.answers = [GeocodingBusyError(), GeocodingBusyError()]
    await _deliver(door, "generic")
    await _lookups_done()
    assert await _pins(sessions) == (PLACE, PLACE)


async def test_a_gate_that_stays_busy_leaves_the_card_without_a_pin(door, sessions, event, provider):
    provider.answers = [GeocodingBusyError() for _ in range(100)]
    await _deliver(door, "generic")
    await _lookups_done()
    assert await _pins(sessions) == (None, None)
    assert len(provider.asked) == alarm_pin.SLOT_TRIES


@pytest.mark.parametrize(
    ("change", "card_pin"),
    [
        ({"location_address": "Bahnhofstrasse 9, Oberwil"}, None),
        ({"location_lat": 47.4, "location_lng": 7.4}, (47.4, 7.4)),
        ({"deleted_at": datetime(2026, 1, 1, tzinfo=UTC)}, None),
    ],
    ids=["another address", "a pin set by hand", "deleted"],
)
async def test_a_card_changed_during_the_lookup_keeps_what_it_has(door, sessions, event, provider, change, card_pin):
    async def somebody_edits() -> None:
        async with sessions() as db:
            card = (await db.scalars(select(Incident))).one()
            for field, value in change.items():
                setattr(card, field, value)
            await db.commit()

    provider.meanwhile = somebody_edits
    await _deliver(door, "generic")
    await _lookups_done()
    assert provider.asked == [ADDRESS]
    assert (await _pins(sessions))[1] == card_pin


async def test_a_position_that_came_from_the_sender_during_the_lookup_stays(door, sessions, event, provider):
    async def repeat_with_position() -> None:
        async with sessions() as db:
            await take_repeat(
                db, DiveraWebhookPayload(id=777001, title="FEUER Schopf", address=ADDRESS, lat=47.4, lng=7.4)
            )
            await db.commit()

    provider.meanwhile = repeat_with_position
    await _deliver(door, "divera")
    await _lookups_done()
    assert await _pins(sessions) == ((47.4, 7.4), (47.4, 7.4))


@pytest.mark.parametrize(
    "address",
    [
        "Arlesheim, Teststrasse 12",
        "Oberwil, Teststrasse 12, Arlesheim",
        "Teststrasse 12",
        "Teststrasse 12, Oberwil BE",
        "Hauptstrasse 3, Teststrasse 12, Oberwil",
        "Oberwil (BL), Teststrasse 12, Coop Center",
    ],
)
async def test_an_address_that_is_not_a_plain_one_in_the_own_town_is_not_looked_up(
    door, sessions, event, provider, address
):
    """A provider may name Oberwil's district («Bezirk Arlesheim») in the hit, which reads as a match."""
    await _deliver(door, "divera", address)
    await _lookups_done()
    assert provider.asked == []
    assert await _pins(sessions) == (None, None)


@pytest.mark.parametrize(
    ("sent", "asked"),
    [
        ("Teststrasse 12, 4104 Oberwil", "Teststrasse 12, 4104 Oberwil"),
        ("Teststrasse 12 4104 Oberwil BL", "Teststrasse 12, 4104 Oberwil"),
        ("4104 Oberwil (BL), Teststrasse 12a", "Teststrasse 12a, 4104 Oberwil"),
        ("Teststrasse 12, 4104, Oberwil", "Teststrasse 12, 4104, Oberwil"),
    ],
)
async def test_the_search_is_asked_with_the_street_first_and_the_postcode_kept(
    door, sessions, event, provider, sent, asked
):
    await _deliver(door, "divera", sent)
    await _lookups_done()
    assert provider.asked == [asked]


async def test_a_canton_the_setting_does_not_name_stays_in_the_search(door, sessions, event, provider):
    """«Oberwil (BE)» is not the Oberwil of a station that never said its canton."""
    async with sessions() as db:
        await db.execute(update(Setting).where(Setting.key == "home_city").values(value="Oberwil"))
        await db.commit()
    await _deliver(door, "divera", "Teststrasse 12, Oberwil (BE)")
    await _lookups_done()
    assert provider.asked == ["Teststrasse 12, Oberwil (BE)"]


async def test_without_the_position_of_the_station_nothing_is_looked_up(door, sessions, event, provider):
    """There is an Oberwil in Bern too: only the box around the Magazin tells them apart."""
    async with sessions() as db:
        await db.execute(delete(Setting).where(Setting.key == "firestation_latitude"))
        await db.commit()
    await _deliver(door, "divera")
    await _lookups_done()
    assert provider.asked == []


async def test_a_simulated_alarm_is_never_looked_up(sessions, provider):
    async with sessions() as db:
        alarm = DiveraEmergency(title="ÜBUNG", address=ADDRESS, is_training=True)
        db.add(alarm)
        alarm_pin.look_up_after_commit(db, alarm)
        await db.commit()
    assert not alarm_pin._lookups


async def test_a_burst_goes_one_by_one_and_leaves_the_gate_free_in_between(sessions, provider, monkeypatch):
    """The gate is shared with the people who type: between two alarms it is free for them."""
    pauses: list[float] = []
    running = most = 0

    async def pause(seconds: float) -> None:
        pauses.append(seconds)

    async def count() -> None:
        nonlocal running, most
        running += 1
        most = max(most, running)
        await asyncio.sleep(0)
        running -= 1

    provider.meanwhile = count
    monkeypatch.setattr(alarm_pin, "DISPATCH_INTERVAL", timedelta(seconds=1.6))
    monkeypatch.setattr(alarm_pin, "_pause", pause)
    async with sessions() as db:
        alarms = [DiveraEmergency(title=f"Keller {n}", address=ADDRESS) for n in range(20)]
        db.add_all(alarms)
        await db.flush()
        for alarm in alarms:
            alarm_pin.look_up_after_commit(db, alarm)
        await db.commit()
    await _lookups_done()
    assert most == 1
    assert pauses == [pytest.approx(4.8)] * 20
    async with sessions() as db:
        without = select(func.count()).select_from(DiveraEmergency).where(DiveraEmergency.latitude.is_(None))
        assert await db.scalar(without) == 0


async def test_the_shutdown_ends_a_lookup_that_hangs(door, sessions, event, provider):
    provider.meanwhile = asyncio.Event().wait
    await _deliver(door, "generic")
    async with asyncio.timeout(5):
        while not provider.asked:
            await asyncio.sleep(0.01)
        await alarm_pin.stop_lookups()
    assert not alarm_pin._lookups
    assert await _pins(sessions) == (None, None)
