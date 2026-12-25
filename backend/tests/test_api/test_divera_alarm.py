"""Tests for outbound Divera alarm (ausalarmierung).

Covers the endpoint gating (disabled / demo / training / not-configured),
recipient resolution (linked vs unlinked, assigned vs not), the success path
(with the Divera client mocked), and the service-level safety quirks
(notification_type=4, send_pager=False, HTTP 200 + success:false = failure).

No test ever performs a real Divera HTTP call: the service is either mocked or
patched, and no access key is configured unless a test sets one explicitly.
"""

import asyncio
import json
from datetime import UTC, datetime
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import httpx
import pytest
import pytest_asyncio
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models import Event, Incident, IncidentAssignment, Personnel, PersonnelExternalIdentity, Setting
from app.services import divera_alarm


@pytest_asyncio.fixture
async def alarm_event(db_session: AsyncSession) -> Event:
    event = Event(id=uuid4(), name="Alarm Event", training_flag=False, created_at=datetime.now(UTC))
    db_session.add(event)
    await db_session.commit()
    await db_session.refresh(event)
    return event


@pytest_asyncio.fixture
async def alarm_incident(db_session: AsyncSession, alarm_event: Event) -> Incident:
    incident = Incident(
        id=uuid4(),
        event_id=alarm_event.id,
        title="Wohnungsbrand",
        type="brandbekaempfung",
        priority="high",
        location_address="Musterstrasse 1",
        status="enroute",
    )
    db_session.add(incident)
    await db_session.commit()
    await db_session.refresh(incident)
    return incident


async def _make_person(db_session, name, divera_id=None):
    """Create a person; with ``divera_id``, link them via the identity table —
    the only place a Divera id lives."""
    person = Personnel(id=uuid4(), name=name, status="available")
    db_session.add(person)
    await db_session.flush()
    if divera_id is not None:
        db_session.add(PersonnelExternalIdentity(personnel_id=person.id, provider="divera", external_id=str(divera_id)))
    await db_session.commit()
    await db_session.refresh(person)
    return person


async def _assign(db_session, incident, person):
    a = IncidentAssignment(id=uuid4(), incident_id=incident.id, resource_type="personnel", resource_id=person.id)
    db_session.add(a)
    await db_session.commit()


async def _enable_alarm(db_session):
    db_session.add(Setting(key="alerting.enabled", value="true"))
    await db_session.commit()


@pytest.fixture
def configured_key(monkeypatch):
    """Pretend an access key is configured (no real call is made)."""
    monkeypatch.setattr(settings, "divera_access_key", "TEST-KEY", raising=False)
    monkeypatch.setattr(settings, "demo_mode", False, raising=False)
    yield


@pytest.fixture
def staging_role(monkeypatch):
    """A deployment whose role forbids alerting — e.g. a copy of the production database."""
    monkeypatch.setenv("DEPLOYMENT_ROLE", "staging")
    yield


# ============================================
# Endpoint gating
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_alarm_requires_auth(client: AsyncClient, alarm_incident: Incident):
    resp = await client.post(
        f"/api/divera/incidents/{alarm_incident.id}/alarm",
        json={"personnel_ids": [str(uuid4())]},
    )
    assert resp.status_code == 401


@pytest.mark.asyncio
@pytest.mark.api
async def test_alarm_blocked_when_no_access_key(editor_client: AsyncClient, alarm_incident: Incident, monkeypatch):
    monkeypatch.setattr(settings, "divera_access_key", "", raising=False)
    resp = await editor_client.post(
        f"/api/divera/incidents/{alarm_incident.id}/alarm",
        json={"personnel_ids": [str(uuid4())]},
    )
    assert resp.status_code == 400


@pytest.mark.asyncio
@pytest.mark.api
async def test_alarm_blocked_when_disabled(editor_client: AsyncClient, alarm_incident: Incident, configured_key):
    # alerting.enabled defaults to false (no Setting row created)
    resp = await editor_client.post(
        f"/api/divera/incidents/{alarm_incident.id}/alarm",
        json={"personnel_ids": [str(uuid4())]},
    )
    assert resp.status_code == 403


@pytest.mark.asyncio
@pytest.mark.api
async def test_alarm_blocked_in_demo_mode(
    editor_client: AsyncClient, alarm_incident: Incident, db_session, configured_key, monkeypatch
):
    await _enable_alarm(db_session)
    monkeypatch.setattr(settings, "demo_mode", True, raising=False)
    resp = await editor_client.post(
        f"/api/divera/incidents/{alarm_incident.id}/alarm",
        json={"personnel_ids": [str(uuid4())]},
    )
    assert resp.status_code == 403


