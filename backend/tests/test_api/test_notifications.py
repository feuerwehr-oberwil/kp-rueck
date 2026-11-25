"""Tests for Notification API endpoints.

Tests cover:
- Notification retrieval for events
- Notification dismissal
- Notification settings CRUD
- Permission enforcement (editor vs viewer)
- Notification evaluation rules
"""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.main import app
from app.models import Event, Incident, Notification, User
from app.services import notification_service
from tests.conftest import TEST_PASSWORD

# ============================================
# Fixtures
# ============================================


@pytest_asyncio.fixture
async def test_incident(db_session: AsyncSession, test_event: Event) -> Incident:
    """Overrides conftest's: the notification texts a test reads name «Test Incident»."""
    incident = Incident(
        id=uuid4(),
        event_id=test_event.id,
        title="Test Incident",
        type="brandbekaempfung",
        status="incoming",
        priority="medium",
        created_at=datetime.now(UTC),
    )
    db_session.add(incident)
    await db_session.commit()
    await db_session.refresh(incident)
    return incident


@pytest_asyncio.fixture
async def test_notification(db_session: AsyncSession, test_event: Event, test_incident: Incident) -> Notification:
    """Create a test notification."""
    notification = Notification(
        id=uuid4(),
        type="time_overdue",
        severity="warning",
        message="Test notification message",
        incident_id=test_incident.id,
        event_id=test_event.id,
        created_at=datetime.now(UTC),
        dismissed=False,
    )
    db_session.add(notification)
    await db_session.commit()
    await db_session.refresh(notification)
    return notification


# ============================================
# Get Notifications Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_get_notifications_requires_auth(client: AsyncClient, test_event: Event):
    """Test that getting notifications requires authentication."""
    response = await client.get(f"/api/notifications/?event_id={test_event.id}")
    assert response.status_code == 401


@pytest.mark.asyncio
@pytest.mark.api
async def test_get_notifications_requires_event_id(editor_client: AsyncClient):
    """Test that getting notifications requires event_id parameter."""
    response = await editor_client.get("/api/notifications/")
    assert response.status_code == 422  # Missing required query param


@pytest.mark.asyncio
@pytest.mark.api
async def test_get_notifications_empty(editor_client: AsyncClient, test_event: Event):
    """Test getting notifications when none exist."""
    response = await editor_client.get(f"/api/notifications/?event_id={test_event.id}")
    assert response.status_code == 200
    assert response.json() == []


@pytest.mark.asyncio
@pytest.mark.api
async def test_get_notifications_success(
    editor_client: AsyncClient, test_event: Event, test_notification: Notification
):
    """Test getting notifications successfully."""
    response = await editor_client.get(f"/api/notifications/?event_id={test_event.id}")
    assert response.status_code == 200
    notifications = response.json()
    assert len(notifications) == 1
    assert notifications[0]["id"] == str(test_notification.id)
    assert notifications[0]["message"] == test_notification.message


@pytest.mark.asyncio
@pytest.mark.api
async def test_get_notifications_viewer_can_read(
    viewer_client: AsyncClient, test_event: Event, test_notification: Notification
):
    """Test that viewers can get notifications."""
    response = await viewer_client.get(f"/api/notifications/?event_id={test_event.id}")
    assert response.status_code == 200
    assert len(response.json()) == 1


@pytest.mark.asyncio
@pytest.mark.api
async def test_get_notifications_invalid_event_id(editor_client: AsyncClient):
    """Test getting notifications for non-existent event returns empty list."""
    response = await editor_client.get(f"/api/notifications/?event_id={uuid4()}")
    assert response.status_code == 200
    assert response.json() == []


@pytest.mark.asyncio
@pytest.mark.api
async def test_reading_the_bell_evaluates_no_rule_and_writes_no_row(
    viewer_client: AsyncClient, db_session: AsyncSession, test_event: Event, test_incident: Incident
):
    """The watch loop evaluates (background/notification_watch.py). A wall display that asks
    for the list gets the stored rows, and its GET leaves the table as it was."""
    test_incident.created_at = datetime.now(UTC) - timedelta(hours=2)  # overdue, and no row says so yet
    await db_session.commit()

    response = await viewer_client.get(f"/api/notifications/?event_id={test_event.id}")

    assert response.status_code == 200
    assert response.json() == []
    assert (await db_session.scalars(select(Notification.id))).all() == []


