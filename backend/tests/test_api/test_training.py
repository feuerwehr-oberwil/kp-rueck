"""Tests for Training Automation API endpoints.

Tests cover:
- Training emergency generation
- Emergency template listing
- Training location listing
- Permission enforcement
- Validation rules
"""

from datetime import UTC, datetime
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
import pytest_asyncio
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import EmergencyTemplate, Event, Incident, TrainingLocation, User
from app.services.training_steps import file_reko_report, report_field_complete

# ============================================
# Fixtures
# ============================================


@pytest.fixture(autouse=True)
def isolate_photo_storage(tmp_path, monkeypatch):
    """Keep simulated photos out of the repo's data directory.

    Both photo-carrying injects (Reko report and Schadenplatz-Rapport) push real
    bundled images through ``PhotoStorageService``; without this every test run
    leaves a directory of them behind in ``backend/data/photos``. Tests that
    need to *read* the files back point the pool at the same ``tmp_path``.
    """
    from app.services.photo_storage import photo_storage

    monkeypatch.setattr(photo_storage, "photos_dir", tmp_path / "photos")


@pytest_asyncio.fixture
async def training_event(db_session: AsyncSession) -> Event:
    """Create a training event."""
    event = Event(
        id=uuid4(),
        name="Training Event",
        training_flag=True,
        created_at=datetime.now(UTC),
    )
    db_session.add(event)
    await db_session.commit()
    await db_session.refresh(event)
    return event


@pytest_asyncio.fixture
async def live_event(db_session: AsyncSession) -> Event:
    """Create a live (non-training) event."""
    event = Event(
        id=uuid4(),
        name="Live Event",
        training_flag=False,
        created_at=datetime.now(UTC),
    )
    db_session.add(event)
    await db_session.commit()
    await db_session.refresh(event)
    return event


@pytest_asyncio.fixture
async def test_templates(db_session: AsyncSession) -> list[EmergencyTemplate]:
    """Create test emergency templates."""
    templates = []
    for i, category in enumerate(["normal", "critical", "normal"]):
        template = EmergencyTemplate(
            id=uuid4(),
            title_pattern=f"Test Emergency {i}",
            message_pattern=f"Test emergency description {i}",
            category=category,
            incident_type="brandbekaempfung",
            is_active=True,
        )
        db_session.add(template)
        templates.append(template)

    # Add inactive template
    inactive = EmergencyTemplate(
        id=uuid4(),
        title_pattern="Inactive Emergency",
        message_pattern="Inactive template",
        category="normal",
        incident_type="brandbekaempfung",
        is_active=False,
    )
    db_session.add(inactive)

    await db_session.commit()
    return templates


@pytest_asyncio.fixture
async def test_locations(db_session: AsyncSession) -> list[TrainingLocation]:
    """Create test training locations."""
    locations = []
    for i in range(3):
        location = TrainingLocation(
            id=uuid4(),
            street=f"Test Street {i}",
            house_number=str(i + 1),
            postal_code="4104",
            city="Oberwil",
            latitude=47.5 + i * 0.01,
            longitude=7.5 + i * 0.01,
            is_active=True,
        )
        db_session.add(location)
        locations.append(location)

    # Add inactive location
    inactive = TrainingLocation(
        id=uuid4(),
        street="Inactive Street",
        house_number="1",
        postal_code="4104",
        city="Oberwil",
        latitude=47.5,
        longitude=7.5,
        is_active=False,
    )
    db_session.add(inactive)

    await db_session.commit()
    return locations


# ============================================
# Generate Emergencies Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_generate_emergencies_requires_auth(client: AsyncClient, training_event: Event):
    """Test that generating emergencies requires authentication."""
    response = await client.post(
        f"/api/training/events/{training_event.id}/generate/",
        json={"count": 1},
    )
    assert response.status_code == 401


@pytest.mark.asyncio
@pytest.mark.api
async def test_generate_emergencies_event_not_found(editor_client: AsyncClient):
    """Test generating emergencies for non-existent event."""
    response = await editor_client.post(
        f"/api/training/events/{uuid4()}/generate/",
        json={"count": 1},
    )
    assert response.status_code == 404


@pytest.mark.asyncio
@pytest.mark.api
async def test_generate_emergencies_live_event_forbidden(editor_client: AsyncClient, live_event: Event):
    """Test that emergencies cannot be generated for live events."""
    response = await editor_client.post(
        f"/api/training/events/{live_event.id}/generate/",
        json={"count": 1},
    )
    assert response.status_code == 400
    assert "übungen" in response.json()["detail"].lower()


@pytest.mark.asyncio
@pytest.mark.api
async def test_generate_emergencies_success_in_demo_mode(
    editor_client: AsyncClient, training_event: Event, test_templates, test_locations, monkeypatch
):
    """Test successful emergency generation in the public demo."""
    monkeypatch.setattr("app.config.settings.demo_mode", True)
    with patch("app.api.training.generate_training_emergency", new_callable=AsyncMock) as mock_gen:
        # Create a mock incident
        mock_incident = Incident(
            id=uuid4(),
            event_id=training_event.id,
            title="Generated Emergency",
            type="brandbekaempfung",
            status="incoming",
            priority="medium",
            location_address="Test Street",
            nachbarhilfe=False,
            am_warten=False,
            zu_fuss=False,
            # Unflushed mock instances skip column defaults - set the NOT NULL
            # fields IncidentResponse requires explicitly.
            position=0,
            group_position=0,
            source="operator",
            created_at=datetime.now(UTC),
            updated_at=datetime.now(UTC),
        )
        mock_gen.return_value = [mock_incident]

        response = await editor_client.post(
            f"/api/training/events/{training_event.id}/generate/",
            json={"count": 1},
        )
        assert response.status_code == 200

        data = response.json()
        assert len(data) == 1


@pytest.mark.asyncio
@pytest.mark.api
async def test_generate_emergencies_with_category(
    editor_client: AsyncClient, training_event: Event, test_templates, test_locations
):
    """Test generating emergencies with specific category."""
    with patch("app.api.training.generate_training_emergency", new_callable=AsyncMock) as mock_gen:
        mock_incident = Incident(
            id=uuid4(),
            event_id=training_event.id,
            title="Critical Emergency",
            type="brandbekaempfung",
            status="incoming",
            priority="high",
            location_address="Test Street",
            nachbarhilfe=False,
            am_warten=False,
            zu_fuss=False,
            # Unflushed mock instances skip column defaults - set the NOT NULL
            # fields IncidentResponse requires explicitly.
            position=0,
            group_position=0,
            source="operator",
            created_at=datetime.now(UTC),
            updated_at=datetime.now(UTC),
        )
        mock_gen.return_value = [mock_incident]

        response = await editor_client.post(
            f"/api/training/events/{training_event.id}/generate/",
            json={"count": 1, "category": "critical"},
        )
        assert response.status_code == 200

        mock_gen.assert_called_once()
        call_kwargs = mock_gen.call_args
        assert call_kwargs[1]["category"] == "critical"