# ============================================
# Deployment role — the lock the copied database cannot undo
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_alarm_refused_by_deployment_role_despite_enabled_setting(
    editor_client: AsyncClient, alarm_incident: Incident, db_session, configured_key, staging_role
):
    """THE point of DEPLOYMENT_ROLE.

    Staging starts as a 1:1 copy of production, so `alerting.enabled` arrives set to true and
    the provider is fully configured. It must still refuse — loudly, naming the reason — and
    no request may reach the provider.
    """
    await _enable_alarm(db_session)
    person = await _make_person(db_session, "Linked", divera_id=999001)
    await _assign(db_session, alarm_incident, person)

    with patch.object(divera_alarm, "send_alarm", new=AsyncMock()) as mock_send:
        resp = await editor_client.post(
            f"/api/divera/incidents/{alarm_incident.id}/alarm",
            json={"personnel_ids": [str(person.id)]},
        )

    assert resp.status_code == 403
    assert "gesperrt" in resp.json()["detail"]
    assert "Staging" in resp.json()["detail"]
    mock_send.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.api
async def test_test_alarm_refused_by_deployment_role(
    editor_client: AsyncClient, db_session, configured_key, staging_role
):
    """The setup test button is a real push to a real phone — it goes through the same seam."""
    await _enable_alarm(db_session)

    with patch.object(divera_alarm, "send_alarm", new=AsyncMock()) as mock_send:
        resp = await editor_client.post("/api/divera/test-alarm", json={"divera_user_id": 999001})

    assert resp.status_code == 403
    assert "gesperrt" in resp.json()["detail"]
    mock_send.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.api
async def test_alarm_is_not_a_silent_success_when_refused(
    editor_client: AsyncClient, alarm_incident: Incident, db_session, configured_key, staging_role
):
    """A refusal that looked like a send would be worse than no lock at all."""
    await _enable_alarm(db_session)
    person = await _make_person(db_session, "Linked", divera_id=999001)
    await _assign(db_session, alarm_incident, person)

    with patch.object(divera_alarm, "send_alarm", new=AsyncMock()):
        resp = await editor_client.post(
            f"/api/divera/incidents/{alarm_incident.id}/alarm",
            json={"personnel_ids": [str(person.id)]},
        )

    assert resp.status_code != 200
    assert "success" not in resp.json()


@pytest.mark.asyncio
@pytest.mark.api
async def test_alarm_sends_normally_under_the_production_role(
    editor_client: AsyncClient, alarm_incident: Incident, db_session, configured_key, monkeypatch
):
    """The other half of the guarantee: the ordinary deployment is untouched by any of this.

    (A misspelt role has no test here because it cannot get this far — the process refuses to
    start on one; see tests/test_environment.py.)
    """
    monkeypatch.setenv("DEPLOYMENT_ROLE", "production")
    await _enable_alarm(db_session)
    person = await _make_person(db_session, "Linked", divera_id=999001)
    await _assign(db_session, alarm_incident, person)

    mock_send = AsyncMock(return_value={"id": 7, "count_recipients": 1})
    with patch.object(divera_alarm, "send_alarm", new=mock_send):
        resp = await editor_client.post(
            f"/api/divera/incidents/{alarm_incident.id}/alarm",
            json={"personnel_ids": [str(person.id)]},
        )

    assert resp.status_code == 200
    assert resp.json()["success"] is True
    mock_send.assert_called_once()


@pytest.mark.asyncio
@pytest.mark.api
async def test_alarm_simulated_for_training_event(editor_client: AsyncClient, db_session, configured_key):
    """Training: run the full flow but send NOTHING to Divera (simulated result)."""
    await _enable_alarm(db_session)
    event = Event(id=uuid4(), name="Übung", training_flag=True, created_at=datetime.now(UTC))
    db_session.add(event)
    await db_session.commit()
    incident = Incident(
        id=uuid4(),
        event_id=event.id,
        title="Test",
        type="brandbekaempfung",
        priority="low",
        status="enroute",
    )
    db_session.add(incident)
    await db_session.commit()
    person = await _make_person(db_session, "Linked", divera_id=111)
    await _assign(db_session, incident, person)

    with patch.object(divera_alarm, "send_alarm", new=AsyncMock()) as mock_send:
        resp = await editor_client.post(
            f"/api/divera/incidents/{incident.id}/alarm",
            json={"personnel_ids": [str(person.id)]},
        )
    assert resp.status_code == 200
    body = resp.json()
    assert body["success"] is True
    assert body["simulated"] is True
    assert [r["name"] for r in body["sent"]] == ["Linked"]
    assert body["count_recipients"] == 1
    # The hard guarantee: no external Divera request for a training event.
    mock_send.assert_not_called()


