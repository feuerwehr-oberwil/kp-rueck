"""Tests for Divera 24/7 webhook integration API endpoints.

Tests cover:
- Webhook reception (shared webhook secret required)
- Emergency listing and filtering
- Emergency attachment to events
- Bulk attachment
- Emergency archival
- Permission enforcement (editor vs viewer)
"""

from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, patch
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.database import AppSession
from app.models import DiveraEmergency, Event, Incident, Setting
from app.schemas import DiveraWebhookPayload
from app.services import divera_poller

WEBHOOK_SECRET = "test_secret"


@pytest_asyncio.fixture
async def webhook_secret(db_session: AsyncSession) -> str:
    """Configure the shared inbound-alarm secret.

    The webhook fails closed when none is configured, so every test that expects a
    successful delivery has to set one and present it.
    """
    db_session.add(Setting(key="alarm_webhook_secret", value=WEBHOOK_SECRET))
    await db_session.commit()
    return WEBHOOK_SECRET


@pytest_asyncio.fixture
async def test_emergency(db_session: AsyncSession) -> DiveraEmergency:
    """Create a test Divera emergency."""
    emergency = DiveraEmergency(
        id=uuid4(),
        divera_id=12345,
        divera_number="E-2024-001",
        title="FEUER Wohnungsbrand",
        text="Brand in Mehrfamilienhaus, 3. OG",
        address="Musterstraße 42, 4000 Basel",
        latitude="47.5596",
        longitude="7.5886",
        received_at=datetime.now(UTC),
        is_archived=False,
    )
    db_session.add(emergency)
    await db_session.commit()
    await db_session.refresh(emergency)
    return emergency


# ============================================
# Webhook Tests (No Auth Required)
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_webhook_receive_success(client: AsyncClient, webhook_secret: str):
    """Test receiving a Divera webhook successfully.

    Note: Webhook endpoint does not require authentication.
    """
    webhook_payload = {
        "id": 67890,
        "number": "E-2024-002",
        "title": "THL-VERKEHR Unfall",
        "text": "VU mit eingeklemmter Person",
        "address": "Hauptstraße 1, 4000 Basel",
        "lat": 47.5596,
        "lng": 7.5886,
        "ts_create": 1700000000,
        "cluster": ["Gruppe A"],
        "vehicle": ["TLF", "DLK"],
    }

    # Mock the WebSocket broadcast
    with patch("app.api.divera.broadcast_emergency_received", new_callable=AsyncMock):
        response = await client.post("/api/divera/webhook", json=webhook_payload, params={"secret": webhook_secret})
        assert response.status_code == 200
        data = response.json()
        assert data["status"] == "ok"
        assert "emergency_id" in data


@pytest.mark.asyncio
@pytest.mark.api
async def test_webhook_duplicate_ignored(client: AsyncClient, test_emergency: DiveraEmergency, webhook_secret: str):
    """Test that duplicate webhooks are ignored."""
    # Send webhook with same divera_id as existing emergency
    webhook_payload = {
        "id": test_emergency.divera_id,  # Same ID as existing
        "title": "Duplicate test",
    }

    response = await client.post("/api/divera/webhook", json=webhook_payload, params={"secret": webhook_secret})
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "ok"
    assert "Duplicate" in data["message"]


@pytest.mark.asyncio
@pytest.mark.api
async def test_webhook_minimal_payload(client: AsyncClient, webhook_secret: str):
    """Test webhook with minimal required fields."""
    webhook_payload = {
        "id": 99999,
        "title": "Minimal Emergency",
    }

    with patch("app.api.divera.broadcast_emergency_received", new_callable=AsyncMock):
        response = await client.post("/api/divera/webhook", json=webhook_payload, params={"secret": webhook_secret})
        assert response.status_code == 200


@pytest.mark.asyncio
@pytest.mark.api
async def test_webhook_full_payload(client: AsyncClient, webhook_secret: str):
    """Test webhook with all fields populated."""
    webhook_payload = {
        "id": 11111,
        "number": "E-2024-100",
        "title": "BMA Schulhaus Gymnasium",
        "text": "Automatische Brandmeldung aus Bereich Aula",
        "address": "Schulweg 5, 4000 Basel",
        "lat": 47.5600,
        "lng": 7.5900,
        "ts_create": 1700000000,
        "ts_update": 1700000100,
        "cluster": ["Löschzug 1", "Löschzug 2"],
        "group": ["Gruppenführer", "Atemschutz"],
        "vehicle": ["TLF", "DLK", "MTW"],
    }

    with patch("app.api.divera.broadcast_emergency_received", new_callable=AsyncMock):
        response = await client.post("/api/divera/webhook", json=webhook_payload, params={"secret": webhook_secret})
        assert response.status_code == 200
        data = response.json()
        assert data["status"] == "ok"


