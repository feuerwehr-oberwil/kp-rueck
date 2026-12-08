"""Tests for the notification_service module.

Tests notification evaluation, settings management, and notification lifecycle including:
- Settings retrieval and persistence
- Time-based alerts
- Resource alerts
- Data quality alerts
- Notification deduplication
- Dismissal functionality
"""

import asyncio
import json
from collections.abc import AsyncGenerator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, patch
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from sqlalchemy import delete, select, text, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.crud.events import update_event_activity
from app.models import (
    Event,
    EventAttendance,
    EventLead,
    FieldRequest,
    Incident,
    IncidentAssignment,
    Material,
    Notification,
    Personnel,
    Setting,
    User,
)
from app.schemas import NotificationSettings
from app.services import notification_params as texts
from app.services.notification_service import (
    NOTIFICATION_SETTINGS_KEY,
    _auto_resolve_stale_notifications,
    _check_data_quality_alerts,
    _check_event_size_alerts,
    _check_resource_alerts,
    _check_time_based_alerts,
    _deduplicate_and_save,
    _sync_fatigue_notification,
    create_reko_notification,
    dismiss_notification,
    evaluate_notifications,
    get_notification_settings,
    save_notification_settings,
)
from app.services.storage_usage import BYTES_PER_GB, StorageUsage
from tests.conftest import wait_until_blocked

# ============================================
# Fixtures
# ============================================


@pytest_asyncio.fixture
async def notif_user(db_session: AsyncSession) -> User:
    """Create a test user for notification tests."""
    user = User(
        id=uuid4(),
        username="notification_test_user",
        password_hash="$2b$12$test",
        role="editor",
    )
    db_session.add(user)
    await db_session.commit()
    await db_session.refresh(user)
    return user


@pytest_asyncio.fixture
async def notif_event(db_session: AsyncSession) -> Event:
    """Create a test event for notification tests."""
    event = Event(
        id=uuid4(),
        name="Notification Test Event",
        training_flag=False,
    )
    db_session.add(event)
    await db_session.commit()
    await db_session.refresh(event)
    return event


@pytest_asyncio.fixture
async def training_event(db_session: AsyncSession) -> Event:
    """Create a training event for notification tests."""
    event = Event(
        id=uuid4(),
        name="Training Event",
        training_flag=True,
    )
    db_session.add(event)
    await db_session.commit()
    await db_session.refresh(event)
    return event


@pytest_asyncio.fixture
async def notif_incident(db_session: AsyncSession, notif_event: Event, notif_user: User) -> Incident:
    """Create a test incident for notification tests."""
    incident = Incident(
        id=uuid4(),
        title="Notification Test Incident",
        type="brandbekaempfung",
        priority="high",
        status="incoming",
        event_id=notif_event.id,
        created_by=notif_user.id,
    )
    db_session.add(incident)
    await db_session.commit()
    await db_session.refresh(incident)
    return incident


@pytest_asyncio.fixture
async def notif_personnel(db_session: AsyncSession) -> Personnel:
    """Create test personnel for notification tests."""
    personnel = Personnel(
        id=uuid4(),
        name="Test Person",
        role="Atemschutz",
        status="available",
    )
    db_session.add(personnel)
    await db_session.commit()
    await db_session.refresh(personnel)
    return personnel


@pytest_asyncio.fixture
async def notif_material(db_session: AsyncSession) -> Material:
    """Create test material for notification tests."""
    material = Material(
        id=uuid4(),
        name="Test Atemschutzgerät",
        type="Atemschutz",
        location="Depot",  # Location is used for threshold notifications
        status="available",
    )
    db_session.add(material)
    await db_session.commit()
    await db_session.refresh(material)
    return material


@pytest_asyncio.fixture
async def default_settings() -> NotificationSettings:
    """Return default notification settings."""
    return NotificationSettings()


# ============================================
# Settings Tests
# ============================================


class TestGetNotificationSettings:
    """Tests for get_notification_settings function."""

    @pytest.mark.asyncio
    async def test_returns_defaults_when_no_settings(self, db_session: AsyncSession):
        """Test returns default settings when none saved."""
        settings = await get_notification_settings(db_session)

        assert isinstance(settings, NotificationSettings)
        assert settings.live_eingegangen_min == 60
        assert settings.fatigue_hours == 4
        assert settings.enabled_time_alerts is True

    @pytest.mark.asyncio
    async def test_returns_saved_settings(self, db_session: AsyncSession):
        """Test returns settings from database when present."""
        # Save custom settings
        custom_settings = NotificationSettings(
            live_eingegangen_min=30,
            fatigue_hours=6,
            enabled_time_alerts=False,
        )
        setting = Setting(
            key=NOTIFICATION_SETTINGS_KEY,
            value=custom_settings.model_dump_json(),
        )
        db_session.add(setting)
        await db_session.commit()

        # Retrieve settings
        settings = await get_notification_settings(db_session)

        assert settings.live_eingegangen_min == 30
        assert settings.fatigue_hours == 6
        assert settings.enabled_time_alerts is False

    @pytest.mark.asyncio
    async def test_returns_defaults_on_invalid_json(self, db_session: AsyncSession):
        """Test returns defaults when stored JSON is invalid."""
        setting = Setting(
            key=NOTIFICATION_SETTINGS_KEY,
            value="invalid json",
        )
        db_session.add(setting)
        await db_session.commit()

        settings = await get_notification_settings(db_session)
        assert isinstance(settings, NotificationSettings)
        assert settings.live_eingegangen_min == 60  # Default


class TestSaveNotificationSettings:
    """Tests for save_notification_settings function."""

    @pytest.mark.asyncio
    async def test_saves_settings(self, db_session: AsyncSession, notif_user: User):
        """Test settings are saved to database."""
        settings = NotificationSettings(
            live_eingegangen_min=45,
            fatigue_hours=5,
        )

        result = await save_notification_settings(db_session, settings, notif_user.id)

        assert result == settings

        # Verify saved in database
        saved = await db_session.execute(select(Setting).where(Setting.key == NOTIFICATION_SETTINGS_KEY))
        saved_setting = saved.scalar_one()
        saved_data = json.loads(saved_setting.value)
        assert saved_data["live_eingegangen_min"] == 45
        assert saved_data["fatigue_hours"] == 5


# ============================================
# Time-Based Alert Tests
# ============================================


class TestCheckTimeBasedAlerts:
    """Tests for _check_time_based_alerts function."""

    @pytest.mark.asyncio
    async def test_no_alerts_for_recent_incident(
        self,
        db_session: AsyncSession,
        notif_event: Event,
        notif_incident: Incident,
        default_settings: NotificationSettings,
    ):
        """Test no alerts for recently created incidents."""
        notifications = await _check_time_based_alerts(
            db_session, notif_event.id, is_training=False, settings=default_settings
        )

        # Recently created incident should not trigger alert
        assert len(notifications) == 0

    @pytest.mark.asyncio
    async def test_alert_for_overdue_incident(
        self, db_session: AsyncSession, notif_event: Event, notif_user: User, default_settings: NotificationSettings
    ):
        """Test alert generated for incident in status too long."""
        # Create incident that's been in incoming for 2 hours (threshold is 60 min)
        old_incident = Incident(
            id=uuid4(),
            title="Old Incident",
            type="brandbekaempfung",
            priority="high",
            status="incoming",
            event_id=notif_event.id,
            created_by=notif_user.id,
            created_at=datetime.now(UTC) - timedelta(hours=2),
        )
        db_session.add(old_incident)
        await db_session.commit()

        notifications = await _check_time_based_alerts(
            db_session, notif_event.id, is_training=False, settings=default_settings
        )

        assert len(notifications) >= 1
        assert any(n.type == "time_overdue" for n in notifications)
        assert any("Old Incident" in n.message for n in notifications)

    @pytest.mark.asyncio
    async def test_training_mode_uses_longer_thresholds(
        self, db_session: AsyncSession, training_event: Event, notif_user: User
    ):
        """Test training mode uses longer time thresholds."""
        # Create incident that's 70 minutes old
        # Live threshold: 60 min (would alert)
        # Training threshold: 90 min (would not alert)
        incident = Incident(
            id=uuid4(),
            title="Training Incident",
            type="brandbekaempfung",
            priority="high",
            status="incoming",
            event_id=training_event.id,
            created_by=notif_user.id,
            created_at=datetime.now(UTC) - timedelta(minutes=70),
        )
        db_session.add(incident)
        await db_session.commit()

        settings = NotificationSettings()
        notifications = await _check_time_based_alerts(
            db_session, training_event.id, is_training=True, settings=settings
        )

        # Should not alert in training mode (70 min < 90 min threshold)
        assert len(notifications) == 0

    @pytest.mark.asyncio
    async def test_completed_incident_not_archived_alert(
        self, db_session: AsyncSession, notif_event: Event, notif_user: User, default_settings: NotificationSettings
    ):
        """Test alert for completed incident not yet archived."""
        # Create completed incident
        incident = Incident(
            id=uuid4(),
            title="Completed Not Archived",
            type="brandbekaempfung",
            priority="high",
            status="returning",
            event_id=notif_event.id,
            created_by=notif_user.id,
            completed_at=datetime.now(UTC) - timedelta(hours=2),  # Completed 2 hours ago
        )
        db_session.add(incident)
        await db_session.commit()

        notifications = await _check_time_based_alerts(
            db_session, notif_event.id, is_training=False, settings=default_settings
        )

        assert len(notifications) >= 1
        assert any("nicht archiviert" in n.message for n in notifications)


# ============================================
# Resource Alert Tests
# ============================================