# ============================================
# Recipient resolution + success
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_alarm_success_sends_linked_only(
    editor_client: AsyncClient, alarm_incident: Incident, db_session, configured_key
):
    await _enable_alarm(db_session)
    linked = await _make_person(db_session, "Linked Person", divera_id=999001)
    unlinked = await _make_person(db_session, "Unlinked Person", divera_id=None)
    await _assign(db_session, alarm_incident, linked)
    await _assign(db_session, alarm_incident, unlinked)

    mock_send = AsyncMock(return_value={"id": 999, "count_recipients": 1})
    with patch.object(divera_alarm, "send_alarm", new=mock_send):
        resp = await editor_client.post(
            f"/api/divera/incidents/{alarm_incident.id}/alarm",
            json={"personnel_ids": [str(linked.id), str(unlinked.id)], "send_push": True},
        )

    assert resp.status_code == 200
    body = resp.json()
    assert body["success"] is True
    assert body["divera_alarm_id"] == 999
    assert body["foreign_id"] == f"kprueck-{alarm_incident.id}"
    assert [r["name"] for r in body["sent"]] == ["Linked Person"]
    assert [r["name"] for r in body["skipped"]] == ["Unlinked Person"]
    # Only the linked person's Divera id is targeted.
    _, kwargs = mock_send.call_args
    assert kwargs["user_cluster_relation"] == [999001]


@pytest.mark.asyncio
@pytest.mark.api
async def test_alarm_never_sends_empty_title_or_text(
    editor_client: AsyncClient, alarm_incident: Incident, db_session, configured_key
):
    """Guard: a blank client override must never reach Divera as an empty body."""
    await _enable_alarm(db_session)
    linked = await _make_person(db_session, "Linked Person", divera_id=999002)
    await _assign(db_session, alarm_incident, linked)

    mock_send = AsyncMock(return_value={"id": 1})
    with patch.object(divera_alarm, "send_alarm", new=mock_send):
        resp = await editor_client.post(
            f"/api/divera/incidents/{alarm_incident.id}/alarm",
            # Empty/whitespace override — the dialog rendered nothing.
            json={"personnel_ids": [str(linked.id)], "title": "   ", "text": ""},
        )

    assert resp.status_code == 200
    _, kwargs = mock_send.call_args
    assert kwargs["title"].strip()  # fell back to a non-empty default
    assert kwargs["text"].strip()


@pytest.mark.asyncio
@pytest.mark.api
async def test_alarm_skips_non_assigned(
    editor_client: AsyncClient, alarm_incident: Incident, db_session, configured_key
):
    await _enable_alarm(db_session)
    # Linked person but NOT assigned to this incident.
    outsider = await _make_person(db_session, "Outsider", divera_id=555)

    mock_send = AsyncMock(return_value={"id": 1})
    with patch.object(divera_alarm, "send_alarm", new=mock_send):
        resp = await editor_client.post(
            f"/api/divera/incidents/{alarm_incident.id}/alarm",
            json={"personnel_ids": [str(outsider.id)]},
        )

    assert resp.status_code == 200
    body = resp.json()
    assert body["success"] is False
    assert body["sent"] == []
    assert body["skipped"][0]["reason"] == "nicht diesem Einsatz zugewiesen"
    mock_send.assert_not_called()  # nothing linked+assigned → no call


# ============================================
# Service-level safety
# ============================================