# ============================================
# List Emergencies Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_emergencies_requires_auth(client: AsyncClient):
    """Test that listing emergencies requires authentication."""
    response = await client.get("/api/divera/emergencies")
    assert response.status_code == 401


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_emergencies_success(editor_client: AsyncClient, test_emergency: DiveraEmergency):
    """Test listing emergencies successfully."""
    response = await editor_client.get("/api/divera/emergencies")
    assert response.status_code == 200
    data = response.json()

    assert "emergencies" in data
    assert "total" in data
    assert "unattached_count" in data
    assert len(data["emergencies"]) >= 1


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_emergencies_viewer_can_read(viewer_client: AsyncClient, test_emergency: DiveraEmergency):
    """Test that viewers can list emergencies."""
    response = await viewer_client.get("/api/divera/emergencies")
    assert response.status_code == 200


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_emergencies_filter_unattached(editor_client: AsyncClient, test_emergency: DiveraEmergency):
    """Test filtering to only unattached emergencies."""
    response = await editor_client.get("/api/divera/emergencies?attached=false")
    assert response.status_code == 200
    data = response.json()

    # All returned should be unattached
    for emergency in data["emergencies"]:
        assert emergency["attached_to_event_id"] is None


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_emergencies_pagination(
    editor_client: AsyncClient, db_session: AsyncSession, test_emergency: DiveraEmergency
):
    """Test emergencies pagination."""
    # Create multiple emergencies
    for i in range(5):
        emergency = DiveraEmergency(
            id=uuid4(),
            divera_id=20000 + i,
            title=f"Test Emergency {i}",
            received_at=datetime.now(UTC),
            is_archived=False,
        )
        db_session.add(emergency)
    await db_session.commit()

    # Test pagination
    response = await editor_client.get("/api/divera/emergencies?skip=0&limit=3")
    assert response.status_code == 200
    data = response.json()
    assert len(data["emergencies"]) <= 3


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_emergencies_exclude_archived(editor_client: AsyncClient, db_session: AsyncSession):
    """Test that archived emergencies are excluded by default."""
    # Create an archived emergency
    archived_emergency = DiveraEmergency(
        id=uuid4(),
        divera_id=30000,
        title="Archived Emergency",
        received_at=datetime.now(UTC),
        is_archived=True,
    )
    db_session.add(archived_emergency)
    await db_session.commit()

    response = await editor_client.get("/api/divera/emergencies")
    assert response.status_code == 200
    data = response.json()

    # Archived should not be in results
    emergency_ids = [e["id"] for e in data["emergencies"]]
    assert str(archived_emergency.id) not in emergency_ids


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_emergencies_include_archived(editor_client: AsyncClient, db_session: AsyncSession):
    """Test including archived emergencies when requested."""
    # Create an archived emergency
    archived_emergency = DiveraEmergency(
        id=uuid4(),
        divera_id=30001,
        title="Archived Emergency Include",
        received_at=datetime.now(UTC),
        is_archived=True,
    )
    db_session.add(archived_emergency)
    await db_session.commit()
    await db_session.refresh(archived_emergency)

    response = await editor_client.get("/api/divera/emergencies?include_archived=true")
    assert response.status_code == 200
    data = response.json()

    # Archived should be in results
    emergency_ids = [e["id"] for e in data["emergencies"]]
    assert str(archived_emergency.id) in emergency_ids


# ============================================
# Get Emergency Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_get_emergency_requires_auth(client: AsyncClient, test_emergency: DiveraEmergency):
    """Test that getting emergency requires authentication."""
    response = await client.get(f"/api/divera/emergencies/{test_emergency.id}")
    assert response.status_code == 401


@pytest.mark.asyncio
@pytest.mark.api
async def test_get_emergency_success(editor_client: AsyncClient, test_emergency: DiveraEmergency):
    """Test getting a single emergency."""
    response = await editor_client.get(f"/api/divera/emergencies/{test_emergency.id}")
    assert response.status_code == 200
    data = response.json()

    assert data["id"] == str(test_emergency.id)
    assert data["title"] == test_emergency.title
    assert data["divera_id"] == test_emergency.divera_id


@pytest.mark.asyncio
@pytest.mark.api
async def test_get_emergency_not_found(editor_client: AsyncClient):
    """Test getting a non-existent emergency."""
    response = await editor_client.get(f"/api/divera/emergencies/{uuid4()}")
    assert response.status_code == 404


@pytest.mark.asyncio
@pytest.mark.api
async def test_get_emergency_viewer_can_read(viewer_client: AsyncClient, test_emergency: DiveraEmergency):
    """Test that viewers can get emergency details."""
    response = await viewer_client.get(f"/api/divera/emergencies/{test_emergency.id}")
    assert response.status_code == 200


# ============================================
# Attach Emergency Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_attach_emergency_requires_auth(client: AsyncClient, test_emergency: DiveraEmergency, test_event: Event):
    """Test that attaching emergency requires authentication."""
    response = await client.post(
        f"/api/divera/emergencies/{test_emergency.id}/attach",
        json={"event_id": str(test_event.id)},
    )
    assert response.status_code == 401


@pytest.mark.asyncio
@pytest.mark.api
async def test_attach_emergency_success(editor_client: AsyncClient, test_emergency: DiveraEmergency, test_event: Event):
    """Test successfully attaching an emergency to an event."""
    # Mock WebSocket broadcast
    with patch("app.api.divera.broadcast_incident_update", new_callable=AsyncMock):
        response = await editor_client.post(
            f"/api/divera/emergencies/{test_emergency.id}/attach",
            json={"event_id": str(test_event.id)},
        )
        assert response.status_code == 201
        data = response.json()

        # Should return created incident
        assert "id" in data
        assert data["title"] == test_emergency.title
        assert data["event_id"] == str(test_event.id)


@pytest.mark.asyncio
@pytest.mark.api
async def test_attaching_a_real_alarm_by_hand_stops_the_simulated_drives(
    editor_client: AsyncClient, test_emergency: DiveraEmergency, test_event: Event
):
    """Reality preempts the drill on every attach path, not only the automatic one: a simulated
    drive would keep masking where the real vehicle is."""
    from app.services.gps_simulation import SimulatedDrive, gps_simulation

    await gps_simulation.start(
        SimulatedDrive(
            vehicle_id=uuid4(),
            vehicle_name="TLF",
            start_lat=47.5164,
            start_lng=7.5618,
            target_lat=47.5180,
            target_lng=7.5559,
            target_label="Übungsweg 1",
            kind="incident",
            cruise_kmh=40.0,
            started_at=datetime.now(UTC),
        )
    )
    try:
        response = await editor_client.post(
            f"/api/divera/emergencies/{test_emergency.id}/attach", json={"event_id": str(test_event.id)}
        )
        assert response.status_code == 201
        assert gps_simulation.list_drives() == []
    finally:
        await gps_simulation.stop()


@pytest.mark.asyncio
@pytest.mark.api
async def test_attach_emergency_not_found(editor_client: AsyncClient, test_event: Event):
    """Test attaching non-existent emergency."""
    response = await editor_client.post(
        f"/api/divera/emergencies/{uuid4()}/attach",
        json={"event_id": str(test_event.id)},
    )
    assert response.status_code == 404


@pytest.mark.asyncio
@pytest.mark.api
async def test_attach_emergency_event_not_found(editor_client: AsyncClient, test_emergency: DiveraEmergency):
    """Test attaching to non-existent event."""
    response = await editor_client.post(
        f"/api/divera/emergencies/{test_emergency.id}/attach",
        json={"event_id": str(uuid4())},
    )
    assert response.status_code == 404