@pytest.mark.asyncio
@pytest.mark.api
async def test_generate_emergencies_invalid_category(editor_client: AsyncClient, training_event: Event):
    """Test that invalid category is rejected."""
    response = await editor_client.post(
        f"/api/training/events/{training_event.id}/generate/",
        json={"count": 1, "category": "invalid"},
    )
    assert response.status_code == 400
    assert "kategorie" in response.json()["detail"].lower()


@pytest.mark.asyncio
@pytest.mark.api
async def test_generate_emergencies_count_validation(editor_client: AsyncClient, training_event: Event):
    """Test that count is validated (1-10)."""
    # Too low
    response = await editor_client.post(
        f"/api/training/events/{training_event.id}/generate/",
        json={"count": 0},
    )
    assert response.status_code == 400

    # Too high
    response = await editor_client.post(
        f"/api/training/events/{training_event.id}/generate/",
        json={"count": 11},
    )
    assert response.status_code == 400


@pytest.mark.asyncio
@pytest.mark.api
async def test_generate_multiple_emergencies(
    editor_client: AsyncClient, training_event: Event, test_templates, test_locations
):
    """Test generating multiple emergencies at once."""
    with patch("app.api.training.generate_training_emergency", new_callable=AsyncMock) as mock_gen:
        mock_incidents = [
            Incident(
                id=uuid4(),
                event_id=training_event.id,
                title=f"Emergency {i}",
                type="brandbekaempfung",
                status="incoming",
                priority="medium",
                location_address=f"Street {i}",
                nachbarhilfe=False,
                am_warten=False,
                zu_fuss=False,
                # Unflushed mock instances skip column defaults - set the NOT NULL
                # fields IncidentResponse requires explicitly.
                position=0,
                group_position=0,
                source="operator",
                created_at=datetime.now(UTC),
                updated_at=datetime.now(UTC),
            )
            for i in range(3)
        ]
        mock_gen.return_value = mock_incidents

        response = await editor_client.post(
            f"/api/training/events/{training_event.id}/generate/",
            json={"count": 3},
        )
        assert response.status_code == 200

        data = response.json()
        assert len(data) == 3


# ============================================
# List Templates Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_templates_requires_auth(client: AsyncClient):
    """Test that listing templates requires authentication."""
    response = await client.get("/api/training/templates/")
    assert response.status_code == 401


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_templates_viewer_can_access(viewer_client: AsyncClient, test_templates):
    """Test that viewers can list templates."""
    response = await viewer_client.get("/api/training/templates/")
    assert response.status_code == 200


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_templates_success(editor_client: AsyncClient, test_templates):
    """Test successful template listing."""
    response = await editor_client.get("/api/training/templates/")
    assert response.status_code == 200

    data = response.json()
    # Should only return active templates (3, not the inactive one)
    assert len(data) == 3


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_templates_filter_by_category(editor_client: AsyncClient, test_templates):
    """Test filtering templates by category."""
    response = await editor_client.get("/api/training/templates/?category=normal")
    assert response.status_code == 200

    data = response.json()
    assert len(data) == 2
    for template in data:
        assert template["category"] == "normal"


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_templates_filter_critical(editor_client: AsyncClient, test_templates):
    """Test filtering templates by critical category."""
    response = await editor_client.get("/api/training/templates/?category=critical")
    assert response.status_code == 200

    data = response.json()
    assert len(data) == 1
    assert data[0]["category"] == "critical"


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_templates_invalid_category_filter(editor_client: AsyncClient, test_templates):
    """Test that invalid category filter is rejected."""
    response = await editor_client.get("/api/training/templates/?category=invalid")
    assert response.status_code == 400


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_templates_excludes_inactive(editor_client: AsyncClient, test_templates):
    """Test that inactive templates are excluded."""
    response = await editor_client.get("/api/training/templates/")
    assert response.status_code == 200

    data = response.json()
    titles = [t["title_pattern"] for t in data]
    assert "Inactive Emergency" not in titles


# ============================================
# List Locations Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_locations_requires_auth(client: AsyncClient):
    """Test that listing locations requires authentication."""
    response = await client.get("/api/training/locations/")
    assert response.status_code == 401


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_locations_viewer_can_access(viewer_client: AsyncClient, test_locations):
    """Test that viewers can list locations."""
    response = await viewer_client.get("/api/training/locations/")
    assert response.status_code == 200


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_locations_success(editor_client: AsyncClient, test_locations):
    """Test successful location listing."""
    response = await editor_client.get("/api/training/locations/")
    assert response.status_code == 200

    data = response.json()
    # Should only return active locations (3, not the inactive one)
    assert len(data) == 3


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_locations_excludes_inactive(editor_client: AsyncClient, test_locations):
    """Test that inactive locations are excluded."""
    response = await editor_client.get("/api/training/locations/")
    assert response.status_code == 200

    data = response.json()
    streets = [loc["street"] for loc in data]
    assert "Inactive Street" not in streets


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_locations_has_coordinates(editor_client: AsyncClient, test_locations):
    """Test that locations include coordinates."""
    response = await editor_client.get("/api/training/locations/")
    assert response.status_code == 200

    data = response.json()
    for location in data:
        assert "latitude" in location
        assert "longitude" in location
        assert location["latitude"] is not None
        assert location["longitude"] is not None


# ============================================
# Response Format Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_template_response_format(editor_client: AsyncClient, test_templates):
    """Test that template response has correct format."""
    response = await editor_client.get("/api/training/templates/")
    assert response.status_code == 200

    data = response.json()
    template = data[0]

    assert "id" in template
    assert "title_pattern" in template
    assert "message_pattern" in template
    assert "category" in template
    assert "incident_type" in template


@pytest.mark.asyncio
@pytest.mark.api
async def test_location_response_format(editor_client: AsyncClient, test_locations):
    """Test that location response has correct format."""
    response = await editor_client.get("/api/training/locations/")
    assert response.status_code == 200

    data = response.json()
    location = data[0]

    assert "id" in location
    assert "street" in location
    assert "house_number" in location
    assert "latitude" in location
    assert "longitude" in location


