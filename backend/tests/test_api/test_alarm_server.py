"""KP Alarm as the second provider: its answers in «Anrückend», and an alarm by hand.

Against a fake of its station API at the httpx transport; no real address is ever called.
"""

import json
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import select

from app.config import settings
from app.models import (
    AuditLog,
    DiveraEmergency,
    Event,
    Incident,
    IncidentAssignment,
    Personnel,
    PersonnelExternalIdentity,
    Setting,
)
from app.services import alarm_server

KEY = "consumer-key-for-tests"
pytestmark = [pytest.mark.asyncio, pytest.mark.api]


def person(pid: str, answer: str | None, *ids: tuple[str, str]) -> dict:
    return {
        "person_id": pid,
        "name": "Muster Anna",
        "answer": answer,
        "identities": [{"provider": p, "external_id": e} for p, e in ids],
    }


def alarm(people: list[dict] | None, **over) -> dict:
    said = [p["answer"] for p in people or []]
    counts = {"coming": said.count("coming"), "not_coming": said.count("not_coming"), "open": said.count(None)}
    return {"kind": "alarm", "mode": "live", "open": True, "counts": counts, "people": people} | over


class Fake:
    def __init__(self) -> None:
        self.mode = "live"
        self.alarms: dict[str, dict] = {}
        self.orders: list[dict] = []
        self.unknown: list[dict] = []
        self.down = False
        self.dispatch_says: httpx.Response | None = None

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if self.down:
            raise httpx.ConnectError(f"no route to {request.url}")
        if request.headers.get("authorization") != f"Bearer {KEY}":
            return httpx.Response(401, json={"detail": "The key is missing or wrong"})
        path = request.url.path.removeprefix("/api/station")
        if path == "/state":
            return httpx.Response(200, json={"mode": self.mode})
        if path == "/dispatch" and self.dispatch_says:
            return self.dispatch_says
        if path == "/dispatch":
            order = json.loads(request.content)
            if order["expected_mode"] != self.mode:
                return httpx.Response(409, json={"detail": {"code": "crew_sender_mode", "mode": self.mode}})
            repeated = any(o["external_ref"] == order["external_ref"] for o in self.orders)
            self.orders.append(order)
            out = {"alarm_id": "hand-1", "mode": self.mode, "phones": 2, "without_phone": 1, "not_on_list": 0}
            return httpx.Response(200, json=out | {"unknown": self.unknown, "repeated": repeated})
        found = self.alarms.get(path.split("/")[2])
        return httpx.Response(200, json=found) if found else httpx.Response(404, json={"detail": "not found"})


@pytest.fixture
def server(monkeypatch):
    monkeypatch.setattr(settings, "alarm_server_url", "https://alarm.example.ch/")
    monkeypatch.setattr(settings, "alarm_server_key", KEY)
    monkeypatch.setattr(settings, "divera_access_key", "")
    monkeypatch.setattr(settings, "demo_mode", False)
    alarm_server._fresh.clear()
    fake = Fake()
    real = httpx.AsyncClient.__init__

    def init(self, *args, **kwargs):
        # the test's own client talks to the app
        kwargs.setdefault("transport", httpx.MockTransport(fake))
        real(self, *args, **kwargs)

    monkeypatch.setattr(httpx.AsyncClient, "__init__", init)
    return fake


@pytest.fixture
async def board(db_session):
    """An Ereignis with an Einsatz from the Divera alarm F1, and two people on it; only the first has ids."""
    event = Event(id=uuid4(), name="Ereignis", training_flag=False, created_at=datetime.now(UTC))
    incident = Incident(id=uuid4(), event_id=event.id, title="Brand", type="brandbekaempfung", priority="high")
    anna, beat = Personnel(name="Muster Anna", status="available"), Personnel(name="Beispiel Beat", status="available")
    db_session.add_all([event, incident, anna, beat, Setting(key="alerting.enabled", value="true")])
    await db_session.flush()
    for p in (anna, beat):
        db_session.add(IncidentAssignment(incident_id=incident.id, resource_type="personnel", resource_id=p.id))
    for provider, external_id in (("divera", "101"), ("roster", "7")):
        db_session.add(PersonnelExternalIdentity(personnel_id=anna.id, provider=provider, external_id=external_id))
    db_session.add(alarm_row(event, "F1", {str(anna.id): "coming"}))
    await db_session.commit()
    return event, incident, anna, beat


