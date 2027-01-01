"""«Stations-PC»: who may be marked, how long the login lasts, and everything that ends it."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.auth import station_devices
from app.auth.security import decode_token, hash_password
from app.auth.socket_sessions import current_socket_roles, socket_identity
from app.auth.token_blocklist import token_blocklist
from app.database import get_db
from app.main import app
from app.models import RevokedToken, StationDevice, User
from tests.conftest import TEST_PASSWORD, route_audit_into

DEVICES = "/api/auth/station-devices"


def browser() -> AsyncClient:
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


def hold(client: AsyncClient, cookies: dict[str, str]) -> None:
    """Give a browser these cookies, as if the server had set them (httpx files them by domain)."""
    for name, value in cookies.items():
        client.cookies.set(name, value, domain="test.local")


async def sign_in(client: AsyncClient, username: str) -> None:
    answer = await client.post("/api/auth/login", data={"username": username, "password": TEST_PASSWORD})
    assert answer.status_code == 200


@pytest_asyncio.fixture(autouse=True)
async def app_on_test_db(db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch):
    async def override_get_db():
        yield db_session

    app.dependency_overrides[get_db] = override_get_db
    route_audit_into(db_session, monkeypatch)
    # A removal is written in the request's transaction, which here never commits for real.
    monkeypatch.setattr(
        token_blocklist,
        "_session_factory",
        async_sessionmaker(bind=db_session.bind, expire_on_commit=False, join_transaction_mode="create_savepoint"),
    )
    yield
    app.dependency_overrides.clear()


@pytest_asyncio.fixture
async def accounts(db_session: AsyncSession) -> dict[str, User]:
    users = {
        name: User(id=uuid4(), username=name, display_name=name, password_hash=hash_password(TEST_PASSWORD), role=role)
        for name, role in {"chief": "admin", "station": "editor", "other": "editor", "waiting": "pending"}.items()
    }
    db_session.add_all(users.values())
    await db_session.commit()
    return users


@pytest_asyncio.fixture
async def admin(accounts):
    """The administrator on a device of their own."""
    async with browser() as client:
        await sign_in(client, "chief")
        yield client


@pytest_asyncio.fixture
async def pc(accounts):
    """The station's PC: marked by the administrator on it, then signed in with the station account."""
    async with browser() as client:
        await sign_in(client, "chief")
        marked = await client.post(DEVICES, json={"user_id": str(accounts["station"].id), "label": " PC Büro "})
        assert marked.status_code == 201, marked.text
        assert marked.json()["label"] == "PC Büro"
        await client.post("/api/auth/logout")
        await sign_in(client, "station")
        yield client


async def device_row(db: AsyncSession) -> StationDevice:
    return (await db.execute(select(StationDevice).execution_options(populate_existing=True))).scalar_one()


async def let_settle(db: AsyncSession) -> None:
    """The last renewal is long enough ago that the next one is not a second tab."""
    device = await device_row(db)
    device.rotated_at = datetime.now(UTC) - station_devices.SETTLE
    await db.commit()


def days_left(client: AsyncClient) -> float:
    claims = decode_token(client.cookies["refresh_token"])
    return (claims["exp"] - datetime.now(UTC).timestamp()) / 86400


async def status_of(client: AsyncClient) -> int:
    return (await client.get("/api/auth/me")).status_code