class TestCheckResourceAlerts:
    """Tests for _check_resource_alerts function."""

    @pytest.mark.asyncio
    async def test_no_personnel_alert(
        self,
        db_session: AsyncSession,
        notif_event: Event,
        notif_incident: Incident,
        notif_personnel: Personnel,
        default_settings: NotificationSettings,
    ):
        """Test alert when all personnel are assigned."""
        # Check in personnel to event
        attendance = EventAttendance(
            event_id=notif_event.id,
            personnel_id=notif_personnel.id,
            checked_in=True,
            checked_in_at=datetime.now(UTC),
        )
        db_session.add(attendance)

        # Assign all personnel
        assignment = IncidentAssignment(
            incident_id=notif_incident.id,
            resource_type="personnel",
            resource_id=notif_personnel.id,
        )
        db_session.add(assignment)
        await db_session.commit()

        notifications = await _check_resource_alerts(db_session, notif_event.id, default_settings)

        assert any(n.type == "no_personnel" for n in notifications)
        assert any("Kein Personal mehr verfügbar" in n.message for n in notifications)

    @pytest.mark.asyncio
    async def test_material_depletion_critical(
        self,
        db_session: AsyncSession,
        notif_event: Event,
    ):
        """Test critical alert when no materials available."""
        # No materials at location "Depot" in database
        settings = NotificationSettings(material_depletion_threshold={"Depot": 2})
        notifications = await _check_resource_alerts(db_session, notif_event.id, settings)

        assert any(n.type == "no_materials" and n.severity == "critical" for n in notifications)

    @pytest.mark.asyncio
    async def test_material_depletion_warning(
        self,
        db_session: AsyncSession,
        notif_event: Event,
        notif_material: Material,
    ):
        """Test warning when materials below threshold."""
        # Only 1 material available at "Depot" location, threshold is 2
        settings = NotificationSettings(material_depletion_threshold={"Depot": 2})
        notifications = await _check_resource_alerts(db_session, notif_event.id, settings)

        assert any(n.type == "no_materials" and n.severity == "warning" for n in notifications)

    @pytest.mark.asyncio
    async def test_material_depletion_disabled(
        self,
        db_session: AsyncSession,
        notif_event: Event,
    ):
        """Test no alert when material location disabled (threshold -1)."""
        settings = NotificationSettings(material_depletion_threshold={"Depot": -1})
        notifications = await _check_resource_alerts(db_session, notif_event.id, settings)

        # No alerts for Depot since disabled
        assert not any(n.message and "Depot" in n.message for n in notifications)

    @pytest.mark.asyncio
    async def test_material_depletion_excludes_assigned_materials(
        self,
        db_session: AsyncSession,
        notif_event: Event,
        notif_incident: Incident,
    ):
        """Test that assigned materials are excluded from available count."""
        # Create 3 materials at "Depot" location
        materials = []
        for i in range(3):
            material = Material(
                id=uuid4(),
                name=f"Test Material {i}",
                type="TestType",
                location="Depot",
                status="available",
            )
            db_session.add(material)
            materials.append(material)
        await db_session.commit()

        # With threshold=2 and 3 materials, no warning should appear
        settings = NotificationSettings(material_depletion_threshold={"Depot": 2})
        notifications = await _check_resource_alerts(db_session, notif_event.id, settings)
        assert not any(n.type == "no_materials" and "Depot" in n.message for n in notifications)

        # Now assign 2 materials to an incident
        for i in range(2):
            assignment = IncidentAssignment(
                incident_id=notif_incident.id,
                resource_type="material",
                resource_id=materials[i].id,
            )
            db_session.add(assignment)
        await db_session.commit()

        # Now only 1 material is truly available (3 total - 2 assigned = 1 available)
        # With threshold=2, this should trigger a warning
        notifications = await _check_resource_alerts(db_session, notif_event.id, settings)
        assert any(n.type == "no_materials" and n.severity == "warning" for n in notifications)
        assert any("Depot" in n.message and "1" in n.message for n in notifications)

    @pytest.mark.asyncio
    async def test_material_depletion_critical_when_all_assigned(
        self,
        db_session: AsyncSession,
        notif_event: Event,
        notif_incident: Incident,
    ):
        """Test critical alert when all materials are assigned."""
        # Create 2 materials at "TLF" location
        materials = []
        for i in range(2):
            material = Material(
                id=uuid4(),
                name=f"TLF Material {i}",
                type="TestType",
                location="TLF",
                status="available",
            )
            db_session.add(material)
            materials.append(material)
        await db_session.commit()

        # Assign all materials to an incident
        for material in materials:
            assignment = IncidentAssignment(
                incident_id=notif_incident.id,
                resource_type="material",
                resource_id=material.id,
            )
            db_session.add(assignment)
        await db_session.commit()

        # With threshold=1 and 0 available (all assigned), critical alert
        settings = NotificationSettings(material_depletion_threshold={"TLF": 1})
        notifications = await _check_resource_alerts(db_session, notif_event.id, settings)
        assert any(n.type == "no_materials" and n.severity == "critical" for n in notifications)
        assert any("TLF" in n.message and "Keine Geräte" in n.message for n in notifications)

    @pytest.mark.asyncio
    async def test_material_depletion_unassigned_materials_counted(
        self,
        db_session: AsyncSession,
        notif_event: Event,
        notif_incident: Incident,
    ):
        """Test that unassigned (released) materials are counted as available."""
        # Create 2 materials at "MoWa" location
        materials = []
        for i in range(2):
            material = Material(
                id=uuid4(),
                name=f"MoWa Material {i}",
                type="TestType",
                location="MoWa",
                status="available",
            )
            db_session.add(material)
            materials.append(material)
        await db_session.commit()

        # Assign all materials
        assignments = []
        for material in materials:
            assignment = IncidentAssignment(
                incident_id=notif_incident.id,
                resource_type="material",
                resource_id=material.id,
            )
            db_session.add(assignment)
            assignments.append(assignment)
        await db_session.commit()
        for assignment in assignments:
            await db_session.refresh(assignment)

        # With threshold=1 and 0 available, critical alert
        settings = NotificationSettings(material_depletion_threshold={"MoWa": 1})
        notifications = await _check_resource_alerts(db_session, notif_event.id, settings)
        assert any(n.type == "no_materials" and n.severity == "critical" for n in notifications)

        # Now unassign one material (release it)
        assignments[0].unassigned_at = datetime.now(UTC)
        await db_session.commit()

        # Now 1 material is available, threshold is 1, so warning (not critical)
        notifications = await _check_resource_alerts(db_session, notif_event.id, settings)
        # Should no longer be critical (1 available, threshold 1 means warning OR no alert)
        # Since available (1) <= threshold (1), still warning
        assert any(n.type == "no_materials" and n.severity == "warning" for n in notifications)

        # Unassign the second material too
        assignments[1].unassigned_at = datetime.now(UTC)
        await db_session.commit()

        # Now 2 materials available, threshold is 1, no alert
        notifications = await _check_resource_alerts(db_session, notif_event.id, settings)
        assert not any(n.type == "no_materials" and "MoWa" in n.message for n in notifications)


