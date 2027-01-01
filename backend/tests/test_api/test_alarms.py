"""Tests for the generic (provider-neutral) alarm intake API.

Covers POST /api/alarms:
- Shared-secret authentication (fail-closed, query param and header)
- Alarm creation and pool storage with source/source_id provenance
- Idempotent deduplication by (source, source_id)
- Reserved source slugs and payload validation
- Auto-attach behavior (same core as the Divera webhook)
- Divera webhook regression: rows now carry source="divera"
"""

import json
from datetime import UTC, datetime
from unittest.mock import AsyncMock, patch
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import DiveraEmergency, Event, Incident, Setting
from app.schemas.alarms import AlarmIn
from app.services.divera_poller import divera_poller

SECRET = "test_secret"


@pytest_asyncio.fixture
async def webhook_secret(db_session: AsyncSession) -> str:
    """Configure the shared webhook secret."""
    db_session.add(Setting(key="alarm_webhook_secret", value=SECRET))
    await db_session.commit()
    return SECRET


@pytest_asyncio.fixture
async def auto_attach_event(db_session: AsyncSession) -> Event:
    """Active real event with auto-attach enabled."""
    event = Event(
        id=uuid4(),
        name="Unwetter Testdorf",
        training_flag=False,
        auto_attach_divera=True,
        created_at=datetime.now(UTC),
    )
    db_session.add(event)
    await db_session.commit()
    await db_session.refresh(event)
    return event


def alarm_payload(**overrides) -> dict:
    payload = {
        "source": "leitstelle",
        "source_id": "A-2026-001",
        "title": "FEUER Dachstockbrand",
        "text": "Starke Rauchentwicklung, Person im Gebäude vermutet",
        "address": "Hauptstrasse 12, 4410 Liestal",
        "lat": 47.4839,
        "lng": 7.7347,
        "number": "E-501",
    }
    payload.update(overrides)
    return payload


def _post(client: AsyncClient, payload: dict, secret: str | None = SECRET, header: bool = False):
    if secret is None:
        return client.post("/api/alarms", json=payload)
    if header:
        return client.post("/api/alarms", json=payload, headers={"X-Webhook-Secret": secret})
    return client.post(f"/api/alarms?secret={secret}", json=payload)


# ============================================
# Authentication
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_alarm_fails_closed_without_configured_secret(client: AsyncClient):
    """No alarm_webhook_secret in settings -> always 403. The Divera adapter now matches."""
    response = await _post(client, alarm_payload())
    assert response.status_code == 403
    assert response.json()["code"] == "alarm_webhook_secret_invalid"


@pytest.mark.asyncio
@pytest.mark.api
async def test_alarm_rejects_missing_secret(client: AsyncClient, webhook_secret: str):
    response = await _post(client, alarm_payload(), secret=None)
    assert response.status_code == 403


@pytest.mark.asyncio
@pytest.mark.api
async def test_alarm_rejects_wrong_secret(client: AsyncClient, webhook_secret: str):
    response = await _post(client, alarm_payload(), secret="wrong")
    assert response.status_code == 403
    assert response.json()["code"] == "alarm_webhook_secret_invalid"


@pytest.mark.asyncio
@pytest.mark.api
async def test_alarm_rejects_a_non_ascii_secret_like_any_wrong_one(client: AsyncClient, webhook_secret: str):
    """compare_digest raises on a non-ASCII str – that was a 500 for the relay, not the 403."""
    response = await _post(client, alarm_payload(), secret="geheim-ä")
    assert response.status_code == 403


@pytest.mark.asyncio
@pytest.mark.api
async def test_alarm_accepts_secret_via_header(client: AsyncClient, webhook_secret: str):
    with patch("app.api.alarms.broadcast_emergency_received", new_callable=AsyncMock):
        response = await _post(client, alarm_payload(), header=True)
    assert response.status_code == 200
    assert response.json()["created"] is True