# ============================================
# Escalation Inject Tests
# ============================================


@pytest_asyncio.fixture
async def active_incident(db_session: AsyncSession, training_event: Event) -> Incident:
    """An incident being worked (status einsatz) in the training event."""
    incident = Incident(
        id=uuid4(),
        event_id=training_event.id,
        title="Wassereinbruch Keller",
        type="elementarereignis",
        priority="low",
        status="active",
        location_address="Hauptstrasse 1, 4104 Oberwil",
        description="Ca. 20cm Wasser im Keller.",
    )
    db_session.add(incident)
    await db_session.commit()
    await db_session.refresh(incident)
    return incident


@pytest.mark.asyncio
@pytest.mark.api
async def test_simulate_escalation_bumps_priority_and_notifies(
    editor_client: AsyncClient, db_session: AsyncSession, training_event: Event, active_incident: Incident
):
    response = await editor_client.post(
        f"/api/training/events/{training_event.id}/simulate/escalate/{active_incident.id}"
    )
    assert response.status_code == 200
    data = response.json()
    assert data["priority"] == "high"
    assert "Lagemeldung Feld" in data["description"]

    from sqlalchemy import select

    from app.models import Notification

    notification = (
        (await db_session.execute(select(Notification).where(Notification.incident_id == active_incident.id)))
        .scalars()
        .first()
    )
    assert notification is not None
    assert notification.severity == "critical"
    assert "Lage verschärft" in notification.message

    # The bell is dismissible, the description editable: the Lagemeldung is also a dated fact.
    from app.models import JournalEntry

    fact = (
        await db_session.execute(
            select(JournalEntry).where(JournalEntry.incident_id == active_incident.id, JournalEntry.kind == "field")
        )
    ).scalar_one()
    assert fact.data["type"] == "situation_escalated"
    assert fact.text and fact.text in data["description"]


@pytest.mark.asyncio
@pytest.mark.api
async def test_simulate_escalation_rejects_completed_incident(
    editor_client: AsyncClient, db_session: AsyncSession, training_event: Event, active_incident: Incident
):
    active_incident.status = "complete"
    active_incident.completed_at = datetime.now(UTC)
    await db_session.commit()

    response = await editor_client.post(
        f"/api/training/events/{training_event.id}/simulate/escalate/{active_incident.id}"
    )
    assert response.status_code == 400


@pytest.mark.asyncio
@pytest.mark.api
@pytest.mark.parametrize(
    ("kind", "item", "label"),
    [
        ("personnel", "2 zusätzliche AdF", "Verstärkung: 2 zusätzliche AdF"),
        ("material", "Beleuchtungsmaterial für die Nacht", "Material: Beleuchtungsmaterial für die Nacht"),
    ],
)
async def test_simulate_reinforcement_is_a_real_field_request(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    training_event: Event,
    active_incident: Incident,
    monkeypatch: pytest.MonkeyPatch,
    kind: str,
    item: str,
    label: str,
):
    """«Feld fordert Verstärkung» writes what a crew's «Verstärkung nötig» or «Material nötig»
    writes: a work item, its bell and a Journal line (owner, 23.11.2026, #12) – not a bell
    alone. A material text is a material request, not a crew one (sign-off 24.11.2026)."""
    from app.api import training_simulate

    monkeypatch.setattr(training_simulate, "generate_reinforcement_request", lambda _type: (kind, item))
    response = await editor_client.post(
        f"/api/training/events/{training_event.id}/simulate/reinforcement/{active_incident.id}"
    )
    assert response.status_code == 200
    assert label in response.json()["message"]

    from sqlalchemy import select

    from app.models import FieldRequest, JournalEntry

    request = (
        await db_session.execute(select(FieldRequest).where(FieldRequest.incident_id == active_incident.id))
    ).scalar_one()
    assert (request.kind, request.item, request.status) == (kind, item, "open")
    assert request.notification_id is not None
    journal = (
        await db_session.execute(
            select(JournalEntry).where(JournalEntry.incident_id == active_incident.id, JournalEntry.kind == "message")
        )
    ).scalar_one()
    assert journal.text == request.label


@pytest.mark.asyncio
@pytest.mark.api
async def test_simulate_vehicle_breakdown(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    training_event: Event,
    active_incident: Incident,
    test_event: Event,
    monkeypatch: pytest.MonkeyPatch,
):
    """Breakdown is the Übung's alone: the shared vehicle row stays ready for real alarms."""
    from sqlalchemy import select

    from app.api import training_simulate
    from app.crud.assignments import ensure_assignable
    from app.models import AuditLog, IncidentAssignment, Notification, Vehicle
    from app.services.training_steps import assigned_vehicles

    pushed: list[dict] = []

    async def push(data: dict, action: str) -> None:
        pushed.append(data)

    monkeypatch.setattr(training_simulate, "broadcast_notification_update", push)
    # Always the first candidate: a repeat that ignored the fact would pick the same vehicle again.
    monkeypatch.setattr(training_simulate.random, "choice", lambda seq: seq[0])
    tlf = Vehicle(id=uuid4(), name="TLF 1", type="TLF", status="available", display_order=1)
    pio = Vehicle(id=uuid4(), name="Pio 1", type="Pio", status="available", display_order=2)
    db_session.add_all([tlf, pio])
    await db_session.flush()
    for vehicle in (tlf, pio):
        db_session.add(
            IncidentAssignment(
                id=uuid4(), incident_id=active_incident.id, resource_type="vehicle", resource_id=vehicle.id
            )
        )
    await db_session.commit()

    url = f"/api/training/events/{training_event.id}/simulate/vehicle-breakdown/{active_incident.id}"
    response = await editor_client.post(url)
    assert response.status_code == 200
    down = response.json()["vehicle_name"]
    vehicle, other = (tlf, pio) if down == "TLF 1" else (pio, tlf)

    # A drill that marked the real TLF defect kept it out of every real Ereignis until
    # someone cleared it by hand (Astra hunt 2026-12-12, kp-rueck-1).
    await db_session.refresh(vehicle)
    assert vehicle.out_of_service_since is None
    assert vehicle.status == "available"
    ensure_assignable(vehicle, event=test_event)

    notification = (
        await db_session.execute(select(Notification).where(Notification.incident_id == active_incident.id))
    ).scalar_one()
    assert notification.message == f"Übung · {down} fällt aus: Wassereinbruch Keller – Ersatz disponieren"
    assert pushed == [
        {"id": str(notification.id), "type": "training_emergency", "incident_id": str(active_incident.id)}
    ]
    fact = (await db_session.execute(select(AuditLog).where(AuditLog.action_type == "vehicle_down"))).scalar_one()
    assert fact.resource_id == active_incident.id

    # Assignment deliberately stays — cleaning up is the trainee's job – but it no longer drives.
    assignments = (
        (
            await db_session.execute(
                select(IncidentAssignment).where(IncidentAssignment.incident_id == active_incident.id)
            )
        )
        .scalars()
        .all()
    )
    assert all(a.unassigned_at is None for a in assignments)
    assert [v.id for v in await assigned_vehicles(db_session, active_incident.id)] == [other.id]

    # The fact marks it down in this Übung: the next inject takes the other vehicle, then none.
    response = await editor_client.post(url)
    assert response.status_code == 200
    assert response.json()["vehicle_name"] == other.name
    response = await editor_client.post(url)
    assert response.status_code == 409
    assert response.json()["code"] == "training_no_vehicle_to_break"