@pytest.mark.asyncio
@pytest.mark.api
async def test_attach_emergency_already_attached(
    editor_client: AsyncClient, test_emergency: DiveraEmergency, test_event: Event
):
    """Attaching the same emergency to the same event again returns the card it already made.

    The double click / second operator case: idempotent, never a second incident. (It used
    to be a 400 — correct as a guard, but only for requests that did not overlap; see
    test_divera_attach_race.py for the ones that do.)
    """
    with patch("app.api.divera.broadcast_incident_update", new_callable=AsyncMock):
        response1 = await editor_client.post(
            f"/api/divera/emergencies/{test_emergency.id}/attach",
            json={"event_id": str(test_event.id)},
        )
        assert response1.status_code == 201

        response2 = await editor_client.post(
            f"/api/divera/emergencies/{test_emergency.id}/attach",
            json={"event_id": str(test_event.id)},
        )
    assert response2.status_code == 200
    assert response2.json()["id"] == response1.json()["id"]

    incidents = await editor_client.get(f"/api/incidents/?event_id={test_event.id}")
    assert [i["id"] for i in incidents.json()] == [response1.json()["id"]]


@pytest.mark.asyncio
@pytest.mark.api
async def test_attach_emergency_again_after_its_card_was_deleted_is_refused(
    editor_client: AsyncClient, test_emergency: DiveraEmergency, test_event: Event
):
    """Deleting the card was a decision; re-attaching to the same event stays a 400."""
    with patch("app.api.divera.broadcast_incident_update", new_callable=AsyncMock):
        response1 = await editor_client.post(
            f"/api/divera/emergencies/{test_emergency.id}/attach",
            json={"event_id": str(test_event.id)},
        )
    assert response1.status_code == 201
    deleted = await editor_client.delete(f"/api/incidents/{response1.json()['id']}")
    assert deleted.status_code == 204, deleted.text

    response2 = await editor_client.post(
        f"/api/divera/emergencies/{test_emergency.id}/attach",
        json={"event_id": str(test_event.id)},
    )
    assert response2.status_code == 400


@pytest.mark.asyncio
@pytest.mark.api
async def test_attach_emergency_different_event_allowed(
    editor_client: AsyncClient, test_emergency: DiveraEmergency, db_session: AsyncSession
):
    """Test that re-attaching to different event is allowed."""
    # Create two events
    event1 = Event(id=uuid4(), name="Event 1", training_flag=False, created_at=datetime.now(UTC))
    event2 = Event(id=uuid4(), name="Event 2", training_flag=False, created_at=datetime.now(UTC))
    db_session.add_all([event1, event2])
    await db_session.commit()
    await db_session.refresh(event1)
    await db_session.refresh(event2)

    with patch("app.api.divera.broadcast_incident_update", new_callable=AsyncMock):
        # Attach to first event
        response1 = await editor_client.post(
            f"/api/divera/emergencies/{test_emergency.id}/attach",
            json={"event_id": str(event1.id)},
        )
        assert response1.status_code == 201

        # Attach to different event should work
        response2 = await editor_client.post(
            f"/api/divera/emergencies/{test_emergency.id}/attach",
            json={"event_id": str(event2.id)},
        )
        assert response2.status_code == 201


# ============================================
# Bulk Attach Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_bulk_attach_to_an_archived_event_is_refused_with_its_reason(
    editor_client: AsyncClient, test_emergency: DiveraEmergency, db_session: AsyncSession
):
    """One 409 with the reason, not one generic line per alarm (Sol review)."""
    archived_event = Event(id=uuid4(), name="Archiviert", training_flag=False, archived_at=datetime.now(UTC))
    db_session.add(archived_event)
    await db_session.commit()
    response = await editor_client.post(
        "/api/divera/emergencies/bulk-attach",
        json={"event_id": str(archived_event.id), "emergency_ids": [str(test_emergency.id)]},
    )
    assert response.status_code == 409, response.text
    assert response.json()["code"] == "event_archived_no_new"


@pytest.mark.asyncio
@pytest.mark.api
async def test_bulk_attach_requires_auth(client: AsyncClient, test_emergency: DiveraEmergency, test_event: Event):
    """Test that bulk attach requires authentication."""
    response = await client.post(
        "/api/divera/emergencies/bulk-attach",
        json={"event_id": str(test_event.id), "emergency_ids": [str(test_emergency.id)]},
    )
    assert response.status_code == 401


@pytest.mark.asyncio
@pytest.mark.api
async def test_bulk_attach_success(editor_client: AsyncClient, db_session: AsyncSession, test_event: Event):
    """Test successfully bulk attaching emergencies."""
    # Create multiple emergencies
    emergencies = []
    for i in range(3):
        emergency = DiveraEmergency(
            id=uuid4(),
            divera_id=40000 + i,
            title=f"Bulk Test Emergency {i}",
            received_at=datetime.now(UTC),
            is_archived=False,
        )
        db_session.add(emergency)
        emergencies.append(emergency)
    await db_session.commit()

    with (
        patch("app.services.alarm_attach.broadcast_divera_responses_update", new_callable=AsyncMock) as anrueckend,
        patch("app.services.gps_simulation.gps_simulation.stop", new_callable=AsyncMock, return_value=0) as stop,
    ):
        response = await editor_client.post(
            "/api/divera/emergencies/bulk-attach",
            json={
                "event_id": str(test_event.id),
                "emergency_ids": [str(e.id) for e in emergencies],
            },
        )
        assert response.status_code == 200
        data = response.json()
        assert len(data["created"]) == 3  # All 3 incidents created
        assert data["errors"] == []
        # One «Anrückend» reload per board for the whole batch, not one per alarm.
        anrueckend.assert_awaited_once_with({test_event.id}, {UUID(card["id"]) for card in data["created"]})
        stop.assert_awaited_once()  # the simulated drives end once, not once per real alarm

        # Re-attaching the same emergencies to the same event should surface
        # per-item errors instead of silently reporting success.
        response = await editor_client.post(
            "/api/divera/emergencies/bulk-attach",
            json={
                "event_id": str(test_event.id),
                "emergency_ids": [str(e.id) for e in emergencies],
            },
        )
        assert response.status_code == 200
        data = response.json()
        assert data["created"] == []
        assert data["errors"] == [f"«{e.title}»: Alarm ist diesem Ereignis bereits zugeordnet" for e in emergencies]


@pytest.mark.asyncio
@pytest.mark.api
async def test_bulk_attach_empty_list(editor_client: AsyncClient, test_event: Event):
    """Test bulk attach with empty list fails validation."""
    response = await editor_client.post(
        "/api/divera/emergencies/bulk-attach",
        json={"event_id": str(test_event.id), "emergency_ids": []},
    )
    assert response.status_code == 422  # Validation error