@pytest.mark.asyncio
@pytest.mark.api
async def test_alarm_accepts_secret_from_env_without_any_db_setting(client: AsyncClient):
    """ALARM_WEBHOOK_SECRET alone is enough — no settings row required.

    This is what makes a deployment provisionable purely from .env, instead of booting once
    and reading the auto-generated secret back out of the database with SQL.
    """
    with (
        patch("app.config.settings.alarm_webhook_secret", "from_env"),
        patch("app.api.alarms.broadcast_emergency_received", new_callable=AsyncMock),
    ):
        response = await _post(client, alarm_payload(), secret="from_env")
    assert response.status_code == 200
    assert response.json()["created"] is True


@pytest.mark.asyncio
@pytest.mark.api
async def test_alarm_env_secret_wins_over_db_setting(client: AsyncClient, webhook_secret: str):
    """With both configured the env value is authoritative and the DB one stops working."""
    with patch("app.config.settings.alarm_webhook_secret", "from_env"):
        stale = await _post(client, alarm_payload(), secret=webhook_secret)
        assert stale.status_code == 403

        with patch("app.api.alarms.broadcast_emergency_received", new_callable=AsyncMock):
            fresh = await _post(client, alarm_payload(), secret="from_env")
    assert fresh.status_code == 200


@pytest.mark.asyncio
@pytest.mark.api
async def test_alarm_falls_back_to_db_when_env_unset(client: AsyncClient, webhook_secret: str):
    """Empty env keeps the existing DB behaviour — the default for every current deployment."""
    with (
        patch("app.config.settings.alarm_webhook_secret", ""),
        patch("app.api.alarms.broadcast_emergency_received", new_callable=AsyncMock),
    ):
        response = await _post(client, alarm_payload(), secret=webhook_secret)
    assert response.status_code == 200
    assert response.json()["created"] is True


# ============================================
# Creation and pool storage
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_alarm_created_and_stored_with_provenance(
    client: AsyncClient, db_session: AsyncSession, webhook_secret: str
):
    with patch("app.api.alarms.broadcast_emergency_received", new_callable=AsyncMock):
        response = await _post(client, alarm_payload())

    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "ok"
    assert data["created"] is True
    assert data["auto_attached_incident_id"] is None  # no auto-attach event

    row = (
        await db_session.execute(select(DiveraEmergency).where(DiveraEmergency.id == data["emergency_id"]))
    ).scalar_one()
    assert row.source == "leitstelle"
    assert row.source_id == "A-2026-001"
    assert row.divera_id is None
    assert row.divera_number == "E-501"
    assert row.title == "FEUER Dachstockbrand"
    assert row.address == "Hauptstrasse 12, 4410 Liestal"
    assert float(row.latitude) == pytest.approx(47.4839)
    assert float(row.longitude) == pytest.approx(7.7347)
    assert row.is_training is False
    assert row.raw_payload_json["source"] == "leitstelle"


@pytest.mark.asyncio
@pytest.mark.api
async def test_alarm_minimal_payload(client: AsyncClient, db_session: AsyncSession, webhook_secret: str):
    """Only a title is required; source defaults to "webhook"."""
    with patch("app.api.alarms.broadcast_emergency_received", new_callable=AsyncMock):
        response = await _post(client, {"title": "Wassereinbruch Keller"})

    assert response.status_code == 200
    data = response.json()
    row = (
        await db_session.execute(select(DiveraEmergency).where(DiveraEmergency.id == data["emergency_id"]))
    ).scalar_one()
    assert row.source == "webhook"
    assert row.source_id is None
    assert row.divera_id is None


@pytest.mark.asyncio
@pytest.mark.api
async def test_alarm_listed_in_pool(client: AsyncClient, webhook_secret: str, test_editor):
    """Generic alarms appear in the existing pool listing with their source."""
    with patch("app.api.alarms.broadcast_emergency_received", new_callable=AsyncMock):
        response = await _post(client, alarm_payload())
    assert response.status_code == 200

    login = await client.post("/api/auth/login", data={"username": "fixture_editor", "password": "testpassword1234"})
    assert login.status_code == 200

    listing = await client.get("/api/divera/emergencies")
    assert listing.status_code == 200
    emergencies = listing.json()["emergencies"]
    assert len(emergencies) == 1
    assert emergencies[0]["source"] == "leitstelle"
    assert emergencies[0]["source_id"] == "A-2026-001"
    assert emergencies[0]["divera_id"] is None