class TestFatigueNotification:
    """Time on duty: measured from check-in, ONE notification for the crew, updated in place."""

    async def _check_in(self, db: AsyncSession, event: Event, name: str, hours_ago: float) -> Personnel:
        person = Personnel(id=uuid4(), name=name, role="Sdt", status="available")
        db.add(person)
        await db.flush()
        db.add(
            EventAttendance(
                event_id=event.id,
                personnel_id=person.id,
                checked_in=True,
                checked_in_at=datetime.now(UTC) - timedelta(hours=hours_ago),
            )
        )
        await db.commit()
        return person

    async def _fatigue_rows(self, db: AsyncSession, event: Event) -> list[Notification]:
        result = await db.execute(
            select(Notification)
            .where(Notification.event_id == event.id, Notification.type == "personnel_fatigue")
            .order_by(Notification.created_at)
        )
        return list(result.scalars().all())

    def test_message_single_and_grouped(self):
        assert texts.fatigue([("Müller Hans", 5 * 60 + 10)], 4)[0] == "Seit über 4h im Einsatz: Müller Hans (5h)"
        assert (
            texts.fatigue([("Müller Hans", 6 * 60), ("Meier Anna", 4 * 60 + 59)], 4)[0]
            == "2 Personen seit über 4h im Einsatz: Müller Hans (6h), Meier Anna (4h)"
        )
        many = [(f"P{i}", 300) for i in range(7)]
        assert texts.fatigue(many, 4)[0].endswith("P4 (5h) und 2 weitere")

    @pytest.mark.asyncio
    async def test_measured_from_check_in_not_from_assignment(
        self, db_session: AsyncSession, notif_event: Event, notif_incident: Incident
    ):
        """B2: moving somebody used to reset their clock — a fresh assignment must not hide 5 h on duty."""
        person = await self._check_in(db_session, notif_event, "Müller Hans", hours_ago=5)
        db_session.add(
            IncidentAssignment(
                incident_id=notif_incident.id,
                resource_type="personnel",
                resource_id=person.id,
                assigned_at=datetime.now(UTC) - timedelta(minutes=3),
            )
        )
        await db_session.commit()

        current = await _sync_fatigue_notification(db_session, notif_event.id, NotificationSettings(fatigue_hours=4))

        assert current is not None
        assert current.message == "Seit über 4h im Einsatz: Müller Hans (5h)"
        assert current.severity == "warning"
        assert current.incident_id is None

    @pytest.mark.asyncio
    async def test_nobody_over_threshold_no_notification(self, db_session: AsyncSession, notif_event: Event):
        await self._check_in(db_session, notif_event, "Frisch Anna", hours_ago=1)
        assert (
            await _sync_fatigue_notification(db_session, notif_event.id, NotificationSettings(fatigue_hours=4)) is None
        )
        assert await self._fatigue_rows(db_session, notif_event) == []

    @pytest.mark.asyncio
    async def test_one_grouped_notification_for_many_people(self, db_session: AsyncSession, notif_event: Event):
        """Three tired people = one bell row, longest on duty first — not three rows."""
        await self._check_in(db_session, notif_event, "Meier Anna", hours_ago=4.5)
        await self._check_in(db_session, notif_event, "Müller Hans", hours_ago=6.2)
        await self._check_in(db_session, notif_event, "Huber Max", hours_ago=5.1)
        await self._check_in(db_session, notif_event, "Frisch Eva", hours_ago=0.5)

        settings = NotificationSettings(fatigue_hours=4)
        await _sync_fatigue_notification(db_session, notif_event.id, settings)
        await _sync_fatigue_notification(db_session, notif_event.id, settings)

        rows = await self._fatigue_rows(db_session, notif_event)
        assert len(rows) == 1
        assert rows[0].message == (
            "3 Personen seit über 4h im Einsatz: Müller Hans (6h), Huber Max (5h), Meier Anna (4h)"
        )
        # The same facts for the client to say in its own language.
        assert rows[0].params == {
            "hours": 4,
            "count": 3,
            "people": [
                {"name": "Müller Hans", "hours": 6},
                {"name": "Huber Max", "hours": 5},
                {"name": "Meier Anna", "hours": 4},
            ],
            "more": 0,
        }

    @pytest.mark.asyncio
    async def test_updated_in_place_when_somebody_crosses(self, db_session: AsyncSession, notif_event: Event):
        await self._check_in(db_session, notif_event, "Müller Hans", hours_ago=5)
        settings = NotificationSettings(fatigue_hours=4)
        first = await _sync_fatigue_notification(db_session, notif_event.id, settings)
        assert first is not None

        await self._check_in(db_session, notif_event, "Meier Anna", hours_ago=4.1)
        second = await _sync_fatigue_notification(db_session, notif_event.id, settings)

        assert second is not None and second.id == first.id
        rows = await self._fatigue_rows(db_session, notif_event)
        assert len(rows) == 1
        assert rows[0].message.startswith("2 Personen seit über 4h im Einsatz")
        assert rows[0].params["count"] == 2
        assert [p["name"] for p in rows[0].params["people"]] == ["Müller Hans", "Meier Anna"]
        assert rows[0].dismissed is False

    @pytest.mark.asyncio
    async def test_the_hourly_text_change_keeps_the_version(
        self, db_session: AsyncSession, notif_event: Event, monkeypatch: pytest.MonkeyPatch
    ):
        """«(5h)» becomes «(6h)» every hour: a dismissal sent with the older text still names the same people."""
        from app.services import notification_service

        await self._check_in(db_session, notif_event, "Müller Hans", hours_ago=5.5)
        settings = NotificationSettings(fatigue_hours=4)
        before = await _sync_fatigue_notification(db_session, notif_event.id, settings)
        assert before is not None and before.message.endswith("(5h)")
        seen = before.version

        class AnHourLater(datetime):
            @classmethod
            def now(cls, tz=None):  # type: ignore[override]
                return datetime.now(tz) + timedelta(hours=1)

        monkeypatch.setattr(notification_service, "datetime", AnHourLater)
        after = await _sync_fatigue_notification(db_session, notif_event.id, settings)

        assert after is not None and after.id == before.id and after.message.endswith("(6h)")
        assert after.version == seen

    @pytest.mark.asyncio
    async def test_a_row_from_before_params_gets_them_on_the_next_sync(
        self, db_session: AsyncSession, notif_event: Event
    ):
        """An open row written by the previous release (params NULL, same sentence) is filled in place."""
        await self._check_in(db_session, notif_event, "Müller Hans", hours_ago=5)
        legacy = Notification(
            type="personnel_fatigue",
            severity="warning",
            message="Seit über 4 h im Einsatz: Müller Hans (5 h)",
            event_id=notif_event.id,
        )
        db_session.add(legacy)
        await db_session.commit()

        current = await _sync_fatigue_notification(db_session, notif_event.id, NotificationSettings(fatigue_hours=4))

        assert current is not None and current.id == legacy.id
        assert current.params == {"hours": 4, "count": 1, "people": [{"name": "Müller Hans", "hours": 5}], "more": 0}

    @pytest.mark.asyncio
    async def test_dismissal_holds_until_somebody_new_crosses(
        self, db_session: AsyncSession, notif_event: Event, notif_user: User
    ):
        await self._check_in(db_session, notif_event, "Müller Hans", hours_ago=5)
        settings = NotificationSettings(fatigue_hours=4)
        first = await _sync_fatigue_notification(db_session, notif_event.id, settings)
        assert first is not None
        await dismiss_notification(db_session, first.id, notif_user.id)

        # Same people: the operator has seen it — no new bell row.
        assert await _sync_fatigue_notification(db_session, notif_event.id, settings) is None
        assert len(await self._fatigue_rows(db_session, notif_event)) == 1

        # Somebody crossing AFTER the dismissal is news: one fresh row naming everybody.
        await self._check_in(db_session, notif_event, "Meier Anna", hours_ago=4)
        fresh = await _sync_fatigue_notification(db_session, notif_event.id, settings)
        assert fresh is not None and fresh.id != first.id
        assert fresh.message.startswith("2 Personen")
        assert len(await self._fatigue_rows(db_session, notif_event)) == 2

    @pytest.mark.asyncio
    async def test_crossing_before_the_dismissal_is_not_swallowed(
        self, db_session: AsyncSession, notif_event: Event, notif_user: User
    ):
        """Somebody who crossed after the row was written, but before it was dismissed, was
        never named in it — the dismissal must not count for them."""
        await self._check_in(db_session, notif_event, "Müller Hans", hours_ago=5)
        settings = NotificationSettings(fatigue_hours=4)
        first = await _sync_fatigue_notification(db_session, notif_event.id, settings)
        assert first is not None

        # Anna crosses (her crossing is in the past) — no poll in between — then the dismissal.
        await self._check_in(db_session, notif_event, "Meier Anna", hours_ago=4.05)
        await dismiss_notification(db_session, first.id, notif_user.id)

        fresh = await _sync_fatigue_notification(db_session, notif_event.id, settings)
        assert fresh is not None and fresh.id != first.id
        assert "Meier Anna" in fresh.message

    @pytest.mark.asyncio
    async def test_lowering_the_threshold_names_the_newly_tired(
        self, db_session: AsyncSession, notif_event: Event, notif_user: User
    ):
        await self._check_in(db_session, notif_event, "Müller Hans", hours_ago=7)
        await self._check_in(db_session, notif_event, "Meier Anna", hours_ago=5)
        first = await _sync_fatigue_notification(db_session, notif_event.id, NotificationSettings(fatigue_hours=6))
        assert first is not None and "Meier Anna" not in first.message
        await dismiss_notification(db_session, first.id, notif_user.id)

        fresh = await _sync_fatigue_notification(db_session, notif_event.id, NotificationSettings(fatigue_hours=4))
        assert fresh is not None and fresh.id != first.id
        assert "Meier Anna" in fresh.message

    @pytest.mark.asyncio
    async def test_a_new_shift_is_news_again(self, db_session: AsyncSession, notif_event: Event, notif_user: User):
        person = await self._check_in(db_session, notif_event, "Müller Hans", hours_ago=5)
        settings = NotificationSettings(fatigue_hours=4)
        first = await _sync_fatigue_notification(db_session, notif_event.id, settings)
        assert first is not None
        await dismiss_notification(db_session, first.id, notif_user.id)

        # Went home, came back — and is past the threshold again on the new check-in.
        attendance = (
            await db_session.execute(select(EventAttendance).where(EventAttendance.personnel_id == person.id))
        ).scalar_one()
        attendance.checked_in_at = datetime.now(UTC) - timedelta(hours=4, minutes=30)
        await db_session.commit()

        fresh = await _sync_fatigue_notification(db_session, notif_event.id, settings)
        assert fresh is not None and fresh.id != first.id

    @pytest.mark.asyncio
    async def test_pre_grouping_dismissals_acknowledge_nobody(
        self, db_session: AsyncSession, notif_event: Event, notif_user: User
    ):
        await self._check_in(db_session, notif_event, "Müller Hans", hours_ago=5)
        db_session.add(
            Notification(
                type="personnel_fatigue",
                severity="warning",
                message="Müller Hans ist seit 5 Stunden im Einsatz",
                event_id=notif_event.id,
                dismissed=True,
                dismissed_at=datetime.now(UTC),
                dismissed_by=notif_user.id,
            )
        )
        await db_session.commit()

        fresh = await _sync_fatigue_notification(db_session, notif_event.id, NotificationSettings(fatigue_hours=4))
        assert fresh is not None
        assert fresh.message == "Seit über 4h im Einsatz: Müller Hans (5h)"

    @pytest.mark.asyncio
    async def test_re_alarm_interval_brings_it_back(
        self, db_session: AsyncSession, notif_event: Event, notif_user: User
    ):
        await self._check_in(db_session, notif_event, "Müller Hans", hours_ago=6)
        settings = NotificationSettings(fatigue_hours=4, re_alarm_interval_min=30)
        first = await _sync_fatigue_notification(db_session, notif_event.id, settings)
        assert first is not None
        await dismiss_notification(db_session, first.id, notif_user.id)
        assert await _sync_fatigue_notification(db_session, notif_event.id, settings) is None

        first.dismissed_at = datetime.now(UTC) - timedelta(minutes=31)
        await db_session.commit()
        again = await _sync_fatigue_notification(db_session, notif_event.id, settings)
        assert again is not None and again.id != first.id

    @pytest.mark.asyncio
    async def test_resolves_when_everybody_checked_out(self, db_session: AsyncSession, notif_event: Event):
        person = await self._check_in(db_session, notif_event, "Müller Hans", hours_ago=5)
        settings = NotificationSettings(fatigue_hours=4)
        first = await _sync_fatigue_notification(db_session, notif_event.id, settings)
        assert first is not None

        attendance = (
            await db_session.execute(select(EventAttendance).where(EventAttendance.personnel_id == person.id))
        ).scalar_one()
        attendance.checked_in = False
        attendance.checked_out_at = datetime.now(UTC)
        await db_session.commit()

        assert await _sync_fatigue_notification(db_session, notif_event.id, settings) is None
        rows = await self._fatigue_rows(db_session, notif_event)
        assert rows[0].dismissed is True
        assert rows[0].dismissed_by is None  # auto-resolved, not an operator's dismissal

    @pytest.mark.asyncio
    async def test_legacy_per_person_rows_fold_into_one(self, db_session: AsyncSession, notif_event: Event):
        """Open rows from before the grouping («X ist seit 5 Stunden im Einsatz») collapse to one."""
        await self._check_in(db_session, notif_event, "Müller Hans", hours_ago=5)
        await self._check_in(db_session, notif_event, "Meier Anna", hours_ago=5)
        for name in ("Müller Hans", "Meier Anna"):
            db_session.add(
                Notification(
                    type="personnel_fatigue",
                    severity="warning",
                    message=f"{name} ist seit 5 Stunden im Einsatz",
                    event_id=notif_event.id,
                )
            )
        await db_session.commit()

        await _sync_fatigue_notification(db_session, notif_event.id, NotificationSettings(fatigue_hours=4))

        rows = await self._fatigue_rows(db_session, notif_event)
        open_rows = [r for r in rows if not r.dismissed]
        assert len(open_rows) == 1
        assert open_rows[0].message.startswith("2 Personen seit über 4h im Einsatz")

    @pytest.mark.asyncio
    async def test_threshold_zero_or_disabled_switches_it_off(self, db_session: AsyncSession, notif_event: Event):
        await self._check_in(db_session, notif_event, "Müller Hans", hours_ago=9)
        first = await _sync_fatigue_notification(db_session, notif_event.id, NotificationSettings(fatigue_hours=4))
        assert first is not None

        assert (
            await _sync_fatigue_notification(
                db_session, notif_event.id, NotificationSettings(fatigue_hours=4), enabled=False
            )
            is None
        )
        assert (await self._fatigue_rows(db_session, notif_event))[0].dismissed is True
        assert (
            await _sync_fatigue_notification(db_session, notif_event.id, NotificationSettings(fatigue_hours=0)) is None
        )

    @pytest.mark.asyncio
    async def test_evaluate_returns_the_one_row(self, db_session: AsyncSession, notif_event: Event):
        await self._check_in(db_session, notif_event, "Müller Hans", hours_ago=5)
        await self._check_in(db_session, notif_event, "Meier Anna", hours_ago=5)
        await evaluate_notifications(db_session, notif_event.id)
        result = await evaluate_notifications(db_session, notif_event.id)
        fatigue = [n for n in result if n.type == "personnel_fatigue"]
        assert len(fatigue) == 1
        assert fatigue[0].dismissed is False