@pytest.mark.asyncio
@pytest.mark.api
async def test_bulk_attach_event_not_found(editor_client: AsyncClient, test_emergency: DiveraEmergency):
    """Test bulk attach to non-existent event."""
    response = await editor_client.post(
        "/api/divera/emergencies/bulk-attach",
        json={"event_id": str(uuid4()), "emergency_ids": [str(test_emergency.id)]},
    )
    assert response.status_code == 404


# ============================================
# Archive Emergency Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_archive_emergency_requires_auth(client: AsyncClient, test_emergency: DiveraEmergency):
    """Test that archiving emergency requires authentication."""
    response = await client.delete(f"/api/divera/emergencies/{test_emergency.id}")
    assert response.status_code == 401


@pytest.mark.asyncio
@pytest.mark.api
async def test_archive_emergency_success(editor_client: AsyncClient, test_emergency: DiveraEmergency):
    """Test successfully archiving an emergency."""
    response = await editor_client.delete(f"/api/divera/emergencies/{test_emergency.id}")
    assert response.status_code == 204


@pytest.mark.asyncio
@pytest.mark.api
async def test_archive_emergency_not_found(editor_client: AsyncClient):
    """Test archiving non-existent emergency."""
    response = await editor_client.delete(f"/api/divera/emergencies/{uuid4()}")
    assert response.status_code == 404


@pytest.mark.asyncio
@pytest.mark.api
async def test_archive_emergency_idempotent(editor_client: AsyncClient, db_session: AsyncSession):
    """Test that archiving same emergency twice is handled gracefully."""
    emergency = DiveraEmergency(
        id=uuid4(),
        divera_id=50000,
        title="Archive Test",
        received_at=datetime.now(UTC),
        is_archived=False,
    )
    db_session.add(emergency)
    await db_session.commit()
    await db_session.refresh(emergency)

    # First archive
    response1 = await editor_client.delete(f"/api/divera/emergencies/{emergency.id}")
    assert response1.status_code == 204

    # Archiving again is idempotent
    response2 = await editor_client.delete(f"/api/divera/emergencies/{emergency.id}")
    assert response2.status_code == 204


# ============================================
# Incident Type Detection Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_incident_type_detection_fire(editor_client: AsyncClient, test_event: Event, db_session: AsyncSession):
    """Test that fire-related titles detect as brandbekaempfung."""
    emergency = DiveraEmergency(
        id=uuid4(),
        divera_id=60000,
        title="FEUER Wohnungsbrand 3. OG",
        received_at=datetime.now(UTC),
        is_archived=False,
    )
    db_session.add(emergency)
    await db_session.commit()
    await db_session.refresh(emergency)

    with patch("app.api.divera.broadcast_incident_update", new_callable=AsyncMock):
        response = await editor_client.post(
            f"/api/divera/emergencies/{emergency.id}/attach",
            json={"event_id": str(test_event.id)},
        )
        assert response.status_code == 201
        data = response.json()
        assert data["type"] == "brandbekaempfung"


@pytest.mark.asyncio
@pytest.mark.api
async def test_incident_type_detection_traffic(editor_client: AsyncClient, test_event: Event, db_session: AsyncSession):
    """Test that traffic-related titles detect as strassenrettung."""
    emergency = DiveraEmergency(
        id=uuid4(),
        divera_id=60001,
        title="VU Verkehrsunfall B27",
        received_at=datetime.now(UTC),
        is_archived=False,
    )
    db_session.add(emergency)
    await db_session.commit()
    await db_session.refresh(emergency)

    with patch("app.api.divera.broadcast_incident_update", new_callable=AsyncMock):
        response = await editor_client.post(
            f"/api/divera/emergencies/{emergency.id}/attach",
            json={"event_id": str(test_event.id)},
        )
        assert response.status_code == 201
        data = response.json()
        assert data["type"] == "strassenrettung"


@pytest.mark.asyncio
@pytest.mark.api
async def test_incident_type_detection_default(editor_client: AsyncClient, test_event: Event, db_session: AsyncSession):
    """Test that unknown titles default to diverse_einsaetze."""
    emergency = DiveraEmergency(
        id=uuid4(),
        divera_id=60002,
        title="Unbekannter Einsatztyp",
        received_at=datetime.now(UTC),
        is_archived=False,
    )
    db_session.add(emergency)
    await db_session.commit()
    await db_session.refresh(emergency)

    with patch("app.api.divera.broadcast_incident_update", new_callable=AsyncMock):
        response = await editor_client.post(
            f"/api/divera/emergencies/{emergency.id}/attach",
            json={"event_id": str(test_event.id)},
        )
        assert response.status_code == 201
        data = response.json()
        assert data["type"] == "diverse_einsaetze"


# ============================================
# Priority Detection Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_priority_detection_high(editor_client: AsyncClient, test_event: Event, db_session: AsyncSession):
    """Test that emergency keywords result in HIGH priority."""
    emergency = DiveraEmergency(
        id=uuid4(),
        divera_id=60003,
        title="BRAND Vollbrand Scheune",
        text="Person vermisst",
        received_at=datetime.now(UTC),
        is_archived=False,
    )
    db_session.add(emergency)
    await db_session.commit()
    await db_session.refresh(emergency)

    with patch("app.api.divera.broadcast_incident_update", new_callable=AsyncMock):
        response = await editor_client.post(
            f"/api/divera/emergencies/{emergency.id}/attach",
            json={"event_id": str(test_event.id)},
        )
        assert response.status_code == 201
        data = response.json()
        assert data["priority"] == "high"


@pytest.mark.asyncio
@pytest.mark.api
async def test_priority_detection_low_default(editor_client: AsyncClient, test_event: Event, db_session: AsyncSession):
    """Test that non-critical situations default to LOW priority."""
    emergency = DiveraEmergency(
        id=uuid4(),
        divera_id=60004,
        title="THL Wasserschaden Keller",
        text="Keine Gefahr",
        received_at=datetime.now(UTC),
        is_archived=False,
    )
    db_session.add(emergency)
    await db_session.commit()
    await db_session.refresh(emergency)

    with patch("app.api.divera.broadcast_incident_update", new_callable=AsyncMock):
        response = await editor_client.post(
            f"/api/divera/emergencies/{emergency.id}/attach",
            json={"event_id": str(test_event.id)},
        )
        assert response.status_code == 201
        data = response.json()
        assert data["priority"] == "low"