# ============================================
# Deduplication
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_alarm_redelivery_is_deduplicated(client: AsyncClient, db_session: AsyncSession, webhook_secret: str):
    with patch("app.api.alarms.broadcast_emergency_received", new_callable=AsyncMock):
        first = await _post(client, alarm_payload())
        second = await _post(client, alarm_payload(title="FEUER Dachstockbrand (Update)"))

    assert first.status_code == 200
    assert second.status_code == 200
    assert first.json()["created"] is True
    assert second.json()["created"] is False
    assert second.json()["emergency_id"] == first.json()["emergency_id"]

    count = (await db_session.execute(select(func.count()).select_from(DiveraEmergency))).scalar_one()
    assert count == 1


@pytest.mark.asyncio
@pytest.mark.api
async def test_same_source_id_different_source_creates_both(
    client: AsyncClient, db_session: AsyncSession, webhook_secret: str
):
    """source_id is only unique per source — two senders may reuse ids."""
    with patch("app.api.alarms.broadcast_emergency_received", new_callable=AsyncMock):
        first = await _post(client, alarm_payload(source="leitstelle"))
        second = await _post(client, alarm_payload(source="alamos"))

    assert first.json()["created"] is True
    assert second.json()["created"] is True

    count = (await db_session.execute(select(func.count()).select_from(DiveraEmergency))).scalar_one()
    assert count == 2


@pytest.mark.asyncio
@pytest.mark.api
async def test_alarm_without_source_id_always_creates(
    client: AsyncClient, db_session: AsyncSession, webhook_secret: str
):
    with patch("app.api.alarms.broadcast_emergency_received", new_callable=AsyncMock):
        first = await _post(client, {"title": "Sturmschaden Baum"})
        second = await _post(client, {"title": "Sturmschaden Baum"})

    assert first.json()["created"] is True
    assert second.json()["created"] is True

    count = (await db_session.execute(select(func.count()).select_from(DiveraEmergency))).scalar_one()
    assert count == 2


# ============================================
# Validation
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
@pytest.mark.parametrize("reserved", ["divera", "operator", "intake", "training", "manual", "migrated"])
async def test_alarm_rejects_reserved_sources(client: AsyncClient, webhook_secret: str, reserved: str):
    response = await _post(client, alarm_payload(source=reserved))
    assert response.status_code == 422


@pytest.mark.asyncio
@pytest.mark.api
@pytest.mark.parametrize("bad_slug", ["Leitstelle", "leit stelle", "-leading", "ölwehr", ""])
async def test_alarm_rejects_invalid_source_slug(client: AsyncClient, webhook_secret: str, bad_slug: str):
    response = await _post(client, alarm_payload(source=bad_slug))
    assert response.status_code == 422


@pytest.mark.asyncio
@pytest.mark.api
async def test_alarm_rejects_missing_title(client: AsyncClient, webhook_secret: str):
    response = await _post(client, {"source": "leitstelle"})
    assert response.status_code == 422


@pytest.mark.asyncio
@pytest.mark.api
async def test_alarm_rejects_lat_without_lng(client: AsyncClient, webhook_secret: str):
    payload = alarm_payload()
    payload.pop("lng")
    response = await _post(client, payload)
    assert response.status_code == 422


