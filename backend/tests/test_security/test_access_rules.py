"""Who may see what, and until when: a login without a right, archived Ereignisse, and the
phones and Reko links after the archiving. Each rule from its allowed and its refused side.

The board's logins here are real sessions (cookie, `get_current_user`): the `viewer_client`
fixture replaces that dependency, and the rules live in it.
"""

import io
import re
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
import pytest_asyncio
from fastapi.routing import APIRoute, iter_route_contexts
from httpx import AsyncClient
from PIL import Image
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app import standby
from app.auth.dependencies import get_current_admin, get_current_editor
from app.auth.security import create_login_tokens
from app.auth.socket_sessions import SocketIdentity, current_socket_roles
from app.config import settings
from app.crud.feld import FIELD_ACCESS_AFTER_ARCHIVE
from app.main import app
from app.models import (
    Event,
    FeldDeviceClaim,
    Incident,
    IncidentAssignment,
    JournalEntry,
    Personnel,
    RekoReport,
    User,
)
from app.services.photo_storage import photo_storage
from app.services.tokens import FormTokenBinding, generate_feld_token, generate_form_token
from app.websocket_manager import WebSocketManager
from tests.conftest import feld_device_token

type Login = Callable[[str], Awaitable[User]]


@pytest_asyncio.fixture
async def login(client: AsyncClient, db_session: AsyncSession) -> Login:
    """Sign the client in as a new account with this role."""

    async def sign_in(role: str) -> User:
        user = User(username=f"rule-{role}", password_hash="x", role=role, display_name=role, is_active=True)
        db_session.add(user)
        await db_session.commit()
        access, refresh = create_login_tokens(
            {"sub": str(user.id), "username": user.username, "role": role, "user_session_version": 0}
        )
        client.cookies.clear()
        client.cookies.update({"access_token": access, "refresh_token": refresh})
        return user

    return sign_in


# --- a login without a right -------------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_login_without_a_right_reads_only_itself(client: AsyncClient, login: Login, test_event: Event):
    await login("pending")

    me = await client.get("/api/auth/me")
    assert (me.status_code, me.json()["role"]) == (200, "pending")
    assert (await client.post("/api/auth/refresh")).status_code == 200

    for path in ("/api/events/", f"/api/events/{test_event.id}", "/api/personnel/", "/api/auth/ws-token"):
        refused = await client.get(path)
        assert (refused.status_code, refused.json()["code"]) == (403, "account_pending"), path
        assert "Administrator" in refused.json()["detail"]


@pytest.mark.asyncio
async def test_every_route_of_a_session_refuses_a_login_without_a_right(client: AsyncClient, login: Login):
    """Read off the routes: a new route is covered without a line here."""
    await login("pending")
    not_refused = []
    for route, method, path in _session_routes(reads_only=False):
        answer = await client.request(method, _filled(path), params=_query(route, uuid4()))
        if answer.status_code != 403 or answer.json().get("code") != "account_pending":
            not_refused.append(f"{method} {path} {answer.status_code}")
    assert not_refused == []


@pytest.mark.asyncio
async def test_an_administrator_allows_the_login(client: AsyncClient, login: Login, db_session: AsyncSession):
    person = await login("pending")
    cookies = dict(client.cookies)
    await login("admin")
    allowed = await client.put(f"/api/users/{person.id}", json={"role": "viewer"})
    assert (allowed.status_code, allowed.json()["role"]) == (200, "viewer")

    client.cookies.clear()
    client.cookies.update(cookies)
    assert (await client.get("/api/events/")).status_code == 200


@pytest.mark.asyncio
async def test_only_a_first_sign_in_makes_a_login_without_a_right(client: AsyncClient, login: Login):
    await login("admin")
    refused = await client.post(
        "/api/users/", json={"username": "neu", "password": "testpassword1234", "role": "pending"}
    )
    assert refused.status_code == 422


@pytest.mark.asyncio
async def test_a_login_without_a_right_gets_no_socket(login: Login, client: AsyncClient):
    for role, admitted in (("pending", False), ("viewer", True)):
        user = await login(role)
        ends = datetime.now(UTC).timestamp() + 600
        identity = SocketIdentity(user.id, f"j-{role}", f"s-{role}", ends, f"f-{role}")
        assert (identity in await current_socket_roles([identity])) is admitted


@pytest.mark.asyncio
async def test_the_feld_code_still_opens_for_a_login_without_a_right(
    client: AsyncClient, login: Login, test_event: Event
):
    """A crew member with an unallowed Microsoft login in the same browser is no worse off."""
    await login("pending")
    link = {"token": generate_feld_token(test_event.id)}
    asked = await client.post("/api/feld/unlock", params=link, json={})
    assert (asked.status_code, asked.json()["detail"]["error"]) == (403, "code_required")
    opened = await client.post("/api/feld/unlock", params=link, json={"code": test_event.feld_code})
    assert opened.status_code == 200