# ============================================
# Response Structure Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_emergency_response_structure(editor_client: AsyncClient, test_emergency: DiveraEmergency):
    """Test that emergency response contains all expected fields."""
    response = await editor_client.get(f"/api/divera/emergencies/{test_emergency.id}")
    assert response.status_code == 200
    data = response.json()

    expected_fields = [
        "id",
        "divera_id",
        "title",
        "received_at",
        "is_archived",
        "attached_to_event_id",
    ]
    for field in expected_fields:
        assert field in data, f"Missing field: {field}"


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_response_structure(editor_client: AsyncClient, test_emergency: DiveraEmergency):
    """Test that list response contains all expected fields."""
    response = await editor_client.get("/api/divera/emergencies")
    assert response.status_code == 200
    data = response.json()

    assert "emergencies" in data
    assert "total" in data
    assert "unattached_count" in data
    assert isinstance(data["emergencies"], list)
    assert isinstance(data["total"], int)
    assert isinstance(data["unattached_count"], int)


# ============================================
# Auto-Attach Tests
# ============================================


@pytest_asyncio.fixture
async def auto_attach_event(db_session: AsyncSession) -> Event:
    """An active real event with auto-attach enabled."""
    event = Event(
        id=uuid4(),
        name="Sturmlage mit Auto-Attach",
        training_flag=False,
        auto_attach_divera=True,
        created_at=datetime.now(UTC),
    )
    db_session.add(event)
    await db_session.commit()
    await db_session.refresh(event)
    return event


@pytest.mark.asyncio
@pytest.mark.api
async def test_webhook_auto_attaches_to_flagged_event(
    client: AsyncClient, db_session: AsyncSession, auto_attach_event: Event, webhook_secret: str
):
    """A webhook emergency auto-attaches as an incident when an event wants it."""
    payload = {
        "id": 555001,
        "title": "FEUER Dachstock",
        "text": "Rauch aus Dachfenster sichtbar",
        "address": "Hauptstrasse 1, 4104 Oberwil",
        "lat": 47.51,
        "lng": 7.55,
    }
    with patch("app.api.divera.broadcast_emergency_received", new_callable=AsyncMock):
        response = await client.post("/api/divera/webhook", json=payload, params={"secret": webhook_secret})
    assert response.status_code == 200
    data = response.json()
    assert data["auto_attached_incident_id"] is not None

    from sqlalchemy import select

    from app.models import Incident

    incident = (
        await db_session.execute(select(Incident).where(Incident.event_id == auto_attach_event.id))
    ).scalar_one()
    assert incident.title == "FEUER Dachstock"
    assert incident.type == "brandbekaempfung"
    assert incident.priority == "high"
    assert incident.status == "incoming"

    emergency = (
        await db_session.execute(select(DiveraEmergency).where(DiveraEmergency.divera_id == 555001))
    ).scalar_one()
    assert emergency.attached_to_event_id == auto_attach_event.id
    assert emergency.created_incident_id == incident.id