@pytest.mark.asyncio
async def test_service_payload_uses_notification_type_4_and_no_pager(monkeypatch):
    """The v2 payload must target selected users (4) and never page."""
    monkeypatch.setattr(settings, "divera_access_key", "TEST-KEY", raising=False)
    captured = {}

    class _Resp:
        def raise_for_status(self):
            pass

        def json(self):
            # GET (find) returns no matching alarms -> POST path taken.
            return {"success": True, "data": {"id": 7}}

    class _Client:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def request(self, method, url, params=None, json=None):
            if method == "POST":
                captured["url"] = url
                captured["params"] = params
                captured["json"] = json
            return _Resp()

    monkeypatch.setattr(httpx, "AsyncClient", _Client)
    data = await divera_alarm.send_alarm(
        user_cluster_relation=[999001],
        title="t",
        text="x",
        foreign_id="kprueck-abc",
    )
    assert data == {"id": 7}
    alarm = captured["json"]["Alarm"]
    assert alarm["notification_type"] == 4
    assert alarm["send_pager"] is False
    assert alarm["user_cluster_relation"] == [999001]
    assert alarm["foreign_id"] == "kprueck-abc"
    assert captured["json"]["instructions"]["user_cluster_relation"]["mapping"] == "id"
    assert captured["url"].endswith("/alarms")


@pytest.mark.asyncio
async def test_service_updates_existing_alarm_instead_of_duplicating(monkeypatch):
    """If an alarm with the same foreign_id exists, PUT it (don't POST a duplicate)."""
    monkeypatch.setattr(settings, "divera_access_key", "TEST-KEY", raising=False)
    calls: list[tuple[str, str]] = []

    class _Resp:
        def __init__(self, payload):
            self._p = payload

        def raise_for_status(self):
            pass

        def json(self):
            return self._p

    class _Client:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def request(self, method, url, params=None, json=None):
            calls.append((method, url))
            if method == "GET":
                return _Resp({"success": True, "data": {"items": {"5550": {"id": 5550, "foreign_id": "kprueck-x"}}}})
            return _Resp({"success": True, "data": {"id": 5550}})

    monkeypatch.setattr(httpx, "AsyncClient", _Client)
    data = await divera_alarm.send_alarm(user_cluster_relation=[1], title="t", text="x", foreign_id="kprueck-x")
    assert data == {"id": 5550}
    methods = [m for m, _ in calls]
    assert "GET" in methods and "PUT" in methods and "POST" not in methods
    put_url = next(u for m, u in calls if m == "PUT")
    assert put_url.endswith("/alarms/5550")


@pytest.mark.asyncio
async def test_service_treats_200_success_false_as_error(monkeypatch):
    """Divera returns HTTP 200 with success:false on rejection."""
    monkeypatch.setattr(settings, "divera_access_key", "TEST-KEY", raising=False)

    class _Resp:
        def raise_for_status(self):
            pass

        def json(self):
            return {"success": False, "errors": {"notification_type": ["..."]}}

    class _Client:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def request(self, *a, **k):
            return _Resp()

    monkeypatch.setattr(httpx, "AsyncClient", _Client)
    with pytest.raises(divera_alarm.DiveraAlarmError):
        await divera_alarm.send_alarm(user_cluster_relation=[1], title="t", text="x", foreign_id="f")


@pytest.mark.asyncio
async def test_service_errors_without_access_key(monkeypatch):
    monkeypatch.setattr(settings, "divera_access_key", "", raising=False)
    with pytest.raises(divera_alarm.DiveraAlarmError):
        await divera_alarm.send_alarm(user_cluster_relation=[1], title="t", text="x", foreign_id="f")


# ============================================
# Test-alarm endpoint (settings setup check)
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_test_alarm_success_targets_divera_user(editor_client: AsyncClient, db_session, configured_key):
    await _enable_alarm(db_session)

    mock_send = AsyncMock(return_value={"id": 42, "count_recipients": 1})
    with patch.object(divera_alarm, "send_alarm", new=mock_send):
        resp = await editor_client.post(
            "/api/divera/test-alarm",
            json={"divera_user_id": 999001, "name": "Self Tester"},
        )

    assert resp.status_code == 200
    body = resp.json()
    assert body["success"] is True
    assert body["divera_alarm_id"] == 42
    assert [r["name"] for r in body["sent"]] == ["Self Tester"]
    _, kwargs = mock_send.call_args
    assert kwargs["user_cluster_relation"] == [999001]
    assert kwargs["send_push"] is True


@pytest.mark.asyncio
@pytest.mark.api
async def test_test_alarm_blocked_when_disabled(editor_client: AsyncClient, configured_key):
    # alerting.enabled defaults to false (no Setting row created)
    with patch.object(divera_alarm, "send_alarm", new=AsyncMock()) as mock_send:
        resp = await editor_client.post("/api/divera/test-alarm", json={"divera_user_id": 999001})
    assert resp.status_code == 403
    mock_send.assert_not_called()