# --- archived Ereignisse -----------------------------------------------------------------------


def _jpeg() -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (8, 8)).save(out, "JPEG")
    return out.getvalue()


@pytest_asyncio.fixture
async def archived(db_session: AsyncSession, test_event: Event, test_incident: Incident) -> Incident:
    """The Einsatz of an archived Ereignis, with a journal line, a Reko report and its photo."""
    test_incident.contact_phone = "061 000 00 00"
    test_event.archived_at = datetime.now(UTC)
    photo = f"{uuid4()}.jpg"
    folder = photo_storage.photos_dir / str(test_incident.id)
    folder.mkdir(parents=True)
    (folder / photo).write_bytes(_jpeg())
    db_session.add_all(
        [
            RekoReport(incident_id=test_incident.id, token="t", is_draft=False, photos_json=[photo]),
            JournalEntry(event_id=test_event.id, kind="manual", text="Geheime Zeile"),
        ]
    )
    await db_session.commit()
    return test_incident


def _session_routes(*, reads_only: bool = True) -> list[tuple[APIRoute, str, str]]:
    """Every route behind a session. `reads_only`: what a viewer may read – not the editor-only ones,
    which refuse a viewer anyway."""
    from app.api_description import _dependencies
    from app.auth.dependencies import get_current_user

    found = []
    for context in iter_route_contexts(app.routes):
        if not isinstance(context.original_route, APIRoute):
            continue
        calls = set(_dependencies(context.dependant))
        if get_current_user not in calls or (reads_only and calls & {get_current_editor, get_current_admin}):
            continue
        found += [
            (context, method, context.path_format) for method in context.methods if not reads_only or method == "GET"
        ]
    return found


def _filled(path: str, **ids: UUID) -> str:
    return re.sub(r"\{([^}:]+)[^}]*\}", lambda name: str(ids.get(name[1], uuid4())), path)


def _query(route: APIRoute, event_id: UUID) -> dict[str, str]:
    return {"event_id": str(event_id)} if any(q.alias == "event_id" for q in route.dependant.query_params) else {}


@pytest.mark.asyncio
async def test_no_read_route_gives_a_viewer_an_archived_ereignis(client: AsyncClient, login: Login, archived: Incident):
    """Read off the routes: every one that names the Ereignis or the Einsatz refuses it in words,
    and none of the others names it in its answer."""
    await login("viewer")
    named = 0
    for route, method, path in _session_routes():
        url = _filled(path, event_id=archived.event_id, incident_id=archived.id)
        params = _query(route, archived.event_id)
        answer = await client.request(method, url, params=params)
        if params or "{event_id}" in path or "{incident_id}" in path:
            named += 1
            assert (answer.status_code, answer.json().get("code")) == (403, "event_archived_editors_only"), path
            assert "archiviert" in answer.json()["detail"]
        else:
            assert str(archived.event_id) not in answer.text, path
            assert str(archived.id) not in answer.text, path
            assert "061 000 00 00" not in answer.text, path
    assert named > 15


@pytest.mark.asyncio
@pytest.mark.parametrize(("role", "sees"), [("viewer", False), ("editor", True), ("admin", True)])
async def test_archived_list_report_and_photo(
    client: AsyncClient, login: Login, db_session: AsyncSession, archived: Incident, role: str, sees: bool
):
    await login(role)
    report = await db_session.scalar(select(RekoReport).where(RekoReport.incident_id == archived.id))
    assert report is not None

    events = (await client.get("/api/events/", params={"include_archived": True})).json()
    assert [e["id"] for e in events["events"]] == ([str(archived.event_id)] if sees else [])
    assert events["total"] == (1 if sees else 0)

    status = 200 if sees else 403
    for path in (
        f"/api/events/{archived.event_id}",
        f"/api/incidents/{archived.id}",
        f"/api/reko/{report.id}",
        f"/api/photos/{archived.id}/{report.photos_json[0]}",
    ):
        assert (await client.get(path)).status_code == status, path