def alarm_row(event: Event, number: str, people: dict, minutes_ago: int = 5) -> DiveraEmergency:
    at = datetime.now(UTC) - timedelta(minutes=minutes_ago)
    snapshot = {"v": 3, "alarm_ts": int(at.timestamp()), "people": people, "unmapped": {"coming": 4, "not_coming": 0}}
    return DiveraEmergency(
        divera_id=int(number[1:]) + 4000,
        divera_number=number,
        title="Brand",
        attached_to_event_id=event.id,
        received_at=at,
        responses_json=snapshot,
    )


async def answers(client, event) -> dict:
    r = await client.get(f"/api/divera/events/{event.id}/responses")
    assert r.status_code == 200
    return r.json()


async def test_answers_come_by_the_number_and_people_by_a_shared_id(editor_client, server, board, db_session):
    event, _, anna, _ = board
    # B has the name of ours but no id that we know; A changes to «coming» at the second alarm
    server.alarms["F1"] = alarm(
        [person("A", "not_coming", ("roster", "7")), person("B", "coming", ("roster", "8")), person("C", None)]
    )
    server.alarms["F2"] = alarm([person("A", "coming", ("roster", "7")), person("B", None, ("roster", "8"))])
    db_session.add(alarm_row(event, "F2", {}, minutes_ago=1))
    await db_session.commit()
    got = await answers(editor_client, event)
    assert (got["source"], got["poll"], got["open"], got["unmapped"]) == ("kp-alarm", True, 1, 1)
    assert [(p["personnel_id"], p["kind"]) for p in got["people"]] == [(str(anna.id), "coming")]
    assert got["counts"] == {"coming": 2, "not_coming": 0}


@pytest.mark.parametrize("over", [{"mode": "shadow"}, {"open": False}, {"kind": "test"}, None])
async def test_divera_stands_while_kp_alarm_rings_no_phone(editor_client, server, board, over):
    if over is not None:
        server.alarms["F1"] = alarm([person("A", None)], **over)
    got = await answers(editor_client, board[0])
    assert (got["source"], got["counts"]["coming"], got["open"], got["unreachable"]) == ("divera", 5, None, False)


async def test_a_server_that_is_away_leaves_divera_and_says_so(editor_client, server, board, caplog):
    server.down = True
    got = await answers(editor_client, board[0])
    assert got["counts"]["coming"] == 5 and got["unreachable"] is True
    assert "example.ch" not in caplog.text and KEY not in caplog.text


async def test_an_alarm_by_hand_names_every_id_and_says_whom_it_missed(editor_client, server, board, db_session):
    _, incident, anna, beat = board
    server.unknown = [{"provider": "divera", "external_id": "101"}]
    target = (await editor_client.get("/api/divera/alarm-target")).json()
    assert (target["provider"], target["mode"], target["linked_personnel_ids"]) == ("kp-alarm", "live", [str(anna.id)])
    order = {
        "personnel_ids": [str(anna.id), str(beat.id)],
        "title": "Nachalarm",
        "text": "Magazin",
        "expected_provider": "kp-alarm",
        "expected_mode": "live",
        "order_ref": "order-0001",
    }
    for repeated in (False, True):
        sent = (await editor_client.post(f"/api/divera/incidents/{incident.id}/alarm", json=order)).json()
        # one unknown id is no gap: the server found them by the other one
        assert [r["name"] for r in sent["sent"]] == ["Muster Anna"]
        assert [r["name"] for r in sent["skipped"]] == ["Beispiel Beat"]
        assert (sent["mode"], sent["phones"], sent["without_phone"], sent["repeated"]) == ("live", 2, 1, repeated)
    assert {i["external_id"] for i in server.orders[0]["identities"]} == {"101", "7"}
    assert [o["external_ref"] for o in server.orders] == ["order-0001", "order-0001"]
    logged = (
        (await db_session.execute(select(AuditLog).where(AuditLog.action_type == "divera_alarm"))).scalars().first()
    )
    assert logged and logged.changes_json["divera_alarm_id"] == "hand-1"


