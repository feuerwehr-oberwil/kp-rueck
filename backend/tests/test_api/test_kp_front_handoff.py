"""«An KP Front übergeben» (services/kp_front_handoff.py): POST /api/incidents/{id}/kp-front.

KP Front is a stub here (`httpx.MockTransport` at the module's `_client` seam) that answers
like its `POST /api/alarms`: 201 on a new `(source, source_id)`, 200 with `created: false`
on a known one.
"""

import json
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings, settings
from app.models import Event, EventLead, Incident, JournalEntry
from app.schemas.alarms import RESERVED_ALARM_SOURCES, AlarmIn
from app.services import kp_front_handoff

URL = "https://front.example.org/api/alarms"
SECRET = "s" * 40
CORPUS = Path(__file__).resolve().parents[3] / "docs" / "alarm-intake-conformance.json"

Handler = Callable[[httpx.Request], httpx.Response]


class StubFront:
    """KP Front's intake: one Einsatz per (source, source_id); `answer` overrides the reply."""

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []
        self.known: dict[tuple[str, str], str] = {}
        self.answer: Handler | None = None

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.answer is not None:
            return self.answer(request)
        body = json.loads(request.content)
        key = (body["source"], body["source_id"])
        created = key not in self.known
        self.known.setdefault(key, str(uuid4()))
        return httpx.Response(201 if created else 200, json={"incident_id": self.known[key], "created": created})


@pytest.fixture
def front(monkeypatch: pytest.MonkeyPatch) -> StubFront:
    stub = StubFront()
    monkeypatch.setattr(settings, "kp_front_alarm_url", URL)
    monkeypatch.setattr(settings, "kp_front_alarm_secret", SECRET)
    monkeypatch.setattr(settings, "demo_mode", False)
    monkeypatch.setattr(kp_front_handoff, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(stub)))
    return stub


def _url(incident: Incident) -> str:
    return f"/api/incidents/{incident.id}/kp-front"


@pytest.mark.asyncio
async def test_hands_over_once_and_writes_one_verlauf_line(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    test_incident.contact = "Meier Hans"
    test_incident.contact_phone = "079 123 45 67"
    await db_session.commit()

    first = await editor_client.post(_url(test_incident))
    assert first.status_code == 200, first.text
    assert first.json()["kp_front_handoff_at"] is not None

    sent = front.requests[0]
    assert sent.headers["X-Webhook-Secret"] == SECRET
    body = json.loads(sent.content)
    assert body["source"] == "kp-rueck"
    assert body["source_id"] == str(test_incident.id)
    assert body["priority"] == "HIGH"
    assert body["type"] == "Brandbekämpfung"
    assert (body["lat"], body["lng"]) == (pytest.approx(47.5596), pytest.approx(7.5886))
    assert body["text"].endswith(f"Übergeben von KP Rück · Einsatz {test_incident.number}")
    # The caller stays here – nothing of them is in the payload.
    assert "Meier" not in sent.content.decode() and "079" not in sent.content.decode()

    # A second click: no second send, the same mark.
    second = await editor_client.post(_url(test_incident))
    assert second.status_code == 200
    assert second.json()["kp_front_handoff_at"] == first.json()["kp_front_handoff_at"]
    assert len(front.requests) == 1

    rows = (await db_session.scalars(select(JournalEntry).where(JournalEntry.incident_id == test_incident.id))).all()
    handoffs = [r for r in rows if r.kind == "incident" and (r.data or {}).get("action") == "kp_front_handoff"]
    assert len(handoffs) == 1


@pytest.mark.asyncio
async def test_a_retry_after_a_lost_answer_marks_without_a_second_einsatz(
    editor_client: AsyncClient, test_incident: Incident, front: StubFront
):
    """KP Front took the first try, but its answer never arrived: the retry finds it known."""

    def lost(request: httpx.Request) -> httpx.Response:
        front.answer = None
        front(request)  # KP Front stores it …
        raise httpx.ReadTimeout("answer lost", request=request)  # … and the answer is lost

    front.answer = lost
    failed = await editor_client.post(_url(test_incident))
    assert failed.status_code == 502
    assert failed.json()["code"] == "kp_front_unreachable"

    retry = await editor_client.post(_url(test_incident))
    assert retry.status_code == 200
    assert retry.json()["kp_front_handoff_at"] is not None
    assert len(front.known) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("status", "code"),
    [(403, "kp_front_refused"), (422, "kp_front_rejected"), (307, "kp_front_rejected"), (503, "kp_front_unreachable")],
)
async def test_a_refusal_marks_nothing(
    editor_client: AsyncClient, test_incident: Incident, front: StubFront, status: int, code: str
):
    front.answer = lambda _request: httpx.Response(status, json={"detail": "nope"})
    resp = await editor_client.post(_url(test_incident))
    assert resp.status_code == 502
    assert resp.json()["code"] == code
    board = await editor_client.get(f"/api/incidents/{test_incident.id}")
    assert board.json()["kp_front_handoff_at"] is None