class TestMark:
    async def test_only_an_administrator_marks_lists_and_removes(self, pc, db_session):
        device = await device_row(db_session)
        body = {"user_id": str(device.user_id), "label": "x"}
        assert (await pc.get(DEVICES)).status_code == 403
        assert (await pc.post(DEVICES, json=body)).status_code == 403
        assert (await pc.delete(f"{DEVICES}/{device.id}")).status_code == 403

    @pytest.mark.parametrize(
        ("account", "code"), [("chief", "station_device_admin"), ("waiting", "station_device_no_account")]
    )
    async def test_refuses_an_account_that_must_not_stay_signed_in(self, admin, accounts, account, code):
        answer = await admin.post(DEVICES, json={"user_id": str(accounts[account].id), "label": "PC"})
        assert answer.status_code == 409
        assert answer.json()["code"] == code
        assert station_devices.COOKIE not in answer.cookies

    async def test_the_mark_alone_signs_nobody_in(self, admin, accounts):
        await admin.post(DEVICES, json={"user_id": str(accounts["station"].id), "label": "PC"})
        async with browser() as client:
            client.cookies.set(station_devices.COOKIE, admin.cookies[station_devices.COOKIE])
            assert await status_of(client) == 401
            assert (await client.post("/api/auth/refresh")).status_code == 401

    async def test_the_database_holds_no_secret_in_clear_text(self, pc, db_session):
        device = await device_row(db_session)
        stored = " ".join(str(getattr(device, column.key)) for column in StationDevice.__table__.columns)
        for cookie in (station_devices.COOKIE, "access_token", "refresh_token"):
            assert pc.cookies[cookie] not in stored

    async def test_marking_again_replaces_the_mark_of_this_browser(self, pc, admin, accounts, db_session):
        old = await device_row(db_session)
        stale = dict(pc.cookies)
        await sign_in(pc, "chief")
        again = await pc.post(DEVICES, json={"user_id": str(accounts["other"].id), "label": "PC 2"})
        assert again.status_code == 201
        listed = (await pc.get(DEVICES)).json()
        assert [(row["label"], row["is_this_device"]) for row in listed] == [("PC 2", True)]
        assert listed[0]["id"] != str(old.id)
        async with browser() as copy:
            hold(copy, stale)
            assert await status_of(copy) == 401


class TestLifetime:
    async def test_the_marked_account_gets_90_days_on_the_marked_device(self, pc, admin):
        assert days_left(pc) == pytest.approx(90, abs=0.01)
        (row,) = (await admin.get(DEVICES)).json()
        assert row["user_name"] == "station"
        assert row["marked_by"] == "chief"
        assert datetime.fromisoformat(row["signed_in_until"]) > datetime.now(UTC) + timedelta(days=89)
        assert row["is_this_device"] is False

    async def test_another_account_or_another_device_gets_7_days(self, pc):
        async with browser() as client:
            await sign_in(client, "station")
            assert days_left(client) == pytest.approx(7, abs=0.01)
        await sign_in(pc, "other")
        assert days_left(pc) == pytest.approx(7, abs=0.01)

    async def test_renews_after_the_access_token_ended_and_keeps_the_end(self, pc, db_session):
        before = decode_token(pc.cookies["refresh_token"])
        del pc.cookies["access_token"]
        assert await status_of(pc) == 401
        await let_settle(db_session)
        assert (await pc.post("/api/auth/refresh")).status_code == 200
        assert await status_of(pc) == 200
        after = decode_token(pc.cookies["refresh_token"])
        assert after["exp"] == before["exp"]
        assert after["rotation"] != before["rotation"]

    async def test_an_ended_login_is_not_renewed(self, pc, monkeypatch):
        monkeypatch.setattr(station_devices.auth_settings, "STATION_TOKEN_EXPIRE_DAYS", -1)
        answer = await pc.post("/api/auth/login", data={"username": "station", "password": TEST_PASSWORD})
        async with browser() as client:
            # The browser drops an ended cookie by itself; a copy of it is refused as well.
            for cookie in answer.headers.get_list("set-cookie"):
                name, value = cookie.split(";")[0].split("=", 1)
                client.cookies.set(name, value)
            assert await status_of(client) == 401
            assert (await client.post("/api/auth/refresh")).status_code == 401


class TestRotation:
    async def test_tabs_that_renew_at_once_all_stay_signed_in(self, pc, db_session):
        await let_settle(db_session)
        first = dict(pc.cookies)
        assert (await pc.post("/api/auth/refresh")).status_code == 200
        async with browser() as tab:
            hold(tab, first)
            assert (await tab.post("/api/auth/refresh")).status_code == 200
            assert (
                decode_token(tab.cookies["refresh_token"])["rotation"]
                == (decode_token(pc.cookies["refresh_token"])["rotation"])
            )

    async def test_an_answer_that_never_arrived_does_not_sign_the_pc_out(self, pc, db_session):
        await let_settle(db_session)
        held = dict(pc.cookies)
        await pc.post("/api/auth/refresh")
        await let_settle(db_session)
        async with browser() as same_pc:
            hold(same_pc, held)
            assert (await same_pc.post("/api/auth/refresh")).status_code == 200
            assert await status_of(same_pc) == 200

    async def test_a_copied_token_used_after_its_replacement_ends_the_login(self, pc, db_session):
        copied = dict(pc.cookies)
        for _ in range(2):
            await let_settle(db_session)
            assert (await pc.post("/api/auth/refresh")).status_code == 200
        async with browser() as thief:
            hold(thief, copied)
            assert (await thief.post("/api/auth/refresh")).status_code == 401
            assert await status_of(thief) == 401
        assert await status_of(pc) == 401
        assert (await pc.post("/api/auth/refresh")).status_code == 401

    async def test_the_refresh_token_is_worth_nothing_on_another_browser(self, pc):
        async with browser() as thief:
            thief.cookies.set("refresh_token", pc.cookies["refresh_token"])
            assert (await thief.post("/api/auth/refresh")).status_code == 401