# ============================================
# Provider-neutral identity resolution
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_alarm_resolves_recipient_via_identity_table(
    editor_client: AsyncClient, alarm_incident: Incident, db_session, configured_key
):
    """A person's Divera id resolves via personnel_external_identities — the
    only place it lives (the legacy divera_user_id column is gone)."""
    await _enable_alarm(db_session)
    person = await _make_person(db_session, "Neutral Linked", divera_id=None)
    db_session.add(PersonnelExternalIdentity(personnel_id=person.id, provider="divera", external_id="777001"))
    await db_session.commit()
    await _assign(db_session, alarm_incident, person)

    mock_send = AsyncMock(return_value={"id": 4242, "count_recipients": 1})
    with patch.object(divera_alarm, "send_alarm", new=mock_send):
        resp = await editor_client.post(
            f"/api/divera/incidents/{alarm_incident.id}/alarm",
            json={"personnel_ids": [str(person.id)]},
        )

    assert resp.status_code == 200
    body = resp.json()
    assert body["success"] is True
    assert [r["name"] for r in body["sent"]] == ["Neutral Linked"]
    assert body["sent"][0]["divera_user_id"] == 777001
    assert mock_send.call_args.kwargs["user_cluster_relation"] == [777001]


def test_the_server_fallback_names_the_incident_type_by_its_label():
    """`{type}` reads as the client renders it («Technische Hilfeleistung»), never the enum key."""
    from app.api.divera import _render_alarm_template

    incident = Incident(title="Baum auf Strasse", type="technische_hilfeleistung")
    assert _render_alarm_template("KP: {type}", incident) == "KP: Technische Hilfeleistung"


# ============================================
# The answer of a POST does not come
# ============================================

OURS = "kprueck-einsatz-1"