async def test_an_order_in_another_mode_than_shown_sends_nothing(editor_client, server, board, monkeypatch):
    _, incident, anna, _ = board
    server.mode = "shadow"
    order = {"personnel_ids": [str(anna.id)], "title": "Probe", "text": "x", "expected_provider": "kp-alarm"}
    url = f"/api/divera/incidents/{incident.id}/alarm"
    r = await editor_client.post(url, json=order | {"expected_mode": "live"})
    assert (r.status_code, r.json()["code"], server.orders) == (409, "alerting_changed", [])
    # it changes between our question and the order: the server itself refuses
    real = alarm_server.mode

    async def before() -> str:
        return "live"

    monkeypatch.setattr(alarm_server, "mode", before)
    r = await editor_client.post(url, json=order | {"expected_mode": "live"})
    assert (r.status_code, r.json()["code"], server.orders) == (409, "alerting_changed", [])
    monkeypatch.setattr(alarm_server, "mode", real)
    assert (await editor_client.post(url, json=order | {"expected_mode": "shadow"})).json()["mode"] == "shadow"


@pytest.mark.parametrize("mode", ["shadow", "off", None])
async def test_a_trial_run_does_not_take_the_divera_alarm_away(editor_client, server, board, monkeypatch, mode):
    monkeypatch.setattr(settings, "divera_access_key", "TEST-KEY")
    server.mode, server.down = mode, mode is None
    target = (await editor_client.get("/api/divera/alarm-target")).json()
    assert (target["provider"], target["mode"]) == ("divera", "live")


async def test_no_answer_can_have_arrived_and_a_refusal_has_not(editor_client, server, board):
    _, incident, anna, _ = board
    order = {"personnel_ids": [str(anna.id)], "title": "Probe", "text": "x"}
    url = f"/api/divera/incidents/{incident.id}/alarm"
    for status, body, code in (
        (502, {"message": "Application failed to respond"}, "alerting_no_answer"),
        (503, {"detail": {"code": "unknown", "message": "Vielleicht gesendet"}}, "alerting_no_answer"),
        (503, {"detail": "Nichts gesendet"}, "alerting_send_failed"),
    ):
        server.dispatch_says = httpx.Response(status, json=body)
        r = await editor_client.post(url, json=order)
        assert (r.status_code, r.json()["code"]) == (502, code)


async def test_a_staging_copy_and_a_viewer_ring_nobody(editor_client, viewer_client, server, board, monkeypatch):
    _, incident, anna, _ = board
    order = {"personnel_ids": [str(anna.id)], "title": "Probe", "text": "x"}
    url = f"/api/divera/incidents/{incident.id}/alarm"
    assert (await viewer_client.post(url, json=order)).status_code == 403
    assert (await viewer_client.get("/api/divera/alarm-target")).status_code == 403
    monkeypatch.setenv("DEPLOYMENT_ROLE", "staging")
    assert (await editor_client.post(url, json=order)).status_code == 403
    assert server.orders == []


async def test_without_address_and_key_nothing_changes(editor_client, board, monkeypatch):
    monkeypatch.setattr(settings, "divera_access_key", "TEST-KEY")
    monkeypatch.setattr(settings, "demo_mode", False)
    got = await answers(editor_client, board[0])
    assert (got["source"], got["poll"], got["counts"]["coming"]) == ("divera", False, 5)
    assert (await editor_client.get("/api/divera/alarm-target")).json()["provider"] == "divera"