@pytest.mark.asyncio
@pytest.mark.api
async def test_on_the_demo_the_bell_reads_only_the_visitors_own_ereignis(
    editor_client: AsyncClient, client: AsyncClient, db_session: AsyncSession, test_editor: User, monkeypatch
):
    """Two visitors share the demo account; the stored rows of one's Ereignis are not the other's to read."""
    monkeypatch.setattr(settings, "demo_mode", True)
    own = (await editor_client.post("/api/events/", json={"name": "Meine Lage"})).json()["id"]
    db_session.add(Notification(type="no_personnel", severity="critical", message="Keine Mannschaft", event_id=own))
    await db_session.commit()

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as other_visitor:
        login = await other_visitor.post(
            "/api/auth/login", data={"username": test_editor.username, "password": TEST_PASSWORD}
        )
        assert login.status_code == 200
        foreign = await other_visitor.get(f"/api/notifications/?event_id={own}")

    assert foreign.json() == []
    assert len((await editor_client.get(f"/api/notifications/?event_id={own}")).json()) == 1


# ============================================
# Dismiss Notification Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_dismiss_notification_requires_auth(client: AsyncClient, test_notification: Notification):
    """Test that dismissing notification requires authentication."""
    response = await client.post(f"/api/notifications/{test_notification.id}/dismiss")
    assert response.status_code == 401


@pytest.mark.asyncio
@pytest.mark.api
async def test_dismiss_notification_success(editor_client: AsyncClient, test_notification: Notification):
    """Test dismissing a notification successfully."""
    response = await editor_client.post(f"/api/notifications/{test_notification.id}/dismiss")
    assert response.status_code == 204


@pytest.mark.asyncio
@pytest.mark.api
async def test_a_dismiss_with_a_stale_version_is_a_coded_409(
    editor_client: AsyncClient, test_notification: Notification
):
    url = f"/api/notifications/{test_notification.id}/dismiss"
    stale = await editor_client.post(url, json={"version": "0000000000000000"})
    assert stale.status_code == 409
    assert stale.json()["code"] == "notification_changed"
    assert (await editor_client.post(url, json={"version": test_notification.version})).status_code == 204


@pytest.mark.asyncio
@pytest.mark.api
async def test_a_second_dismissal_keeps_the_first_ones_time(
    editor_client: AsyncClient, test_notification: Notification, db_session: AsyncSession
):
    # Two boards dismiss the same row: the later one moved `dismissed_at`, and a fatigue
    # re-alarm counts from it.
    url = f"/api/notifications/{test_notification.id}/dismiss"
    assert (await editor_client.post(url, json={"version": test_notification.version})).status_code == 204
    await db_session.refresh(test_notification)
    first = test_notification.dismissed_at
    assert (await editor_client.post(url, json={"version": test_notification.version})).status_code == 204
    await db_session.refresh(test_notification)
    assert first is not None and test_notification.dismissed_at == first


@pytest.mark.asyncio
@pytest.mark.api
async def test_a_dismissal_of_an_auto_resolved_row_names_the_operator(
    editor_client: AsyncClient, test_notification: Notification, db_session: AsyncSession, test_editor: User
):
    # The poll resolved the warning the operator was reading: their dismissal still acknowledges it.
    test_notification.dismissed = True
    await db_session.commit()
    url = f"/api/notifications/{test_notification.id}/dismiss"
    assert (await editor_client.post(url, json={"version": test_notification.version})).status_code == 204
    await db_session.refresh(test_notification)
    assert test_notification.dismissed_by == test_editor.id


@pytest.mark.asyncio
@pytest.mark.api
async def test_dismiss_notification_not_found(editor_client: AsyncClient):
    """Test dismissing a non-existent notification."""
    response = await editor_client.post(f"/api/notifications/{uuid4()}/dismiss")
    assert response.status_code == 404