@pytest.mark.asyncio
async def test_a_viewer_reads_a_running_ereignis_with_its_phone_numbers(
    client: AsyncClient, login: Login, db_session: AsyncSession, archived: Incident, test_event: Event
):
    """The commander's reading login keeps everything of a running Ereignis – also of one that was
    archived and opened again."""
    test_event.archived_at = None
    await db_session.commit()
    await login("viewer")
    assert (await client.get(f"/api/incidents/{archived.id}")).json()["contact_phone"] == "061 000 00 00"
    assert (await client.get(f"/api/events/{test_event.id}")).status_code == 200
    # Not kept by the browser: the next look, after the archiving, asks again.
    report = await db_session.scalar(select(RekoReport).where(RekoReport.incident_id == archived.id))
    assert report is not None
    photo = await client.get(f"/api/photos/{archived.id}/{report.photos_json[0]}")
    assert (photo.status_code, photo.headers["cache-control"]) == (200, "private, no-store")


@pytest.mark.asyncio
async def test_a_push_about_an_archived_ereignis_reaches_the_editors_only(
    archived: Incident, db_session: AsyncSession, test_event: Event, monkeypatch: pytest.MonkeyPatch
):
    sent: list[tuple[str, set[str]]] = []

    async def emit(event: str, _data: object, *, to: list[str]) -> None:
        sent.append((event, set(to)))

    monkeypatch.setattr("app.websocket_manager.sio.emit", emit)
    manager = WebSocketManager()
    for role in ("viewer", "editor", "admin"):
        await manager.connect(role, {}, role=role)
        manager.active_connections["operations"].add(role)

    card = {"action": "update", "data": {"id": str(archived.id), "contact_phone": "061 000 00 00"}}
    await manager.broadcast_update("incident_update", card, room="operations")
    # Which Ereignis was archived is no content: the open boards must let go of it.
    await manager.broadcast_update("event_update", {"event_id": str(archived.event_id)}, room="operations")
    await manager.broadcast_update("vehicle_update", {"data": {"id": str(uuid4())}}, room="operations")
    test_event.archived_at = None
    await db_session.commit()
    await manager.broadcast_update("incident_update", card, room="operations")

    everyone = {"viewer", "editor", "admin"}
    assert sent == [
        ("incident_update", {"editor", "admin"}),
        ("event_update", everyone),
        ("vehicle_update", everyone),
        ("incident_update", everyone),
    ]


# --- phones and Reko links after the archiving -------------------------------------------------


@pytest_asyncio.fixture
async def phone(client: AsyncClient, db_session: AsyncSession, test_event: Event, test_incident: Incident):
    """A crew phone on its Schadenplatz: its /feld params, and the two kinds of Reko link."""
    person = Personnel(name="Muster Urs", role="Soldat", status="available")
    db_session.add(person)
    await db_session.flush()
    db_session.add(IncidentAssignment(incident_id=test_incident.id, resource_type="personnel", resource_id=person.id))
    await db_session.commit()
    token = await feld_device_token(db_session, test_event.id, person.id)
    claim = await db_session.scalar(select(FeldDeviceClaim).where(FeldDeviceClaim.personnel_id == person.id))
    assert claim is not None
    binding = FormTokenBinding(event_id=test_event.id, personnel_id=person.id, claim_id=claim.id)
    incident_id = str(test_incident.id)
    return {
        "feld": {"token": token, "personnel_id": str(person.id)},
        "links": [generate_form_token(incident_id), generate_form_token(incident_id, field_binding=binding)],
        "person": person,
    }


async def _doors(client: AsyncClient, phone, event: Event, incident: Incident) -> dict[str, int]:
    """What each way in of a phone answers now."""
    link = {"token": generate_feld_token(event.id)}
    feld, person = phone["feld"], phone["person"]
    doors = {
        "context": await client.get("/api/feld/context", params=link),
        "code": await client.post("/api/feld/unlock", params=link, json={"code": event.feld_code}),
        "list": await client.get(f"/api/feld/assignments/{person.id}", params=feld),
        "arrived": await client.post(f"/api/feld/incidents/{incident.id}/arrived", params=feld, json={}),
        "address": await client.get(
            "/api/geocoding/search", params={"q": "x"}, headers={"X-Feld-Token": phone["feld"]["token"]}
        ),
    }
    for name, form_token in zip(("board_link", "phone_link"), phone["links"], strict=True):
        params = {"incident_id": str(incident.id), "token": form_token}
        doors[name] = await client.get("/api/reko/form", params=params)
    for name in ("context", "code", "list", "arrived", "board_link", "phone_link"):
        if doors[name].status_code == 410:
            body = doors[name].json()
            assert body["code"] == "feld_event_ended", name
            # A browser that kept it would not notice that the Ereignis is open again.
            assert doors[name].headers["cache-control"] == "no-store", name
            assert "archiviert" in body["detail"] and "Kommando" in body["detail"], name
    return {name: answer.status_code for name, answer in doors.items()}