class FakeDivera:
    """Divera's `/alarms`, as far as `send_alarm` uses it: every POST makes a new alarm.

    ``post_answers`` says per POST what KP Rück gets back: "ok", or "lost" / "cut" / "garbled" /
    "drips" (the alarm is there, the answer is not), "slow" (after 0.2 s), "down" (the request
    never arrived) or a response: the alarm is there, and this comes back in place of its answer. ``hidden_looks`` is the
    number of looks after a POST that do not show the new alarm yet, ``second_list`` answers
    those looks instead.
    """

    def __init__(self, *, alarms=(), post_answers=("ok",), hidden_looks=0, second_list=None):
        self.alarms = {alarm["id"]: alarm for alarm in alarms}
        self.post_answers = list(post_answers)
        self.hidden_looks = hidden_looks
        self.second_list = second_list
        self.calls: list[str] = []

    async def __call__(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path.removeprefix("/api/v2")
        self.calls.append(f"{request.method} {path}")
        if request.method == "GET":
            return await self._list()
        body = json.loads(request.content)
        if request.method == "PUT":
            return self._ok({"id": int(path.rsplit("/", 1)[1])})
        answer = self.post_answers.pop(0)
        if answer == "down":
            raise httpx.ConnectError("no route", request=request)
        sent = body.get("Alarm") or body["News"]
        people = sent["user_cluster_relation"]
        # The list names the recipients in `ucr_addressed` (divera_alarms_responses.json).
        alarm = {"id": 900 + len(self.calls), "foreign_id": sent["foreign_id"], "ucr_addressed": people}
        alarm["count_recipients"] = len(people)
        self.alarms[alarm["id"]] = alarm
        if answer == "lost":
            raise httpx.ReadTimeout("no answer", request=request)
        if answer == "drips":
            await asyncio.Event().wait()
        if answer == "slow":
            came = asyncio.Event()
            asyncio.get_running_loop().call_later(0.2, came.set)
            await came.wait()
            return self._ok(alarm)
        if answer == "garbled":
            raise httpx.DecodingError("no gzip", request=request)
        if answer == "cut":
            raise httpx.RemoteProtocolError("closed without an answer", request=request)
        return self._ok(alarm) if answer == "ok" else answer

    async def _list(self) -> httpx.Response:
        posted = any(call.startswith("POST") for call in self.calls)
        if posted and self.second_list:
            return await self.second_list()
        listed = self.alarms
        if posted and self.hidden_looks:
            self.hidden_looks -= 1
            listed = {}
        return self._ok({"items": {str(alarm_id): alarm for alarm_id, alarm in listed.items()}})

    @staticmethod
    def _ok(data) -> httpx.Response:
        return httpx.Response(200, json={"success": True, "data": data})

    @property
    def posts(self) -> int:
        return sum(call.startswith("POST") for call in self.calls)


@pytest.fixture
def fake_divera(monkeypatch):
    """Puts a `FakeDivera` in the place of the network; the waits between the tries are skipped."""
    monkeypatch.setattr(settings, "divera_access_key", "TEST-KEY", raising=False)
    monkeypatch.setattr(divera_alarm.asyncio, "sleep", AsyncMock())
    real_client = httpx.AsyncClient

    def install(**kwargs) -> FakeDivera:
        fake = FakeDivera(**kwargs)
        monkeypatch.setattr(httpx, "AsyncClient", lambda **_: real_client(transport=httpx.MockTransport(fake)))
        return fake

    return install


async def _send(people=(1, 2)):
    return await divera_alarm.send_alarm(user_cluster_relation=list(people), title="t", text="x", foreign_id=OURS)


@pytest.mark.asyncio
async def test_a_foreign_alarm_is_never_overwritten(fake_divera):
    """Divera's API page has no filter by `foreign_id`: the list can hold the alarms of others."""
    fake = fake_divera(alarms=[{"id": 50, "foreign_id": "2026-1023"}, {"id": 51}, {"id": 52, "foreign_id": f"{OURS}0"}])
    await _send()
    assert fake.calls == ["GET /alarms", "POST /alarms"]


@pytest.mark.asyncio
async def test_our_alarm_is_updated_also_when_a_foreign_one_is_newer(fake_divera):
    fake = fake_divera(alarms=[{"id": 40, "foreign_id": OURS}, {"id": 50, "foreign_id": "2026-1023"}])
    await _send()
    assert fake.calls == ["GET /alarms", "PUT /alarms/40"]


@pytest.mark.asyncio
async def test_an_alarm_whose_answer_got_lost_rings_once(fake_divera):
    fake = fake_divera(post_answers=["lost", "ok"])
    data = await _send()
    assert fake.calls == ["GET /alarms", "POST /alarms", "GET /alarms"]
    assert data == {"id": 902, "count_recipients": 2}


@pytest.mark.asyncio
async def test_an_alarm_that_divera_lists_late_stops_the_third_try(fake_divera):
    """The first look comes too early: the crew gets two alarms, not three."""
    fake = fake_divera(post_answers=["lost", "lost", "ok"], hidden_looks=1)
    await _send()
    assert fake.posts == 2


@pytest.mark.asyncio
async def test_an_alarm_that_did_not_arrive_is_sent_again(fake_divera):
    fake = fake_divera(post_answers=["down", "down", "ok"])
    data = await _send()
    assert fake.posts == 3
    assert data["foreign_id"] == OURS


async def _no_answer():
    raise httpx.ReadTimeout("no answer")


async def _hangs():
    await asyncio.Event().wait()


async def _server_error():
    return httpx.Response(500)


async def _refuses():
    return httpx.Response(200, json={"success": False})


async def _no_json():
    return httpx.Response(200, text="<html>Wartung</html>")


async def _other_shape():
    return httpx.Response(200, json=["?"])


async def _no_list():
    return httpx.Response(200, json={"success": True})


async def _only_sorting():
    return httpx.Response(200, json={"success": True, "data": {"sorting": [40]}})


@pytest.mark.asyncio
@pytest.mark.parametrize("broken_look", [_no_answer, _hangs, _server_error, _refuses, _no_json, _other_shape])
async def test_a_look_that_fails_never_stops_the_alarm(fake_divera, monkeypatch, broken_look):
    """A missing alarm is worse than a double one."""
    monkeypatch.setattr(divera_alarm, "LOOK_SECONDS", 0.05, raising=False)
    fake = fake_divera(post_answers=["lost", "ok"], second_list=broken_look)
    async with asyncio.timeout(5):
        await _send()
    assert fake.calls == ["GET /alarms", "POST /alarms", "GET /alarms", "POST /alarms"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("addressed", "tries"),
    [
        ({"ucr_addressed": [8, 9]}, 2),
        ({"ucr_addressed": [1]}, 2),
        ({"ucr_adressed": [8, 9]}, 2),  # as the API page spells it
        ({"user_cluster_relation": [8, 9]}, 2),
        ({"ucr_addressed": []}, 2),
        ({}, 2),
        ({"ucr_addressed": [1], "user_cluster_relation": [1, 2]}, 2),  # wanted, but not addressed
        ({"ucr_addressed": [1, 2], "count_recipients": 0}, 2),
        ({"ucr_addressed": [1, 2, 8]}, 1),  # everybody we want is alarmed for this Einsatz
        ({"ucr_adressed": [1, 2]}, 1),
        ({"user_cluster_relation": ["1", "2"]}, 1),
    ],
)
async def test_a_listed_alarm_counts_only_when_it_names_all_our_people(fake_divera, addressed, tries):
    """Two boards alarm the same Einsatz at the same moment, and nobody knows if ours arrived."""

    async def list_with_the_other_board():
        return httpx.Response(200, json={"success": True, "data": {"items": {"70": {"foreign_id": OURS, **addressed}}}})

    fake = fake_divera(post_answers=["lost", "ok"], second_list=list_with_the_other_board)
    await _send()
    assert fake.posts == tries


@pytest.mark.asyncio
async def test_the_alarm_of_another_board_does_not_stand_for_one_that_never_left(fake_divera):
    async def list_with_the_other_board():
        row = {"foreign_id": OURS, "ucr_addressed": [1, 2], "count_recipients": 2}
        return httpx.Response(200, json={"success": True, "data": {"items": {"70": row}}})

    fake = fake_divera(post_answers=["down", "ok"], second_list=list_with_the_other_board)
    await _send()
    assert fake.posts == 2


@pytest.mark.asyncio
@pytest.mark.parametrize("odd", ["{}", "1e999"])
async def test_a_found_alarm_answers_only_with_what_the_api_can_say(fake_divera, odd):
    """The rest of a list row is not checked by anybody: the route must not fail on it after the alarm rang."""

    async def list_with_an_odd_count():
        row = f'{{"id": 1, "foreign_id": "{OURS}", "ucr_addressed": [1, 2], "count_recipients": {odd}}}'
        return httpx.Response(200, text=f'{{"success": true, "data": {{"items": {{"70": {row}}}}}}}')

    fake_divera(post_answers=["lost"], second_list=list_with_an_odd_count)
    assert await _send() == {"id": 70, "count_recipients": None}


@pytest.mark.asyncio
async def test_a_mitteilung_is_repeated_as_before(fake_divera):
    fake = fake_divera(post_answers=["lost", "ok"])
    await divera_alarm.send_news(title="t", text="x", foreign_id="kprueck-info-1", user_cluster_relation=[1])
    assert fake.calls == ["POST /news", "POST /news"]


@pytest.mark.asyncio
@pytest.mark.parametrize("answer", ["cut", httpx.Response(502)])
async def test_a_mitteilung_whose_connection_was_cut_is_not_repeated(fake_divera, answer):
    """Nobody can look if it arrived. The operator reads that no answer came, not «try again»."""
    fake = fake_divera(post_answers=[answer])
    with pytest.raises(divera_alarm.DiveraNoAnswerError):
        await divera_alarm.send_news(title="t", text="x", foreign_id="kprueck-info-1", user_cluster_relation=[1])
    assert fake.posts == 1


@pytest.mark.asyncio
async def test_a_mitteilung_has_no_limit_for_the_whole_try(fake_divera, monkeypatch):
    """Nobody can look if it arrived: a second one for a slow answer is worse than a wait."""
    monkeypatch.setattr(divera_alarm, "TRY_SECONDS", 0.05)
    fake = fake_divera(post_answers=["slow", "ok"])
    await divera_alarm.send_news(title="t", text="x", foreign_id="kprueck-info-1", user_cluster_relation=[1])
    assert fake.posts == 1


# ============================================
# «Not alarmed» is said only when it is known
# ============================================

REFUSED = httpx.Response(200, json={"success": False, "errors": {"title": ["zu lang"]}})


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "post_answers",
    [
        ["lost", "lost", "lost"],
        ["cut", "cut", "cut"],
        ["lost", "down", "down"],
        ["down", "lost", "down"],
        ["lost", REFUSED],
        ["lost", httpx.Response(403)],
        [httpx.Response(502)] * 3,
        [httpx.Response(408), "down", "down"],
        [httpx.Response(504), REFUSED],
    ],
)
async def test_no_answer_is_not_a_refusal(fake_divera, post_answers):
    """The alarm can have arrived: nobody may read that it did not."""
    fake = fake_divera(post_answers=post_answers, second_list=_server_error)
    with pytest.raises(divera_alarm.DiveraNoAnswerError):
        await _send()
    assert fake.post_answers == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "post_answers", [["down", "down", "down"], [REFUSED], [httpx.Response(403)], ["down", REFUSED]]
)
async def test_an_alarm_that_did_not_go_out_is_said_so(fake_divera, post_answers):
    fake_divera(post_answers=post_answers)
    with pytest.raises(divera_alarm.DiveraAlarmError) as refused:
        await _send()
    assert not isinstance(refused.value, divera_alarm.DiveraNoAnswerError)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "answer",
    [
        httpx.Response(200, text="<html>Login</html>"),
        httpx.Response(200, json={}),
        httpx.Response(200, json={"success": None}),
        httpx.Response(200, json={"success": "false"}),
        httpx.Response(408),
        httpx.Response(504),
        "cut",
        "garbled",
    ],
)
async def test_an_answer_nobody_can_read_is_a_lost_one(fake_divera, answer):
    """Only «success: false» is a refusal. For the rest: look first, then send again."""
    fake = fake_divera(post_answers=[answer, "ok"])
    assert (await _send())["id"] == 902
    assert fake.posts == 1