class TestEnd:
    async def test_removing_the_mark_signs_the_device_out_at_once(self, pc, admin, db_session):
        device_id = (await device_row(db_session)).id
        assert (await admin.delete(f"{DEVICES}/{device_id}")).status_code == 204
        assert await status_of(pc) == 401
        assert (await pc.post("/api/auth/refresh")).status_code == 401
        assert (await admin.get(DEVICES)).json() == []
        assert (await admin.delete(f"{DEVICES}/{device_id}")).status_code == 404
        # The mark is gone for the next login too.
        await sign_in(pc, "station")
        assert days_left(pc) == pytest.approx(7, abs=0.01)

    async def test_removing_the_mark_closes_its_sockets(self, pc, admin, db_session, monkeypatch):
        identity = socket_identity(pc.cookies["access_token"], "access")
        assert identity is not None

        class SameSession:
            async def __aenter__(self):
                return db_session

            async def __aexit__(self, *_):
                return None

        monkeypatch.setattr("app.auth.socket_sessions.async_session_maker", SameSession)
        assert await current_socket_roles([identity]) == {identity: "editor"}
        await admin.delete(f"{DEVICES}/{(await device_row(db_session)).id}")
        assert await current_socket_roles([identity]) == {}

    async def test_logout_ends_the_login_and_keeps_the_mark(self, pc, admin, db_session):
        held = dict(pc.cookies)
        jti = (await device_row(db_session)).session_jti
        await pc.post("/api/auth/logout")
        assert await db_session.scalar(select(RevokedToken.jti).where(RevokedToken.jti == jti)) == jti
        async with browser() as copy:
            hold(copy, held)
            assert await status_of(copy) == 401
            assert (await copy.post("/api/auth/refresh")).status_code == 401
        assert (await admin.get(DEVICES)).json()[0]["signed_in_until"] is None
        await sign_in(pc, "station")
        assert days_left(pc) == pytest.approx(90, abs=0.01)

    async def test_an_account_that_becomes_administrator_loses_its_devices(self, pc, admin, accounts):
        answer = await admin.put(f"/api/users/{accounts['station'].id}", json={"role": "admin"})
        assert answer.status_code == 200
        assert await status_of(pc) == 401
        assert (await pc.post("/api/auth/refresh")).status_code == 401
        assert (await admin.get(DEVICES)).json() == []

    async def test_a_role_changed_behind_the_app_opens_nothing_either(self, pc, accounts, db_session):
        accounts["station"].role = "admin"
        await db_session.commit()
        assert await status_of(pc) == 401
        assert (await pc.post("/api/auth/refresh")).status_code == 401

    async def test_a_lower_role_counts_at_once_and_keeps_the_login(self, pc, admin, accounts):
        await admin.put(f"/api/users/{accounts['station'].id}", json={"role": "viewer"})
        assert (await pc.get("/api/auth/me")).json()["role"] == "viewer"

    @pytest.mark.parametrize("how", ["deactivate", "password", "delete"])
    async def test_an_account_that_ends_takes_its_login_along(self, pc, admin, accounts, db_session, how):
        user = f"/api/users/{accounts['station'].id}"
        if how == "deactivate":
            await admin.put(user, json={"is_active": False})
        elif how == "password":
            await admin.post(f"{user}/reset-password", json={"new_password": f"new {TEST_PASSWORD}"})
        else:
            await admin.delete(user)
        assert await status_of(pc) == 401
        assert (await pc.post("/api/auth/refresh")).status_code == 401
        assert (await admin.get(DEVICES)).json()[0]["signed_in_until"] is None
        # Given back, the account does not bring the old login back.
        await admin.put(user, json={"is_active": True})
        assert (await pc.post("/api/auth/refresh")).status_code == 401