class TestLateCoordinates:
    """The first delivery of an alarm can come without a place on the map; the next one brings it."""

    ALARM = {"id": 555020, "title": "STURM Baum auf Strasse", "address": "Hauptstrasse 1, 4104 Oberwil"}
    PLACE = {"lat": 47.51, "lng": 7.55}

    @staticmethod
    async def _deliver(client: AsyncClient, payload: dict, via: str) -> None:
        """The same alarm as a webhook, or in the list of a poll that knows it already."""
        with patch("app.api.divera.broadcast_emergency_received", new_callable=AsyncMock):
            if via == "webhook":
                response = await client.post("/api/divera/webhook", json=payload, params={"secret": WEBHOOK_SECRET})
                assert response.status_code == 200
            else:
                await divera_poller._take_polled_repeats([DiveraWebhookPayload(**payload)])

    async def _card(self, client: AsyncClient, db: AsyncSession) -> Incident:
        """The card of the first delivery, without a pin."""
        await self._deliver(client, self.ALARM, "webhook")
        card = (await db.scalars(select(Incident).where(Incident.title == self.ALARM["title"]))).one()
        assert card.location_lat is None
        return card

    @staticmethod
    async def _pin(db: AsyncSession, card: Incident) -> tuple[float, float] | None:
        await db.refresh(card)
        return None if card.location_lat is None else (float(card.location_lat), float(card.location_lng))

    @pytest.fixture(autouse=True)
    def _polls_in_the_test_db(self, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(
            "app.services.divera_poller.async_session_maker",
            async_sessionmaker(
                bind=db_session.bind,
                class_=AppSession,
                expire_on_commit=False,
                join_transaction_mode="create_savepoint",
            ),
        )

    @pytest.mark.asyncio
    @pytest.mark.api
    @pytest.mark.parametrize("via", ["webhook", "poll"])
    async def test_they_reach_the_card(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        auto_attach_event: Event,
        webhook_secret: str,
        via: str,
    ):
        card = await self._card(client, db_session)
        with patch("app.services.alarm_attach.broadcast_incident_update", new_callable=AsyncMock) as told:
            await self._deliver(client, self.ALARM | self.PLACE, via)
        assert await self._pin(db_session, card) == (47.51, 7.55)
        assert [call.args[1] for call in told.await_args_list] == ["update"]

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_they_reach_an_open_alarmeingang_when_the_alarm_has_no_card(
        self, client: AsyncClient, db_session: AsyncSession, webhook_secret: str
    ):
        await self._deliver(client, self.ALARM, "webhook")
        with patch("app.services.alarm_attach.broadcast_divera_responses_update", new_callable=AsyncMock) as reload:
            await self._deliver(client, self.ALARM | self.PLACE, "webhook")
            await self._deliver(client, self.ALARM | self.PLACE, "webhook")
        reload.assert_awaited_once()
        alarm = (await db_session.scalars(select(DiveraEmergency).where(DiveraEmergency.divera_id == 555020))).one()
        assert (float(alarm.latitude), float(alarm.longitude)) == (47.51, 7.55)

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_a_point_somebody_set_or_removed_stays(
        self, client: AsyncClient, db_session: AsyncSession, auto_attach_event: Event, webhook_secret: str
    ):
        card = await self._card(client, db_session)
        card.location_lat, card.location_lng = "47.40", "7.40"
        await db_session.commit()
        await self._deliver(client, self.ALARM | self.PLACE, "webhook")
        assert await self._pin(db_session, card) == (47.40, 7.40)

        # Taken off the map by hand afterwards: the alarm's place was there to use once.
        card.location_lat = card.location_lng = None
        await db_session.commit()
        await self._deliver(client, self.ALARM | self.PLACE, "webhook")
        assert await self._pin(db_session, card) is None

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_a_card_with_another_address_does_not_get_the_old_place(
        self, client: AsyncClient, db_session: AsyncSession, auto_attach_event: Event, webhook_secret: str
    ):
        card = await self._card(client, db_session)
        card.location_address = "Bahnhofstrasse 9, 4104 Oberwil"
        await db_session.commit()
        await self._deliver(client, self.ALARM | self.PLACE, "webhook")
        assert await self._pin(db_session, card) is None

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_a_repeat_with_a_corrected_address_puts_no_point_beside_the_old_one(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        auto_attach_event: Event,
        webhook_secret: str,
    ):
        card = await self._card(client, db_session)
        await self._deliver(client, self.ALARM | self.PLACE | {"address": "Hauptstrasse 1, Therwil"}, "webhook")
        assert await self._pin(db_session, card) is None
        alarm = (await db_session.scalars(select(DiveraEmergency).where(DiveraEmergency.divera_id == 555020))).one()
        await db_session.refresh(alarm)
        assert card.location_address == self.ALARM["address"]
        assert (alarm.address, float(alarm.latitude)) == ("Hauptstrasse 1, Therwil", 47.51)


@pytest.mark.asyncio
@pytest.mark.api
async def test_webhook_with_half_a_coordinate_still_makes_a_card(
    client: AsyncClient, db_session: AsyncSession, auto_attach_event: Event, webhook_secret: str
):
    """Divera may send one axis alone: the card comes without a pin, the pool keeps what was sent."""
    payload = {"id": 555009, "title": "STURM Baum auf Strasse", "lat": 47.51}
    with patch("app.api.divera.broadcast_emergency_received", new_callable=AsyncMock):
        response = await client.post("/api/divera/webhook", json=payload, params={"secret": webhook_secret})
    assert response.status_code == 200
    incident_id = response.json()["auto_attached_incident_id"]
    assert incident_id is not None, "the alarm stayed in the pool"

    from app.models import Incident

    incident = await db_session.get(Incident, UUID(incident_id))
    assert incident is not None
    assert incident.location_lat is None and incident.location_lng is None
    emergency = await db_session.get(DiveraEmergency, UUID(response.json()["emergency_id"]))
    assert emergency is not None and float(emergency.latitude) == 47.51


@pytest.mark.asyncio
@pytest.mark.api
async def test_webhook_no_auto_attach_without_flag(
    client: AsyncClient, db_session: AsyncSession, test_event: Event, webhook_secret: str
):
    """An Ereignis with auto-attach off never receives an alarm by itself."""
    payload = {"id": 555002, "title": "STURM Baum auf Strasse"}
    with patch("app.api.divera.broadcast_emergency_received", new_callable=AsyncMock):
        response = await client.post("/api/divera/webhook", json=payload, params={"secret": webhook_secret})
    assert response.status_code == 200

    from sqlalchemy import select

    emergency = (
        await db_session.execute(select(DiveraEmergency).where(DiveraEmergency.divera_id == 555002))
    ).scalar_one()
    assert emergency.attached_to_event_id is None
    assert response.json()["auto_attached_incident_id"] is None


@pytest.mark.asyncio
@pytest.mark.api
async def test_webhook_never_auto_attaches_to_training_event(
    client: AsyncClient, db_session: AsyncSession, webhook_secret: str
):
    """A training event with auto-attach on must never receive real alarms."""
    event = Event(
        id=uuid4(),
        name="Übung mit (irrtümlich) Auto-Attach",
        training_flag=True,
        auto_attach_divera=True,
        created_at=datetime.now(UTC),
    )
    db_session.add(event)
    await db_session.commit()

    payload = {"id": 555003, "title": "BMA Schulhaus"}
    with patch("app.api.divera.broadcast_emergency_received", new_callable=AsyncMock):
        response = await client.post("/api/divera/webhook", json=payload, params={"secret": webhook_secret})
    assert response.status_code == 200
    assert await db_session.scalar(select(Incident.id).where(Incident.event_id == event.id)) is None


@pytest.mark.asyncio
@pytest.mark.api
async def test_a_real_alarm_stops_every_simulated_gps_drive(
    client: AsyncClient, auto_attach_event: Event, webhook_secret: str
):
    """Reality preempts the drill.

    Simulated drives are global and mask their vehicle's real Traccar position
    for every consumer — left running under a live Einsatz, the map would show a
    pretend TLF while a real one is on the road. The moment a real alarm lands
    on the board, every drive stops.
    """
    from app.services.gps_simulation import SimulatedDrive, gps_simulation

    await gps_simulation.start(
        SimulatedDrive(
            vehicle_id=uuid4(),
            vehicle_name="TLF Übung",
            start_lat=47.51,
            start_lng=7.55,
            target_lat=47.52,
            target_lng=7.56,
            target_label="Testweg 1",
            kind="incident",
            cruise_kmh=40.0,
            started_at=datetime.now(UTC),
        )
    )
    try:
        payload = {"id": 555004, "title": "FEUER Küchenbrand"}
        with patch("app.api.divera.broadcast_emergency_received", new_callable=AsyncMock):
            response = await client.post("/api/divera/webhook", json=payload, params={"secret": webhook_secret})
        assert response.status_code == 200
        assert response.json()["auto_attached_incident_id"] is not None
        assert not gps_simulation.any_active()
    finally:
        await gps_simulation.stop()  # never leak a drive into another test


async def _poll_alarm_sent_hours_ago(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch, hours: int
) -> DiveraEmergency:
    """Take in one open Divera alarm through the poll, as it went out `hours` ago."""
    from app import schemas
    from app.services import divera_poller

    maker = async_sessionmaker(bind=db_session.bind, expire_on_commit=False, join_transaction_mode="create_savepoint")
    monkeypatch.setattr(divera_poller, "async_session_maker", maker)
    monkeypatch.setattr(divera_poller, "broadcast_emergency_received", AsyncMock())
    sent = datetime.now(UTC) - timedelta(hours=hours)
    payload = schemas.DiveraWebhookPayload(id=556000 + hours, title="FEUER Schopf", ts_create=int(sent.timestamp()))
    assert await divera_poller._take_in_polled_alarm(payload)
    return (
        await db_session.execute(select(DiveraEmergency).where(DiveraEmergency.divera_id == payload.id))
    ).scalar_one()


@pytest.mark.asyncio
@pytest.mark.api
async def test_the_poll_auto_attaches_an_alarm_of_the_last_24_hours(
    db_session: AsyncSession, auto_attach_event: Event, monkeypatch: pytest.MonkeyPatch
):
    emergency = await _poll_alarm_sent_hours_ago(db_session, monkeypatch, 23)
    assert emergency.attached_to_event_id == auto_attach_event.id


@pytest.mark.asyncio
@pytest.mark.api
async def test_the_poll_leaves_an_older_open_alarm_in_the_pool_for_a_manual_attach(
    editor_client: AsyncClient, db_session: AsyncSession, auto_attach_event: Event, monkeypatch: pytest.MonkeyPatch
):
    """Divera keeps an alarm open for days: last week's must not land on tonight's Ereignis
    (sign-off q31). It stays in the Alarmeingang, and the operator can still attach it."""
    emergency = await _poll_alarm_sent_hours_ago(db_session, monkeypatch, 25)
    assert emergency.attached_to_event_id is None

    listed = await editor_client.get("/api/divera/emergencies", params={"attached": "false"})
    assert str(emergency.id) in [e["id"] for e in listed.json()["emergencies"]]
    response = await editor_client.post(
        f"/api/divera/emergencies/{emergency.id}/attach", json={"event_id": str(auto_attach_event.id)}
    )
    assert response.status_code == 201


# ============================================
# Training Emergency Attach Guard Tests
# ============================================


@pytest_asyncio.fixture
async def training_pool_emergency(db_session: AsyncSession) -> DiveraEmergency:
    """A simulated (training) pool emergency."""
    emergency = DiveraEmergency(
        id=uuid4(),
        divera_id=-987654,
        divera_number="UE-123",
        title="Wassereinbruch Keller",
        text="Simulierter Übungsalarm",
        address="Bahnhofstrasse 3, 4104 Oberwil",
        received_at=datetime.now(UTC),
        is_archived=False,
        is_training=True,
    )
    db_session.add(emergency)
    await db_session.commit()
    await db_session.refresh(emergency)
    return emergency


@pytest.mark.asyncio
@pytest.mark.api
async def test_training_emergency_cannot_attach_to_real_event(
    editor_client: AsyncClient, test_event: Event, training_pool_emergency: DiveraEmergency
):
    """A simulated training alarm must never become a real incident."""
    response = await editor_client.post(
        f"/api/divera/emergencies/{training_pool_emergency.id}/attach",
        json={"event_id": str(test_event.id)},
    )
    assert response.status_code == 400
    assert "Übung" in response.json()["detail"]


@pytest.mark.asyncio
@pytest.mark.api
async def test_training_emergency_attaches_to_training_event(
    editor_client: AsyncClient, db_session: AsyncSession, training_pool_emergency: DiveraEmergency
):
    """Attaching a simulated alarm to a training event works normally."""
    event = Event(
        id=uuid4(),
        name="Übung Herbst",
        training_flag=True,
        created_at=datetime.now(UTC),
    )
    db_session.add(event)
    await db_session.commit()

    response = await editor_client.post(
        f"/api/divera/emergencies/{training_pool_emergency.id}/attach",
        json={"event_id": str(event.id)},
    )
    assert response.status_code == 201
    data = response.json()
    assert data["title"] == "Wassereinbruch Keller"
    assert data["status"] == "incoming"


# ============================================
# Personnel sync: deleting personnel is admin-only
# ============================================


@pytest.fixture
def divera_key_unset(monkeypatch):
    """No access key: a request that passes the role gate stops at the 400 before any upstream call."""
    from app.config import settings

    monkeypatch.setattr(settings, "demo_mode", False)
    monkeypatch.setattr(settings, "divera_access_key", "")


@pytest.mark.asyncio
@pytest.mark.api
async def test_personnel_sync_remove_stale_refuses_editor(editor_client: AsyncClient, divera_key_unset):
    response = await editor_client.post("/api/divera/personnel-sync/execute", json={"remove_stale": True})
    assert response.status_code == 403
    assert "Admin" in response.json()["detail"]


@pytest.mark.asyncio
@pytest.mark.api
async def test_personnel_sync_without_remove_stale_stays_editor(editor_client: AsyncClient, divera_key_unset):
    response = await editor_client.post("/api/divera/personnel-sync/execute", json={"remove_stale": False})
    # past the role gate, stopped by the missing key
    assert response.status_code == 400


@pytest.mark.asyncio
@pytest.mark.api
async def test_personnel_sync_remove_stale_allows_admin(admin_client: AsyncClient, divera_key_unset):
    response = await admin_client.post("/api/divera/personnel-sync/execute", json={"remove_stale": True})
    # past the role gate, stopped by the missing key
    assert response.status_code == 400


# ============================================
# Personnel sync: a member is the person who holds its Divera id
# ============================================


@pytest.fixture
def divera_members(monkeypatch) -> list[dict]:
    """The member list that the sync reads in place of Divera's. A test changes it between two syncs."""
    from app.config import settings

    members = [{"divera_id": 4711, "name": "Muster Anna"}]

    async def fetch() -> list[dict]:
        return [dict(member) for member in members]

    monkeypatch.setattr(settings, "demo_mode", False)
    monkeypatch.setattr(settings, "divera_access_key", "x")
    monkeypatch.setattr("app.api.divera.fetch_divera_members", fetch)
    return members


@pytest.mark.asyncio
@pytest.mark.api
@pytest.mark.parametrize("renamed_in", ["KP Rück", "Divera"])
async def test_the_personnel_sync_takes_a_renamed_person_as_the_same_person(
    editor_client: AsyncClient, divera_members: list[dict], renamed_in: str
):
    """The person holds the Divera id of the member, so another name is a change of that person:
    the preview shows it, and the sync gives the person the name that Divera has."""
    first = await editor_client.post("/api/divera/personnel-sync/execute", json={})
    assert first.status_code == 200 and first.json()["created"] == 1, first.text
    [person] = (await editor_client.get("/api/personnel/")).json()
    assert (person["name"], person["divera_linked"]) == ("Muster Anna", True)

    if renamed_in == "KP Rück":
        renamed = await editor_client.put(f"/api/personnel/{person['id']}", json={"name": "Muster Anna-Lena"})
        assert renamed.status_code == 200, renamed.text
        name_now, name_in_divera = "Muster Anna-Lena", "Muster Anna"
    else:
        divera_members[0]["name"] = "Beispiel Anna"
        name_now, name_in_divera = "Muster Anna", "Beispiel Anna"

    preview = (await editor_client.get("/api/divera/personnel-sync/preview")).json()
    with patch("app.api.divera.broadcast_personnel_update", new_callable=AsyncMock) as tell_the_boards:
        second = await editor_client.post("/api/divera/personnel-sync/execute", json={})

    assert second.status_code == 200, second.text
    assert (second.json()["created"], second.json()["renamed"]) == (0, 1)
    tell_the_boards.assert_awaited_once()
    people = (await editor_client.get("/api/personnel/")).json()
    assert [(p["id"], p["name"]) for p in people] == [(person["id"], name_in_divera)]
    assert preview["new"] == []
    changes = [(item["existing_id"], item["existing_name"], item["member"]["name"]) for item in preview["renamed"]]
    assert changes == [(person["id"], name_now, name_in_divera)]


# ============================================
# Detach – «Rückgängig» of an attach
# ============================================


async def _attach(editor_client: AsyncClient, emergency: DiveraEmergency, event: Event) -> str:
    with patch("app.api.divera.broadcast_incident_update", new_callable=AsyncMock):
        response = await editor_client.post(
            f"/api/divera/emergencies/{emergency.id}/attach", json={"event_id": str(event.id)}
        )
    assert response.status_code == 201
    return response.json()["id"]


@pytest.mark.asyncio
@pytest.mark.api
@pytest.mark.parametrize("bulk", [False, True])
async def test_an_alarm_that_comes_back_to_an_ereignis_keeps_its_card_there(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    test_emergency: DiveraEmergency,
    test_event: Event,
    bulk: bool,
):
    other = Event(name="Zweites Ereignis", training_flag=False)
    db_session.add(other)
    test_emergency.source_id = "12345"
    await db_session.commit()
    first = await _attach(editor_client, test_emergency, test_event)
    assert await _attach(editor_client, test_emergency, other) != first

    if bulk:
        response = await editor_client.post(
            "/api/divera/emergencies/bulk-attach",
            json={"event_id": str(test_event.id), "emergency_ids": [str(test_emergency.id)]},
        )
        assert [i["id"] for i in response.json()["created"]] == [first]
    else:
        response = await editor_client.post(
            f"/api/divera/emergencies/{test_emergency.id}/attach", json={"event_id": str(test_event.id)}
        )
        assert response.status_code == 200
        assert response.json()["id"] == first

    board = (await editor_client.get(f"/api/incidents/?event_id={test_event.id}")).json()
    assert [i["id"] for i in board] == [first]
    await db_session.refresh(test_emergency)
    assert str(test_emergency.created_incident_id) == first


@pytest.mark.asyncio
@pytest.mark.api
async def test_detach_puts_the_alarm_back_and_removes_its_card(
    editor_client: AsyncClient, test_emergency: DiveraEmergency, test_event: Event
):
    incident_id = await _attach(editor_client, test_emergency, test_event)

    with patch("app.api.divera.broadcast_incident_update", new_callable=AsyncMock):
        response = await editor_client.post(
            f"/api/divera/emergencies/{test_emergency.id}/detach", json={"incident_id": incident_id}
        )
    assert response.status_code == 204

    pool = (await editor_client.get("/api/divera/emergencies?attached=false")).json()
    assert str(test_emergency.id) in [e["id"] for e in pool["emergencies"]]
    board = (await editor_client.get(f"/api/incidents/?event_id={test_event.id}")).json()
    assert incident_id not in [i["id"] for i in board]


@pytest.mark.asyncio
@pytest.mark.api
async def test_detach_is_refused_once_the_card_was_worked_on(
    editor_client: AsyncClient, test_emergency: DiveraEmergency, test_event: Event
):
    """An undo must still be valid now: a card that has moved on keeps its alarm."""
    incident_id = await _attach(editor_client, test_emergency, test_event)
    with patch("app.api.incidents.broadcast_incident_update", new_callable=AsyncMock):
        moved = await editor_client.patch(f"/api/incidents/{incident_id}", json={"status": "reko"})
    assert moved.status_code == 200

    response = await editor_client.post(
        f"/api/divera/emergencies/{test_emergency.id}/detach", json={"incident_id": incident_id}
    )
    assert response.status_code == 409
    pool = (await editor_client.get("/api/divera/emergencies?attached=false")).json()
    assert str(test_emergency.id) not in [e["id"] for e in pool["emergencies"]]


@pytest.mark.asyncio
@pytest.mark.api
async def test_detach_names_the_card_it_undoes(
    editor_client: AsyncClient, test_emergency: DiveraEmergency, test_event: Event
):
    """A stale undo (the alarm is linked to another card by now) changes nothing."""
    await _attach(editor_client, test_emergency, test_event)
    response = await editor_client.post(
        f"/api/divera/emergencies/{test_emergency.id}/detach",
        json={"incident_id": "00000000-0000-0000-0000-000000000001"},
    )
    assert response.status_code == 409


@pytest.mark.asyncio
@pytest.mark.api
@pytest.mark.parametrize(
    "overrides",
    [{"title": "A" * 256}, {"number": "1" * 51}, {"id": 2_147_483_648}],
    ids=["title-over-255", "number-over-50", "id-over-integer"],
)
async def test_a_native_alarm_over_the_pool_limits_is_refused_as_input(
    client: AsyncClient, db_session: AsyncSession, webhook_secret: str, overrides: dict
):
    """The pool's column limits are checked at the door: 422, not a database error's 500."""
    payload = {"id": 555777, "title": "Probe", **overrides}
    response = await client.post("/api/divera/webhook", json=payload, params={"secret": webhook_secret})

    assert response.status_code == 422
    from sqlalchemy import select

    assert (await db_session.execute(select(DiveraEmergency))).scalars().all() == []