@pytest.mark.asyncio
async def test_an_update_whose_connection_was_cut_is_sent_again(fake_divera, monkeypatch):
    fake = fake_divera(alarms=[{"id": 40, "foreign_id": OURS}])
    answer, cuts = fake._ok, [True]

    def cut_the_first_update(data):
        if "id" in data and cuts:
            cuts.pop()
            raise httpx.RemoteProtocolError("closed without an answer")
        return answer(data)

    monkeypatch.setattr(fake, "_ok", cut_the_first_update)
    await _send()
    assert fake.calls == ["GET /alarms", "PUT /alarms/40", "PUT /alarms/40"]


@pytest.mark.asyncio
@pytest.mark.parametrize("first_look", [_no_answer, _hangs, _server_error, _no_json])
async def test_a_first_look_without_an_answer_does_not_hold_the_alarm(fake_divera, monkeypatch, first_look):
    monkeypatch.setattr(divera_alarm, "FIRST_LOOK_SECONDS", 0.05, raising=False)
    fake = fake_divera(post_answers=["ok"])
    fake._list = first_look
    async with asyncio.timeout(5):
        await _send()
    assert fake.calls == ["GET /alarms", "POST /alarms"]


@pytest.mark.asyncio
@pytest.mark.parametrize("first_look", [_server_error, _no_list, _only_sorting])
@pytest.mark.parametrize("post_answer", ["down", "lost", "cut"])
async def test_an_older_alarm_is_no_proof_when_the_first_look_failed(fake_divera, post_answer, first_look):
    """The Einsatz had an alarm for the same people before: only the first look could have said so."""
    older = {"id": 40, "foreign_id": OURS, "ucr_addressed": [1, 2], "count_recipients": 2}
    fake = fake_divera(alarms=[older], post_answers=[post_answer, "ok"])
    works, fails = fake._list, [True]

    async def list_fails_once():
        return await (first_look() if fails and fails.pop() else works())

    fake._list = list_fails_once
    await _send()
    assert fake.posts == 2


