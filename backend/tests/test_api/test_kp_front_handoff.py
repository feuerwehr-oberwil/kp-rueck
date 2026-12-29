"""«An KP Front übergeben» (services/kp_front_handoff.py): POST /api/incidents/{id}/kp-front.

KP Front is a stub here (`httpx.MockTransport` at the module's `_client` seam) that answers
like its `POST /api/alarms`: 201 on a new `(source, source_id)`, 200 with `created: false`
on a known one. A send goes like the board's: the preview first, then its fingerprint.
"""

import asyncio
import json
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import Request
from httpx import AsyncClient, Response
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.config import Settings, settings
from app.crud.locking import lock_pair
from app.models import AuditLog, DiveraEmergency, EmergencyTemplate, Event, EventLead, Incident, JournalEntry, User
from app.schemas.alarms import RESERVED_ALARM_SOURCES, AlarmIn
from app.services import duplicates, kp_front_handoff
from app.utils.error_codes import DomainError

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


async def _send(client: AsyncClient, incident: Incident) -> Response:
    """The board's send: read the preview the confirm shows, send with its fingerprint."""
    shown = await client.get(_url(incident))
    assert shown.status_code == 200, shown.text
    return await client.post(_url(incident), json={"fingerprint": shown.json()["fingerprint"]})


async def _status(client: AsyncClient, incident: Incident) -> str | None:
    """What the board's card says about KP Front."""
    status: str | None = (await client.get(f"/api/incidents/{incident.id}")).json()["kp_front_status"]
    return status


async def _moved(
    db_session: AsyncSession, incident: Incident, address: str | None = "Hauptstrasse 12, 4104 Oberwil"
) -> None:
    incident.location_address = address
    await db_session.commit()