@pytest.mark.asyncio
@pytest.mark.api
async def test_field_complete_after_a_breakdown_asks_for_a_pickup(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    training_event: Event,
    active_incident: Incident,
    test_editor: User,
):
    """The TLF «bleibt vor Ort» broke down in the Übung: «Einsatz beendet» must not answer
    «fährt selbst» in it – the KP gets the pickup request."""
    from app.models import IncidentAssignment, Vehicle

    vehicle = Vehicle(id=uuid4(), name="TLF 1", type="TLF", status="available", display_order=1)
    db_session.add(vehicle)
    await db_session.flush()
    db_session.add(
        IncidentAssignment(
            id=uuid4(),
            incident_id=active_incident.id,
            resource_type="vehicle",
            resource_id=vehicle.id,
            driver_stay=True,
        )
    )
    await db_session.commit()
    url = f"/api/training/events/{training_event.id}/simulate/vehicle-breakdown/{active_incident.id}"
    assert (await editor_client.post(url)).status_code == 200

    await report_field_complete(db_session, active_incident, user=test_editor, pickup_needed=None, request=None)
    await db_session.refresh(active_incident)
    assert active_incident.pickup_needed is True


@pytest.mark.asyncio
@pytest.mark.api
async def test_simulate_vehicle_breakdown_without_vehicle_conflicts(
    editor_client: AsyncClient, training_event: Event, active_incident: Incident
):
    response = await editor_client.post(
        f"/api/training/events/{training_event.id}/simulate/vehicle-breakdown/{active_incident.id}"
    )
    assert response.status_code == 409


# ============================================
# Trickled Check-in Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_simulate_checkin_trickle_schedules(
    editor_client: AsyncClient, db_session: AsyncSession, training_event: Event
):
    """Trickle mode returns the schedule instead of checking in immediately."""
    from app.api.training_simulate import _trickle_tasks
    from app.models import Personnel

    for i in range(3):
        db_session.add(Personnel(id=uuid4(), name=f"AdF Trickle {i}", status="available"))
    await db_session.commit()

    try:
        response = await editor_client.post(
            f"/api/training/events/{training_event.id}/simulate/checkin",
            json={"count": 3, "over_minutes": 5},
        )
        assert response.status_code == 200
        data = response.json()
        assert data["checked_in"] == []
        assert len(data["scheduled"]) == 3
        assert data["trickle_minutes"] == 5

        # A second trickle while one is running is refused.
        response = await editor_client.post(
            f"/api/training/events/{training_event.id}/simulate/checkin",
            json={"count": 3, "over_minutes": 5},
        )
        assert response.status_code == 409
    finally:
        task = _trickle_tasks.pop(training_event.id, None)
        if task:
            task.cancel()


# ============================================
# Simulated Reko Report Photos
# ============================================


@pytest_asyncio.fixture
async def reko_incident(db_session: AsyncSession, training_event: Event) -> Incident:
    """An incident awaiting Reko (status reko) in the training event."""
    incident = Incident(
        id=uuid4(),
        event_id=training_event.id,
        title="Brand Dachstock",
        type="brandbekaempfung",
        priority="high",
        status="reko",
        location_address="Hauptstrasse 1, 4104 Oberwil",
        description="Starke Rauchentwicklung aus dem Dachstock.",
    )
    db_session.add(incident)
    await db_session.commit()
    await db_session.refresh(incident)
    return incident


def _install_photo_pool(tmp_path, monkeypatch, incident_type: str):
    """Stub the offline pool + photo storage; forces 2 photos per report.

    Takes the incident type because the pool is per type on disk — the Reko
    inject exercises a Brand, the Rapport inject an Elementarereignis, and a
    pool built for the wrong type would silently yield no photos at all.
    """
    import io

    from PIL import Image

    from app.services import training_photos
    from app.services.photo_storage import photo_storage

    pool = tmp_path / "pool" / incident_type
    pool.mkdir(parents=True)
    for i in range(1, 4):
        img = Image.new("RGB", (64, 48), (200, 30, 30))
        buf = io.BytesIO()
        img.save(buf, format="JPEG")
        (pool / f"{i:02d}.jpg").write_bytes(buf.getvalue())

    photos_dir = tmp_path / "photos"
    monkeypatch.setattr(training_photos, "POOL_DIR", tmp_path / "pool")
    monkeypatch.setattr(training_photos, "_PHOTO_COUNT_WEIGHTS", (0, 0, 1))
    monkeypatch.setattr(photo_storage, "photos_dir", photos_dir)
    return photos_dir


@pytest.fixture
def stub_photo_pool(tmp_path, monkeypatch):
    """The pool as the Reko inject sees it (`reko_incident` is a Brand)."""
    return _install_photo_pool(tmp_path, monkeypatch, "brandbekaempfung")