# ============================================
# Data Quality Alert Tests
# ============================================


class TestCheckDataQualityAlerts:
    """Tests for _check_data_quality_alerts function."""

    @pytest.mark.asyncio
    async def test_missing_location_alert(self, db_session: AsyncSession, notif_event: Event, notif_user: User):
        """Test alert for incident without geocoded location in enroute status."""
        # Create incident in enroute status without location
        incident = Incident(
            id=uuid4(),
            title="No Location Incident",
            type="brandbekaempfung",
            priority="high",
            status="enroute",  # In enroute - needs location
            event_id=notif_event.id,
            created_by=notif_user.id,
            location_lat=None,
            location_lng=None,
        )
        db_session.add(incident)
        await db_session.commit()

        notifications = await _check_data_quality_alerts(db_session, notif_event.id)

        assert len(notifications) == 1
        assert notifications[0].type == "missing_location"
        assert "keine geokodierte Position" in notifications[0].message

    @pytest.mark.asyncio
    async def test_no_alert_for_incoming_without_location(
        self, db_session: AsyncSession, notif_event: Event, notif_incident: Incident
    ):
        """Test no alert for incident in incoming status without location."""
        # notif_incident is in incoming status and has no location
        notifications = await _check_data_quality_alerts(db_session, notif_event.id)

        # Should not alert - location not required for incoming
        assert not any(n.incident_id == notif_incident.id for n in notifications)


# ============================================
# Event Size Alert Tests
# ============================================


class TestCheckEventSizeAlerts:
    """Tests for _check_event_size_alerts — the disk-space alarm.

    Storage is faked at the measurement seam (`get_storage_usage`) so the threshold logic can
    be tested without filling a disk; `test_storage_usage.py` covers the measurement itself.
    """

    @staticmethod
    def _usage(database_gb: float | None, photo_gb: float | None) -> StorageUsage:
        return StorageUsage(
            database_bytes=None if database_gb is None else int(database_gb * BYTES_PER_GB),
            photo_bytes=None if photo_gb is None else int(photo_gb * BYTES_PER_GB),
        )

    @pytest.mark.asyncio
    async def test_no_alert_below_limits(self, db_session: AsyncSession, notif_event: Event):
        """Under both limits, nothing is raised."""
        settings = NotificationSettings(database_size_limit_gb=5, photo_size_limit_gb=5)

        with patch(
            "app.services.storage_usage.get_storage_usage",
            AsyncMock(return_value=self._usage(4.9, 0.2)),
        ):
            notifications = await _check_event_size_alerts(db_session, notif_event.id, settings)

        assert notifications == []

    @pytest.mark.asyncio
    async def test_database_over_limit_alerts(self, db_session: AsyncSession, notif_event: Event):
        """Database above its limit warns, and names the measured size in German."""
        settings = NotificationSettings(database_size_limit_gb=5, photo_size_limit_gb=20)

        with patch(
            "app.services.storage_usage.get_storage_usage",
            AsyncMock(return_value=self._usage(6.5, 0.1)),
        ):
            notifications = await _check_event_size_alerts(db_session, notif_event.id, settings)

        assert len(notifications) == 1
        assert notifications[0].type == "event_size_limit"
        assert notifications[0].severity == "warning"
        assert notifications[0].event_id == notif_event.id
        assert notifications[0].message == "Datenbank: 6,5 GB belegt – Limit von 5 GB überschritten"

    @pytest.mark.asyncio
    async def test_photo_storage_over_limit_alerts(self, db_session: AsyncSession, notif_event: Event):
        """Photo storage is measured separately from the database."""
        settings = NotificationSettings(database_size_limit_gb=50, photo_size_limit_gb=2)

        with patch(
            "app.services.storage_usage.get_storage_usage",
            AsyncMock(return_value=self._usage(1.0, 3.25)),
        ):
            notifications = await _check_event_size_alerts(db_session, notif_event.id, settings)

        assert len(notifications) == 1
        assert notifications[0].message.startswith("Foto-Speicher: 3,2 GB belegt")

    @pytest.mark.asyncio
    async def test_both_over_limit_alert_separately(self, db_session: AsyncSession, notif_event: Event):
        """Both over their limit gives two distinct warnings, not one merged one."""
        settings = NotificationSettings(database_size_limit_gb=1, photo_size_limit_gb=1)

        with patch(
            "app.services.storage_usage.get_storage_usage",
            AsyncMock(return_value=self._usage(2.0, 2.0)),
        ):
            notifications = await _check_event_size_alerts(db_session, notif_event.id, settings)

        assert {n.message.split(":")[0] for n in notifications} == {"Datenbank", "Foto-Speicher"}

    @pytest.mark.asyncio
    async def test_limit_zero_means_off(self, db_session: AsyncSession, notif_event: Event):
        """A limit of 0 disables that alarm — it must not read as «always exceeded»."""
        settings = NotificationSettings(database_size_limit_gb=0, photo_size_limit_gb=3)

        with patch(
            "app.services.storage_usage.get_storage_usage",
            AsyncMock(return_value=self._usage(500.0, 0.1)),
        ):
            notifications = await _check_event_size_alerts(db_session, notif_event.id, settings)

        assert notifications == []

    @pytest.mark.asyncio
    async def test_both_limits_zero_skips_measurement(self, db_session: AsyncSession, notif_event: Event):
        """With both limits off, no measurement is taken at all."""
        settings = NotificationSettings(database_size_limit_gb=0, photo_size_limit_gb=0)
        measure = AsyncMock(return_value=self._usage(999.0, 999.0))

        with patch("app.services.storage_usage.get_storage_usage", measure):
            notifications = await _check_event_size_alerts(db_session, notif_event.id, settings)

        assert notifications == []
        measure.assert_not_awaited()

    @pytest.mark.asyncio
    async def test_unmeasurable_storage_stays_silent(self, db_session: AsyncSession, notif_event: Event):
        """An unreadable measurement must neither alarm nor report a false all-clear."""
        settings = NotificationSettings(database_size_limit_gb=1, photo_size_limit_gb=1)

        with patch(
            "app.services.storage_usage.get_storage_usage",
            AsyncMock(return_value=self._usage(None, None)),
        ):
            notifications = await _check_event_size_alerts(db_session, notif_event.id, settings)

        assert notifications == []

    @pytest.mark.asyncio
    async def test_growing_size_does_not_re_fire(self, db_session: AsyncSession, notif_event: Event):
        """The measured size grows between polls; the bell must still ring only once.

        This is the regression that matters operationally: the size is part of the message,
        so an exact-message dedup would treat every 10 s poll as a brand-new warning.
        """
        settings = NotificationSettings(database_size_limit_gb=1, photo_size_limit_gb=0)

        for measured_gb in (1.2, 1.3, 1.4):
            with patch(
                "app.services.storage_usage.get_storage_usage",
                AsyncMock(return_value=self._usage(measured_gb, None)),
            ):
                notifications = await _check_event_size_alerts(db_session, notif_event.id, settings)
            await _deduplicate_and_save(db_session, notifications, notif_event.id)

        result = await db_session.execute(
            select(Notification)
            .where(Notification.event_id == notif_event.id)
            .where(Notification.type == "event_size_limit")
        )
        saved = list(result.scalars().all())
        assert len(saved) == 1
        assert "1,2 GB" in saved[0].message

    @pytest.mark.asyncio
    async def test_database_and_photo_warnings_do_not_suppress_each_other(
        self, db_session: AsyncSession, notif_event: Event
    ):
        """Prefix-based dedup must still keep the two subsystems apart."""
        settings = NotificationSettings(database_size_limit_gb=1, photo_size_limit_gb=1)

        with patch(
            "app.services.storage_usage.get_storage_usage",
            AsyncMock(return_value=self._usage(2.0, 2.0)),
        ):
            notifications = await _check_event_size_alerts(db_session, notif_event.id, settings)
        await _deduplicate_and_save(db_session, notifications, notif_event.id)

        result = await db_session.execute(
            select(Notification)
            .where(Notification.event_id == notif_event.id)
            .where(Notification.type == "event_size_limit")
        )
        assert len(list(result.scalars().all())) == 2


# ============================================
# Deduplication Tests
# ============================================


