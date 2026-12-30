"""KP Alarm as the second provider: its answers in «Anrückend», and an alarm by hand.

Against a fake of its station API at the httpx transport; no real address is ever called.
"""

import json
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import func, select, update

from app.config import Settings, settings
from app.models import (
    AlarmOrder,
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
from app.services.alerting import AlarmResult
from app.services.alerting.divera import DiveraAlarmProvider

KEY = "consumer-key-for-tests"
#: Words of the other server, which nobody may read here.
SECRET_WORDS = "words of the other server"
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


def refusal(status: int, code: str) -> httpx.Response:
    return httpx.Response(status, json={"detail": {"code": code, "message": SECRET_WORDS}})


class Fake:
    def __init__(self) -> None:
        self.mode = "live"
        self.rights = ["dispatch", "names", "read"]
        self.alarms: dict[str, dict] = {}
        self.orders: list[dict] = []
        self.unknown: list[dict] = []
        self.down = False
        self.dispatch_says: httpx.Response | Exception | None = None

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if self.down:
            raise httpx.ConnectError(f"no route to {request.url}")
        if request.headers.get("authorization") != f"Bearer {KEY}":
            return refusal(401, "key_wrong")
        path = request.url.path.removeprefix("/api/station")
        if path == "/state":
            return httpx.Response(200, json={"mode": self.mode, "rights": self.rights})
        if path == "/dispatch" and self.dispatch_says:
            self.orders.append(json.loads(request.content))
            if isinstance(self.dispatch_says, Exception):
                raise self.dispatch_says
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


async def send(client, incident, *people, **over) -> httpx.Response:
    order = {"personnel_ids": [str(p.id) for p in people], "title": "Nachalarm", "text": "Magazin"}
    return await client.post(f"/api/divera/incidents/{incident.id}/alarm", json=order | over)


async def test_an_alarm_by_hand_says_whom_it_missed(editor_client, server, board, db_session):
    _, incident, anna, beat = board
    target = (await editor_client.get("/api/divera/alarm-target")).json()
    assert (target["provider"], target["mode"], target["linked_personnel_ids"]) == ("kp-alarm", "live", [str(anna.id)])
    for repeated in (False, True):
        shown = {"expected_provider": "kp-alarm", "expected_mode": "live"}
        sent = (await send(editor_client, incident, anna, beat, **shown)).json()
        assert [r["name"] for r in sent["sent"]] == ["Muster Anna"]
        assert [r["name"] for r in sent["skipped"]] == ["Beispiel Beat"]
        assert (sent["mode"], sent["phones"], sent["without_phone"], sent["repeated"]) == ("live", 2, 1, repeated)
    logged = (
        (await db_session.execute(select(AuditLog).where(AuditLog.action_type == "divera_alarm"))).scalars().first()
    )
    assert logged and logged.changes_json["divera_alarm_id"] == "hand-1"


@pytest.mark.parametrize(("roster", "named"), [("roster", "7"), (None, "101")])
async def test_a_person_is_named_by_one_id_that_of_the_roster(
    editor_client, server, board, db_session, monkeypatch, roster, named
):
    """Two ids can belong to two people of KP Alarm: both would ring."""
    _, incident, anna, beat = board
    db_session.add(PersonnelExternalIdentity(personnel_id=beat.id, provider="hr", external_id="9"))
    if roster:
        monkeypatch.setattr(settings, "roster_snapshot_source", "https://example.ch/roster.json")
        good = {"provider": roster, "generatedAt": "2026-01-01T00:00:00Z", "sha256": "0", "count": 2}
        db_session.add(Setting(key="roster_snapshot.status", value=json.dumps({"lastGood": good})))
    await db_session.commit()
    assert (await send(editor_client, incident, anna, beat)).status_code == 200
    assert [i["external_id"] for i in server.orders[0]["identities"]] == [named, "9"]


async def test_every_device_gets_the_same_reference_for_the_same_order(
    editor_client, admin_client, server, board, db_session
):
    """The reference is made here: the board of another device knows nothing of the first try."""
    _, incident, anna, _ = board

    async def age(**by) -> None:
        past = timedelta(**by)
        await db_session.execute(
            update(AlarmOrder).values(created_at=AlarmOrder.created_at - past, rang_at=AlarmOrder.rang_at - past)
        )
        await db_session.commit()

    server.dispatch_says = httpx.Response(504)
    await send(editor_client, incident, anna)
    await age(hours=5)
    server.dispatch_says = None
    await send(admin_client, incident, anna)
    await send(editor_client, incident, anna)
    await send(editor_client, incident, anna, text="Anderer Ort")
    await age(minutes=11)
    await send(editor_client, incident, anna)
    lost, answered, second_press, other_words, later = [o["external_ref"] for o in server.orders]
    assert lost == answered == second_press
    assert len({lost, other_words, later}) == 3


async def test_an_order_without_an_answer_goes_to_divera_on_the_operators_word_only(
    editor_client, server, board, db_session, monkeypatch
):
    _, incident, anna, _ = board
    db_session.expunge_all()  # a refusal rolls back, and the test still needs their ids
    monkeypatch.setattr(settings, "divera_access_key", "TEST-KEY")
    by_divera = []

    async def divera(_self, **order):
        by_divera.append(order)
        return AlarmResult(provider_alarm_id=1)

    monkeypatch.setattr(DiveraAlarmProvider, "send_alarm", divera)
    server.dispatch_says = httpx.ReadTimeout("late")
    assert (await send(editor_client, incident, anna)).json()["code"] == "alerting_no_answer"
    server.down = True
    for words in ({}, {"title": "Anders"}):
        r = await send(editor_client, incident, anna, **words)
        assert (r.status_code, r.json()["code"], by_divera) == (409, "alerting_unanswered", [])
    r = await send(editor_client, incident, anna, despite_earlier=True)
    assert (r.status_code, len(by_divera)) == (200, 1)


async def test_an_order_that_rang_does_not_ring_again_through_divera_by_itself(
    editor_client, admin_client, server, board, db_session, monkeypatch
):
    """KP Alarm goes down, and another device repeats the order."""
    _, incident, anna, _ = board
    monkeypatch.setattr(settings, "divera_access_key", "TEST-KEY")
    by_divera = []

    async def divera(_self, **order):
        by_divera.append(order)
        return AlarmResult(provider_alarm_id=1)

    monkeypatch.setattr(DiveraAlarmProvider, "send_alarm", divera)
    db_session.expunge_all()  # a refusal rolls back, and the test still needs their ids
    assert (await send(editor_client, incident, anna)).json()["phones"] == 2
    server.down = True
    r = await send(admin_client, incident, anna)
    assert (r.status_code, r.json()["code"], by_divera) == (409, "alerting_rang", [])
    await db_session.execute(update(AlarmOrder).values(rang_at=AlarmOrder.rang_at - timedelta(minutes=11)))
    await db_session.commit()
    assert (await send(admin_client, incident, anna)).status_code == 200
    assert len(by_divera) == 1


@pytest.mark.parametrize(
    "answer", [refusal(503, "not_sent"), refusal(409, "crew_sender_mode"), httpx.ConnectError("no route")]
)
async def test_a_refusal_after_a_lost_answer_does_not_say_that_nothing_went_out(
    editor_client, admin_client, server, board, answer
):
    _, incident, anna, _ = board
    server.dispatch_says = httpx.Response(504)
    await send(editor_client, incident, anna)
    server.dispatch_says = answer
    r = await send(admin_client, incident, anna)
    assert (r.status_code, r.json()["code"]) == (502, "alerting_no_answer")


async def test_an_order_taken_in_the_trial_run_is_no_alarm_that_rang(
    editor_client, server, board, db_session, monkeypatch
):
    """Its reply was lost, then their ids changed: KP Alarm says only that it has the reference."""
    _, incident, anna, _ = board
    db_session.expunge_all()  # a refusal rolls back, and the test still needs their ids
    for says in (httpx.Response(504), refusal(409, "crew_other_target")):
        server.mode, server.dispatch_says = "shadow", says
        await send(editor_client, incident, anna, expected_mode="shadow")
    monkeypatch.setattr(settings, "divera_access_key", "TEST-KEY")
    assert (await send(editor_client, incident, anna)).json()["code"] == "alerting_unanswered"


async def test_a_trial_run_or_a_refusal_does_not_hold_the_reference(editor_client, server, board, db_session):
    """⚠️ Else the first real alarm after the trial would be a repeat of it, and ring nobody."""
    _, incident, anna, _ = board
    server.mode = "shadow"
    await send(editor_client, incident, anna, expected_mode="shadow")
    server.mode, server.dispatch_says = "live", refusal(503, "not_sent")
    await send(editor_client, incident, anna)
    assert await db_session.scalar(select(func.count()).select_from(AlarmOrder)) == 0
    server.dispatch_says = httpx.Response(504)
    await send(editor_client, incident, anna)
    server.dispatch_says = refusal(503, "not_sent")
    await send(editor_client, incident, anna)
    # the first try is still open
    assert await db_session.scalar(select(func.count()).select_from(AlarmOrder)) == 1


async def test_no_database_connection_is_held_while_the_mode_is_asked(
    editor_client, server, board, db_session, monkeypatch
):
    held = []

    async def mode() -> str:
        held.append(db_session.in_transaction())
        return "live"

    monkeypatch.setattr(alarm_server, "mode", mode)
    await editor_client.get("/api/divera/alarm-target")
    await send(editor_client, board[1], board[2])
    assert held == [False, False]


@pytest.mark.parametrize("url", ["http://alarm.example.ch", "http://10.0.0.5:8000", "http://localhost.example.ch"])
async def test_the_key_travels_over_https_only(server, monkeypatch, url):
    with pytest.raises(ValueError, match="https"):
        Settings(alarm_server_url=url)
    monkeypatch.setattr(settings, "alarm_server_url", url)
    assert await alarm_server.mode() is None
    assert Settings(alarm_server_url="http://localhost:8080").alarm_server_url == "http://localhost:8080"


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


async def test_a_key_that_may_only_read_does_not_take_the_divera_alarm_away(editor_client, server, board, monkeypatch):
    server.rights = ["names", "read"]
    target = (await editor_client.get("/api/divera/alarm-target")).json()
    assert (target["provider"], target["mode"]) == ("kp-alarm", None)
    monkeypatch.setattr(settings, "divera_access_key", "TEST-KEY")
    target = (await editor_client.get("/api/divera/alarm-target")).json()
    assert (target["provider"], target["mode"]) == ("divera", "live")


@pytest.mark.parametrize(
    "answer",
    [
        httpx.Response(200, html="<h1>Welcome</h1>"),
        httpx.Response(200, json={"ok": True}),
        httpx.Response(302, headers={"location": "https://example.ch"}),
        httpx.Response(403, html="Forbidden"),
        httpx.Response(502, json={"message": "Application failed to respond"}),
        httpx.Response(503, json={"detail": "Service unavailable"}),
        httpx.Response(503, json={"detail": {"code": "maintenance", "message": "Later"}}),
        refusal(503, "unknown"),
        httpx.RemoteProtocolError("cut"),
    ],
    ids=str,
)
async def test_what_is_not_kp_alarms_own_answer_is_perhaps_sent(editor_client, server, board, answer):
    server.dispatch_says = answer
    r = await send(editor_client, board[1], board[2])
    assert (r.status_code, r.json()["code"]) == (502, "alerting_no_answer")


@pytest.mark.parametrize("answer", [refusal(503, "not_sent"), refusal(422, "nobody"), httpx.ConnectError("no route")])
async def test_a_refusal_of_kp_alarm_sent_nothing_and_speaks_our_words(editor_client, server, board, caplog, answer):
    server.dispatch_says = answer
    r = await send(editor_client, board[1], board[2])
    assert (r.status_code, r.json()["code"]) == (502, "alerting_send_failed")
    assert SECRET_WORDS not in r.text and SECRET_WORDS not in caplog.text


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