@pytest.mark.asyncio
@pytest.mark.api
@pytest.mark.parametrize(
    "position",
    [
        "1267000.0, 2608000.0",
        "91.0, 7.7",
        "47.5, 200.0",
        "NaN, 7.5",
        "Infinity, 7.5",
        '"", 7.5',
        '"unbekannt", ""',
        "true, 7.5",
    ],
)
@pytest.mark.parametrize("door", ["alarms", "divera", "firehub"])
async def test_a_position_that_is_not_wgs84_costs_no_alarm(
    client: AsyncClient, db_session: AsyncSession, webhook_secret: str, door: str, position: str
):
    """Swiss grid metres were refused (422) and the alarm was lost. It comes in without a position."""
    lat, lng = position.split(", ")
    url, body = {
        "alarms": ("/api/alarms", '{"title": "Brand", "address": "Bachweg 17", %s}'),
        "divera": ("/api/divera/webhook", '{"id": 77, "title": "Brand", "address": "Bachweg 17", %s}'),
        "firehub": (
            "/api/firehub/webhook",
            '{"operation": {"opsID": 77, "title": "Brand", "street": "Bachweg 17", %s}, "trigger": {"action": "start"}}',
        ),
    }[door]
    # by hand: `json=` refuses NaN, a sender's JSON does not
    response = await client.post(
        url,
        params={"secret": webhook_secret},
        content=body % f'"lat": {lat}, "lng": {lng}',
        headers={"Content-Type": "application/json"},
    )
    assert response.status_code in (200, 201), response.text
    alarm = (await db_session.execute(select(DiveraEmergency))).scalar_one()
    assert (alarm.address, alarm.latitude, alarm.longitude) == ("Bachweg 17", None, None)


@pytest.mark.asyncio
@pytest.mark.api
@pytest.mark.parametrize("door", ["alarms", "divera", "firehub"])
async def test_texts_no_database_stores_cost_no_alarm(
    client: AsyncClient, db_session: AsyncSession, webhook_secret: str, door: str
):
    """A zero byte answered 500 and half an emoji 422, and the alarm was lost."""
    alarm = {"title": "Brand\x00 im \ud83dKeller", "address": "Bachweg\x00 17"}
    url, body = {
        "alarms": ("/api/alarms", {**alarm, "text": "Rauch\x00 \ud83d", "number": "E\x007"}),
        "divera": ("/api/divera/webhook", {**alarm, "id": 77, "text": "Rauch\x00 \ud83d", "number": "E\x007"}),
        "firehub": (
            "/api/firehub/webhook",
            {
                "operation": {"opsID": 77, "title": alarm["title"], "street": alarm["address"]},
                "trigger": {"action": "start"},
            },
        ),
    }[door]
    # escaped by hand, as a sender does: httpx cannot encode half an emoji
    response = await client.post(
        url, params={"secret": webhook_secret}, content=json.dumps(body), headers={"Content-Type": "application/json"}
    )
    assert response.status_code in (200, 201), response.text
    alarm_row = (await db_session.execute(select(DiveraEmergency))).scalar_one()
    assert (alarm_row.title, alarm_row.address) == ("Brand im Keller", "Bachweg 17")


def test_an_identity_or_a_position_is_never_cleaned():
    """«1<zero byte>2» is not alarm 12, and «4<zero byte>7» is not 47 degrees."""
    alarm = AlarmIn(
        title="Brand", source_id="A\x00B", upstream_source="divera", upstream_id="1\x002", lat="4\x007", lng=7
    )
    assert (alarm.source_id, alarm.upstream_id, alarm.lat, alarm.lng) == ("A\x00B", "1\x002", None, None)


def test_a_polled_alarm_with_a_text_no_database_stores_is_kept():
    item = {"id": 77, "title": "Brand\x00", "text": "Rauch \ud83d", "address": "Bachweg 17", "vehicle": ["TLF\x00"]}
    [alarm] = divera_poller._parse_alarms_response({"success": True, "data": {"items": {"77": item}}})
    assert (alarm.title, alarm.text, alarm.vehicle) == ("Brand", "Rauch ", ["TLF"])


def test_a_polled_alarm_with_numeric_group_ids_is_kept():
    item = {"id": 77, "title": "Brand", "group": [173543, 173544], "vehicle": [5]}
    [alarm] = divera_poller._parse_alarms_response({"success": True, "data": {"items": {"77": item}}})
    assert (alarm.group, alarm.vehicle) == (["173543", "173544"], ["5"])