class TestDeduplicateAndSave:
    """Tests for _deduplicate_and_save function."""

    @pytest.mark.asyncio
    async def test_saves_new_notification(self, db_session: AsyncSession, notif_event: Event, notif_incident: Incident):
        """Test new notifications are saved."""
        notification = Notification(
            type="time_overdue",
            severity="warning",
            message="Test notification",
            incident_id=notif_incident.id,
            event_id=notif_event.id,
        )

        saved = await _deduplicate_and_save(db_session, [notification], notif_event.id)

        assert len(saved) == 1
        assert saved[0].id is not None

    @pytest.mark.asyncio
    async def test_deduplicates_recent_notification(
        self, db_session: AsyncSession, notif_event: Event, notif_incident: Incident
    ):
        """Test recent notifications are deduplicated.

        The deduplication logic checks for notifications created within 30 minutes.
        After creating an existing notification, trying to add another of the same
        type for the same incident gets deduplicated.
        """
        # Create existing notification (just created, within 30 minutes)
        existing = Notification(
            type="time_overdue",
            severity="warning",
            message="Existing notification",
            incident_id=notif_incident.id,
            event_id=notif_event.id,
            dismissed=False,
        )
        db_session.add(existing)
        await db_session.commit()
        await db_session.refresh(existing)

        # Try to add same type notification for same incident
        new_notification = Notification(
            type="time_overdue",
            severity="warning",
            message="New notification",
            incident_id=notif_incident.id,
            event_id=notif_event.id,
        )

        saved = await _deduplicate_and_save(db_session, [new_notification], notif_event.id)

        # Should be deduplicated (not saved) since there's already an active notification
        assert len(saved) == 0

    @pytest.mark.asyncio
    async def test_dismissed_notification_permanent_suppression(
        self, db_session: AsyncSession, notif_event: Event, notif_incident: Incident, notif_user: User
    ):
        """Test dismissed notifications are permanently suppressed by default."""
        # Create and dismiss a notification
        dismissed = Notification(
            type="time_overdue",
            severity="warning",
            message="Dismissed notification",
            incident_id=notif_incident.id,
            event_id=notif_event.id,
            dismissed=True,
            dismissed_at=datetime.now(UTC) - timedelta(hours=1),
            dismissed_by=notif_user.id,
        )
        db_session.add(dismissed)
        await db_session.commit()

        # Try to add same type notification (should be suppressed)
        new_notification = Notification(
            type="time_overdue",
            severity="warning",
            message="New notification after dismiss",
            incident_id=notif_incident.id,
            event_id=notif_event.id,
        )

        saved = await _deduplicate_and_save(db_session, [new_notification], notif_event.id)

        # Should be suppressed due to permanent suppression (default)
        assert len(saved) == 0

    @pytest.mark.asyncio
    async def test_empty_notifications_list(self, db_session: AsyncSession, notif_event: Event):
        """Test empty list returns empty."""
        saved = await _deduplicate_and_save(db_session, [], notif_event.id)
        assert saved == []

    @pytest.mark.asyncio
    async def test_different_locations_not_suppressed(
        self, db_session: AsyncSession, notif_event: Event, notif_user: User
    ):
        """Test that dismissed notification for one location doesn't suppress another location.

        This is critical for material depletion notifications - a dismissed 'Bühne' notification
        should NOT suppress a new 'Depot' notification, even though they have the same type.
        """
        # Create and dismiss a notification for "Bühne"
        dismissed_buehne = Notification(
            type="no_materials",
            severity="critical",
            message="Keine Geräte von 'Bühne' mehr verfügbar",
            incident_id=None,  # Event-level notification
            event_id=notif_event.id,
            dismissed=True,
            dismissed_at=datetime.now(UTC) - timedelta(minutes=5),
            dismissed_by=notif_user.id,
        )
        db_session.add(dismissed_buehne)
        await db_session.commit()

        # Try to add notification for different location "Depot"
        new_depot_notification = Notification(
            type="no_materials",
            severity="warning",
            message="Nur noch 1 Gerät von 'Depot' verfügbar",
            incident_id=None,  # Event-level notification
            event_id=notif_event.id,
        )

        saved = await _deduplicate_and_save(db_session, [new_depot_notification], notif_event.id)

        # Should be saved because it's a different location (different message)
        assert len(saved) == 1
        assert "Depot" in saved[0].message

    @pytest.mark.asyncio
    async def test_same_location_is_suppressed(self, db_session: AsyncSession, notif_event: Event, notif_user: User):
        """Test that dismissed notification for same location IS suppressed."""
        # Create and dismiss a notification for "Depot"
        dismissed_depot = Notification(
            type="no_materials",
            severity="warning",
            message="Nur noch 1 Gerät von 'Depot' verfügbar",
            incident_id=None,
            event_id=notif_event.id,
            dismissed=True,
            dismissed_at=datetime.now(UTC) - timedelta(minutes=5),
            dismissed_by=notif_user.id,
        )
        db_session.add(dismissed_depot)
        await db_session.commit()

        # Try to add same notification again
        new_depot_notification = Notification(
            type="no_materials",
            severity="warning",
            message="Nur noch 1 Gerät von 'Depot' verfügbar",
            incident_id=None,
            event_id=notif_event.id,
        )

        saved = await _deduplicate_and_save(db_session, [new_depot_notification], notif_event.id)

        # Should be suppressed because it's the exact same notification
        assert len(saved) == 0


# ============================================
# Dismiss Notification Tests
# ============================================


class TestDismissNotification:
    """Tests for dismiss_notification function."""

    @pytest.mark.asyncio
    async def test_dismisses_notification(
        self, db_session: AsyncSession, notif_event: Event, notif_incident: Incident, notif_user: User
    ):
        """Test notification is dismissed properly."""
        # Create notification
        notification = Notification(
            type="time_overdue",
            severity="warning",
            message="Test",
            incident_id=notif_incident.id,
            event_id=notif_event.id,
        )
        db_session.add(notification)
        await db_session.commit()
        await db_session.refresh(notification)

        # Dismiss it
        result = await dismiss_notification(db_session, notification.id, notif_user.id)

        assert result is not None
        assert result.dismissed is True
        assert result.dismissed_at is not None
        assert result.dismissed_by == notif_user.id

    @pytest.mark.asyncio
    async def test_dismiss_nonexistent_notification(self, db_session: AsyncSession, notif_user: User):
        """Test dismissing non-existent notification returns None."""
        fake_id = uuid4()
        result = await dismiss_notification(db_session, fake_id, notif_user.id)
        assert result is None


# ============================================
# Create Reko Notification Tests
# ============================================


class TestCreateRekoNotification:
    """Tests for create_reko_notification function."""

    @pytest.mark.asyncio
    async def test_creates_relevant_reko_notification(
        self, db_session: AsyncSession, notif_event: Event, notif_incident: Incident
    ):
        """Test creates notification for relevant reko."""
        notification = await create_reko_notification(
            db=db_session,
            incident_id=notif_incident.id,
            event_id=notif_event.id,
            incident_title="Test Incident",
            is_relevant=True,
            submitted_by_name="Max Mustermann",
        )

        assert notification.type == "reko_submitted"
        assert notification.severity == "info"
        assert "Einsatz relevant" in notification.message
        assert "Max Mustermann" in notification.message
        assert notification.incident_id == notif_incident.id
        assert notification.event_id == notif_event.id

    @pytest.mark.asyncio
    async def test_creates_not_relevant_reko_notification(
        self, db_session: AsyncSession, notif_event: Event, notif_incident: Incident
    ):
        """Test creates notification for not relevant reko."""
        notification = await create_reko_notification(
            db=db_session,
            incident_id=notif_incident.id,
            event_id=notif_event.id,
            incident_title="Test Incident",
            is_relevant=False,
        )

        assert "Kein Einsatz nötig" in notification.message

    @pytest.mark.asyncio
    async def test_creates_reko_without_submitter(
        self, db_session: AsyncSession, notif_event: Event, notif_incident: Incident
    ):
        """Test creates notification without submitter name."""
        notification = await create_reko_notification(
            db=db_session,
            incident_id=notif_incident.id,
            event_id=notif_event.id,
            incident_title="Test Incident",
            is_relevant=True,
        )

        assert "Reko abgeschlossen:" in notification.message
        assert notification.id is not None


# ============================================
# Main Evaluate Notifications Tests
# ============================================


class TestEvaluateNotifications:
    """Tests for evaluate_notifications main function."""

    @pytest.mark.asyncio
    async def test_returns_empty_for_nonexistent_event(self, db_session: AsyncSession):
        """Test returns empty list for non-existent event."""
        fake_event_id = uuid4()
        notifications = await evaluate_notifications(db_session, fake_event_id)
        assert notifications == []

    @pytest.mark.asyncio
    async def test_calls_all_alert_checks_when_enabled(self, db_session: AsyncSession, notif_event: Event):
        """Test all alert checks are called when enabled."""
        with (
            patch("app.services.notification_service._check_time_based_alerts") as mock_time,
            patch("app.services.notification_service._check_resource_alerts") as mock_resource,
            patch("app.services.notification_service._check_data_quality_alerts") as mock_quality,
            patch("app.services.notification_service._check_event_size_alerts") as mock_event,
            patch("app.services.notification_service._deduplicate_and_save") as mock_dedup,
        ):
            mock_time.return_value = []
            mock_resource.return_value = []
            mock_quality.return_value = []
            mock_event.return_value = []
            mock_dedup.return_value = []

            await evaluate_notifications(db_session, notif_event.id)

            mock_time.assert_called_once()
            mock_resource.assert_called_once()
            mock_quality.assert_called_once()
            mock_event.assert_called_once()

    @pytest.mark.asyncio
    async def test_respects_disabled_alert_types(self, db_session: AsyncSession, notif_event: Event):
        """Test disabled alert types are not checked."""
        # Save settings with all alerts disabled
        disabled_settings = NotificationSettings(
            enabled_time_alerts=False,
            enabled_resource_alerts=False,
            enabled_data_quality_alerts=False,
            enabled_event_alerts=False,
        )
        setting = Setting(
            key=NOTIFICATION_SETTINGS_KEY,
            value=disabled_settings.model_dump_json(),
        )
        db_session.add(setting)
        await db_session.commit()

        with (
            patch("app.services.notification_service._check_time_based_alerts") as mock_time,
            patch("app.services.notification_service._check_resource_alerts") as mock_resource,
            patch("app.services.notification_service._check_data_quality_alerts") as mock_quality,
            patch("app.services.notification_service._check_event_size_alerts") as mock_event,
        ):
            await evaluate_notifications(db_session, notif_event.id)

            mock_time.assert_not_called()
            mock_resource.assert_not_called()
            mock_quality.assert_not_called()
            mock_event.assert_not_called()

    @pytest.mark.asyncio
    async def test_returns_active_and_recently_dismissed(
        self, db_session: AsyncSession, notif_event: Event, notif_incident: Incident, notif_user: User
    ):
        """Test returns both active and recently dismissed notifications."""
        # Create active notification
        active = Notification(
            type="time_overdue",
            severity="warning",
            message="Active notification",
            incident_id=notif_incident.id,
            event_id=notif_event.id,
            dismissed=False,
        )
        db_session.add(active)

        # Create recently dismissed notification
        dismissed = Notification(
            type="missing_location",
            severity="info",
            message="Dismissed notification",
            incident_id=notif_incident.id,
            event_id=notif_event.id,
            dismissed=True,
            dismissed_at=datetime.now(UTC) - timedelta(hours=1),
            dismissed_by=notif_user.id,
        )
        db_session.add(dismissed)
        await db_session.commit()

        notifications = await evaluate_notifications(db_session, notif_event.id)

        # Should include both
        assert len(notifications) >= 2
        assert any(not n.dismissed for n in notifications)
        assert any(n.dismissed for n in notifications)