@pytest.mark.asyncio
@pytest.mark.api
@pytest.mark.parametrize("is_relevant", [True, False])
async def test_reko_report_step_attaches_the_wording_image_alone(
    db_session: AsyncSession,
    training_event: Event,
    reko_incident: Incident,
    stub_photo_pool,
    tmp_path,
    monkeypatch,
    is_relevant: bool,
):
    """Only relevant Reko reports get a photo: the exact wording image, alone – the type pool
    (red fixture photos here) is only the fallback for a text without one (pass 5, S7)."""
    import json
    import re

    from PIL import Image

    from app.services import training_photos, training_simulation_data

    summary, other_summary = training_simulation_data._SUMMARIES["brand_dachstock"][:2]
    image_dir = tmp_path / "summary-images"
    image_dir.mkdir()
    manifest = {}
    for text, colour in [(summary, "blue"), (other_summary, "green")]:
        key = training_photos.summary_image_key(text)
        filename = f"{key}.webp"
        Image.new("RGB", (64, 48), colour).save(image_dir / filename)
        manifest[key] = [{"file": filename, "prompt": text, "scene": "as_found", "style": "phone"}]
    (image_dir / "manifest.json").write_text(json.dumps(manifest))
    monkeypatch.setattr(training_photos, "SUMMARY_IMAGE_DIR", image_dir)
    monkeypatch.setattr(training_simulation_data, "generate_summary", lambda *_: summary)
    monkeypatch.setattr(training_simulation_data.random, "random", lambda: 0.99 if is_relevant else 0.01)

    report = await file_reko_report(db_session, reko_incident)

    photos = report.photos_json or []
    assert report.is_relevant is is_relevant
    if is_relevant:
        assert report.summary_text == summary
        [filename] = photos
        assert re.match(r"^[0-9a-f-]{36}\.jpg$", filename)
        with Image.open(stub_photo_pool / str(reko_incident.id) / filename) as image:
            assert image.getpixel((0, 0))[2] > 240  # the blue wording illustration, no red type photo
    else:
        assert photos == []


@pytest.mark.asyncio
@pytest.mark.api
async def test_reko_report_step_without_pool_still_succeeds(
    db_session: AsyncSession,
    reko_incident: Incident,
    tmp_path,
    monkeypatch,
):
    """A brigade that stripped both asset sets gets reports without photos."""
    from app.services import training_photos, training_simulation_data
    from app.services.photo_storage import photo_storage

    monkeypatch.setattr(training_photos, "POOL_DIR", tmp_path / "missing-pool")
    monkeypatch.setattr(training_photos, "SUMMARY_IMAGE_DIR", tmp_path / "missing-summary-images")
    monkeypatch.setattr(training_simulation_data.random, "random", lambda: 0.99)
    monkeypatch.setattr(photo_storage, "photos_dir", tmp_path / "photos")

    report = await file_reko_report(db_session, reko_incident)
    assert report.photos_json in (None, [])


# ============================================
# Schadenplatz-Rapport injects (plan 25, §16)
# ============================================


@pytest_asyncio.fixture
async def rapport_incident(db_session: AsyncSession, training_event: Event) -> Incident:
    """A finished Schadenplatz with a crew, a leader of record and material.

    Completed on purpose: that is the state the bulk inject picks up, and the
    state in which `IncidentAssignment.is_leader` has been cleared from every
    row — so the leader can only come from `Incident.leader_personnel_id`
    through the resolver (decision 29).
    """
    from app.models import IncidentAssignment, Material, Personnel

    leader = Personnel(id=uuid4(), name="Muster Hans", role="Offizier", status="available")
    helper = Personnel(id=uuid4(), name="Muster Anna", role="Soldat", status="available")
    pump = Material(id=uuid4(), name="Tauchpumpe Gr.", type="Tauchpumpen", location="MoWa", status="available")
    binder = Material(
        id=uuid4(),
        name="Ölbindemittel",
        type="Ölwehr",
        location="Magazin",
        status="available",
        consumable=True,
    )
    db_session.add_all([leader, helper, pump, binder])
    await db_session.flush()

    incident = Incident(
        id=uuid4(),
        event_id=training_event.id,
        title="Wasser im Keller MFH",
        type="elementarereignis",
        priority="medium",
        status="complete",
        completed_at=datetime.now(UTC),
        location_address="Mühlemattstrasse 12, 4104 Oberwil",
        description="Ca. 20 cm Wasser im Keller.",
        leader_personnel_id=leader.id,
    )
    db_session.add(incident)
    await db_session.flush()
    for resource_type, resource in (
        ("personnel", leader),
        ("personnel", helper),
        ("material", pump),
        ("material", binder),
    ):
        db_session.add(
            IncidentAssignment(
                id=uuid4(),
                incident_id=incident.id,
                resource_type=resource_type,
                resource_id=resource.id,
            )
        )
    await db_session.commit()
    await db_session.refresh(incident)
    return incident


@pytest.mark.asyncio
@pytest.mark.api
@pytest.mark.parametrize(
    "path",
    [
        "simulate/rapport/{incident}",
        "simulate/field-message/{incident}",
        "simulate/arrived/{incident}",
        "simulate/pickup/{incident}",
    ],
)
async def test_rapport_injects_only_touch_training_events(
    editor_client: AsyncClient, db_session: AsyncSession, live_event: Event, path: str
):
    """A live Ereignis is not a rehearsal — every inject refuses it."""
    incident = Incident(
        id=uuid4(),
        event_id=live_event.id,
        title="Wasser im Keller",
        type="elementarereignis",
        priority="low",
        status="complete",
        completed_at=datetime.now(UTC),
    )
    db_session.add(incident)
    await db_session.commit()

    url = f"/api/training/events/{live_event.id}/{path.format(incident=incident.id)}"
    response = await editor_client.post(url)
    assert response.status_code == 400

    bulk = await editor_client.post(f"/api/training/events/{live_event.id}/simulate/rapport")
    assert bulk.status_code == 400


@pytest.mark.asyncio
@pytest.mark.api
async def test_simulate_rapport_files_a_real_rapport(
    editor_client: AsyncClient, training_event: Event, rapport_incident: Incident
):
    """The inject goes through the shared upsert, so the result IS a rapport.

    Asserted through the KP-parity GET rather than by re-checking columns: if it
    reads back as a submitted rapport there, it obeys exactly the rules a
    crew-filed one obeys.
    """
    response = await editor_client.post(
        f"/api/training/events/{training_event.id}/simulate/rapport/{rapport_incident.id}"
    )
    assert response.status_code == 200
    inject = response.json()
    assert inject["incident_id"] == str(rapport_incident.id)
    # 70/30 between the EL and another assigned person — both are Muster names,
    # and neither is the editor: a simulated rapport comes from the field.
    assert inject["filed_by"] in {"Muster Hans", "Muster Anna"}

    rapport = (await editor_client.get(f"/api/incidents/{rapport_incident.id}/rapport")).json()
    assert rapport["exists"] is True
    assert rapport["is_draft"] is False
    assert rapport["submitted_at"] is not None
    # Frozen at submit (decision 6) — a later board edit cannot change it.
    assert rapport["cost_snapshot_json"]
    assert rapport["kurzbericht"]
    assert len(rapport["materials"]) == 2
    assert rapport["created_by_name"] in {"Muster Hans", "Muster Anna"}
    assert rapport["created_in_kp"] is False