@pytest.mark.asyncio
@pytest.mark.api
async def test_dismiss_notification_idempotent(editor_client: AsyncClient, test_notification: Notification):
    """Test that dismissing a notification twice is idempotent."""
    # First dismiss
    response1 = await editor_client.post(f"/api/notifications/{test_notification.id}/dismiss")
    assert response1.status_code == 204

    # Second dismiss (should still succeed)
    response2 = await editor_client.post(f"/api/notifications/{test_notification.id}/dismiss")
    assert response2.status_code == 204


# ============================================
# Get Notification Settings Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_get_notification_settings_requires_auth(client: AsyncClient):
    """Test that getting notification settings requires authentication."""
    response = await client.get("/api/notifications/settings/")
    assert response.status_code == 401


@pytest.mark.asyncio
@pytest.mark.api
async def test_get_notification_settings_success(editor_client: AsyncClient):
    """Test getting notification settings successfully returns defaults."""
    response = await editor_client.get("/api/notifications/settings/")
    assert response.status_code == 200
    data = response.json()

    # Check default values exist
    assert "live_eingegangen_min" in data
    assert "training_eingegangen_min" in data
    assert "fatigue_hours" in data


@pytest.mark.asyncio
@pytest.mark.api
async def test_get_notification_settings_viewer_can_read(viewer_client: AsyncClient):
    """Test that viewers can read notification settings."""
    response = await viewer_client.get("/api/notifications/settings/")
    assert response.status_code == 200


# ============================================
# Update Notification Settings Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_update_notification_settings_requires_auth(client: AsyncClient):
    """Test that updating notification settings requires authentication."""
    response = await client.patch("/api/notifications/settings/", json={"fatigue_hours": 5})
    assert response.status_code == 401


@pytest.mark.asyncio
@pytest.mark.api
async def test_update_notification_settings_success(editor_client: AsyncClient):
    """Test updating notification settings successfully."""
    update_data = {
        "fatigue_hours": 6,
        "live_eingegangen_min": 45,
    }
    response = await editor_client.patch("/api/notifications/settings/", json=update_data)
    assert response.status_code == 200
    data = response.json()
    assert data["fatigue_hours"] == 6
    assert data["live_eingegangen_min"] == 45


@pytest.mark.asyncio
@pytest.mark.api
async def test_update_notification_settings_partial(editor_client: AsyncClient):
    """Test partial update of notification settings."""
    # First get current settings
    response1 = await editor_client.get("/api/notifications/settings/")
    original_fatigue = response1.json()["fatigue_hours"]

    # Update only one field
    response2 = await editor_client.patch(
        "/api/notifications/settings/",
        json={"live_reko_min": 90},
    )
    assert response2.status_code == 200
    data = response2.json()
    assert data["live_reko_min"] == 90
    # Other fields should retain their values
    assert data["fatigue_hours"] == original_fatigue


@pytest.mark.asyncio
@pytest.mark.api
async def test_update_notification_settings_invalid_value(editor_client: AsyncClient):
    """Test updating with invalid values."""
    response = await editor_client.patch(
        "/api/notifications/settings/",
        json={"fatigue_hours": -1},
    )
    # A negative fatigue window is refused by validation
    assert response.status_code == 422


@pytest.mark.asyncio
@pytest.mark.api
async def test_size_limit_zero_switches_the_disk_alarm_off(editor_client: AsyncClient):
    """0 must be storable: it is how an operator turns a disk alarm off.

    The validator used to reject anything below 1 GB, so a limit could be set
    but never unset — while the service reads 0 as "do not measure, do not
    warn". Negative values stay rejected.
    """
    response = await editor_client.patch(
        "/api/notifications/settings/",
        json={"database_size_limit_gb": 0, "photo_size_limit_gb": 0},
    )
    assert response.status_code == 200
    assert response.json()["database_size_limit_gb"] == 0
    assert response.json()["photo_size_limit_gb"] == 0

    assert (
        await editor_client.patch(
            "/api/notifications/settings/",
            json={"database_size_limit_gb": -1},
        )
    ).status_code == 422