# ============================================
# NotificationSettings Method Tests
# ============================================


class TestNotificationSettingsGetThresholdMinutes:
    """Tests for NotificationSettings.get_threshold_minutes method."""

    def test_live_mode_incoming(self, default_settings: NotificationSettings):
        """Test live mode threshold for incoming status."""
        threshold = default_settings.get_threshold_minutes("incoming", is_training=False)
        assert threshold == 60  # Default is 60 minutes

    def test_training_mode_incoming(self, default_settings: NotificationSettings):
        """Test training mode threshold for incoming status."""
        threshold = default_settings.get_threshold_minutes("incoming", is_training=True)
        assert threshold == 90  # Training default is 90 minutes

    def test_einsatz_converts_hours_to_minutes(self, default_settings: NotificationSettings):
        """Test einsatz threshold converts hours to minutes."""
        threshold = default_settings.get_threshold_minutes("active", is_training=False)
        assert threshold == 120  # 2 hours * 60 = 120 minutes

    def test_unknown_status_returns_default(self, default_settings: NotificationSettings):
        """Test unknown status returns 60 minute default."""
        threshold = default_settings.get_threshold_minutes("unknown_status", is_training=False)
        assert threshold == 60


# ============================================
# Edge Cases
# ============================================


class TestNotificationEdgeCases:
    """Tests for edge cases in notification service."""

    @pytest.mark.asyncio
    async def test_notification_with_null_incident_id(self, db_session: AsyncSession, notif_event: Event):
        """Test notification without incident_id (event-level notification)."""
        notification = Notification(
            type="no_personnel",
            severity="critical",
            message="Event-level notification",
            incident_id=None,
            event_id=notif_event.id,
        )
        db_session.add(notification)
        await db_session.commit()
        await db_session.refresh(notification)

        assert notification.id is not None
        assert notification.incident_id is None
        assert notification.event_id == notif_event.id

    @pytest.mark.asyncio
    async def test_deduplication_distinguishes_incident_ids(
        self, db_session: AsyncSession, notif_event: Event, notif_incident: Incident, notif_user: User
    ):
        """Test deduplication correctly distinguishes different incident_ids."""
        # Create existing notification for one incident
        incident_id_1 = notif_incident.id
        existing = Notification(
            type="time_overdue",
            severity="warning",
            message="Incident 1 notification",
            incident_id=incident_id_1,
            event_id=notif_event.id,
        )
        db_session.add(existing)
        await db_session.commit()

        # Create second incident
        incident_2 = Incident(
            id=uuid4(),
            title="Second Incident",
            type="brandbekaempfung",
            priority="high",
            status="incoming",
            event_id=notif_event.id,
            created_by=notif_user.id,
        )
        db_session.add(incident_2)
        await db_session.commit()

        # Try to add notification for different incident
        new_notification = Notification(
            type="time_overdue",
            severity="warning",
            message="Incident 2 notification",
            incident_id=incident_2.id,
            event_id=notif_event.id,
        )

        saved = await _deduplicate_and_save(db_session, [new_notification], notif_event.id)

        # Should be saved (different incident_id)
        assert len(saved) == 1


# ============================================
# Auto-Resolution Tests
# ============================================


class TestAutoResolution:
    """Tests for automatic resolution of stale notifications."""

    @pytest.mark.asyncio
    async def test_material_notification_auto_resolves_when_condition_fixed(
        self,
        db_session: AsyncSession,
        notif_event: Event,
        notif_incident: Incident,
    ):
        """Test that material notification is auto-resolved when materials unassigned."""
        # Create 3 materials at Depot
        materials = []
        for i in range(3):
            material = Material(
                id=uuid4(),
                name=f"Depot Material {i}",
                type="TestType",
                location="Depot",
                status="available",
            )
            db_session.add(material)
            materials.append(material)
        await db_session.commit()

        # Assign 2 materials (leaving 1 available, below threshold of 2)
        assignments = []
        for i in range(2):
            assignment = IncidentAssignment(
                incident_id=notif_incident.id,
                resource_type="material",
                resource_id=materials[i].id,
            )
            db_session.add(assignment)
            assignments.append(assignment)
        await db_session.commit()
        for a in assignments:
            await db_session.refresh(a)

        # Configure threshold
        settings = NotificationSettings(material_depletion_threshold={"Depot": 2})

        # First evaluation should create the notification
        from app.services.notification_service import _check_resource_alerts

        notifications = await _check_resource_alerts(db_session, notif_event.id, settings)
        assert any("Depot" in n.message for n in notifications)

        # Save the notification
        depot_notification = Notification(
            type="no_materials",
            severity="warning",
            message="Nur noch 1 Gerät von 'Depot' verfügbar",
            incident_id=None,
            event_id=notif_event.id,
            dismissed=False,
        )
        db_session.add(depot_notification)
        await db_session.commit()
        await db_session.refresh(depot_notification)

        # Now unassign 1 material (2 available now, equals threshold - still warning)
        assignments[0].unassigned_at = datetime.now(UTC)
        await db_session.commit()

        # Re-check - should still generate notification (2 available <= 2 threshold)
        notifications = await _check_resource_alerts(db_session, notif_event.id, settings)
        # Message changes to "2 Geräte" but still triggers
        assert any("Depot" in n.message for n in notifications)

        # Unassign second material (3 available now, above threshold)
        assignments[1].unassigned_at = datetime.now(UTC)
        await db_session.commit()

        # Re-check - should NOT generate notification anymore
        notifications = await _check_resource_alerts(db_session, notif_event.id, settings)
        assert not any("Depot" in n.message for n in notifications)

        # Auto-resolve should dismiss the old notification
        await _auto_resolve_stale_notifications(db_session, notif_event.id, notifications, settings)

        # Refresh and check it was dismissed
        await db_session.refresh(depot_notification)
        assert depot_notification.dismissed is True
        assert depot_notification.dismissed_at is not None
        # dismissed_by should be None for auto-resolved
        assert depot_notification.dismissed_by is None


class TestNotificationTypeConstraintParity:
    """Every NotificationType enum value must be insertable under the DB CHECK constraint.

    Regression for the geofence landmine: _check_geofence_alerts inserted
    type='vehicle_arrived' while the valid_notification_type constraint didn't
    allow it, and the IntegrityError rolled back ALL pending alerts of the same
    evaluation — the alert panel went dark the moment a tracked vehicle arrived.
    """

    @pytest.mark.asyncio
    async def test_all_enum_values_pass_check_constraint(self, db_session: AsyncSession, notif_event: Event):
        from app.schemas import NotificationType

        for notification_type in NotificationType:
            db_session.add(
                Notification(
                    type=notification_type.value,
                    severity="info",
                    message=f"constraint parity check: {notification_type.value}",
                    event_id=notif_event.id,
                    dismissed=False,
                )
            )
        # Raises IntegrityError if any enum value is missing from the constraint.
        await db_session.commit()


@dataclass(frozen=True)
class MusterWarning:
    """An open fatigue warning that names Muster, committed, while Beispiel is past the threshold
    too: the next poll widens it. The ``muster_warning`` fixture builds it and cleans up after."""

    maker: async_sessionmaker[AsyncSession]
    event_id: UUID
    user_id: UUID
    warning: Notification
    muster: str
    beispiel: str


@pytest_asyncio.fixture
async def muster_warning(test_engine) -> AsyncGenerator[MusterWarning]:
    from app.services.notification_service import fatigue_subject_key

    maker = async_sessionmaker(bind=test_engine, expire_on_commit=False)
    event_id, user_id = uuid4(), uuid4()
    since = datetime.now(UTC) - timedelta(hours=5)
    people = {uuid4(): "Muster Max", uuid4(): "Beispiel Bea"}
    muster, beispiel = (fatigue_subject_key(person_id, since) for person_id in people)
    async with maker() as setup:
        setup.add_all(
            [
                Event(id=event_id, name="Muster warning", training_flag=False),
                User(id=user_id, username=f"fatigue-{user_id}", password_hash=None, role="editor"),
                *(Personnel(id=i, name=name, role="Sdt", status="available") for i, name in people.items()),
            ]
        )
        await setup.flush()
        setup.add_all(
            EventAttendance(event_id=event_id, personnel_id=i, checked_in=True, checked_in_at=since) for i in people
        )
        warning = Notification(
            type="personnel_fatigue",
            severity="warning",
            message="Lang im Einsatz: Muster Max",
            subject_keys=[muster],
            event_id=event_id,
        )
        setup.add(warning)
        await setup.commit()
    try:
        yield MusterWarning(maker, event_id, user_id, warning, muster, beispiel)
    finally:
        async with maker() as cleanup:
            await cleanup.execute(delete(Event).where(Event.id == event_id))
            await cleanup.execute(delete(Personnel).where(Personnel.id.in_(list(people))))
            await cleanup.execute(delete(User).where(User.id == user_id))
            await cleanup.commit()