@pytest.mark.asyncio
async def test_off_in_an_uebung(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, test_event: Event, front: StubFront
):
    test_event.training_flag = True
    await db_session.commit()
    resp = await editor_client.post(_url(test_incident))
    assert (resp.status_code, resp.json()["code"]) == (403, "kp_front_off")
    assert front.requests == []


@pytest.mark.asyncio
async def test_off_in_the_demo_and_on_staging(
    editor_client: AsyncClient, test_incident: Incident, front: StubFront, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(settings, "demo_mode", True)
    resp = await editor_client.post(_url(test_incident))
    assert (resp.status_code, resp.json()["code"]) == (403, "kp_front_off")

    monkeypatch.setattr(settings, "demo_mode", False)
    monkeypatch.setenv("DEPLOYMENT_ROLE", "staging")
    resp = await editor_client.post(_url(test_incident))
    assert (resp.status_code, resp.json()["code"]) == (403, "kp_front_off")
    assert front.requests == []


@pytest.mark.asyncio
async def test_the_hosted_board_does_not_send_while_the_box_leads(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, test_event: Event, front: StubFront
):
    db_session.add(EventLead(event_id=test_event.id, holder="standby", since=datetime.now(UTC)))
    await db_session.commit()
    resp = await editor_client.post(_url(test_incident))
    assert (resp.status_code, resp.json()["code"]) == (409, "kp_front_not_leading")
    assert front.requests == []


@pytest.mark.asyncio
async def test_not_configured_and_the_capability(
    editor_client: AsyncClient, test_incident: Incident, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(settings, "demo_mode", False)
    resp = await editor_client.post(_url(test_incident))
    assert (resp.status_code, resp.json()["code"]) == (400, "kp_front_not_configured")
    assert (await editor_client.get("/api/integrations")).json()["kp_front"]["state"] == "off"

    monkeypatch.setattr(settings, "kp_front_alarm_url", URL)
    monkeypatch.setattr(settings, "kp_front_alarm_secret", SECRET)
    assert (await editor_client.get("/api/integrations")).json()["kp_front"]["state"] == "ready"


@pytest.mark.asyncio
async def test_the_payload_stays_in_the_portable_subset(test_incident: Incident):
    """What KP Rück sends is what the shared corpus says both apps accept."""
    test_incident.description = "x" * 20_000
    test_incident.location_address = "y" * 600
    payload = kp_front_handoff.alarm_payload(test_incident)
    portable = next(c for c in json.loads(CORPUS.read_text())["cases"] if c["name"] == "full portable payload")
    assert set(payload) <= set(portable["payload"])
    assert payload["source"] not in RESERVED_ALARM_SOURCES
    assert len(str(payload["address"])) <= 255
    AlarmIn(**payload)  # KP Rück's own intake takes it too: the same seam serves a neighbour's KP Rück


def test_the_url_and_the_secret_come_as_a_pair():
    with pytest.raises(ValueError, match="KP_FRONT_ALARM_SECRET"):
        Settings(kp_front_alarm_url=URL, kp_front_alarm_secret="")
    with pytest.raises(ValueError, match="http"):
        Settings(kp_front_alarm_url="ftp://front.example.org", kp_front_alarm_secret=SECRET)
    # The secret crosses no network readable: plain http only to a compose service or this machine.
    with pytest.raises(ValueError, match="https"):
        Settings(kp_front_alarm_url="http://front.example.org/api/alarms", kp_front_alarm_secret=SECRET)
    assert Settings(kp_front_alarm_url="http://kp-front:8000/api/alarms", kp_front_alarm_secret=SECRET)