@pytest.mark.asyncio
@pytest.mark.api
async def test_update_notification_settings_material_threshold(editor_client: AsyncClient):
    """Test updating material depletion thresholds."""
    update_data = {
        "material_depletion_threshold": {
            "Schläuche": 5,
            "Atemschutz": 3,
        }
    }
    response = await editor_client.patch("/api/notifications/settings/", json=update_data)
    assert response.status_code == 200
    data = response.json()
    assert data["material_depletion_threshold"]["Schläuche"] == 5
    assert data["material_depletion_threshold"]["Atemschutz"] == 3


@pytest.mark.asyncio
@pytest.mark.api
async def test_update_notification_settings_re_alarm(editor_client: AsyncClient):
    """Test updating re-alarm interval."""
    response = await editor_client.patch(
        "/api/notifications/settings/",
        json={"re_alarm_interval_min": 30},
    )
    assert response.status_code == 200
    assert response.json()["re_alarm_interval_min"] == 30


@pytest.mark.asyncio
@pytest.mark.api
async def test_update_notification_settings_toggle_alerts(editor_client: AsyncClient):
    """Test toggling alert categories."""
    update_data = {
        "enabled_time_alerts": False,
        "enabled_resource_alerts": True,
        "enabled_data_quality_alerts": False,
        "enabled_event_alerts": True,
    }
    response = await editor_client.patch("/api/notifications/settings/", json=update_data)
    assert response.status_code == 200
    data = response.json()
    assert data["enabled_time_alerts"] is False
    assert data["enabled_resource_alerts"] is True


# ============================================
# Notification Response Structure Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_notification_response_structure(
    editor_client: AsyncClient, test_event: Event, test_notification: Notification
):
    """Test that notification response contains all expected fields."""
    response = await editor_client.get(f"/api/notifications/?event_id={test_event.id}")
    assert response.status_code == 200
    notifications = response.json()
    assert len(notifications) == 1

    notification = notifications[0]
    expected_fields = [
        "id",
        "type",
        "severity",
        "message",
        "incident_id",
        "event_id",
        "created_at",
        "dismissed",
    ]
    for field in expected_fields:
        assert field in notification, f"Missing field: {field}"


# ============================================
# Multiple Notifications Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_get_multiple_notifications(
    editor_client: AsyncClient, test_event: Event, test_incident: Incident, db_session: AsyncSession
):
    """Test getting multiple notifications."""
    # Create multiple notifications
    for i in range(5):
        notification = Notification(
            id=uuid4(),
            type="time_overdue",
            severity="warning" if i % 2 == 0 else "info",
            message=f"Test notification {i}",
            incident_id=test_incident.id,
            event_id=test_event.id,
            created_at=datetime.now(UTC),
            dismissed=False,
        )
        db_session.add(notification)
    await db_session.commit()

    response = await editor_client.get(f"/api/notifications/?event_id={test_event.id}")
    assert response.status_code == 200
    notifications = response.json()
    assert len(notifications) == 5


@pytest.mark.asyncio
@pytest.mark.api
async def test_dismissed_notifications_included(
    editor_client: AsyncClient, test_event: Event, test_incident: Incident, db_session: AsyncSession
):
    """Test that recently dismissed notifications are included in response."""
    # Create a dismissed notification
    dismissed_notification = Notification(
        id=uuid4(),
        type="time_overdue",
        severity="warning",
        message="Dismissed notification",
        incident_id=test_incident.id,
        event_id=test_event.id,
        created_at=datetime.now(UTC) - timedelta(minutes=30),
        dismissed=True,
        dismissed_at=datetime.now(UTC) - timedelta(minutes=10),
    )
    db_session.add(dismissed_notification)
    await db_session.commit()

    response = await editor_client.get(f"/api/notifications/?event_id={test_event.id}")
    assert response.status_code == 200
    notifications = response.json()
    # Should include the dismissed notification (within 24 hours)
    assert len(notifications) >= 1