class TestFatigueNotificationConcurrency:
    """Two evaluations at once must still leave ONE row."""

    @pytest.mark.asyncio
    async def test_concurrent_evaluations_insert_one_row(self, test_engine):
        import asyncio

        from sqlalchemy import delete
        from sqlalchemy.ext.asyncio import async_sessionmaker

        maker = async_sessionmaker(bind=test_engine, expire_on_commit=False)
        event_id, person_id = uuid4(), uuid4()
        async with maker() as setup:
            setup.add(Event(id=event_id, name="Concurrency", training_flag=False))
            setup.add(Personnel(id=person_id, name="Müller Hans", role="Sdt", status="available"))
            await setup.flush()
            setup.add(
                EventAttendance(
                    event_id=event_id,
                    personnel_id=person_id,
                    checked_in=True,
                    checked_in_at=datetime.now(UTC) - timedelta(hours=5),
                )
            )
            await setup.commit()

        try:
            settings = NotificationSettings(fatigue_hours=4)

            async def evaluate():
                async with maker() as session:
                    # Yield after every statement, so the evaluations interleave the way
                    # concurrent requests do: all read «no open row» before anyone inserts.
                    execute = session.execute

                    async def slow_execute(*args, **kwargs):
                        result = await execute(*args, **kwargs)
                        await asyncio.sleep(0.05)
                        return result

                    session.execute = slow_execute  # type: ignore[method-assign]
                    notification = await _sync_fatigue_notification(session, event_id, settings)
                    # The caller's commit releases the lock (the request's, or the watcher's).
                    await session.commit()
                    return notification

            results = await asyncio.gather(*(evaluate() for _ in range(4)))
            assert all(r is not None for r in results)
            assert len({r.id for r in results}) == 1

            async with maker() as check:
                rows = (
                    (
                        await check.execute(
                            select(Notification).where(
                                Notification.event_id == event_id, Notification.type == "personnel_fatigue"
                            )
                        )
                    )
                    .scalars()
                    .all()
                )
                assert len(rows) == 1
        finally:
            async with maker() as cleanup:
                await cleanup.execute(delete(Event).where(Event.id == event_id))
                await cleanup.execute(delete(Personnel).where(Personnel.id == person_id))
                await cleanup.commit()

    @pytest.mark.asyncio
    async def test_a_dismissal_committed_while_a_poll_runs_keeps_the_names_it_dismissed(
        self, muster_warning: MusterWarning
    ):
        # A poll read the open warning (Muster), a dismissal of it commits (an operator, or the standby
        # sync applying one), then the poll rewrote it by id with Beispiel: acknowledged unseen.
        maker, warning = muster_warning.maker, muster_warning.warning
        async with maker() as dismissing, maker() as polling:
            await dismissing.execute(
                update(Notification)
                .where(Notification.id == warning.id)
                .values(dismissed=True, dismissed_by=muster_warning.user_id, dismissed_at=datetime.now(UTC))
            )
            poll = asyncio.create_task(
                _sync_fatigue_notification(polling, muster_warning.event_id, NotificationSettings(fatigue_hours=4))
            )
            await wait_until_blocked(maker)
            await dismissing.commit()
            raised = await asyncio.wait_for(poll, timeout=10)

        async with maker() as check:
            dismissed = await check.get(Notification, warning.id)
            assert dismissed is not None and dismissed.dismissed and dismissed.subject_keys == [muster_warning.muster]
        assert raised is not None and raised.id != warning.id
        assert sorted(raised.subject_keys or []) == sorted([muster_warning.muster, muster_warning.beispiel])

    @pytest.mark.asyncio
    async def test_a_dismissal_of_a_warning_a_poll_is_rewriting_is_refused(self, muster_warning: MusterWarning):
        # The operator saw «Muster». A poll widened the row with Beispiel and the dismissal, which
        # carried no version, acknowledged Beispiel unseen.
        from app.services.notification_service import _sync_fatigue_locked
        from app.utils.error_codes import DomainError, ErrorCode

        maker, warning, user_id = muster_warning.maker, muster_warning.warning, muster_warning.user_id
        seen = warning.version
        async with maker() as polling, maker() as dismissing:
            # The poll's rewrite, before its commit: it holds the row lock.
            rewritten = await _sync_fatigue_locked(
                polling, muster_warning.event_id, NotificationSettings(fatigue_hours=4), enabled=True
            )
            assert rewritten is not None and rewritten.id == warning.id
            dismissal = asyncio.create_task(
                dismiss_notification(dismissing, warning.id, user_id, expected_version=seen)
            )
            await wait_until_blocked(maker)
            await polling.commit()
            with pytest.raises(DomainError) as refused:
                await asyncio.wait_for(dismissal, timeout=10)
            assert refused.value.code == ErrorCode.NOTIFICATION_CHANGED
            await dismissing.rollback()

        async with maker() as check:
            row = await check.get(Notification, warning.id)
            assert row is not None and not row.dismissed
            assert sorted(row.subject_keys or []) == sorted([muster_warning.muster, muster_warning.beispiel])
            assert await dismiss_notification(check, warning.id, user_id, expected_version=row.version) is not None
            await check.commit()
        async with maker() as reread:
            row = await reread.get(Notification, warning.id)
            assert row is not None and (row.dismissed, row.dismissed_by) == (True, user_id)

    @pytest.mark.asyncio
    async def test_a_poll_locks_open_warnings_in_id_order_like_the_standby_sync(self, test_engine):
        # Two open rows (one from before the grouping). The sync locks rows by id; a poll that
        # locked the newest first held it while it waited for the older one the sync held.
        maker = async_sessionmaker(bind=test_engine, expire_on_commit=False)
        event_id, person_id = uuid4(), uuid4()
        older, newer = sorted((uuid4(), uuid4()))
        async with maker() as setup:
            setup.add_all(
                [
                    Event(id=event_id, name="Lock order", training_flag=False),
                    Personnel(id=person_id, name="Muster Max", role="Sdt", status="available"),
                ]
            )
            await setup.flush()
            setup.add(
                EventAttendance(
                    event_id=event_id,
                    personnel_id=person_id,
                    checked_in=True,
                    checked_in_at=datetime.now(UTC) - timedelta(hours=5),
                )
            )
            setup.add_all(
                Notification(
                    id=row_id,
                    type="personnel_fatigue",
                    severity="warning",
                    message="Lang im Einsatz",
                    event_id=event_id,
                    created_at=datetime.now(UTC) - timedelta(minutes=minutes),
                )
                for row_id, minutes in ((older, 30), (newer, 5))
            )
            await setup.commit()

        try:
            async with maker() as syncing, maker() as polling:
                await syncing.execute(select(Notification.id).where(Notification.id == older).with_for_update())
                poll = asyncio.create_task(
                    _sync_fatigue_notification(polling, event_id, NotificationSettings(fatigue_hours=4))
                )
                await wait_until_blocked(maker)
                # The sync goes on to the next row: the poll must not be holding it.
                try:
                    await syncing.execute(
                        select(Notification.id).where(Notification.id == newer).with_for_update(nowait=True)
                    )
                    held_by_poll = False
                except DBAPIError:
                    held_by_poll = True
                await syncing.rollback()
                current = await asyncio.wait_for(poll, timeout=10)
            assert not held_by_poll
            assert current is not None and current.id == newer
        finally:
            async with maker() as cleanup:
                await cleanup.execute(delete(Event).where(Event.id == event_id))
                await cleanup.execute(delete(Personnel).where(Personnel.id == person_id))
                await cleanup.commit()


async def test_alerts_follow_route_and_inventory_availability(db_session, notif_event, notif_personnel, notif_material):
    from app.models import IncidentGroup, IncidentGroupAssignment

    group = IncidentGroup(event_id=notif_event.id, name="Depot")
    db_session.add(group)
    await db_session.flush()
    db_session.add(EventAttendance(event_id=notif_event.id, personnel_id=notif_personnel.id, checked_in=True))
    for kind, resource in [("personnel", notif_personnel), ("material", notif_material)]:
        db_session.add(IncidentGroupAssignment(incident_group_id=group.id, resource_type=kind, resource_id=resource.id))
    settings = NotificationSettings(material_depletion_threshold={"Depot": 0})

    async def types():
        await db_session.flush()
        return {alert.type for alert in await _check_resource_alerts(db_session, notif_event.id, settings)}

    assert await types() == {"no_personnel", "no_materials"}
    notif_material.consumable = True
    assert await types() == {"no_personnel"}
    group.deleted_at = datetime.now(UTC)
    assert await types() == set()
    notif_material.archived_at = datetime.now(UTC)
    assert await types() == {"no_materials"}
    notif_material.archived_at = None
    notif_material.out_of_service_since = datetime.now(UTC)
    assert await types() == {"no_materials"}


async def test_a_deleted_incident_does_not_raise_shortage_alerts(
    db_session, notif_event, notif_incident, notif_personnel, notif_material
):
    db_session.add(EventAttendance(event_id=notif_event.id, personnel_id=notif_personnel.id, checked_in=True))
    for kind, resource in [("personnel", notif_personnel), ("material", notif_material)]:
        db_session.add(IncidentAssignment(incident_id=notif_incident.id, resource_type=kind, resource_id=resource.id))
    notif_incident.deleted_at = datetime.now(UTC)
    await db_session.flush()
    assert (
        await _check_resource_alerts(
            db_session, notif_event.id, NotificationSettings(material_depletion_threshold={"Depot": 0})
        )
        == []
    )