def test_a_polled_alarm_with_a_position_that_is_not_wgs84_is_kept():
    item = {"id": 77, "title": "Brand", "address": "Bachweg 17", "lat": 1267000.0, "lng": 2608000.0}
    [alarm] = divera_poller._parse_alarms_response({"success": True, "data": {"items": {"77": item}}})
    assert (alarm.id, alarm.lat, alarm.lng) == (77, None, None)


# ============================================
# Auto-attach (same core as the Divera webhook)
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_alarm_auto_attaches_to_active_event(
    client: AsyncClient, db_session: AsyncSession, webhook_secret: str, auto_attach_event: Event
):
    with patch("app.api.alarms.broadcast_emergency_received", new_callable=AsyncMock):
        response = await _post(client, alarm_payload())

    assert response.status_code == 200
    data = response.json()
    assert data["auto_attached_incident_id"] is not None

    incident = (
        await db_session.execute(select(Incident).where(Incident.id == data["auto_attached_incident_id"]))
    ).scalar_one()
    assert incident.event_id == auto_attach_event.id
    assert incident.title == "FEUER Dachstockbrand"
    # Type and priority inferred by the shared intake core
    assert incident.type == "brandbekaempfung"
    assert incident.priority == "high"
    assert incident.status == "incoming"
    # Alarm provenance flows onto the board card
    assert incident.source == "leitstelle"
    assert incident.source_ref == "A-2026-001"

    row = (
        await db_session.execute(select(DiveraEmergency).where(DiveraEmergency.id == data["emergency_id"]))
    ).scalar_one()
    assert row.attached_to_event_id == auto_attach_event.id
    assert str(row.created_incident_id) == data["auto_attached_incident_id"]


@pytest.mark.asyncio
@pytest.mark.api
async def test_alarm_does_not_attach_to_training_event(
    client: AsyncClient, db_session: AsyncSession, webhook_secret: str
):
    event = Event(
        id=uuid4(),
        name="Übung KP",
        training_flag=True,
        auto_attach_divera=True,
        created_at=datetime.now(UTC),
    )
    db_session.add(event)
    await db_session.commit()

    with patch("app.api.alarms.broadcast_emergency_received", new_callable=AsyncMock):
        response = await _post(client, alarm_payload())

    assert response.status_code == 200
    assert response.json()["auto_attached_incident_id"] is None


@pytest.mark.asyncio
@pytest.mark.api
async def test_alarm_redelivery_acks_attached_incident(
    client: AsyncClient, webhook_secret: str, auto_attach_event: Event
):
    """A redelivered alarm reports the incident its original delivery created."""
    with patch("app.api.alarms.broadcast_emergency_received", new_callable=AsyncMock):
        first = await _post(client, alarm_payload())
        second = await _post(client, alarm_payload())

    assert first.json()["auto_attached_incident_id"] is not None
    assert second.json()["created"] is False
    assert second.json()["auto_attached_incident_id"] == first.json()["auto_attached_incident_id"]


# ============================================
# Divera webhook regression
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_divera_webhook_fails_closed_without_configured_secret(client: AsyncClient):
    """No alarm_webhook_secret configured -> 403, same as POST /api/alarms.

    The Divera adapter used to guard with `if webhook_secret:`, so an empty secret skipped
    the check entirely and the webhook became an unauthenticated board-write endpoint. An
    editor can set the secret to "" through PATCH /api/settings/{key}, so "empty" was not a
    hypothetical state.
    """
    with patch("app.api.divera.broadcast_emergency_received", new_callable=AsyncMock):
        response = await client.post("/api/divera/webhook", json={"id": 424243, "title": "BMA Schulhaus"})
    assert response.status_code == 403


@pytest.mark.asyncio
@pytest.mark.api
async def test_divera_webhook_rejects_wrong_secret(client: AsyncClient, webhook_secret: str):
    """A configured secret must actually be matched."""
    with patch("app.api.divera.broadcast_emergency_received", new_callable=AsyncMock):
        response = await client.post(
            "/api/divera/webhook", json={"id": 424244, "title": "BMA"}, params={"secret": "wrong"}
        )
    assert response.status_code == 403