@pytest.mark.asyncio
@pytest.mark.api
async def test_simulate_rapport_never_leaves_a_consumable_on_site(
    editor_client: AsyncClient, training_event: Event, rapport_incident: Incident
):
    """Decision 26: a consumable that was used is gone. Rate 0 %, always."""
    response = await editor_client.post(
        f"/api/training/events/{training_event.id}/simulate/rapport/{rapport_incident.id}"
    )
    assert response.status_code == 200

    rapport = (await editor_client.get(f"/api/incidents/{rapport_incident.id}/rapport")).json()
    consumables = [row for row in rapport["materials"] if row["consumable"]]
    assert consumables, "fixture must contain a consumable for this to mean anything"
    assert all(row["left_on_site"] is False for row in consumables)


@pytest.mark.asyncio
@pytest.mark.api
async def test_simulate_rapport_never_leaves_a_phone_without_a_name(
    editor_client: AsyncClient, training_event: Event, rapport_incident: Incident
):
    """§18.31: the owner block is Name + Telefon, and the number needs an owner.

    The KFZ line this test used to guard went with the free-text box: a plate has
    no field left to live in, and inventing one on the strength of an exercise
    would be a schema decision taken by a simulator.
    """
    response = await editor_client.post(
        f"/api/training/events/{training_event.id}/simulate/rapport/{rapport_incident.id}"
    )
    assert response.status_code == 200

    rapport = (await editor_client.get(f"/api/incidents/{rapport_incident.id}/rapport")).json()
    if rapport["owner_phone"]:
        assert rapport["owner_name"]


@pytest.mark.asyncio
@pytest.mark.api
async def test_simulate_bulk_rapport_covers_80_percent_and_leaves_gaps(
    editor_client: AsyncClient, db_session: AsyncSession, training_event: Event
):
    """80 %, rounded down: five completed Schadenplätze leave one for the Restliste."""
    incidents = []
    for index in range(5):
        incident = Incident(
            id=uuid4(),
            event_id=training_event.id,
            title=f"Wasser im Keller {index}",
            type="elementarereignis",
            priority="low",
            status="complete",
            completed_at=datetime.now(UTC),
            location_address=f"Musterstrasse {index}, 4104 Oberwil",
        )
        db_session.add(incident)
        incidents.append(incident)
    await db_session.commit()

    response = await editor_client.post(f"/api/training/events/{training_event.id}/simulate/rapport")
    assert response.status_code == 200
    data = response.json()
    assert data["candidates"] == 5
    assert data["covered"] == 4
    assert data["skipped"] == 1
    assert len(data["rapports"]) == 4

    # The gap is real, not just a counter: exactly one incident is still without
    # a rapport, which is what the Restliste shows at 02:00.
    from sqlalchemy import select

    from app.models import SchadenplatzReport

    filed = (
        (await db_session.execute(select(SchadenplatzReport.incident_id).where(SchadenplatzReport.is_draft.is_(False))))
        .scalars()
        .all()
    )
    assert len({i.id for i in incidents} - set(filed)) == 1


@pytest.mark.asyncio
@pytest.mark.api
async def test_simulate_bulk_rapport_skips_incidents_that_already_have_one(
    editor_client: AsyncClient, training_event: Event, rapport_incident: Incident
):
    """A filed rapport is never overwritten — the bulk fills gaps, nothing else."""
    first = await editor_client.post(f"/api/training/events/{training_event.id}/simulate/rapport/{rapport_incident.id}")
    assert first.status_code == 200

    response = await editor_client.post(f"/api/training/events/{training_event.id}/simulate/rapport")
    assert response.status_code == 200
    assert response.json()["candidates"] == 0


@pytest.mark.asyncio
async def test_field_complete_step_stamps_provenance_and_rings_the_bell(
    db_session: AsyncSession, test_editor: User, active_incident: Incident
):
    """The Regie's «Einsatz beendet» goes through the KP-parity CRUD: the bell rings and the
    audit entry carries the operator, since a KP write leaves the personnel FK NULL (decision 28)."""
    from sqlalchemy import select

    from app.models import AuditLog, Notification

    await report_field_complete(db_session, active_incident, user=test_editor, pickup_needed=False, request=None)
    assert active_incident.field_complete_reported_at is not None
    # Informational only — closing stays the operator's board action.
    assert active_incident.status == "active"
    assert active_incident.field_complete_reported_by is None

    notification = await db_session.scalar(
        select(Notification).where(
            Notification.incident_id == active_incident.id, Notification.type == "field_complete"
        )
    )
    assert notification is not None
    entry = await db_session.scalar(
        select(AuditLog).where(AuditLog.resource_id == active_incident.id, AuditLog.action_type == "field_complete")
    )
    assert entry is not None
    assert entry.user_id == test_editor.id


@pytest.mark.asyncio
async def test_field_complete_step_raises_and_clears_the_abholung(
    db_session: AsyncSession, test_editor: User, active_incident: Incident
):
    """ "Kommt ihr selbst zurück?" — «nein» raises the Abholung, a later «ja» clears it."""
    await report_field_complete(db_session, active_incident, user=test_editor, pickup_needed=True, request=None)
    assert active_incident.pickup_needed is True
    assert active_incident.pickup_requested_at is not None

    await report_field_complete(db_session, active_incident, user=test_editor, pickup_needed=False, request=None)
    assert active_incident.pickup_needed is False


@pytest.mark.asyncio
@pytest.mark.parametrize("open_pickup", [False, True])
async def test_field_complete_step_fahrt_selbst_is_the_crews_answer(
    db_session: AsyncSession, test_editor: User, active_incident: Incident, open_pickup: bool
):
    """«Fährt selbst» reaches the Chronik as that answer – with or without an open Abholung,
    never as the KP's «Abholung disponiert» (Sol review A2, S5)."""
    from sqlalchemy import select

    from app.models import AuditLog

    if open_pickup:
        await report_field_complete(db_session, active_incident, user=test_editor, pickup_needed=True, request=None)
    await report_field_complete(db_session, active_incident, user=test_editor, pickup_needed=False, request=None)
    assert active_incident.pickup_needed is False

    answers = (
        await db_session.scalars(
            select(AuditLog).where(
                AuditLog.resource_id == active_incident.id, AuditLog.action_type == "field_pickup_cleared"
            )
        )
    ).all()
    assert [a.changes_json["self_drive"] for a in answers] == [True]
    # the operator who ran the step, as for every other KP-parity write
    assert answers[0].user_id == test_editor.id