# ============================================
# Settings Response Structure Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_settings_response_structure(editor_client: AsyncClient):
    """Test that settings response contains all expected fields."""
    response = await editor_client.get("/api/notifications/settings/")
    assert response.status_code == 200
    data = response.json()

    expected_fields = [
        "live_eingegangen_min",
        "live_reko_min",
        "live_disponiert_min",
        "live_einsatz_hours",
        "live_rueckfahrt_min",
        "live_archive_hours",
        "training_eingegangen_min",
        "training_reko_min",
        "training_disponiert_min",
        "training_einsatz_hours",
        "training_rueckfahrt_min",
        "training_archive_hours",
        "fatigue_hours",
        "material_depletion_threshold",
        "database_size_limit_gb",
        "photo_size_limit_gb",
        "re_alarm_interval_min",
    ]
    for field in expected_fields:
        assert field in data, f"Missing field: {field}"


# ============================================
# Settings Persistence Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_settings_persistence(editor_client: AsyncClient):
    """Test that settings are persisted correctly."""
    # Update settings
    update_data = {"fatigue_hours": 8, "live_eingegangen_min": 30}
    response1 = await editor_client.patch("/api/notifications/settings/", json=update_data)
    assert response1.status_code == 200

    # Retrieve and verify
    response2 = await editor_client.get("/api/notifications/settings/")
    assert response2.status_code == 200
    data = response2.json()
    assert data["fatigue_hours"] == 8
    assert data["live_eingegangen_min"] == 30


# ============================================
# Notification type coverage
# ============================================
#
# The response model enum and the DB CHECK constraint are two lists of the same
# thing. When they drift, the failure is NOT "one bell entry is missing": FastAPI
# validates the whole list response, so a single unknown type turns
# GET /api/notifications/ into a 500 and the operator's bell goes empty. That is
# exactly what the five /feld types did after plan 25.


def _model_notification_types() -> set[str]:
    """The types the `notifications` table actually accepts, read off the CHECK."""
    import re

    from app.models import Notification as NotificationModel

    for constraint in NotificationModel.__table__.constraints:
        if getattr(constraint, "name", None) == "valid_notification_type":
            return set(re.findall(r"'([a-z_]+)'", str(constraint.sqltext)))
    raise AssertionError("valid_notification_type CHECK constraint not found on notifications")


def test_notification_type_enum_covers_check_constraint():
    """Every type the DB stores must be serialisable, or the whole GET 500s."""
    from app.schemas.notifications import NotificationType

    schema_types = {member.value for member in NotificationType}
    assert _model_notification_types() <= schema_types


@pytest.mark.asyncio
@pytest.mark.api
@pytest.mark.parametrize(
    ("notification_type", "severity"),
    [
        ("rapport_submitted", "info"),
        ("field_arrived", "info"),
        ("field_complete", "info"),
        ("field_message", "info"),
        ("field_pickup", "warning"),
    ],
)
async def test_field_notifications_reach_the_kp(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    test_event: Event,
    test_incident: Incident,
    notification_type: str,
    severity: str,
):
    """A /feld report must come back over the API, not blow the response up."""
    notification = Notification(
        id=uuid4(),
        type=notification_type,
        severity=severity,
        message=f"Feldmeldung {notification_type}",
        incident_id=test_incident.id,
        event_id=test_event.id,
        created_at=datetime.now(UTC),
        dismissed=False,
    )
    db_session.add(notification)
    await db_session.commit()

    response = await editor_client.get(f"/api/notifications/?event_id={test_event.id}")
    assert response.status_code == 200
    payload = response.json()
    match = next((n for n in payload if n["id"] == str(notification.id)), None)
    assert match is not None
    assert match["type"] == notification_type
    assert match["severity"] == severity
    assert match["incident_id"] == str(test_incident.id)


# ============================================
# Structured params (type + params, German message as fallback)
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_legacy_row_without_params_serialises_with_its_sentence(
    editor_client: AsyncClient, test_event: Event, test_notification: Notification
):
    """A row from before `params` existed: `params` is null and the German sentence is what the client shows."""
    response = await editor_client.get(f"/api/notifications/?event_id={test_event.id}")
    assert response.status_code == 200
    [row] = response.json()
    assert row["params"] is None
    assert row["message"] == "Test notification message"