@pytest.mark.asyncio
@pytest.mark.api
async def test_divera_webhook_accepts_secret_via_header(client: AsyncClient, webhook_secret: str):
    """Both transports Divera can use must keep working."""
    with patch("app.api.divera.broadcast_emergency_received", new_callable=AsyncMock):
        response = await client.post(
            "/api/divera/webhook", json={"id": 424245, "title": "BMA"}, headers={"X-Webhook-Secret": webhook_secret}
        )
    assert response.status_code == 200


@pytest.mark.asyncio
@pytest.mark.api
async def test_divera_webhook_rows_carry_divera_source(
    client: AsyncClient, db_session: AsyncSession, webhook_secret: str
):
    """The Divera adapter now stamps source="divera" / source_id=str(divera id)."""
    with patch("app.api.divera.broadcast_emergency_received", new_callable=AsyncMock):
        response = await client.post(
            "/api/divera/webhook", json={"id": 424242, "title": "BMA Schulhaus"}, params={"secret": webhook_secret}
        )

    assert response.status_code == 200
    row = (await db_session.execute(select(DiveraEmergency).where(DiveraEmergency.divera_id == 424242))).scalar_one()
    assert row.source == "divera"
    assert row.source_id == "424242"


@pytest.mark.asyncio
@pytest.mark.api
async def test_divera_webhook_race_acks_the_winner(client: AsyncClient, db_session: AsyncSession, webhook_secret: str):
    """Two deliveries of one alarm both pass the dedupe lookup; the loser must still get 200.

    The race is staged deterministically: the first delivery is stored, then the lookup is
    made to miss once — exactly what the second of two concurrent requests sees — so the
    insert hits the unique `divera_id`. FireHub and POST /api/alarms ack the winner here; the
    Divera adapter answered 409, which Divera logs as a failed delivery.
    """
    from app.crud import divera as divera_crud

    payload = {"id": 515151, "title": "BMA Altersheim"}
    with patch("app.api.divera.broadcast_emergency_received", new_callable=AsyncMock):
        first = await client.post("/api/divera/webhook", json=payload, params={"secret": webhook_secret})
        assert first.status_code == 200

        real_lookup = divera_crud.get_divera_emergency_by_divera_id
        misses = iter([None])

        async def lookup_that_misses_once(db, divera_id):
            try:
                return next(misses)
            except StopIteration:
                return await real_lookup(db, divera_id)

        with patch.object(divera_crud, "get_divera_emergency_by_divera_id", lookup_that_misses_once):
            second = await client.post("/api/divera/webhook", json=payload, params={"secret": webhook_secret})

    assert second.status_code == 200, second.text
    assert second.json()["message"] == "Duplicate emergency ignored"
    count = await db_session.scalar(
        select(func.count()).select_from(DiveraEmergency).where(DiveraEmergency.divera_id == 515151)
    )
    assert count == 1


@pytest.mark.asyncio
@pytest.mark.api
async def test_manual_attach_carries_provenance(
    client: AsyncClient, db_session: AsyncSession, webhook_secret: str, test_editor
):
    """Manually attaching a generic alarm stamps source/source_ref on the incident."""
    with patch("app.api.alarms.broadcast_emergency_received", new_callable=AsyncMock):
        response = await _post(client, alarm_payload())
    emergency_id = response.json()["emergency_id"]

    event = Event(id=uuid4(), name="Manual Attach Event", training_flag=False, created_at=datetime.now(UTC))
    db_session.add(event)
    await db_session.commit()

    login = await client.post("/api/auth/login", data={"username": "fixture_editor", "password": "testpassword1234"})
    assert login.status_code == 200

    attach = await client.post(f"/api/divera/emergencies/{emergency_id}/attach", json={"event_id": str(event.id)})
    assert attach.status_code == 201
    body = attach.json()
    assert body["source"] == "leitstelle"
    assert body["source_ref"] == "A-2026-001"

    incident = (await db_session.execute(select(Incident).where(Incident.id == body["id"]))).scalar_one()
    assert incident.source == "leitstelle"
    assert incident.source_ref == "A-2026-001"