async def test_a_standby_box_writes_no_bell_rows_into_an_ereignis_it_does_not_lead(
    monkeypatch, db_session, notif_event, notif_user
):
    """A mirrored Ereignis is the hosted board's: the box shows the rows replication brought and
    writes none of its own (a row only the box has is never on the hosted board). Once the box
    leads it (taken out of the stream, its lead row), the rules run as on the hosted board."""
    monkeypatch.setenv("DEPLOYMENT_ROLE", "standby")
    # Only the table the lead check reads – app/standby.py's install_guards does more.
    await db_session.execute(text("CREATE SCHEMA IF NOT EXISTS standby"))
    await db_session.execute(text("CREATE TABLE IF NOT EXISTS standby.detached_events (event_id uuid PRIMARY KEY)"))
    mirrored = Notification(type="field_message", severity="info", message="Trupp meldet", event_id=notif_event.id)
    # Without a position, an Einsatz under way raises «missing_location».
    db_session.add_all(
        [
            mirrored,
            Incident(
                title="Ohne Position",
                type="brandbekaempfung",
                priority="high",
                status="enroute",
                event_id=notif_event.id,
                created_by=notif_user.id,
            ),
        ]
    )
    await db_session.flush()

    async def shown() -> list[str]:
        return sorted(n.type for n in await evaluate_notifications(db_session, notif_event.id))

    async def stored() -> list[str]:
        rows = await db_session.scalars(select(Notification.type).where(Notification.event_id == notif_event.id))
        return sorted(rows)

    assert await shown() == ["field_message"]
    assert await stored() == ["field_message"]

    db_session.add(EventLead(event_id=notif_event.id, holder="standby", since=datetime.now(UTC)))
    await db_session.execute(
        text("INSERT INTO standby.detached_events (event_id) VALUES (:id)"), {"id": notif_event.id}
    )
    await db_session.flush()
    assert await shown() == ["field_message", "missing_location"]


async def test_a_dismissal_locks_the_field_request_before_its_bell_row(test_engine):
    # «Erledigt» holds the request, then takes its bell row. A dismissal that held the bell row
    # while it waited for the request closed a deadlock cycle. No autoflush, as the app's sessions.
    maker = async_sessionmaker(bind=test_engine, expire_on_commit=False, autoflush=False)
    event_id, user_id, notification_id = uuid4(), uuid4(), uuid4()
    async with maker() as setup:
        setup.add_all(
            [
                Event(id=event_id, name="Dismissal lock order", training_flag=False),
                User(id=user_id, username=f"dismiss-{user_id}", password_hash=None, role="editor"),
            ]
        )
        await setup.flush()
        incident = Incident(
            title="Brand", type="brandbekaempfung", priority="high", status="incoming", event_id=event_id
        )
        setup.add(incident)
        await setup.flush()
        setup.add(
            Notification(
                id=notification_id, type="field_message", severity="info", message="Meldung", event_id=event_id
            )
        )
        await setup.flush()
        request = FieldRequest(incident_id=incident.id, kind="message", notification_id=notification_id)
        setup.add(request)
        await setup.commit()

    try:
        async with maker() as completing, maker() as dismissing, maker() as probe:
            await completing.execute(select(FieldRequest).where(FieldRequest.id == request.id).with_for_update())
            dismissal = asyncio.create_task(dismiss_notification(dismissing, notification_id, user_id))
            await wait_until_blocked(maker)
            # While the dismissal waits for the request, the bell row is free for «Erledigt».
            try:
                await probe.execute(
                    select(Notification.id).where(Notification.id == notification_id).with_for_update(nowait=True)
                )
                bell_row_free = True
            except DBAPIError:
                bell_row_free = False
            await probe.rollback()
            await completing.rollback()
            assert await asyncio.wait_for(dismissal, timeout=10) is not None
            await dismissing.commit()
        assert bell_row_free, "the dismissal held the bell row while it waited for the field request"
    finally:
        async with maker() as cleanup:
            await cleanup.execute(delete(Event).where(Event.id == event_id))
            await cleanup.execute(delete(User).where(User.id == user_id))
            await cleanup.commit()


@pytest_asyncio.fixture
async def box_led(monkeypatch, test_engine) -> AsyncGenerator[tuple[async_sessionmaker[AsyncSession], UUID]]:
    """A standby box that leads an Ereignis, committed for real (lock tests need a second
    transaction): its lead row, the Ereignis out of the stream, and an Einsatz under way without
    a position – which raises «missing_location», a write after the fatigue step."""
    monkeypatch.setenv("DEPLOYMENT_ROLE", "standby")
    sessions = async_sessionmaker(test_engine, expire_on_commit=False)
    event_id = uuid4()
    async with sessions() as db:
        await db.execute(text("CREATE SCHEMA IF NOT EXISTS standby"))
        await db.execute(text("CREATE TABLE IF NOT EXISTS standby.detached_events (event_id uuid PRIMARY KEY)"))
        db.add(Event(id=event_id, name="Offline geführt", training_flag=False))
        await db.flush()
        db.add_all(
            [
                EventLead(event_id=event_id, holder="standby", since=datetime.now(UTC)),
                Incident(
                    title="Ohne Position", type="brandbekaempfung", priority="high", status="enroute", event_id=event_id
                ),
            ]
        )
        await db.execute(text("INSERT INTO standby.detached_events (event_id) VALUES (:id)"), {"id": event_id})
        await db.commit()
    try:
        yield sessions, event_id
    finally:
        async with sessions() as db:
            await db.execute(delete(Incident).where(Incident.event_id == event_id))
            await db.execute(delete(Event).where(Event.id == event_id))
            await db.execute(text("DROP SCHEMA IF EXISTS standby CASCADE"))
            await db.commit()


async def _bell_types(sessions: async_sessionmaker[AsyncSession], event_id: UUID) -> list[str]:
    async with sessions() as db:
        return list(await db.scalars(select(Notification.type).where(Notification.event_id == event_id)))


async def test_a_hosted_takeover_waits_for_a_bell_poll_on_a_standby_box_up_to_its_commit(box_led):
    """A hosted takeover the sync brings in mid-poll waits until the poll has committed: every
    row the poll writes, it writes as the leader. A fatigue row widened after the box lost the
    lead would merge with the hosted dismissal and mark people acknowledged nobody saw. A status
    update's stamp on the Ereignis row does not wait for the poll."""
    sessions, event_id = box_led
    async with sessions() as fatigue, sessions() as polling, sessions() as syncing, sessions() as stamping:
        # Another board's poll is in the fatigue step: this poll stops there, lead in hand.
        await fatigue.execute(
            text("SELECT pg_advisory_xact_lock(hashtext(:key))"), {"key": f"personnel_fatigue:{event_id}"}
        )
        poll = asyncio.create_task(evaluate_notifications(polling, event_id))
        await wait_until_blocked(sessions)
        # Every step below finishes either way, so a failure is reported instead of hanging the cleanup.
        await stamping.execute(text("SET LOCAL lock_timeout = '2s'"))
        try:
            await update_event_activity(stamping, event_id)
            stamped = True
        except DBAPIError:
            stamped = False
        await stamping.rollback()
        takeover = asyncio.create_task(
            syncing.execute(update(EventLead).where(EventLead.event_id == event_id).values(holder="hosted"))
        )
        try:
            await wait_until_blocked(sessions, count=2)
            takeover_waited = True
        except AssertionError:
            takeover_waited = False
        await fatigue.rollback()
        shown = await asyncio.wait_for(poll, timeout=10)
        # The poll is done but has not committed: the takeover still waits.
        try:
            await wait_until_blocked(sessions)
            waited_for_commit = True
        except AssertionError:
            waited_for_commit = False
        await polling.commit()
        await asyncio.wait_for(takeover, timeout=10)
        await syncing.commit()

    assert stamped, "a status update's stamp waited for the poll"
    assert takeover_waited, "the takeover did not wait for the poll"
    assert waited_for_commit, "the takeover did not wait for the poll's commit"
    assert [n.type for n in shown] == ["missing_location"]
    assert await _bell_types(sessions, event_id) == ["missing_location"]


async def test_a_bell_poll_on_a_standby_box_writes_nothing_while_a_takeover_is_being_applied(box_led):
    """The sync applies a takeover by locking the lead row, then the Ereignis row; the poll holds
    the Ereignis row. So the poll never waits for the lead row: locked means «not now»."""
    sessions, event_id = box_led
    async with sessions() as syncing, sessions() as polling:
        await syncing.execute(select(EventLead.event_id).where(EventLead.event_id == event_id).with_for_update())
        await polling.execute(text("SET LOCAL lock_timeout = '2s'"))
        assert await evaluate_notifications(polling, event_id) == []
        await polling.commit()
        await syncing.rollback()
    assert await _bell_types(sessions, event_id) == []


async def test_a_bell_poll_and_a_standby_sync_batch_lock_the_bell_rows_in_one_order(test_engine):
    """The sync applies a batch in id order, each row locked until its commit
    (`standby_sync.apply_ops`); the poll rewrites a Pendenz warning, then the time-on-duty row.
    With the time-on-duty row lower, the batch held it and waited for the Pendenz row the poll
    held – a deadlock, and one of them aborted. The poll locks the open rows it may rewrite in
    id order up front, so it waits for the batch's first row and holds nothing the batch needs."""
    sessions = async_sessionmaker(test_engine, expire_on_commit=False)
    event_id = uuid4()
    fatigue_id, pendenz_id = UUID(int=1), UUID(int=(1 << 128) - 1)
    async with sessions() as db:
        db.add(Event(id=event_id, name="Unwetter", training_flag=False))
        await db.flush()
        db.add_all(
            [
                Notification(
                    id=fatigue_id,
                    type="personnel_fatigue",
                    severity="warning",
                    message="Lange im Einsatz",
                    event_id=event_id,
                ),
                # Its Pendenz is gone: the poll resolves it before it reaches the time-on-duty row.
                Notification(
                    id=pendenz_id,
                    type="journal_due",
                    severity="warning",
                    message="Pendenz fällig",
                    params={"entry_id": str(uuid4())},
                    event_id=event_id,
                ),
            ]
        )
        await db.commit()
    try:
        async with sessions() as syncing, sessions() as polling:
            await syncing.execute(select(Notification.id).where(Notification.id == fatigue_id).with_for_update())
            poll = asyncio.create_task(evaluate_notifications(polling, event_id))
            await wait_until_blocked(sessions)
            await syncing.execute(text("SET LOCAL lock_timeout = '3s'"))
            try:
                await syncing.execute(select(Notification.id).where(Notification.id == pendenz_id).with_for_update())
                batch_went_on = True
            except DBAPIError:
                batch_went_on = False
            await syncing.rollback()
            await asyncio.wait_for(poll, timeout=10)
            await polling.commit()
        assert batch_went_on, "the poll held a row the sync batch needed"
        async with sessions() as db:
            assert await db.scalar(select(Notification.dismissed).where(Notification.id == pendenz_id))
    finally:
        async with sessions() as db:
            await db.execute(delete(Event).where(Event.id == event_id))
            await db.commit()