@pytest.mark.asyncio
@pytest.mark.api
async def test_new_row_serialises_type_params_and_the_german_fallback(
    editor_client: AsyncClient, db_session: AsyncSession, test_event: Event, test_incident: Incident
):
    """An evaluated rule (no geocoded position) comes back with both: params for the client, message for the rest."""
    test_incident.status = "enroute"
    test_incident.location_lat = None
    await notification_service.evaluate_notifications(db_session, test_event.id)
    await db_session.commit()

    response = await editor_client.get(f"/api/notifications/?event_id={test_event.id}")
    assert response.status_code == 200
    [row] = [n for n in response.json() if n["type"] == "missing_location"]
    assert row["params"] == {"title": "Test Incident"}
    assert row["message"] == "Einsatz 'Test Incident' hat keine geokodierte Position"


@pytest.mark.asyncio
@pytest.mark.api
async def test_a_failed_evaluation_keeps_nothing_it_wrote(
    editor_client, db_session, test_event, test_personnel, monkeypatch
):
    """The time-on-duty step no longer commits in the middle of the request (hunt follow-up
    25.11.): an evaluation that fails after it leaves no half of its result behind."""
    from unittest.mock import AsyncMock

    from sqlalchemy import select

    from app.models import EventAttendance
    from app.services import notification_service
    from app.services.notification_service import NotificationSettings

    monkeypatch.setattr(editor_client._transport, "raise_app_exceptions", False)
    monkeypatch.setattr(
        notification_service,
        "get_notification_settings",
        AsyncMock(return_value=NotificationSettings(fatigue_hours=4)),
    )
    db_session.add(
        EventAttendance(
            event_id=test_event.id,
            personnel_id=test_personnel.id,
            checked_in=True,
            checked_in_at=datetime.now(UTC) - timedelta(hours=8),
        )
    )
    await db_session.commit()
    fatigue = select(Notification.id).where(
        Notification.event_id == test_event.id, Notification.type == "personnel_fatigue"
    )

    with monkeypatch.context() as fault:
        fault.setattr(notification_service, "_deduplicate_and_save", AsyncMock(side_effect=RuntimeError("injected")))
        failed = await editor_client.get("/api/notifications/", params={"event_id": str(test_event.id)})
    assert failed.status_code == 500
    assert (await db_session.scalars(fatigue)).all() == []

    retry = await editor_client.get("/api/notifications/", params={"event_id": str(test_event.id)})
    assert retry.status_code == 200
    assert len((await db_session.scalars(fatigue)).all()) == 1


@pytest.mark.asyncio
async def test_a_resolved_time_on_duty_row_is_listed_once_without_autoflush(db_session, test_event, monkeypatch):
    """Production sessions do not autoflush: the fatigue step flushes what it resolved, or the
    response lists the row as open AND within the 20 dismissed ones (Sol, hunt follow-up 25.11.)."""
    from unittest.mock import AsyncMock

    from sqlalchemy.ext.asyncio import async_sessionmaker

    from app.services import notification_service
    from app.services.notification_service import NotificationSettings

    monkeypatch.setattr(
        notification_service,
        "get_notification_settings",
        AsyncMock(
            return_value=NotificationSettings(
                fatigue_hours=4,
                enabled_time_alerts=False,
                enabled_data_quality_alerts=False,
                enabled_event_alerts=False,
                enabled_geofence_alerts=False,
            )
        ),
    )
    now = datetime.now(UTC)
    for index in range(20):
        db_session.add(
            Notification(
                type="missing_location",
                severity="info",
                message=f"Alt {index}",
                event_id=test_event.id,
                dismissed=True,
                dismissed_at=now - timedelta(minutes=index + 1),
            )
        )
    # Open, but nobody is on duty any more: this evaluation resolves it.
    db_session.add(
        Notification(type="personnel_fatigue", severity="warning", message="Dienstzeit", event_id=test_event.id)
    )
    await db_session.commit()

    maker = async_sessionmaker(
        bind=db_session.bind, expire_on_commit=False, autoflush=False, join_transaction_mode="create_savepoint"
    )
    async with maker() as session:
        listed = await notification_service.evaluate_notifications(session, test_event.id)

    assert len(listed) == len({row.id for row in listed})
    assert sum(1 for row in listed if row.dismissed) == 20