# ============================================
# Cross-repo payload compatibility (KP Front parity)
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_alarm_accepts_kp_fronts_fields(client: AsyncClient, webhook_secret: str):
    """One payload has to work against both apps.

    `POST /api/alarms` exists in KP Rück and KP Front with the same path and the same
    purpose, and used to take incompatible payloads: Front required `source_id` and accepted
    `type`/`priority`/`started_at`, Rück made `source_id` optional and accepted `number`.
    A relay written against one got a 422 or silent field loss from the other, while the
    reserved-slug lists were kept carefully in sync — so it looked unified and was not.
    """
    response = await _post(
        client,
        alarm_payload(type="brandbekaempfung", priority="high", started_at="2026-08-11T09:00:00Z"),
    )
    assert response.status_code == 200


@pytest.mark.asyncio
@pytest.mark.api
async def test_a_sender_that_classifies_the_alarm_beats_the_keyword_guess(
    client: AsyncClient, db_session: AsyncSession, webhook_secret: str, auto_attach_event
):
    """A Leitstelle that says what kind of call it is knows more than our title matcher.

    "FEUER Dachstockbrand" infers brandbekaempfung/high on its own, so the test asks for the
    opposite of what inference would produce — otherwise it would pass without the hint being
    read at all.
    """
    response = await _post(client, alarm_payload(type="oelwehr", priority="low"))
    assert response.status_code == 200
    incident_id = response.json()["auto_attached_incident_id"]
    assert incident_id is not None, "needs the auto-attach event to reach the incident"

    incident = await db_session.get(Incident, UUID(incident_id))
    assert incident is not None
    assert incident.type == "oelwehr"
    assert incident.priority == "low"


@pytest.mark.asyncio
@pytest.mark.api
async def test_a_nonsense_type_falls_back_to_inference_instead_of_losing_the_alarm(
    client: AsyncClient, db_session: AsyncSession, webhook_secret: str, auto_attach_event
):
    """The hints are hints. A typo in an optional field must not drop an alarm on the floor."""
    response = await _post(client, alarm_payload(type="not_a_real_type", priority="URGENT"))
    assert response.status_code == 200
    incident_id = response.json()["auto_attached_incident_id"]

    incident = await db_session.get(Incident, UUID(incident_id))
    assert incident is not None
    assert incident.type == "brandbekaempfung"  # inferred from "FEUER Dachstockbrand"


@pytest.mark.asyncio
@pytest.mark.api
@pytest.mark.parametrize(
    ("overrides", "title", "description", "pin"),
    [
        # The intake contract takes 255 / 5000; the card holds 200 / 2000 – the card copy is cut,
        # the pool keeps every character.
        ({"title": "A" * 255}, "A" * 199 + "…", None, True),
        ({"text": "W" * 5000}, None, "W" * 1999 + "…", True),
        # Latitude 0 is a coordinate, not a missing one.
        ({"lat": 0.0, "lng": 7.5}, None, None, True),
        # Divera's «no location» is 0, 0: a card without a pin.
        ({"lat": 0.0, "lng": 0.0}, None, None, False),
    ],
    ids=["long-title", "long-text", "zero-latitude", "null-island"],
)
async def test_a_valid_alarm_reaches_the_board(
    client: AsyncClient,
    db_session: AsyncSession,
    webhook_secret: str,
    auto_attach_event,
    overrides: dict,
    title: str | None,
    description: str | None,
    pin: bool,
):
    """Every alarm the contract accepts becomes a card – none sticks in the Alarmeingang."""
    payload = alarm_payload(**overrides)
    response = await _post(client, payload)
    assert response.status_code == 200
    incident_id = response.json()["auto_attached_incident_id"]
    assert incident_id is not None, "the alarm stayed in the pool"

    incident = await db_session.get(Incident, UUID(incident_id))
    assert incident is not None
    assert incident.title == (title or payload["title"])
    assert incident.description == (description or payload["text"])
    if pin:
        assert (float(incident.location_lat), float(incident.location_lng)) == (payload["lat"], payload["lng"])
    else:
        assert incident.location_lat is None and incident.location_lng is None

    row = await db_session.get(DiveraEmergency, UUID(response.json()["emergency_id"]))
    assert row is not None
    assert (row.title, row.text) == (payload["title"], payload["text"])