@pytest.mark.asyncio
async def test_hands_over_once_and_writes_one_verlauf_line(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    test_incident.contact = "Meier Hans"
    test_incident.contact_phone = "079 123 45 67"
    await db_session.commit()

    first = await _send(editor_client, test_incident)
    assert first.status_code == 200, first.text
    assert first.json()["created"] is True
    assert first.json()["incident"]["kp_front_handoff_at"] is not None

    sent = front.requests[0]
    assert sent.headers["X-Webhook-Secret"] == SECRET
    body = json.loads(sent.content)
    assert body["source"] == "kp-rueck"
    assert body["source_id"] == str(test_incident.id)
    assert body["priority"] == "HIGH"
    assert body["type"] == "Brandbekämpfung"
    assert (body["lat"], body["lng"]) == (pytest.approx(47.5596), pytest.approx(7.5886))
    assert body["text"].endswith(f"Übergeben von KP Rück · Einsatz {test_incident.number}")
    # The caller stays here – nothing of them is in the payload, the number in no form. Not a
    # bare «079»: that turns up in the random source_id about one run in 200.
    sent_text = sent.content.decode()
    assert "Meier" not in sent_text
    assert "079 123 45 67" not in sent_text and "0791234567" not in sent_text

    # A second click: no second send, the same mark.
    second = await _send(editor_client, test_incident)
    assert second.status_code == 200
    assert second.json()["created"] is None
    assert second.json()["incident"]["kp_front_handoff_at"] == first.json()["incident"]["kp_front_handoff_at"]
    assert len(front.requests) == 1

    rows = (await db_session.scalars(select(JournalEntry).where(JournalEntry.incident_id == test_incident.id))).all()
    handoffs = [r for r in rows if r.kind == "incident" and (r.data or {}).get("action") == "kp_front_handoff"]
    assert len(handoffs) == 1


@pytest.mark.asyncio
async def test_a_retry_after_a_lost_answer_marks_without_a_second_einsatz(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    """KP Front took the first try, but its answer never arrived: the retry finds it known.

    The operator corrected the Meldung before the retry – KP Front keeps the first version, and
    the answer says so (`created: false`), so the board can tell them.
    """

    def lost(request: httpx.Request) -> httpx.Response:
        front.answer = None
        front(request)  # KP Front stores it …
        raise httpx.ReadTimeout("answer lost", request=request)  # … and the answer is lost

    front.answer = lost
    failed = await _send(editor_client, test_incident)
    assert failed.status_code == 502
    assert failed.json()["code"] == "kp_front_unreachable"

    test_incident.description = "Brand in Mehrfamilienhaus, 2. OG"
    await db_session.commit()
    retry = await _send(editor_client, test_incident)
    assert retry.status_code == 200
    assert retry.json()["created"] is False
    assert retry.json()["incident"]["kp_front_handoff_at"] is not None
    assert len(front.known) == 1
    # Which version KP Front kept is not known here (kp-rueck-X4): sent, not confirmed.
    shown = (await editor_client.get(_url(test_incident))).json()
    assert (shown["sent"], shown["previous"]["address"]) == ("unconfirmed", test_incident.location_address)
    # Whoever opens the Verlauf later reads it too, not only the toast of this click.
    rows = (await db_session.scalars(select(JournalEntry).where(JournalEntry.incident_id == test_incident.id))).all()
    assert [r.data.get("kept_earlier") for r in rows if (r.data or {}).get("action") == "kp_front_handoff"] == [True]


@pytest.mark.asyncio
async def test_a_slow_answer_runs_into_one_deadline_and_marks_nothing(
    editor_client: AsyncClient, test_incident: Incident, front: StubFront, monkeypatch: pytest.MonkeyPatch
):
    """Sol r6: httpx's timeout counts per network step; the deadline counts the whole send."""

    async def slow(request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(1)
        return httpx.Response(201, json={"incident_id": str(uuid4()), "created": True})

    monkeypatch.setattr(kp_front_handoff, "TIMEOUT_SECONDS", 0.05)
    monkeypatch.setattr(kp_front_handoff, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(slow)))
    resp = await _send(editor_client, test_incident)
    assert resp.status_code == 502
    assert resp.json()["code"] == "kp_front_unreachable"
    board = await editor_client.get(f"/api/incidents/{test_incident.id}")
    assert board.json()["kp_front_handoff_at"] is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("status", "code"),
    [
        (403, "kp_front_refused"),
        (422, "kp_front_rejected"),
        (307, "kp_front_rejected"),
        (503, "kp_front_unreachable"),
        # A success that is no confirmation: KP Front may have it – «nochmals senden», not «abgelehnt».
        (200, "kp_front_unreachable"),
    ],
)
async def test_a_refusal_marks_nothing(
    editor_client: AsyncClient, test_incident: Incident, front: StubFront, status: int, code: str
):
    front.answer = lambda _request: httpx.Response(status, json={"detail": "nope"})
    resp = await _send(editor_client, test_incident)
    assert resp.status_code == 502
    assert resp.json()["code"] == code
    board = await editor_client.get(f"/api/incidents/{test_incident.id}")
    assert board.json()["kp_front_handoff_at"] is None


@pytest.mark.asyncio
async def test_a_change_after_the_preview_sends_nothing(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    """The operator confirmed one Meldung; another operator added a phone number since."""
    shown = (await editor_client.get(_url(test_incident))).json()
    assert shown["alarm"]["text"].startswith("Brand in Mehrfamilienhaus")
    test_incident.description = "Brand in Mehrfamilienhaus, Melderin 079 555 55 55"
    await db_session.commit()

    resp = await editor_client.post(_url(test_incident), json={"fingerprint": shown["fingerprint"]})
    assert (resp.status_code, resp.json()["code"]) == (409, "kp_front_changed")
    assert front.requests == []

    # The confirm shows the new text; confirmed again, it goes.
    assert (await _send(editor_client, test_incident)).status_code == 200
    assert "079 555 55 55" in json.loads(front.requests[0].content)["text"]


async def _two_sends_at_once(test_engine, monkeypatch: pytest.MonkeyPatch, reply: Handler) -> UUID:
    """Two operators click within the same second; KP Front answers only once both are in
    flight, through `reply`. Returns the card's id; the sessions commit for real."""
    sessions = async_sessionmaker(test_engine, expire_on_commit=False)
    user_id, event_id, incident_id = uuid4(), uuid4(), uuid4()
    async with sessions() as db:
        db.add_all(
            [
                User(id=user_id, username=f"race-{user_id}", password_hash="fixture-only", role="editor"),
                Event(id=event_id, name="KP Front race"),
            ]
        )
        await db.flush()
        db.add(
            Incident(
                id=incident_id,
                title="Wohnungsbrand",
                type="brandbekaempfung",
                priority="high",
                status="incoming",
                event_id=event_id,
                created_by=user_id,
            )
        )
        await db.commit()

    both_sent = asyncio.Barrier(2)

    async def held(request: httpx.Request) -> httpx.Response:
        await asyncio.wait_for(both_sent.wait(), timeout=5)
        response = reply(request)
        if json.loads(response.content)["created"]:
            await asyncio.sleep(0.3)  # the «created: false» send locks and marks first
        return response

    monkeypatch.setattr(kp_front_handoff, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(held)))
    request = Request({"type": "http", "headers": [], "client": ("127.0.0.1", 0)})

    async def click() -> None:
        async with sessions() as db:
            user, incident = await db.get(User, user_id), await db.get(Incident, incident_id)
            assert user is not None and incident is not None
            fingerprint = (await kp_front_handoff.preview(db, incident)).fingerprint
            await kp_front_handoff.hand_over(db, incident_id, fingerprint, user, request)
            await db.commit()

    await asyncio.wait_for(asyncio.gather(click(), click()), timeout=10)
    return incident_id


@pytest.mark.asyncio
@pytest.mark.usefixtures("real_commits")
async def test_two_sends_at_once_mark_once(test_engine, front: StubFront, monkeypatch: pytest.MonkeyPatch):
    """Two operators click within the same second: both reach KP Front, one mark, one Verlauf line.
    The «had it already» answer comes back first and marks; the «opened it» answer still records
    the version KP Front opened (Sol review)."""
    incident_id = await _two_sends_at_once(test_engine, monkeypatch, front)

    assert len(front.requests) == 2 and len(front.known) == 1
    sessions = async_sessionmaker(test_engine, expire_on_commit=False)
    async with sessions() as db:
        marked = await db.get(Incident, incident_id)
        assert marked is not None and marked.kp_front_handoff_at is not None
        shown = await kp_front_handoff.preview(db, marked)
        assert (shown.sent, shown.previous) == ("same", shown.alarm)
        rows = (await db.scalars(select(JournalEntry).where(JournalEntry.incident_id == incident_id))).all()
        assert len([r for r in rows if (r.data or {}).get("action") == "kp_front_handoff"]) == 1


@pytest.mark.asyncio
@pytest.mark.usefixtures("real_commits")
async def test_a_late_answer_for_another_kp_front_einsatz_stores_no_version(
    test_engine, front: StubFront, monkeypatch: pytest.MonkeyPatch
):
    """Sol review r2: the mark names KP Front's Einsatz X («had it already»); the late «opened
    it» answer is about Einsatz Y. Its version is not X's, so the card stays «unconfirmed»."""
    answers = iter([(str(uuid4()), False), (str(uuid4()), True)])

    def two_einsaetze(_request: httpx.Request) -> httpx.Response:
        incident_id, created = next(answers)
        return httpx.Response(201 if created else 200, json={"incident_id": incident_id, "created": created})

    incident_id = await _two_sends_at_once(test_engine, monkeypatch, two_einsaetze)

    sessions = async_sessionmaker(test_engine, expire_on_commit=False)
    async with sessions() as db:
        marked = await db.get(Incident, incident_id)
        assert marked is not None and marked.kp_front_handoff_at is not None
        assert (await kp_front_handoff.preview(db, marked)).sent == "unconfirmed"


@pytest.mark.asyncio
async def test_off_in_an_uebung(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, test_event: Event, front: StubFront
):
    test_event.training_flag = True
    await db_session.commit()
    resp = await _send(editor_client, test_incident)
    assert (resp.status_code, resp.json()["code"]) == (403, "kp_front_off")
    assert front.requests == []


@pytest.mark.asyncio
@pytest.mark.parametrize("merged", [False, True])
async def test_an_exercise_alarm_never_goes_even_after_the_ereignis_became_real(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    test_incident: Incident,
    test_event: Event,
    front: StubFront,
    merged: bool,
):
    """The flag of the Ereignis can change; the alarm of the card stays an exercise."""
    test_event.training_flag = True
    db_session.add(
        DiveraEmergency(
            divera_id=-12_345_678,
            title="Übungsalarm",
            is_training=True,
            attached_to_event_id=test_event.id,
            created_incident_id=test_incident.id,
        )
    )
    await db_session.commit()
    card = test_incident
    if merged:
        card = await _card(db_session, test_incident, "Rauch im Treppenhaus")
        await _merge(editor_client, test_incident, card)
    changed = await editor_client.put(f"/api/events/{test_event.id}", json={"training_flag": False})
    assert (changed.status_code, changed.json()["training_flag"]) == (200, False), changed.text

    resp = await _send(editor_client, card)
    assert (resp.status_code, resp.json()["code"]) == (403, "kp_front_off")
    assert resp.json()["detail"] == "In einer Übung wird nichts an KP Front übergeben."
    assert front.requests == []


@pytest.mark.asyncio
@pytest.mark.parametrize("merged", [False, True])
async def test_a_card_from_the_uebungssteuerung_never_goes_either(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    test_incident: Incident,
    test_event: Event,
    front: StubFront,
    merged: bool,
):
    """«Alarm auslösen» puts a card on the board without a pool alarm."""
    test_event.training_flag = True
    template = EmergencyTemplate(
        title_pattern="Wohnungsbrand",
        message_pattern="Rauch gemeldet",
        category="normal",
        incident_type="brandbekaempfung",
        is_active=True,
    )
    db_session.add(template)
    await db_session.commit()
    pin = {"latitude": 47.51, "longitude": 7.55, "address": "Hauptstrasse 1, Oberwil"}
    made = await editor_client.post(
        f"/api/training/events/{test_event.id}/dispatch/", json={"template_id": str(template.id), **pin}
    )
    assert made.status_code == 200, made.text
    card = await db_session.get(Incident, UUID(made.json()["id"]))
    assert card is not None
    if merged:
        await _merge(editor_client, card, test_incident)
        card = test_incident
    changed = await editor_client.put(f"/api/events/{test_event.id}", json={"training_flag": False})
    assert changed.status_code == 200, changed.text

    resp = await _send(editor_client, card)
    assert (resp.status_code, resp.json()["code"]) == (403, "kp_front_off")
    assert front.requests == []


@pytest.mark.asyncio
async def test_off_in_the_demo_and_on_staging(
    editor_client: AsyncClient, test_incident: Incident, front: StubFront, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(settings, "demo_mode", True)
    # The demo is refused before anything is read: no preview needed for the fingerprint.
    resp = await editor_client.post(_url(test_incident), json={"fingerprint": "-"})
    assert (resp.status_code, resp.json()["code"]) == (403, "kp_front_off")

    monkeypatch.setattr(settings, "demo_mode", False)
    monkeypatch.setenv("DEPLOYMENT_ROLE", "staging")
    resp = await _send(editor_client, test_incident)
    assert (resp.status_code, resp.json()["code"]) == (403, "kp_front_off")
    assert front.requests == []


@pytest.mark.asyncio
async def test_the_hosted_board_does_not_send_while_the_box_leads(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, test_event: Event, front: StubFront
):
    db_session.add(EventLead(event_id=test_event.id, holder="standby", since=datetime.now(UTC)))
    await db_session.commit()
    resp = await _send(editor_client, test_incident)
    assert (resp.status_code, resp.json()["code"]) == (409, "kp_front_not_leading")
    assert front.requests == []


@pytest.mark.asyncio
async def test_not_configured_and_the_capability(
    editor_client: AsyncClient, test_incident: Incident, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(settings, "demo_mode", False)
    resp = await _send(editor_client, test_incident)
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
    test_incident.source, test_incident.source_ref = "divera", "36591264"
    payload = kp_front_handoff.alarm_payload(test_incident).model_dump(mode="json")
    cases = {c["name"]: c["payload"] for c in json.loads(CORPUS.read_text())["cases"]}
    assert set(payload) <= set(cases["full portable payload"]) | set(
        cases["hand-over with the upstream alarm's identity"]
    )
    assert payload["source"] not in RESERVED_ALARM_SOURCES
    assert len(str(payload["address"])) <= 255
    AlarmIn(**payload)  # KP Rück's own intake takes it too: the same seam serves a neighbour's KP Rück


def test_the_url_and_the_secret_come_as_a_pair():
    with pytest.raises(ValueError, match="KP_FRONT_ALARM_SECRET"):
        Settings(kp_front_alarm_url=URL, kp_front_alarm_secret="")
    with pytest.raises(ValueError, match="http"):
        Settings(kp_front_alarm_url="ftp://front.example.org", kp_front_alarm_secret=SECRET)
    # The secret crosses no network readable: plain http only to this machine.
    with pytest.raises(ValueError, match="https"):
        Settings(kp_front_alarm_url="http://front.example.org/api/alarms", kp_front_alarm_secret=SECRET)
    with pytest.raises(ValueError, match="https"):
        Settings(kp_front_alarm_url="http://[fd00::1]:8000/api/alarms", kp_front_alarm_secret=SECRET)
    # The two stacks share no compose network: a one-word host may resolve anywhere.
    with pytest.raises(ValueError, match="https"):
        Settings(kp_front_alarm_url="http://kp-front:8000/api/alarms", kp_front_alarm_secret=SECRET)
    # A bad port stops the boot, not the first send.
    with pytest.raises(ValueError, match="port"):
        Settings(kp_front_alarm_url="https://front.example.org:abc/api/alarms", kp_front_alarm_secret=SECRET)
    with pytest.raises(ValueError, match="port"):
        Settings(kp_front_alarm_url="https://front.example.org:65536/api/alarms", kp_front_alarm_secret=SECRET)
    assert Settings(kp_front_alarm_url="http://127.0.0.1:18700/api/alarms", kp_front_alarm_secret=SECRET)
    # Nor through a proxy the environment names.
    assert kp_front_handoff._client().trust_env is False


@pytest.mark.asyncio
async def test_an_einsatz_from_an_alarm_joins_the_one_kp_front_holds(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    """A Divera alarm reaches both apps: the hand-over names it, and KP Front answers with its Einsatz."""
    held = str(uuid4())

    def holds_the_alarm(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        if (body.get("upstream_source"), body.get("upstream_id")) == ("divera", "36591264"):
            return httpx.Response(200, json={"incident_id": held, "created": False})
        return httpx.Response(201, json={"incident_id": str(uuid4()), "created": True})

    front.answer = holds_the_alarm
    test_incident.source, test_incident.source_ref = "divera", " 36591264 "
    await db_session.commit()

    resp = await _send(editor_client, test_incident)
    assert resp.status_code == 200, resp.text
    assert resp.json()["created"] is False
    rows = (await db_session.scalars(select(JournalEntry).where(JournalEntry.incident_id == test_incident.id))).all()
    assert [r.data.get("kept_earlier") for r in rows if (r.data or {}).get("action") == "kp_front_handoff"] == [True]


@pytest.mark.asyncio
async def test_a_merge_carries_the_mark_and_trennen_takes_it_back(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    """Cards handed over and then merged into another one: KP Front holds that Einsatz already."""
    survivor, second = (
        Incident(
            title=title,
            type="brandbekaempfung",
            priority="high",
            location_address="Hauptstrasse 123, Basel",
            status="incoming",
            event_id=test_incident.event_id,
        )
        for title in ("Rauch im Treppenhaus", "Brandgeruch")
    )
    db_session.add_all([survivor, second])
    await db_session.commit()

    async def merge(card: Incident) -> None:
        resp = await editor_client.post(f"/api/incidents/{card.id}/merge", json={"target_id": str(survivor.id)})
        assert resp.status_code == 200, resp.text

    async def unmerge(card: Incident) -> None:
        resp = await editor_client.post(f"/api/incidents/{card.id}/unmerge")
        assert resp.status_code == 200, resp.text

    async def send_survivor() -> bool | None:
        resp = await _send(editor_client, survivor)
        assert resp.status_code == 200, resp.text
        return resp.json()["created"]

    for card in (test_incident, second):
        assert (await _send(editor_client, card)).status_code == 200
    await merge(test_incident)
    # KP Front holds the merged card's version, not the survivor's.
    assert (await editor_client.get(_url(survivor))).json()["sent"] == "changed"
    await merge(second)

    # «Trennen» of one: the other card still merged in is in KP Front.
    await unmerge(test_incident)
    assert await send_survivor() is None
    assert len(front.requests) == 2

    # «Trennen» of the last: the survivor is a card of its own, one KP Front does not have.
    await unmerge(second)
    assert (await editor_client.get(_url(survivor))).json()["sent"] is None
    assert await send_survivor() is True
    assert len(front.requests) == 3


@pytest.mark.asyncio
async def test_trennen_leaves_a_cards_own_mark_without_its_audit_row(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    """The audit row may be swept (retention) or stay on the other system (standby sync)."""
    survivor = Incident(
        title="Rauch im Treppenhaus",
        type="brandbekaempfung",
        priority="high",
        location_address="Hauptstrasse 123, Basel",
        status="incoming",
        event_id=test_incident.event_id,
    )
    db_session.add(survivor)
    await db_session.commit()
    for card in (survivor, test_incident):
        assert (await _send(editor_client, card)).status_code == 200
    merge = await editor_client.post(f"/api/incidents/{test_incident.id}/merge", json={"target_id": str(survivor.id)})
    assert merge.status_code == 200, merge.text
    await db_session.execute(delete(AuditLog).where(AuditLog.resource_id == survivor.id))
    await db_session.commit()
    await db_session.refresh(survivor)
    marked = (survivor.kp_front_handoff_at, survivor.kp_front_handoff_fingerprint)

    unmerge = await editor_client.post(f"/api/incidents/{test_incident.id}/unmerge")
    assert unmerge.status_code == 200, unmerge.text

    await db_session.refresh(survivor)
    assert (survivor.kp_front_handoff_at, survivor.kp_front_handoff_fingerprint) == marked
    assert marked[1] is not None


@pytest.mark.parametrize(
    ("source", "ref", "expected"),
    [
        ("divera", "36591264", ("divera", "36591264")),
        ("firehub", "FH-1", ("firehub", "FH-1")),
        ("operator", None, (None, None)),
        # Typed in, or a ref KP Front's intake would refuse: neither, so the hand-over still works.
        ("intake", "abc", (None, None)),
        ("feld", "abc", (None, None)),
        ("divera", "   ", (None, None)),
        ("divera", "9" * 129, (None, None)),
        ("Divera", "1", (None, None)),
    ],
)
def test_the_upstream_pair_is_both_or_neither(source: str, ref: str | None, expected: tuple[str | None, str | None]):
    incident = Incident(
        id=uuid4(), title="Brand", type="brandbekaempfung", priority="high", source=source, source_ref=ref
    )
    assert kp_front_handoff._pair(incident) == expected
    payload = kp_front_handoff.alarm_payload(incident, expected).model_dump(mode="json")
    AlarmIn(**payload)


@pytest.mark.asyncio
async def test_a_typed_in_card_names_the_one_alarm_merged_into_it(db_session: AsyncSession, test_incident: Incident):
    """The phone call first, the Divera alarm after – merged into the card (Sol review)."""

    def report(ref: str) -> Incident:
        return Incident(
            id=uuid4(),
            event_id=test_incident.event_id,
            title="Brand",
            type="brandbekaempfung",
            priority="high",
            status="incoming",
            source="divera",
            source_ref=ref,
            merged_into_id=test_incident.id,
            deleted_at=datetime.now(UTC),
        )

    assert test_incident.source == "operator"
    assert await kp_front_handoff.upstream(db_session, test_incident) == (None, None)

    db_session.add(report("36591264"))
    await db_session.commit()
    preview = await kp_front_handoff.preview(db_session, test_incident)
    assert (preview.alarm.upstream_source, preview.alarm.upstream_id) == ("divera", "36591264")

    # Two different alarms in one card name no single one – also when the second came along a
    # chain: merged into a card that was merged into this one.
    middle = report("")
    middle.source, middle.source_ref = "operator", None
    second = report("36591265")
    second.merged_into_id = middle.id
    db_session.add_all([middle, second])
    await db_session.commit()
    assert await kp_front_handoff.upstream(db_session, test_incident) == (None, None)


@pytest.mark.parametrize("value", [0, False, [], {}])
def test_an_upstream_id_that_is_no_string_is_refused_not_dropped(value: object):
    """KP Front refuses these; dropping them as «absent» would let one payload pass here only."""
    with pytest.raises(ValueError):
        AlarmIn(title="Brand", upstream_id=value)


@pytest.mark.asyncio
async def test_the_alarm_time_is_the_alarms_not_the_cards(db_session: AsyncSession, test_incident: Incident):
    """Astra hunt 2026-12-12 (kp-rueck-X3): the alarm at 02:00, the card at 02:18 – KP Front
    gets 02:00. A Divera alarm says it in `ts_create`, the generic intake in `started_at`; the
    earliest wins when one was merged in later. A card typed in here keeps its creation."""
    from app.models import DiveraEmergency

    assert (await kp_front_handoff.preview(db_session, test_incident)).alarm.started_at == test_incident.created_at

    alarm_at = datetime(2026, 12, 12, 2, 0, tzinfo=UTC)
    later = datetime(2026, 12, 12, 2, 5, tzinfo=UTC)
    db_session.add_all(
        [
            DiveraEmergency(
                title="Brand",
                created_incident_id=test_incident.id,
                raw_payload_json={"ts_create": int(later.timestamp())},
            ),
            DiveraEmergency(
                source="bma",
                source_id="BMA-7",
                title="BMA",
                created_incident_id=test_incident.id,
                raw_payload_json={"started_at": alarm_at.isoformat()},
            ),
        ]
    )
    await db_session.commit()

    assert (await kp_front_handoff.preview(db_session, test_incident)).alarm.started_at == alarm_at


@pytest.mark.asyncio
async def test_the_alarm_time_of_a_merged_alarm_survives_a_reattach_and_a_bad_stamp(
    db_session: AsyncSession, test_incident: Incident
):
    """Sol review of kp-rueck-X3: the Divera alarm (`ts_create`) came in on a card merged into
    this one; it keeps its time when the alarm is attached to another Ereignis (the pool row's
    link moves), and a millisecond stamp no clock reads falls back instead of a 500."""
    from app.models import DiveraEmergency

    alarm_at = datetime(2026, 12, 12, 2, 0, tzinfo=UTC)
    report = Incident(
        id=uuid4(),
        event_id=test_incident.event_id,
        title="Brand",
        type="brandbekaempfung",
        priority="high",
        status="incoming",
        source="divera",
        source_ref="36591264",
        merged_into_id=test_incident.id,
        deleted_at=datetime.now(UTC),
    )
    db_session.add(report)
    await db_session.flush()
    alarm = DiveraEmergency(
        source="divera",
        source_id="36591264",
        title="Brand",
        created_incident_id=report.id,
        raw_payload_json={"ts_create": int(alarm_at.timestamp())},
    )
    db_session.add_all(
        [
            alarm,
            DiveraEmergency(
                source="bma",
                source_id="BMA-8",
                title="BMA",
                created_incident_id=test_incident.id,
                raw_payload_json={"ts_create": int(alarm_at.timestamp()) * 1000},
            ),
        ]
    )
    await db_session.commit()
    preview = await kp_front_handoff.preview(db_session, test_incident)
    assert preview.alarm.started_at == alarm_at and preview.alarm_time_known

    alarm.created_incident_id = None  # attached elsewhere: the link went with it
    await db_session.commit()
    assert (await kp_front_handoff.preview(db_session, test_incident)).alarm.started_at == alarm_at

    # An id past KP Front's 128 characters names the alarm here all the same (Sol review r2).
    long_id = "BMA-" + "7" * 200
    report.source, report.source_ref = "bma", long_id
    alarm.source, alarm.source_id = "bma", long_id
    await db_session.commit()
    preview = await kp_front_handoff.preview(db_session, test_incident)
    assert preview.alarm.started_at == alarm_at and preview.alarm.upstream_id is None


@pytest.mark.asyncio
async def test_kp_front_gets_the_alarm_time_the_confirm_showed(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    """The send carries the alarm's time, not only the preview (Sol review r2)."""
    from app.models import DiveraEmergency

    alarm_at = datetime(2026, 12, 12, 2, 0, tzinfo=UTC)
    db_session.add(
        DiveraEmergency(
            title="Brand",
            created_incident_id=test_incident.id,
            raw_payload_json={"ts_create": int(alarm_at.timestamp())},
        )
    )
    await db_session.commit()

    assert (await _send(editor_client, test_incident)).status_code == 200
    assert datetime.fromisoformat(json.loads(front.requests[0].content)["started_at"]) == alarm_at


def test_an_alarm_time_is_one_instant_in_utc_and_without_an_offset_station_time():
    """The same instant spelt two ways hashes the same; «02:00» from a Swiss sender is 01:00 UTC
    in winter, not 02:00 UTC."""
    from app.models import DiveraEmergency

    def at(started: str) -> datetime | None:
        return kp_front_handoff.alarm_sent_at(DiveraEmergency(title="x", raw_payload_json={"started_at": started}))

    utc = datetime(2026, 12, 12, 1, 0, tzinfo=UTC)
    for spelling in ("2026-12-12T02:00:00+01:00", "2026-12-12T01:00:00Z", "2026-12-12T02:00:00"):
        parsed = at(spelling)
        assert parsed == utc and parsed is not None and parsed.utcoffset() == timedelta(0), spelling
    # Sol review r2: a station time the clock change skips or repeats names no instant (or two),
    # and a year no UTC clock holds raises – no time, the card's creation stands in.
    for no_time in ("2026-03-29T02:30:00", "2026-10-25T02:30:00", "0001-01-01T00:00:00+01:00"):
        assert at(no_time) is None, no_time


@pytest.mark.asyncio
async def test_the_preview_names_the_cards_priority_and_whether_the_time_is_the_alarms(
    db_session: AsyncSession, test_incident: Incident
):
    """The confirm says «Mittel → Normal» from the server's card, not a stale local one, and
    labels a card's creation as such when no alarm time came (Sol review)."""
    test_incident.priority = "low"
    await db_session.commit()
    preview = await kp_front_handoff.preview(db_session, test_incident)
    assert (preview.source_priority, preview.alarm.priority, preview.alarm_time_known) == ("low", "LOW", False)


@pytest.mark.asyncio
async def test_a_hand_over_older_than_the_stored_version_still_says_whether_it_changed(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    """kp-rueck-X4: a card handed over before the versions were stored has only the fingerprint –
    the confirm compares that one. Without it KP Front opened nothing from this card: not confirmed."""
    assert (await editor_client.get(_url(test_incident))).json()["sent"] is None
    assert (await _send(editor_client, test_incident)).status_code == 200
    test_incident.kp_front_handoff_sent = None
    await db_session.commit()
    assert await _status(editor_client, test_incident) == "unknown"
    assert (await editor_client.get(_url(test_incident))).json()["sent"] == "same"

    await _moved(db_session, test_incident)
    assert (await editor_client.get(_url(test_incident))).json()["sent"] == "changed"

    test_incident.kp_front_handoff_fingerprint = None
    await db_session.commit()
    assert (await editor_client.get(_url(test_incident))).json()["sent"] == "unconfirmed"


@pytest.mark.asyncio
async def test_the_card_says_when_it_differs_from_kp_fronts_version(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    """Mock pick 18 A: the board's card carries `kp_front_status`, so the chip turns amber for
    the next operator – without a query per card, and only while the card differs."""
    assert await _status(editor_client, test_incident) is None
    assert (await _send(editor_client, test_incident)).status_code == 200
    assert await _status(editor_client, test_incident) == "same"

    meldung = test_incident.description
    test_incident.description = "Wasser steigt, Heizung betroffen."
    await db_session.commit()
    assert await _status(editor_client, test_incident) == "changed"

    test_incident.description = meldung
    await db_session.commit()
    assert await _status(editor_client, test_incident) == "same"

    # The alarm's time and pair are taken from KP Front's version (no query per card): an alarm
    # card whose time is not its creation still reads «same».
    await db_session.refresh(test_incident)
    assert test_incident.kp_front_handoff_sent is not None
    test_incident.kp_front_handoff_sent = {
        **test_incident.kp_front_handoff_sent,
        "started_at": "2026-07-11T16:40:00Z",
        "upstream_source": "divera",
        "upstream_id": "36591264",
    }
    await db_session.commit()
    assert await _status(editor_client, test_incident) == "same"


@pytest.mark.asyncio
async def test_a_correction_is_sent_but_not_confirmed(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    """Mock pick 23 A, and the owner on 22.12.2026: the address moved after the hand-over, the send
    goes again under the same reference. KP Front answers `created: false` whether it offered the
    address or not – on a closed Einsatz it offers nothing (kp-front api/alarms.py
    `_offer_address`). So the card says «Korrektur gesendet, nicht bestätigt», KP Front's version
    keeps the old address, and the hand-over time stays."""
    first = await _send(editor_client, test_incident)
    old = test_incident.location_address
    test_incident.location_lat, test_incident.location_lng = 47.51231, 7.55871
    await _moved(db_session, test_incident)
    shown = (await editor_client.get(_url(test_incident))).json()
    assert (shown["sent"], shown["correction"]) == ("changed", True)
    assert (shown["previous"]["address"], shown["alarm"]["address"]) == (old, "Hauptstrasse 12, 4104 Oberwil")

    corrected = await editor_client.post(_url(test_incident), json={"fingerprint": shown["fingerprint"]})
    assert corrected.status_code == 200, corrected.text
    assert (corrected.json()["created"], corrected.json()["corrected"]) == (False, True)
    card = corrected.json()["incident"]
    assert card["kp_front_status"] == "correction_unconfirmed"
    assert card["kp_front_handoff_at"] == first.json()["incident"]["kp_front_handoff_at"]
    await db_session.refresh(test_incident)
    assert test_incident.kp_front_handoff_sent is not None
    assert test_incident.kp_front_handoff_sent["address"] == old
    again = json.loads(front.requests[1].content)
    assert (again["source_id"], again["address"]) == (str(test_incident.id), "Hauptstrasse 12, 4104 Oberwil")
    rows = (await db_session.scalars(select(JournalEntry).where(JournalEntry.incident_id == test_incident.id))).all()
    [line] = [r for r in rows if (r.data or {}).get("correction_to")]
    assert (line.data["correction_from"], line.data["correction_to"]) == (old, "Hauptstrasse 12, 4104 Oberwil")

    # The same address again sends nothing; a Meldung goes by radio.
    test_incident.description = "Zugang über Hintereingang."
    await db_session.commit()
    assert await _status(editor_client, test_incident) == "changed"
    radio = await _send(editor_client, test_incident)
    assert (radio.json()["created"], radio.json()["corrected"]) == (None, False)
    assert len(front.requests) == 2

    # Back to the first address: the crew may have taken the second one, so that goes too.
    await _moved(db_session, test_incident, old)
    assert (await _send(editor_client, test_incident)).json()["corrected"] is True
    assert await _status(editor_client, test_incident) == "correction_unconfirmed"


@pytest.mark.asyncio
async def test_a_correction_kp_front_opens_an_einsatz_from_is_a_new_hand_over(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    """Sol review #503 S2: KP Front deleted its Einsatz and opens a new one from the correction –
    this version is confirmed, and the Verlauf says handed over, not corrected."""
    first = await _send(editor_client, test_incident)
    front.known.clear()
    await _moved(db_session, test_incident)

    again = (await _send(editor_client, test_incident)).json()
    assert (again["created"], again["corrected"]) == (True, False)
    assert again["incident"]["kp_front_status"] == "same"
    assert again["incident"]["kp_front_handoff_at"] > first.json()["incident"]["kp_front_handoff_at"]
    rows = (await db_session.scalars(select(JournalEntry).where(JournalEntry.incident_id == test_incident.id))).all()
    lines = [r.data for r in rows if (r.data or {}).get("action") == "kp_front_handoff"]
    assert len(lines) == 2 and not any("correction_to" in line for line in lines)


@pytest.mark.asyncio
async def test_no_correction_for_a_hand_over_older_than_the_stored_version(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    """A card handed over before this system stored the version KP Front holds: there is no old
    address to show, so a moved address goes by radio – and the chip says «nicht bestätigt»."""
    assert (await _send(editor_client, test_incident)).status_code == 200
    test_incident.kp_front_handoff_fingerprint = None
    test_incident.kp_front_handoff_sent = None
    test_incident.location_address = "Hauptstrasse 12, 4104 Oberwil"
    await db_session.commit()

    shown = (await editor_client.get(_url(test_incident))).json()
    assert (shown["correction"], shown["previous"]) == (False, None)
    radio = await editor_client.post(_url(test_incident), json={"fingerprint": shown["fingerprint"]})
    assert radio.json()["created"] is None
    assert len(front.requests) == 1
    assert await _status(editor_client, test_incident) == "unconfirmed"


@pytest.mark.asyncio
async def test_a_correction_goes_to_kp_fronts_einsatz_even_after_an_alarm_was_merged_in(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    """Sol review #503: KP Front can find its Einsatz by the upstream pair. A typed-in card
    handed over without one, then a Divera alarm merged in: the correction still carries the pair
    KP Front got (none), not the new alarm's – another crew must not be offered the address."""
    assert (await _send(editor_client, test_incident)).status_code == 200
    db_session.add(
        Incident(
            id=uuid4(),
            event_id=test_incident.event_id,
            title="Brand",
            type="brandbekaempfung",
            priority="high",
            status="incoming",
            source="divera",
            source_ref="36591264",
            merged_into_id=test_incident.id,
            deleted_at=datetime.now(UTC),
        )
    )
    await _moved(db_session, test_incident)

    shown = (await editor_client.get(_url(test_incident))).json()
    assert shown["correction"] is True
    assert (shown["alarm"]["upstream_source"], shown["alarm"]["upstream_id"]) == (None, None)
    # The time is the held version's – the card's creation then, so it says «Erfasst».
    assert shown["alarm_time_known"] is False
    assert (
        await editor_client.post(_url(test_incident), json={"fingerprint": shown["fingerprint"]})
    ).status_code == 200
    sent = json.loads(front.requests[-1].content)
    assert "upstream_id" not in sent or sent["upstream_id"] is None


@pytest.mark.asyncio
async def test_no_correction_to_an_empty_address(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    """KP Front offers a new address, never none: a cleared address goes by radio."""
    assert (await _send(editor_client, test_incident)).status_code == 200
    await _moved(db_session, test_incident, None)
    assert (await editor_client.get(_url(test_incident))).json()["correction"] is False


@pytest.mark.asyncio
async def test_a_confirm_read_before_the_hand_over_is_not_sent_as_a_correction(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    """Sol review #503: a desk reads the first-send confirm of the moved address while another
    desk's send of the old one is marked. Its fingerprint is refused – the confirm reads again
    and shows the correction, old next to new – instead of a correction nobody looked at."""
    old = (await editor_client.get(_url(test_incident))).json()
    await _moved(db_session, test_incident)
    first_send_confirm = (await editor_client.get(_url(test_incident))).json()
    assert first_send_confirm["previous"] is None
    test_incident.location_address = old["alarm"]["address"]
    await db_session.commit()
    assert (await editor_client.post(_url(test_incident), json={"fingerprint": old["fingerprint"]})).status_code == 200
    await _moved(db_session, test_incident)

    refused = await editor_client.post(_url(test_incident), json={"fingerprint": first_send_confirm["fingerprint"]})
    assert refused.status_code == 409
    assert refused.json()["code"] == "kp_front_changed"
    assert len(front.requests) == 1


@pytest.mark.asyncio
async def test_two_desks_correct_the_same_card_at_once(
    db_session: AsyncSession, test_incident: Incident, test_editor: User
):
    """Sol review #503: the same correction writes one Verlauf line. Of two different ones the last
    answer is kept – not the card's address, so the card says «changed» and offers it again."""
    request = Request({"type": "http", "headers": [], "client": ("127.0.0.1", 0)})
    answer = kp_front_handoff.KpFrontAnswer(incident_id=uuid4(), created=False)
    first = kp_front_handoff.alarm_payload(test_incident)
    test_incident.kp_front_handoff_at = datetime.now(UTC)
    test_incident.kp_front_handoff_sent = first.model_dump(mode="json")

    test_incident.location_address = "Hauptstrasse 12, 4104 Oberwil"
    to_b = await kp_front_handoff.preview(db_session, test_incident)
    test_incident.location_address = "Hauptstrasse 14, 4104 Oberwil"
    to_c = await kp_front_handoff.preview(db_session, test_incident)
    for sent in (to_c, to_c):
        await kp_front_handoff._record_correction(db_session, test_incident, sent, answer, test_editor, request)
    assert kp_front_handoff.handoff_status(test_incident) == "correction_unconfirmed"
    rows = (await db_session.scalars(select(JournalEntry).where(JournalEntry.incident_id == test_incident.id))).all()
    assert len([r for r in rows if (r.data or {}).get("correction_to")]) == 1

    await kp_front_handoff._record_correction(db_session, test_incident, to_b, answer, test_editor, request)
    assert kp_front_handoff.handoff_status(test_incident) == "changed"
    assert (await kp_front_handoff.preview(db_session, test_incident)).correction is True


@pytest.mark.asyncio
async def test_a_hand_over_onto_an_einsatz_kp_front_has_is_not_confirmed(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    """Owner, 22.12.2026: a Divera alarm reaches both apps, so KP Front answers the first hand-over
    with its own Einsatz (`created: false`) and keeps its words. The card says «gesendet, nicht
    bestätigt» from the start; a moved address still goes as a correction and stays unconfirmed."""
    front.known[("kp-rueck", str(test_incident.id))] = str(uuid4())
    sent = (await _send(editor_client, test_incident)).json()
    assert (sent["created"], sent["incident"]["kp_front_status"]) == (False, "unconfirmed")
    await db_session.refresh(test_incident)
    assert test_incident.kp_front_handoff_sent is None

    await _moved(db_session, test_incident)
    assert await _status(editor_client, test_incident) == "changed"
    corrected = (await _send(editor_client, test_incident)).json()
    assert (corrected["corrected"], corrected["incident"]["kp_front_status"]) == (True, "unconfirmed")


@pytest.mark.asyncio
async def test_a_merge_carries_the_doubt_and_the_survivor_sends_no_correction(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    """#510 × #503: a handed-over card merged into another one. KP Front does not have the
    survivor's version – never grey –, and a correction under the survivor's own reference would
    open a second Einsatz there: it goes by radio."""
    survivor = Incident(
        title="Rauch im Treppenhaus",
        type="brandbekaempfung",
        priority="high",
        location_address="Hauptstrasse 14, 4104 Oberwil",
        status="incoming",
        event_id=test_incident.event_id,
    )
    db_session.add(survivor)
    await db_session.commit()
    assert (await _send(editor_client, test_incident)).status_code == 200
    merged = await editor_client.post(f"/api/incidents/{test_incident.id}/merge", json={"target_id": str(survivor.id)})
    assert merged.status_code == 200, merged.text

    assert await _status(editor_client, survivor) == "changed"
    assert (await editor_client.get(_url(survivor))).json()["correction"] is False
    assert (await _send(editor_client, survivor)).json()["created"] is None
    assert len(front.requests) == 1


@pytest.mark.asyncio
async def test_a_retried_send_after_the_mark_is_a_no_op_not_a_refusal(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    """Sol review #503 r2: the answer to a send is lost, the browser retries the same POST. The
    card is marked and nothing is left to correct – a no-op, not «changed since»."""
    shown = (await editor_client.get(_url(test_incident))).json()
    assert (
        await editor_client.post(_url(test_incident), json={"fingerprint": shown["fingerprint"]})
    ).status_code == 200
    again = await editor_client.post(_url(test_incident), json={"fingerprint": shown["fingerprint"]})
    assert (again.status_code, again.json()["created"]) == (200, None)
    assert len(front.requests) == 1


async def _by_radio(client: AsyncClient, incident: Incident) -> Response:
    """The chip's «Per Funk abgeglichen»: read the preview out, confirm that version."""
    shown = (await client.get(_url(incident))).json()
    return await client.post(f"{_url(incident)}/radio", json={"fingerprint": shown["fingerprint"]})


async def _reads(db_session: AsyncSession, incident: Incident, meldung: str) -> None:
    incident.description = meldung
    await db_session.commit()


@pytest.mark.asyncio
async def test_per_funk_abgeglichen_holds_for_the_version_read_out(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    """Owner pick 6A, 23.12.2026: the KP reads the card out to KP Front and says so. The chip is
    grey until the card changes again – also when it goes back to the version KP Front opened."""
    assert (await _send(editor_client, test_incident)).status_code == 200
    first = test_incident.description or ""
    await _reads(db_session, test_incident, "Wasser steigt, Heizung betroffen.")
    shown = (await editor_client.get(_url(test_incident))).json()
    assert (shown["sent"], shown["meldung"]) == ("changed", "Wasser steigt, Heizung betroffen.")

    aligned = await _by_radio(editor_client, test_incident)
    assert aligned.status_code == 200, aligned.text
    assert aligned.json()["kp_front_status"] == "radio"
    at = aligned.json()["kp_front_radio_at"]
    assert at is not None
    # A second desk's click changes nothing.
    assert (await _by_radio(editor_client, test_incident)).json()["kp_front_radio_at"] == at

    await _reads(db_session, test_incident, "Wasser steigt weiter.")
    assert await _status(editor_client, test_incident) == "changed"
    await _reads(db_session, test_incident, first)
    assert await _status(editor_client, test_incident) == "changed"
    await _reads(db_session, test_incident, "Wasser steigt, Heizung betroffen.")
    assert await _status(editor_client, test_incident) == "radio"

    for _ in range(2):
        undone = await editor_client.delete(f"{_url(test_incident)}/radio")
        assert undone.json()["kp_front_status"] == "changed"
    # Not grey either at the version KP Front opened: it may have the one it heard.
    await _reads(db_session, test_incident, first)
    assert await _status(editor_client, test_incident) == "changed"
    rows = (await db_session.scalars(select(JournalEntry).where(JournalEntry.incident_id == test_incident.id))).all()
    actions = [(row.data or {}).get("action") for row in rows]
    assert (actions.count("kp_front_radio"), actions.count("kp_front_radio_undone")) == (1, 1)
    assert len(front.requests) == 1


@pytest.mark.asyncio
async def test_per_funk_abgeglichen_is_refused_when_the_card_changed_while_it_was_read(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    before = (await editor_client.get(_url(test_incident))).json()["fingerprint"]
    never_sent = await editor_client.post(f"{_url(test_incident)}/radio", json={"fingerprint": before})
    assert never_sent.status_code == 409

    assert (await _send(editor_client, test_incident)).status_code == 200
    await _moved(db_session, test_incident)
    read_out = (await editor_client.get(_url(test_incident))).json()["fingerprint"]
    await _moved(db_session, test_incident, "Hauptstrasse 14, 4104 Oberwil")
    refused = await editor_client.post(f"{_url(test_incident)}/radio", json={"fingerprint": read_out})
    assert (refused.status_code, refused.json()["code"]) == (409, "kp_front_changed")
    assert await _status(editor_client, test_incident) == "changed"


@pytest.mark.asyncio
async def test_a_correction_after_the_radio_counts_only_when_it_says_something_else(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    assert (await _send(editor_client, test_incident)).status_code == 200
    await _moved(db_session, test_incident)
    assert (await _by_radio(editor_client, test_incident)).status_code == 200
    # The address KP Front heard already: still aligned.
    assert (await _send(editor_client, test_incident)).json()["corrected"] is True
    assert await _status(editor_client, test_incident) == "radio"

    await _moved(db_session, test_incident, "Hauptstrasse 14, 4104 Oberwil")
    assert (await _send(editor_client, test_incident)).json()["corrected"] is True
    assert await _status(editor_client, test_incident) == "correction_unconfirmed"
    # Back to the address heard by radio: KP Front may have the newer one by now.
    await _moved(db_session, test_incident)
    assert await _status(editor_client, test_incident) == "changed"


@pytest.mark.asyncio
async def test_the_list_to_read_out_names_what_kp_front_may_not_have(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    async def also() -> list[str]:
        named: list[str] = (await editor_client.get(_url(test_incident))).json()["read_also"]
        return named

    assert (await _send(editor_client, test_incident)).status_code == 200
    assert await also() == []
    # Of a correction KP Front takes only the address: the new type still goes by radio.
    test_incident.type = "elementarereignis"
    await _moved(db_session, test_incident)
    assert (await _send(editor_client, test_incident)).json()["corrected"] is True
    assert await also() == ["type"]
    # A title that became the place: KP Front still shows the first one.
    test_incident.title = test_incident.location_address
    await db_session.commit()
    assert await also() == ["title", "type"]
    # KP Front heard it by radio: from then on the version it opened says nothing certain.
    assert (await _by_radio(editor_client, test_incident)).status_code == 200
    # The title too when it is the place: KP Front may have another one.
    test_incident.type = "brandbekaempfung"
    await db_session.commit()
    assert await also() == ["title", "type", "priority"]
    # Still so once a correction or «Zurücknehmen» made the chip amber: KP Front heard another type.
    await _moved(db_session, test_incident, "Hauptstrasse 14, 4104 Oberwil")
    assert (await _send(editor_client, test_incident)).json()["corrected"] is True
    assert await _status(editor_client, test_incident) == "correction_unconfirmed"
    assert await also() == ["title", "type", "priority"]
    assert (await _by_radio(editor_client, test_incident)).status_code == 200
    assert (await editor_client.delete(f"{_url(test_incident)}/radio")).status_code == 200
    assert await _status(editor_client, test_incident) == "correction_unconfirmed"
    assert await also() == ["title", "type", "priority"]


@pytest.mark.asyncio
async def test_trennen_of_another_card_keeps_per_funk_abgeglichen(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    survivor, other = (
        Incident(
            title=title, type="brandbekaempfung", priority="high", status="incoming", event_id=test_incident.event_id
        )
        for title in ("Rauch im Treppenhaus", "Brandgeruch")
    )
    db_session.add_all([survivor, other])
    await db_session.commit()
    assert (await _send(editor_client, test_incident)).status_code == 200
    for card in (test_incident, other):
        merged = await editor_client.post(f"/api/incidents/{card.id}/merge", json={"target_id": str(survivor.id)})
        assert merged.status_code == 200, merged.text
    assert (await _by_radio(editor_client, survivor)).json()["kp_front_status"] == "radio"

    assert (await editor_client.post(f"/api/incidents/{other.id}/unmerge")).status_code == 200
    assert await _status(editor_client, survivor) == "radio"
    # The hand-over leaves with the card it came from, and the mark with it.
    assert (await editor_client.post(f"/api/incidents/{test_incident.id}/unmerge")).status_code == 200
    assert await _status(editor_client, survivor) is None


# A started send whose answer never came, and the merge of its card.


async def _card(db_session: AsyncSession, like: Incident, title: str, **fields: object) -> Incident:
    card = Incident(
        title=title,
        type="brandbekaempfung",
        priority="high",
        location_address="Hauptstrasse 123, Basel",
        status="incoming",
        event_id=like.event_id,
        **fields,
    )
    db_session.add(card)
    await db_session.commit()
    return card


async def _merge(client: AsyncClient, card: Incident, into: Incident) -> None:
    resp = await client.post(f"/api/incidents/{card.id}/merge", json={"target_id": str(into.id)})
    assert resp.status_code == 200, resp.text


async def _unmerge(client: AsyncClient, card: Incident) -> None:
    resp = await client.post(f"/api/incidents/{card.id}/unmerge")
    assert resp.status_code == 200, resp.text


async def _send_lost(client: AsyncClient, front: StubFront, card: Incident, *, arrives: bool = True) -> None:
    """A send without an answer: KP Front opened its Einsatz, or (`arrives=False`) never heard of it."""

    def lost(request: httpx.Request) -> httpx.Response:
        front.answer = None
        if arrives:
            front(request)
        raise httpx.ReadTimeout("answer lost", request=request)

    front.answer = lost
    assert (await _send(client, card)).status_code == 502


@pytest.mark.asyncio
@pytest.mark.parametrize("arrives", [True, False])
async def test_a_merge_after_a_lost_answer_opens_no_second_einsatz(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront, arrives: bool
):
    survivor = await _card(
        db_session, test_incident, "Rauch im Treppenhaus", created_at=datetime.now(UTC) + timedelta(minutes=5)
    )
    await _send_lost(editor_client, front, test_incident, arrives=arrives)
    await _merge(editor_client, test_incident, survivor)

    # Not settled: nothing says that KP Front has it.
    shown = (await editor_client.get(_url(survivor))).json()
    assert (await _status(editor_client, survivor), shown["sent"], shown["handed_at"]) == (None, None, None)

    sent = await _send(editor_client, survivor)
    assert sent.status_code == 200, sent.text
    # What was confirmed is what went, under the first send's reference.
    assert json.loads(front.requests[-1].content) == shown["alarm"]
    assert shown["alarm"]["title"] == "Rauch im Treppenhaus"
    assert shown["alarm"]["started_at"] == json.loads(front.requests[0].content)["started_at"]
    assert list(front.known) == [("kp-rueck", str(test_incident.id))]
    assert sent.json()["created"] is not arrives
    assert await _status(editor_client, survivor) == ("unconfirmed" if arrives else "same")

    # «Trennen»: the hand-over is the merged card's; the survivor is a card KP Front does not have.
    await _unmerge(editor_client, test_incident)
    assert await _status(editor_client, test_incident) is not None
    assert await _status(editor_client, survivor) is None
    assert (await _send(editor_client, survivor)).json()["created"] is True


@pytest.mark.asyncio
async def test_trennen_before_the_retry_leaves_the_started_send_with_its_card(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    survivor = await _card(db_session, test_incident, "Rauch im Treppenhaus")
    middle = await _card(db_session, test_incident, "Brandgeruch")
    await _send_lost(editor_client, front, test_incident)
    # Along a chain too: A into B, B into C.
    await _merge(editor_client, test_incident, middle)
    await _merge(editor_client, middle, survivor)
    assert (await editor_client.get(_url(survivor))).json()["alarm"]["source_id"] == str(test_incident.id)

    await _unmerge(editor_client, middle)
    assert (await editor_client.get(_url(survivor))).json()["alarm"]["source_id"] == str(survivor.id)
    await _unmerge(editor_client, test_incident)
    assert (await editor_client.get(_url(middle))).json()["alarm"]["source_id"] == str(middle.id)
    assert (await _send(editor_client, test_incident)).json()["created"] is False
    assert len(front.known) == 1


@pytest.mark.asyncio
async def test_a_started_send_survives_a_mark_carried_in_and_out(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    """B started; A, handed over, is merged into B and separated again: B's own send is still open."""
    b = await _card(db_session, test_incident, "Rauch im Treppenhaus")
    survivor = await _card(db_session, test_incident, "Brandgeruch")
    await _send_lost(editor_client, front, b)
    assert (await _send(editor_client, test_incident)).json()["created"] is True
    await _merge(editor_client, test_incident, b)
    assert await _status(editor_client, b) == "changed"
    await _unmerge(editor_client, test_incident)
    assert await _status(editor_client, b) is None

    await _merge(editor_client, b, survivor)
    assert (await _send(editor_client, survivor)).json()["created"] is False
    assert len(front.known) == 2


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [401, 403, 422])
async def test_a_clear_refusal_leaves_no_started_send(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront, status: int
):
    survivor = await _card(db_session, test_incident, "Rauch im Treppenhaus")
    front.answer = lambda _request: httpx.Response(status, json={"detail": "nope"})
    assert (await _send(editor_client, test_incident)).status_code == 502
    front.answer = None
    await _merge(editor_client, test_incident, survivor)
    assert (await editor_client.get(_url(survivor))).json()["alarm"]["source_id"] == str(survivor.id)


@pytest.mark.asyncio
async def test_a_refused_retry_does_not_settle_the_lost_send_before_it(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    """The 403 says that the retry opened nothing – not that the first send did not."""
    survivor = await _card(db_session, test_incident, "Rauch im Treppenhaus")
    await _send_lost(editor_client, front, test_incident)
    front.answer = lambda _request: httpx.Response(403, json={"detail": "nope"})
    assert (await _send(editor_client, test_incident)).status_code == 502
    front.answer = None
    await _merge(editor_client, test_incident, survivor)
    assert (await _send(editor_client, survivor)).json()["created"] is False
    assert len(front.known) == 1


def _joins(front: StubFront, held: dict[tuple[str, str], str]) -> Handler:
    """KP Front's intake with its order of lookups: the reference of an earlier hand-over, then the
    upstream pair – an alarm it holds (`held`) or an Einsatz opened under that reference."""

    def reply(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        own, pair = (body["source"], body["source_id"]), (body["upstream_source"], body["upstream_id"])
        found = front.known.get(own) or held.get(pair) or front.known.get(pair)
        front.known[own] = found or str(uuid4())
        if pair != (None, None) and found is None:
            held[pair] = front.known[own]
        return httpx.Response(200 if found else 201, json={"incident_id": front.known[own], "created": found is None})

    return reply


@pytest.mark.asyncio
@pytest.mark.parametrize("arrived", [0, 1, None])
@pytest.mark.parametrize("alarms", [(None, None), ("777", None), (None, "777"), ("777", "777"), ("777", "888")])
@pytest.mark.parametrize("own_send", [True, False])
async def test_two_open_sends_in_one_card_open_one_einsatz(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    test_incident: Incident,
    front: StubFront,
    arrived: int | None,
    alarms: tuple[str | None, str | None],
    own_send: bool,
):
    """Two lost sends meet in one card, and only one of them (or none) reached KP Front."""
    held: dict[tuple[str, str], str] = {}
    cards = [
        await _card(db_session, test_incident, f"Meldung {i}", source="divera" if ref else "operator", source_ref=ref)
        for i, ref in enumerate(alarms)
    ]
    survivor = cards[1] if own_send else await _card(db_session, test_incident, "Rauch im Treppenhaus")
    for i, card in enumerate(cards):

        def lost(request: httpx.Request, reached: bool = i == arrived) -> httpx.Response:
            if reached:
                _joins(front, held)(request)
            raise httpx.ReadTimeout("answer lost", request=request)

        front.answer = lost
        assert (await _send(editor_client, card)).status_code == 502
    for card in cards:
        if card is not survivor:
            await _merge(editor_client, card, survivor)

    # The survivor's send is lost on its way as well, once.
    await _send_lost(editor_client, front, survivor, arrives=False)
    # The reference to the other send is KP Front's lookup, not an alarm the confirm names.
    assert (await editor_client.get(_url(survivor))).json()["alarm"]["upstream_source"] in (None, "divera")
    front.answer = _joins(front, held)
    sent = await _send(editor_client, survivor)
    assert sent.status_code == 200, sent.text
    assert sent.json()["created"] is (arrived is None)
    assert len(set(front.known.values())) == 1
    assert (await _send(editor_client, survivor)).json()["created"] is None


async def _two_cards(sessions: async_sessionmaker[AsyncSession]) -> tuple[UUID, UUID, UUID, UUID]:
    """A user, an Ereignis and two cards A and B, committed for real; their ids."""
    user_id, event_id, a_id, b_id = uuid4(), uuid4(), uuid4(), uuid4()
    async with sessions() as db:
        db.add_all(
            [
                User(id=user_id, username=f"late-{user_id}", password_hash="fixture-only", role="editor"),
                Event(id=event_id, name="KP Front late answer"),
            ]
        )
        await db.flush()
        for incident_id, title in ((a_id, "Wohnungsbrand"), (b_id, "Rauch im Treppenhaus")):
            db.add(
                Incident(
                    id=incident_id,
                    title=title,
                    type="brandbekaempfung",
                    priority="high",
                    status="incoming",
                    event_id=event_id,
                )
            )
        await db.commit()
    return user_id, event_id, a_id, b_id


@pytest.mark.asyncio
@pytest.mark.usefixtures("real_commits")
@pytest.mark.parametrize("resend_first", [False, True])
async def test_a_late_answer_lands_on_the_card_that_survived(
    test_engine, front: StubFront, monkeypatch: pytest.MonkeyPatch, resend_first: bool
):
    """A's send is out, the merge into B commits, then the answer arrives – also after B was sent."""
    sessions = async_sessionmaker(test_engine, expire_on_commit=False)
    user_id, event_id, a_id, b_id = await _two_cards(sessions)

    arrived, release = asyncio.Event(), asyncio.Event()

    async def held(request: httpx.Request) -> httpx.Response:
        response = front(request)
        if not arrived.is_set():
            arrived.set()
            await release.wait()
        return response

    monkeypatch.setattr(kp_front_handoff, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(held)))
    request = Request({"type": "http", "headers": [], "client": ("127.0.0.1", 0)})

    async def send(incident_id: UUID) -> kp_front_handoff.HandedOver | None:
        async with sessions() as db:
            user, incident = await db.get(User, user_id), await db.get(Incident, incident_id)
            assert user is not None and incident is not None
            fingerprint = (await kp_front_handoff.preview(db, incident)).fingerprint
            handed = await kp_front_handoff.hand_over(db, incident_id, fingerprint, user, request)
            await db.commit()
            return handed

    async def run() -> kp_front_handoff.HandedOver | None:
        first = asyncio.create_task(send(a_id))
        await arrived.wait()
        async with sessions() as db:
            report, target = await lock_pair(db, a_id, b_id)
            assert report is not None and target is not None
            await duplicates.merge_report(db, report=report, target=target, user=await db.get(User, user_id))
            assert target.kp_front_status is None
            await db.commit()
        if resend_first:
            resent = await send(b_id)
            assert resent is not None and resent.created is False
        release.set()
        return await first

    late = await asyncio.wait_for(run(), timeout=10)

    # The board gets the card that is on it.
    assert late is not None and (late.incident.id, late.created) == (b_id, True)
    assert list(front.known) == [("kp-rueck", str(a_id))]
    async with sessions() as db:
        a, b = await db.get(Incident, a_id), await db.get(Incident, b_id)
        assert a is not None and b is not None
        assert a.kp_front_handoff_at is not None and a.kp_front_handoff_at == b.kp_front_handoff_at
        # KP Front opened it from A's version.
        assert b.kp_front_handoff_sent is not None and b.kp_front_handoff_sent["title"] == "Wohnungsbrand"
        assert b.kp_front_status == ("correction_unconfirmed" if resend_first else "changed")
        rows = (await db.scalars(select(JournalEntry).where(JournalEntry.event_id == event_id))).all()
        assert len([r for r in rows if (r.data or {}).get("action") == "kp_front_handoff"]) == 1
        # Sent again, nothing goes.
        assert (await send(b_id)) is not None
        assert len(front.known) == 1


@pytest.mark.asyncio
@pytest.mark.usefixtures("real_commits")
async def test_a_cards_own_late_answer_is_its_own_under_a_carried_mark(
    test_engine, front: StubFront, monkeypatch: pytest.MonkeyPatch
):
    """A and B are both out, A is merged into B, A's answer marks both, then B's own answer comes."""
    sessions = async_sessionmaker(test_engine, expire_on_commit=False)
    user_id, _event_id, a_id, b_id = await _two_cards(sessions)
    out = {str(i): asyncio.Event() for i in (a_id, b_id)}
    release = {str(i): asyncio.Event() for i in (a_id, b_id)}

    async def held(request: httpx.Request) -> httpx.Response:
        response = front(request)
        card = json.loads(request.content)["source_id"]
        out[card].set()
        await release[card].wait()
        return response

    monkeypatch.setattr(kp_front_handoff, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(held)))
    request = Request({"type": "http", "headers": [], "client": ("127.0.0.1", 0)})

    async def send(incident_id: UUID) -> None:
        async with sessions() as db:
            user, incident = await db.get(User, user_id), await db.get(Incident, incident_id)
            assert user is not None and incident is not None
            fingerprint = (await kp_front_handoff.preview(db, incident)).fingerprint
            await kp_front_handoff.hand_over(db, incident_id, fingerprint, user, request)
            await db.commit()

    async def run() -> None:
        first, second = asyncio.create_task(send(a_id)), asyncio.create_task(send(b_id))
        await asyncio.gather(*(event.wait() for event in out.values()))
        async with sessions() as db:
            report, target = await lock_pair(db, a_id, b_id)
            assert report is not None and target is not None
            await duplicates.merge_report(db, report=report, target=target, user=await db.get(User, user_id))
            await db.commit()
        for card, task in ((a_id, first), (b_id, second)):
            release[str(card)].set()
            await task
        async with sessions() as db:
            report, _ = await lock_pair(db, a_id, b_id)
            assert report is not None
            await duplicates.unmerge_report(db, report, user=await db.get(User, user_id))
            await db.commit()

    await asyncio.wait_for(run(), timeout=10)

    async with sessions() as db:
        for card_id in (a_id, b_id):
            card = await db.get(Incident, card_id)
            assert card is not None and card.kp_front_status == "same"
            assert card.kp_front_handoff_sent is not None
            assert card.kp_front_handoff_sent["source_id"] == str(card_id)
            rows = (await db.scalars(select(JournalEntry).where(JournalEntry.incident_id == card_id))).all()
            assert len([r for r in rows if (r.data or {}).get("action") == "kp_front_handoff"]) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("into_a_third", [False, True])
async def test_a_retry_after_trennen_does_not_name_the_alarm_that_left(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    test_incident: Incident,
    front: StubFront,
    into_a_third: bool,
):
    """Alarm D merged into A, A's send lost before KP Front, D separated: A is no report of D's.
    Neither is it one when A is merged into a card with an open send of its own."""
    alarm = await _card(db_session, test_incident, "Alarm", source="divera", source_ref="777")
    held = {("divera", "777"): str(uuid4())}
    await _merge(editor_client, alarm, test_incident)
    assert (await editor_client.get(_url(test_incident))).json()["alarm"]["upstream_id"] == "777"
    await _send_lost(editor_client, front, test_incident, arrives=False)
    await _unmerge(editor_client, alarm)
    card = test_incident
    if into_a_third:
        card = await _card(db_session, test_incident, "Rauch im Treppenhaus")
        await _send_lost(editor_client, front, card, arrives=False)
        await _merge(editor_client, test_incident, card)

    front.answer = _joins(front, held)
    sent = await _send(editor_client, card)
    assert (sent.status_code, sent.json()["created"]) == (200, True)
    assert json.loads(front.requests[-1].content)["upstream_source"] != "divera"


@pytest.mark.asyncio
async def test_an_alarm_merged_in_again_does_not_hide_a_try_without_it(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    """A was tried with alarm D, then without – that try arrived –, then D came back: only A's own
    reference finds its Einsatz, so an open send with an alarm yields to it."""
    alarm = await _card(db_session, test_incident, "Alarm", source="divera", source_ref="777")
    survivor = await _card(db_session, test_incident, "Rauch im Treppenhaus", source="divera", source_ref="888")
    await _send_lost(editor_client, front, survivor, arrives=False)
    await _merge(editor_client, alarm, test_incident)
    await _send_lost(editor_client, front, test_incident, arrives=False)
    await _unmerge(editor_client, alarm)
    await _send_lost(editor_client, front, test_incident)
    await _merge(editor_client, alarm, test_incident)
    await _merge(editor_client, test_incident, survivor)
    front.answer = _joins(front, {})
    assert (await _send(editor_client, survivor)).json()["created"] is False


# A correction whose answer never came.


async def _corrected_and_lost(
    client: AsyncClient, db_session: AsyncSession, front: StubFront, card: Incident
) -> tuple[str, str]:
    """Hand the card over, correct its address, lose the answer, set the address back; (old, new)."""
    assert (await _send(client, card)).json()["created"] is True
    old, new = str(card.location_address), "Hauptstrasse 12, 4104 Oberwil"
    await _moved(db_session, card, new)
    await _send_lost(client, front, card)
    await _moved(db_session, card, old)
    return old, new


@pytest.mark.asyncio
async def test_an_address_set_back_after_a_lost_correction_goes_again(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    """KP Front may offer the new address to its crew: only another send withdraws it."""
    old, new = await _corrected_and_lost(editor_client, db_session, front, test_incident)

    assert await _status(editor_client, test_incident) == "changed"
    shown = (await editor_client.get(_url(test_incident))).json()
    assert (shown["sent"], shown["correction"]) == ("changed", True)
    # The confirm names what it takes back.
    assert (shown["previous"]["address"], shown["alarm"]["address"]) == (new, old)

    sent = await _send(editor_client, test_incident)
    assert (sent.status_code, sent.json()["corrected"]) == (200, True)
    assert json.loads(front.requests[-1].content)["address"] == old
    # KP Front confirms no correction, this one neither; and nothing is left to send.
    assert await _status(editor_client, test_incident) == "correction_unconfirmed"
    assert (await _send(editor_client, test_incident)).json()["created"] is None
    rows = (await db_session.scalars(select(JournalEntry).where(JournalEntry.incident_id == test_incident.id))).all()
    corrections = [r.data for r in rows if (r.data or {}).get("correction_to")]
    assert [(c["correction_from"], c["correction_to"]) for c in corrections] == [(new, old)]


@pytest.mark.asyncio
async def test_a_refused_correction_leaves_nothing_open(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    """A definite 4xx: KP Front stored no offer. What it heard by radio before still counts."""
    assert (await _send(editor_client, test_incident)).json()["created"] is True
    old = test_incident.location_address
    assert (await _by_radio(editor_client, test_incident)).json()["kp_front_status"] == "radio"
    await _moved(db_session, test_incident)
    front.answer = lambda _request: httpx.Response(422, json={"detail": "nope"})
    assert (await _send(editor_client, test_incident)).status_code == 502
    front.answer = None
    await _moved(db_session, test_incident, old)
    assert await _status(editor_client, test_incident) == "radio"
    assert (await editor_client.get(_url(test_incident))).json()["correction"] is False

    # … but the refusal of a retry says nothing about the lost correction before it.
    await _moved(db_session, test_incident)
    await _send_lost(editor_client, front, test_incident)
    front.answer = lambda _request: httpx.Response(403, json={"detail": "nope"})
    assert (await _send(editor_client, test_incident)).status_code == 502
    await _moved(db_session, test_incident, old)
    assert (await editor_client.get(_url(test_incident))).json()["correction"] is True


@pytest.mark.asyncio
async def test_a_lost_correction_outdates_what_was_said_by_radio_before_it(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, front: StubFront
):
    assert (await _send(editor_client, test_incident)).json()["created"] is True
    old = test_incident.location_address
    assert (await _by_radio(editor_client, test_incident)).json()["kp_front_status"] == "radio"
    await _moved(db_session, test_incident)
    await _send_lost(editor_client, front, test_incident)
    await _moved(db_session, test_incident, old)
    assert await _status(editor_client, test_incident) == "changed"
    # Read out after the lost send, it is what KP Front heard last.
    assert (await _by_radio(editor_client, test_incident)).json()["kp_front_status"] == "radio"


@pytest.mark.asyncio
@pytest.mark.usefixtures("real_commits")
async def test_an_answer_settles_only_the_correction_it_carried(
    test_engine, front: StubFront, monkeypatch: pytest.MonkeyPatch
):
    """Correction 1 is out while correction 2 is sent and lost; then the answer of 1 arrives."""
    sessions = async_sessionmaker(test_engine, expire_on_commit=False)
    user_id, _event_id, card_id, _ = await _two_cards(sessions)
    arrived, release = asyncio.Event(), asyncio.Event()

    async def reply(request: httpx.Request) -> httpx.Response:
        address = json.loads(request.content)["address"]
        response = front(request)
        if address == "Testweg 2":
            arrived.set()
            await release.wait()
        if address == "Testweg 3":
            raise httpx.ReadTimeout("answer lost", request=request)
        return response

    monkeypatch.setattr(kp_front_handoff, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(reply)))
    request = Request({"type": "http", "headers": [], "client": ("127.0.0.1", 0)})

    async def send(address: str) -> None:
        async with sessions() as db:
            user, card = await db.get(User, user_id), await db.get(Incident, card_id)
            assert user is not None and card is not None
            card.location_address = address
            await db.commit()
            fingerprint = (await kp_front_handoff.preview(db, card)).fingerprint
            await kp_front_handoff.hand_over(db, card_id, fingerprint, user, request)
            await db.commit()

    async def run() -> None:
        await send("Testweg 1")
        first = asyncio.create_task(send("Testweg 2"))
        await arrived.wait()
        with pytest.raises(DomainError):
            await send("Testweg 3")
        release.set()
        await first

    await asyncio.wait_for(run(), timeout=10)
    async with sessions() as db:
        card = await db.get(Incident, card_id)
        assert card is not None
        card.location_address = "Testweg 2"
        shown = await kp_front_handoff.preview(db, card)
        assert (shown.sent, shown.correction) == ("changed", True)
        assert shown.previous is not None and shown.previous.address == "Testweg 3"