@pytest.mark.asyncio
@pytest.mark.parametrize(("stays", "expected"), [(True, False), (False, True)])
async def test_field_complete_step_auto_answer_follows_the_pill(
    db_session: AsyncSession,
    test_editor: User,
    active_incident: Incident,
    stays: bool,
    expected: bool,
):
    """«Lage entscheidet»: a vehicle «bleibt vor Ort» → «fährt selbst»; «kehrt zurück» → Abholung."""
    from app.models import IncidentAssignment, Vehicle

    vehicle = Vehicle(id=uuid4(), name="TLF 1", type="TLF", status="available")
    db_session.add(vehicle)
    await db_session.flush()
    db_session.add(
        IncidentAssignment(
            incident_id=active_incident.id, resource_type="vehicle", resource_id=vehicle.id, driver_stay=stays
        )
    )
    await db_session.commit()

    await report_field_complete(db_session, active_incident, user=test_editor, pickup_needed=None, request=None)
    assert active_incident.pickup_needed is expected


@pytest.mark.asyncio
@pytest.mark.api
async def test_simulate_field_message_reaches_the_kp(
    editor_client: AsyncClient, db_session: AsyncSession, training_event: Event, active_incident: Incident
):
    """The generic channel: a chip or a sentence, as a `field_message` bell entry."""
    from sqlalchemy import select

    from app.models import Notification

    response = await editor_client.post(
        f"/api/training/events/{training_event.id}/simulate/field-message/{active_incident.id}"
    )
    assert response.status_code == 200
    assert response.json()["message"]

    notification = (
        (
            await db_session.execute(
                select(Notification).where(
                    Notification.incident_id == active_incident.id,
                    Notification.type == "field_message",
                )
            )
        )
        .scalars()
        .first()
    )
    assert notification is not None
    assert "Meldung vom Feld" in notification.message


# ============================================
# "Angekommen" und die Abholung als eigene Meldungen
# ============================================
#
# The two field reports an exercise could not produce until now. Both go
# through `crud/feld.py` — the same call the `/feld` button and the KP-parity
# endpoint make — so what the KP sees in a drill is what it will see at 02:00.


@pytest_asyncio.fixture
async def crewed_incident(db_session: AsyncSession, training_event: Event) -> Incident:
    """An incident being worked, with a leader of record and a second person.

    A crew is what makes the provenance assertions mean anything: with nobody
    assigned the simulator honestly falls back to the editor ("im KP erfasst").
    """
    from app.models import IncidentAssignment, Personnel

    leader = Personnel(id=uuid4(), name="Muster Hans", role="Offizier", status="available")
    helper = Personnel(id=uuid4(), name="Muster Anna", role="Soldat", status="available")
    db_session.add_all([leader, helper])
    await db_session.flush()

    incident = Incident(
        id=uuid4(),
        event_id=training_event.id,
        title="Wasser im Keller MFH",
        type="elementarereignis",
        priority="medium",
        status="active",
        location_address="Mühlemattstrasse 12, 4104 Oberwil",
        description="Ca. 20 cm Wasser im Keller.",
        leader_personnel_id=leader.id,
        zu_fuss=True,
    )
    db_session.add(incident)
    await db_session.flush()
    for person in (leader, helper):
        db_session.add(
            IncidentAssignment(
                id=uuid4(),
                incident_id=incident.id,
                resource_type="personnel",
                resource_id=person.id,
            )
        )
    await db_session.commit()
    await db_session.refresh(incident)
    return incident


@pytest.mark.asyncio
@pytest.mark.api
async def test_simulate_arrived_stamps_the_rapport_and_rings_the_bell(
    editor_client: AsyncClient, db_session: AsyncSession, training_event: Event, crewed_incident: Incident
):
    """ "Angekommen" writes the Rapport row, the bell and the Journal entry.

    The column is the one a crew's own tap writes — `arrived_at` on
    `schadenplatz_reports`, with the arrival's own `arrived_by_personnel_id` —
    because the inject calls `record_arrival`, not a training-only write.
    """
    from sqlalchemy import select

    from app.models import AuditLog, Notification, SchadenplatzReport

    response = await editor_client.post(
        f"/api/training/events/{training_event.id}/simulate/arrived/{crewed_incident.id}"
    )
    assert response.status_code == 200
    assert response.json()["message"].startswith("Angekommen: Mühlemattstrasse 12")

    report = (
        (
            await db_session.execute(
                select(SchadenplatzReport).where(SchadenplatzReport.incident_id == crewed_incident.id)
            )
        )
        .scalars()
        .first()
    )
    assert report is not None
    assert report.arrived_at is not None
    # From the field, not from the KP: the crew's name is on the arrival.
    assert report.arrived_by_personnel_id is not None
    assert report.arrived_by_user_id is None
    # A crew that has arrived has not filed anything yet.
    assert report.is_draft is True

    notification = (
        (
            await db_session.execute(
                select(Notification).where(
                    Notification.incident_id == crewed_incident.id,
                    Notification.type == "field_arrived",
                )
            )
        )
        .scalars()
        .first()
    )
    assert notification is not None
    assert "Angekommen" in notification.message
    assert any(name in notification.message for name in ("Muster Hans", "Muster Anna"))

    entry = (
        (
            await db_session.execute(
                select(AuditLog).where(
                    AuditLog.resource_id == crewed_incident.id,
                    AuditLog.action_type == "field_arrived",
                )
            )
        )
        .scalars()
        .first()
    )
    assert entry is not None


@pytest.mark.asyncio
@pytest.mark.api
async def test_simulate_arrived_never_moves_an_existing_arrival(
    editor_client: AsyncClient, db_session: AsyncSession, training_event: Event, crewed_incident: Incident
):
    """`only_if_unset`, exactly as the field button: a second tap does nothing."""
    from sqlalchemy import select

    from app.models import SchadenplatzReport

    url = f"/api/training/events/{training_event.id}/simulate/arrived/{crewed_incident.id}"
    assert (await editor_client.post(url)).status_code == 200

    report = (
        (
            await db_session.execute(
                select(SchadenplatzReport).where(SchadenplatzReport.incident_id == crewed_incident.id)
            )
        )
        .scalars()
        .first()
    )
    assert report is not None
    first = report.arrived_at

    again = await editor_client.post(url)
    assert again.status_code == 200
    assert "bereits gemeldet" in again.json()["message"]

    await db_session.refresh(report)
    assert report.arrived_at == first