# ============================================
# An Einsatz opened by hand in KP Front
# ============================================

FRONT = {"source": "kp-front", "source_id": "4f1c0a52-0000-4000-8000-000000000001", "number": None}


async def _deliver(client: AsyncClient, **overrides) -> dict:
    with patch("app.api.alarms.broadcast_emergency_received", new_callable=AsyncMock):
        response = await _post(client, alarm_payload(**FRONT | overrides))
    assert response.status_code == 200, response.text
    return response.json()


@pytest.mark.asyncio
@pytest.mark.api
@pytest.mark.parametrize("source", ["kp-front", "leitstelle"])
async def test_only_kp_fronts_repeat_offers_its_new_address(
    client: AsyncClient, db_session: AsyncSession, webhook_secret: str, auto_attach_event: Event, source: str
):
    first = await _deliver(client, source=source)
    again = await _deliver(client, source=source, address="Hauptstrasse 21, 4410 Liestal", lat=47.49, lng=7.74)
    assert (first["created"], again["created"]) == (True, False)
    card = (await db_session.scalars(select(Incident).execution_options(populate_existing=True))).one()
    assert card.location_address == "Hauptstrasse 12, 4410 Liestal"
    assert card.new_address == ("Hauptstrasse 21, 4410 Liestal" if source == "kp-front" else None)
    # …and back: the offer is withdrawn
    await _deliver(client, source=source)
    await db_session.refresh(card)
    assert card.new_address is None


@pytest.mark.asyncio
@pytest.mark.api
@pytest.mark.parametrize("hidden", [False, True])
async def test_the_alarm_it_names_gets_no_second_card(
    client: AsyncClient, db_session: AsyncSession, webhook_secret: str, auto_attach_event: Event, hidden: bool
):
    alarm = DiveraEmergency(
        divera_id=4711, source="divera", source_id="4711", title="Wasser", raw_payload_json={}, is_archived=hidden
    )
    db_session.add(alarm)
    await db_session.commit()
    ack = await _deliver(client, upstream_source="divera", upstream_id="4711")
    # an alarm somebody hid from the pool would show the call to nobody
    assert ack["created"] is hidden
    assert (ack["emergency_id"] == str(alarm.id)) is not hidden


@pytest.mark.asyncio
@pytest.mark.api
@pytest.mark.parametrize("front_first", [True, False])
async def test_the_same_call_from_divera_is_flagged_in_both_orders(
    client: AsyncClient, db_session: AsyncSession, webhook_secret: str, auto_attach_event: Event, front_first: bool
):
    async def divera() -> None:
        body = {"id": 4711, "title": "Wasser im Keller", "address": "Hauptstr. 12, Liestal"}
        with patch("app.api.divera.broadcast_emergency_received", new_callable=AsyncMock):
            assert (await client.post(f"/api/divera/webhook?secret={SECRET}", json=body)).status_code == 200

    if front_first:
        await _deliver(client)
        await divera()
    else:
        await divera()
        await _deliver(client)
    cards = {c.source: c for c in (await db_session.scalars(select(Incident))).all()}
    first, second = (cards["kp-front"], cards["divera"]) if front_first else (cards["divera"], cards["kp-front"])
    assert second.possible_duplicate_of_id == first.id
    assert first.possible_duplicate_of_id is None


@pytest.mark.asyncio
@pytest.mark.api
async def test_another_senders_upstream_pair_never_swallows_its_alarm(
    client: AsyncClient, db_session: AsyncSession, webhook_secret: str
):
    db_session.add(DiveraEmergency(divera_id=4711, source="divera", source_id="4711", title="W", raw_payload_json={}))
    await db_session.commit()
    ack = await _deliver(client, source="leitstelle", upstream_source="divera", upstream_id="4711")
    assert ack["created"] is True