@pytest.mark.asyncio
async def test_a_try_ends_after_its_time_also_when_the_answer_drips(fake_divera, monkeypatch):
    """httpx counts its limit per read. The board waits for the sum of the tries, so a try has one limit."""
    monkeypatch.setattr(divera_alarm, "TRY_SECONDS", 0.05, raising=False)
    fake = fake_divera(post_answers=["drips"] * 3, second_list=_server_error)
    async with asyncio.timeout(5):
        with pytest.raises(divera_alarm.DiveraNoAnswerError):
            await _send()


@pytest.mark.asyncio
@pytest.mark.api
async def test_the_route_says_that_no_answer_came(
    editor_client: AsyncClient, alarm_incident: Incident, db_session, configured_key, monkeypatch
):
    await _enable_alarm(db_session)
    person = await _make_person(db_session, "Muster Anna", divera_id=101)
    await _assign(db_session, alarm_incident, person)
    monkeypatch.setattr(
        divera_alarm, "send_alarm", AsyncMock(side_effect=divera_alarm.DiveraNoAnswerError("ReadTimeout"))
    )
    resp = await editor_client.post(
        f"/api/divera/incidents/{alarm_incident.id}/alarm", json={"personnel_ids": [str(person.id)]}
    )
    assert resp.status_code == 502
    assert resp.json()["code"] == "alerting_no_answer"