@pytest.mark.asyncio
@pytest.mark.api
async def test_simulate_pickup_raises_and_clears_the_warning(
    editor_client: AsyncClient, db_session: AsyncSession, training_event: Event, crewed_incident: Incident
):
    """The Trupp asks for a lift later — and reports the bus arrived (decision 24).

    Both halves matter: an exercise that can only raise the warning leaves the
    Restliste with a Trupp that never gets picked up.
    """
    from sqlalchemy import select

    from app.models import Notification

    url = f"/api/training/events/{training_event.id}/simulate/pickup/{crewed_incident.id}"
    needed = await editor_client.post(url, json={"needed": True})
    assert needed.status_code == 200
    assert "Abholung nötig" in needed.json()["message"]

    await db_session.refresh(crewed_incident)
    assert crewed_incident.pickup_needed is True
    # zu Fuss vor Ort — the note the simulator derives from the situation.
    assert crewed_incident.pickup_note == "Trupp zu Fuss vor Ort"
    assert crewed_incident.pickup_requested_at is not None
    # Filed by the crew, so the personnel FK is set (a KP write leaves it NULL).
    assert crewed_incident.pickup_requested_by is not None

    warning = (
        (
            await db_session.execute(
                select(Notification).where(
                    Notification.incident_id == crewed_incident.id,
                    Notification.type == "field_pickup",
                )
            )
        )
        .scalars()
        .first()
    )
    assert warning is not None
    assert warning.severity == "warning"

    done = await editor_client.post(url, json={"needed": False})
    assert done.status_code == 200
    assert "Abholung disponiert" in done.json()["message"]
    # The lift came – never the crew's «Wir fahren selbst», although a crew member files it.
    from app.models import AuditLog

    cleared = (
        await db_session.execute(
            select(AuditLog).where(
                AuditLog.resource_id == crewed_incident.id, AuditLog.action_type == "field_pickup_cleared"
            )
        )
    ).scalar_one()
    assert cleared.changes_json["self_drive"] is False

    await db_session.refresh(crewed_incident)
    assert crewed_incident.pickup_needed is False
    assert crewed_incident.pickup_note is None
    assert crewed_incident.pickup_requested_by is None


@pytest.mark.asyncio
@pytest.mark.api
async def test_simulate_pickup_on_a_live_event_is_refused(
    editor_client: AsyncClient, db_session: AsyncSession, live_event: Event
):
    """The training guard on the two new routes, asserted against a live Ereignis.

    A training-generated field report reaching a live incident is the worst
    failure this feature has, so it is checked here as well as in the shared
    parametrised guard above — including the unknown-event 404.
    """
    incident = Incident(
        id=uuid4(),
        event_id=live_event.id,
        title="Wasser im Keller",
        type="elementarereignis",
        priority="low",
        status="active",
    )
    db_session.add(incident)
    await db_session.commit()

    for path in ("arrived", "pickup"):
        live = await editor_client.post(f"/api/training/events/{live_event.id}/simulate/{path}/{incident.id}")
        assert live.status_code == 400
        assert live.json()["detail"] == "Nur für Übungen verfügbar"

        unknown = await editor_client.post(f"/api/training/events/{uuid4()}/simulate/{path}/{incident.id}")
        assert unknown.status_code == 404

    # Nothing was written on the way out.
    await db_session.refresh(incident)
    assert incident.pickup_needed is False


@pytest.mark.asyncio
@pytest.mark.api
async def test_simulate_rapport_attaches_pool_photos(
    editor_client: AsyncClient,
    training_event: Event,
    rapport_incident: Incident,
    tmp_path,
    monkeypatch,
):
    """A simulated rapport carries scene photos, like the simulated Reko does.

    Read back through the KP-parity GET: if the photos are on the rapport there,
    they went on through the same door a crew's upload uses.
    """
    import re

    photos_dir = _install_photo_pool(tmp_path, monkeypatch, rapport_incident.type)

    response = await editor_client.post(
        f"/api/training/events/{training_event.id}/simulate/rapport/{rapport_incident.id}"
    )
    assert response.status_code == 200
    assert response.json()["photos"] == 2

    rapport = (await editor_client.get(f"/api/incidents/{rapport_incident.id}/rapport")).json()
    assert len(rapport["photos"]) == 2
    for filename in rapport["photos"]:
        assert re.match(r"^[0-9a-f-]{36}\.jpg$", filename)
        assert (photos_dir / str(rapport_incident.id) / filename).exists()


@pytest.mark.asyncio
@pytest.mark.api
async def test_simulate_rapport_without_a_pool_still_files(
    editor_client: AsyncClient,
    training_event: Event,
    rapport_incident: Incident,
    tmp_path,
    monkeypatch,
):
    """A brigade that stripped the bundled pool gets a rapport without photos."""
    from app.services import training_photos
    from app.services.photo_storage import photo_storage

    monkeypatch.setattr(training_photos, "POOL_DIR", tmp_path / "missing-pool")
    monkeypatch.setattr(photo_storage, "photos_dir", tmp_path / "photos")

    response = await editor_client.post(
        f"/api/training/events/{training_event.id}/simulate/rapport/{rapport_incident.id}"
    )
    assert response.status_code == 200
    assert response.json()["photos"] == 0


# ============================================
# Automatik switch + stopping a trickle
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_autogen_switch_records_the_run(editor_client: AsyncClient, training_event: Event):
    """On = a run for THIS Übung; the generic settings PATCH may not flip the switch alone."""
    response = await editor_client.put(f"/api/training/events/{training_event.id}/autogen", json={"enabled": True})
    assert response.status_code == 200
    state = response.json()
    assert state["enabled"] is True
    assert state["run"]["event_id"] == str(training_event.id)
    assert state["run"]["stopped"] is None

    regie = (await editor_client.get(f"/api/training/events/{training_event.id}/regie")).json()
    assert regie["automatik"] == state

    response = await editor_client.patch("/api/settings/training_autogen_enabled", json={"value": "false"})
    assert response.status_code == 403


@pytest.mark.asyncio
@pytest.mark.api
async def test_stop_trickled_checkin(editor_client: AsyncClient, db_session: AsyncSession, training_event: Event):
    """Stopping a trickle says how many people will no longer arrive; with none running, 0."""
    from app.models import Personnel

    for i in range(3):
        db_session.add(Personnel(id=uuid4(), name=f"AdF Stop {i}", status="available"))
    await db_session.commit()

    url = f"/api/training/events/{training_event.id}/simulate/checkin"
    assert (await editor_client.post(url, json={"count": 3, "over_minutes": 5})).status_code == 200

    response = await editor_client.delete(url)
    assert response.status_code == 200
    assert response.json() == {"stopped": 3}
    assert (await editor_client.delete(url)).json() == {"stopped": 0}