@pytest.mark.asyncio
async def test_phones_and_reko_links_end_48_hours_after_the_archiving(
    client: AsyncClient, db_session: AsyncSession, phone, test_event: Event, test_incident: Incident
):
    assert timedelta(hours=48) == FIELD_ACCESS_AFTER_ARCHIVE
    ways = ("context", "code", "list", "arrived", "board_link", "phone_link")

    for age in (timedelta(0), FIELD_ACCESS_AFTER_ARCHIVE - timedelta(minutes=1)):
        test_event.archived_at = datetime.now(UTC) - age
        await db_session.commit()
        answers = await _doors(client, phone, test_event, test_incident)
        assert {name: answers[name] for name in ways} == dict.fromkeys(ways, 200)
        assert answers["address"] != 401

    test_event.archived_at = datetime.now(UTC) - FIELD_ACCESS_AFTER_ARCHIVE
    await db_session.commit()
    answers = await _doors(client, phone, test_event, test_incident)
    assert answers == {**dict.fromkeys(ways, 410), "address": 401}

    # Opened again: the same phone and the same links work, nothing was signed out.
    test_event.archived_at = None
    await db_session.commit()
    answers = await _doors(client, phone, test_event, test_incident)
    assert {name: answers[name] for name in ways} == dict.fromkeys(ways, 200)


@pytest.mark.asyncio
async def test_a_phone_that_ended_can_still_sign_out(
    client: AsyncClient, db_session: AsyncSession, phone, test_event: Event
):
    test_event.archived_at = datetime.now(UTC) - FIELD_ACCESS_AFTER_ARCHIVE
    await db_session.commit()
    params = {"token": phone["feld"]["token"]}
    assert (await client.post("/api/feld/logout", params=params)).status_code == 204
    assert (await client.post("/api/feld/logout", params=params)).status_code == 401


@pytest.mark.asyncio
async def test_phones_can_be_signed_out_after_the_end(
    client: AsyncClient, db_session: AsyncSession, phone, login: Login, test_event: Event
):
    """They would come back with the Ereignis, so the board still counts them for its button."""
    await login("editor")
    test_event.archived_at = datetime.now(UTC) - FIELD_ACCESS_AFTER_ARCHIVE
    await db_session.commit()
    access = await client.get("/api/feld/access", params={"event_id": str(test_event.id)})
    assert access.json()["device_count"] == 1


@pytest.mark.asyncio
async def test_the_standby_box_fetches_an_archived_photo_with_its_key(
    client: AsyncClient, db_session: AsyncSession, archived: Incident, monkeypatch: pytest.MonkeyPatch
):
    report = await db_session.scalar(select(RekoReport).where(RekoReport.incident_id == archived.id))
    assert report is not None and report.photos_json
    path = f"/api/standby/photos/{archived.id}/{report.photos_json[0]}"
    monkeypatch.setattr(settings, "standby_sync_token", "k" * 32)
    assert (await client.get(path)).status_code == 404
    assert (await client.get(path, headers={"Authorization": "Bearer wrong"})).status_code == 404
    fetched = await client.get(path, headers={"Authorization": "Bearer " + "k" * 32})
    assert (fetched.status_code, fetched.content) == (200, _jpeg())
    gone = f"/api/standby/photos/{archived.id}/{uuid4()}.jpg"
    assert (await client.get(gone, headers={"Authorization": "Bearer " + "k" * 32})).status_code == 404


@pytest.mark.asyncio
async def test_the_mirror_asks_with_its_key_where_its_login_is_refused(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    running, archived = uuid4(), uuid4()
    name = f"{uuid4()}.jpg"

    class Mirror:
        async def fetch(self, *_: object) -> list[dict[str, object]]:
            return [{"incident_id": i, "name": name} for i in (running, archived)]

    def hosted(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/auth/login":
            return httpx.Response(200)
        if request.url.path == f"/api/standby/photos/{archived}/{name}":
            assert request.headers["Authorization"] == "Bearer s3cret"
            return httpx.Response(200, content=b"archived")
        return httpx.Response(200, content=b"running") if str(running) in request.url.path else httpx.Response(403)

    client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: client(**kw, transport=httpx.MockTransport(hosted)))
    monkeypatch.setattr(standby, "_photo_failed", {})
    mirror: Any = Mirror()
    login = ("http://hosted.test", "viewer", "pw")
    assert await standby.fetch_photos(mirror, tmp_path / "without", *login) == 1
    monkeypatch.setattr(standby, "_photo_failed", {})
    assert await standby.fetch_photos(mirror, tmp_path / "with", *login, "s3cret") == 2
    assert (tmp_path / "with" / str(archived) / name).read_bytes() == b"archived"
