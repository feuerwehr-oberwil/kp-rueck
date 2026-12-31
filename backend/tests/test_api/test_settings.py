"""Tests for settings API endpoints."""

from unittest.mock import AsyncMock

import pytest
import pytest_asyncio
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AuditLog, Setting, User


@pytest_asyncio.fixture
async def test_settings_data(db_session: AsyncSession) -> list[Setting]:
    """Create test settings."""
    settings = [
        Setting(key="fallback.auto_print_interval_min", value="15"),
        Setting(key="fallback.auto_print_enabled", value="false"),
        Setting(key="printer.enabled", value="true"),
    ]
    for setting in settings:
        db_session.add(setting)
    await db_session.commit()
    return settings


class TestGetAllSettings:
    """Test GET /api/settings endpoint."""

    @pytest.mark.asyncio
    async def test_get_all_settings_requires_auth(self, client: AsyncClient):
        """Unauthenticated request should fail."""
        response = await client.get("/api/settings/")
        assert response.status_code == 401

    @pytest.mark.asyncio
    async def test_get_all_settings_viewer_allowed(self, viewer_client: AsyncClient, test_settings_data: list[Setting]):
        """Viewer role can read settings."""
        response = await viewer_client.get("/api/settings/")
        assert response.status_code == 200

        data = response.json()
        assert isinstance(data, dict)
        assert data["fallback.auto_print_interval_min"] == "15"
        assert data["fallback.auto_print_enabled"] == "false"
        assert data["printer.enabled"] == "true"

    @pytest.mark.asyncio
    async def test_get_all_settings_editor_allowed(self, editor_client: AsyncClient, test_settings_data: list[Setting]):
        """Editor role can read settings."""
        response = await editor_client.get("/api/settings/")
        assert response.status_code == 200

        data = response.json()
        assert isinstance(data, dict)
        assert len(data) >= 3


class TestGetSingleSetting:
    """Test GET /api/settings/{key} endpoint."""

    @pytest.mark.asyncio
    async def test_get_single_setting_success(self, editor_client: AsyncClient, test_settings_data: list[Setting]):
        """Get single setting returns correct schema."""
        response = await editor_client.get("/api/settings/fallback.auto_print_interval_min")
        assert response.status_code == 200

        data = response.json()
        assert data["key"] == "fallback.auto_print_interval_min"
        assert data["value"] == "15"
        assert "updated_at" in data

    @pytest.mark.asyncio
    async def test_get_single_setting_not_found(self, editor_client: AsyncClient):
        """Get non-existent setting returns 404."""
        response = await editor_client.get("/api/settings/nonexistent_key")
        assert response.status_code == 404
        assert response.json()["detail"] == "Einstellung nicht gefunden"


class TestUpdateSetting:
    """Test PATCH /api/settings/{key} endpoint."""

    @pytest.mark.asyncio
    async def test_update_setting_editor_success(
        self,
        editor_client: AsyncClient,
        test_settings_data: list[Setting],
        db_session: AsyncSession,
    ):
        """Editor can update settings."""
        response = await editor_client.patch(
            "/api/settings/fallback.auto_print_enabled",
            json={"value": "true"},
        )
        assert response.status_code == 200

        data = response.json()
        assert data["key"] == "fallback.auto_print_enabled"
        assert data["value"] == "true"

        # Verify in database
        result = await db_session.execute(select(Setting).where(Setting.key == "fallback.auto_print_enabled"))
        setting = result.scalar_one()
        assert setting.value == "true"

    @pytest.mark.asyncio
    async def test_a_written_setting_tells_connected_boards(self, editor_client: AsyncClient, monkeypatch):
        """A connected board reads the settings again on this event only – named by key, without the value."""
        broadcast = AsyncMock()
        monkeypatch.setattr("app.api.settings.broadcast_settings_update", broadcast)
        response = await editor_client.patch("/api/settings/home_city", json={"value": "Therwil"})
        assert response.status_code == 200
        broadcast.assert_awaited_once_with("home_city")

    async def test_update_setting_creates_audit_log(
        self,
        editor_client: AsyncClient,
        test_settings_data: list[Setting],
        db_session: AsyncSession,
        test_editor: User,
    ):
        """Setting update creates audit log entry."""
        response = await editor_client.patch(
            "/api/settings/fallback.auto_print_enabled",
            json={"value": "true"},
        )
        assert response.status_code == 200

        # Verify audit log created
        result = await db_session.execute(
            select(AuditLog).where(
                AuditLog.resource_type == "setting",
                AuditLog.action_type == "update",
            )
        )
        audit_entry = result.scalar_one_or_none()

        assert audit_entry is not None
        assert audit_entry.user_id == test_editor.id
        assert audit_entry.changes_json["key"] == "fallback.auto_print_enabled"
        assert audit_entry.changes_json["before"] == "false"
        assert audit_entry.changes_json["after"] == "true"

    @pytest.mark.asyncio
    async def test_update_setting_validation(self, editor_client: AsyncClient):
        """Invalid payload returns 422."""
        response = await editor_client.patch(
            "/api/settings/fallback.auto_print_enabled",
            json={},  # Missing "value" field
        )
        assert response.status_code == 422

    @pytest.mark.asyncio
    async def test_update_unknown_key_rejected(self, editor_client: AsyncClient):
        """Unknown setting keys are rejected, preventing arbitrary key injection."""
        response = await editor_client.patch(
            "/api/settings/not_a_known_setting",
            json={"value": "postgresql://attacker"},
        )
        assert response.status_code == 404

    @pytest.mark.asyncio
    async def test_update_setting_updates_timestamp(
        self,
        editor_client: AsyncClient,
        test_settings_data: list[Setting],
        db_session: AsyncSession,
    ):
        """Update changes updated_at timestamp."""
        # Get original timestamp
        result = await db_session.execute(select(Setting).where(Setting.key == "fallback.auto_print_enabled"))
        original_setting = result.scalar_one()
        original_timestamp = original_setting.updated_at

        # Update setting
        response = await editor_client.patch(
            "/api/settings/fallback.auto_print_enabled",
            json={"value": "true"},
        )
        assert response.status_code == 200

        # Verify timestamp updated
        result = await db_session.execute(select(Setting).where(Setting.key == "fallback.auto_print_enabled"))
        updated_setting = result.scalar_one()
        assert updated_setting.updated_at > original_timestamp

    @pytest.mark.asyncio
    async def test_update_setting_records_user(
        self,
        editor_client: AsyncClient,
        test_settings_data: list[Setting],
        test_editor: User,
        db_session: AsyncSession,
    ):
        """Update records which user made the change."""
        response = await editor_client.patch(
            "/api/settings/fallback.auto_print_enabled",
            json={"value": "true"},
        )
        assert response.status_code == 200

        # Verify updated_by is set
        result = await db_session.execute(select(Setting).where(Setting.key == "fallback.auto_print_enabled"))
        setting = result.scalar_one()
        assert setting.updated_by == test_editor.id


# ============================================
# Credential exposure through the generic settings endpoints
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_settings_masks_credentials_from_viewers(viewer_client: AsyncClient, db_session: AsyncSession):
    """`GET /api/settings/` handed the whole table to any authenticated user.

    One row in it is a credential: the shared alarm webhook secret, which authorises writing
    incidents onto the board.
    """
    db_session.add(Setting(key="alarm_webhook_secret", value="s3cr3t-webhook"))
    db_session.add(Setting(key="funkrufname", value="Omega"))
    await db_session.commit()

    response = await viewer_client.get("/api/settings/")
    assert response.status_code == 200
    body = response.json()

    assert "s3cr3t-webhook" not in response.text
    assert body["alarm_webhook_secret"] == "***"
    # Non-secret settings still come through untouched.
    assert body["funkrufname"] == "Omega"


@pytest.mark.asyncio
@pytest.mark.api
async def test_single_setting_endpoint_refuses_credentials(editor_client: AsyncClient):
    """Masking the list would be pointless if this route served the value by name."""
    response = await editor_client.get("/api/settings/alarm_webhook_secret")
    assert response.status_code == 403


# ---------------------------------------------------------------------------
# The alarm webhook secret. It authorises writing incidents onto the board, and it used to
# be readable only with `SELECT value FROM settings` – a documented setup step that sent a
# volunteer into psql – while being *writable* by any editor through the generic PATCH.
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.api
async def test_webhook_secret_cannot_be_set_through_generic_settings(editor_client: AsyncClient):
    """Write-without-read on a credential: masked and 403'd on the way out, wide open on the
    way in. An editor could pin it to a value they knew, or simply break alarm intake."""
    response = await editor_client.patch(
        "/api/settings/alarm_webhook_secret",
        json={"value": "attacker-chosen-secret"},
    )
    assert response.status_code == 403
    assert "alarm-webhook-secret" in response.json()["detail"]


@pytest.mark.asyncio
@pytest.mark.api
async def test_webhook_secret_reveal_is_admin_only(editor_client: AsyncClient):
    """An editor runs the board; provisioning the dispatch integration is an admin job."""
    response = await editor_client.get("/api/settings/alarm-webhook-secret")
    assert response.status_code == 403


@pytest.mark.asyncio
@pytest.mark.api
async def test_admin_can_reveal_the_webhook_secret(admin_client: AsyncClient, db_session: AsyncSession):
    """The whole point: the one role that needs the value no longer needs psql to get it."""
    db_session.add(Setting(key="alarm_webhook_secret", value="known-test-secret"))
    await db_session.commit()

    response = await admin_client.get("/api/settings/alarm-webhook-secret")
    assert response.status_code == 200
    body = response.json()
    assert body["secret"] == "known-test-secret"
    assert body["source"] == "database"
    assert body["configured"] is True


@pytest.mark.asyncio
@pytest.mark.api
async def test_rotating_generates_a_different_secret(admin_client: AsyncClient, db_session: AsyncSession):
    db_session.add(Setting(key="alarm_webhook_secret", value="the-old-one"))
    await db_session.commit()

    response = await admin_client.post("/api/settings/alarm-webhook-secret/rotate")
    assert response.status_code == 200
    assert response.json()["secret"] not in ("", "the-old-one")


@pytest.mark.asyncio
@pytest.mark.api
async def test_rotation_refuses_while_the_env_pins_the_secret(
    admin_client: AsyncClient, monkeypatch: pytest.MonkeyPatch
):
    """ALARM_WEBHOOK_SECRET wins over the table, so rotating the table changes nothing a
    caller sees. Reporting success there is how a station hands its dispatch provider a
    secret that rejects every alarm from then on."""
    from app.config import settings as app_settings

    monkeypatch.setattr(app_settings, "alarm_webhook_secret", "pinned-by-env", raising=False)

    response = await admin_client.post("/api/settings/alarm-webhook-secret/rotate")
    assert response.status_code == 409
    assert ".env" in response.json()["detail"]

    revealed = await admin_client.get("/api/settings/alarm-webhook-secret")
    assert revealed.json()["source"] == "env"


@pytest.mark.asyncio
@pytest.mark.api
async def test_secret_values_never_reach_the_audit_log(admin_client: AsyncClient, db_session: AsyncSession):
    """The trail is read by more people than the settings table is, and it is exported into
    after-action reports. That somebody rotated the secret is the fact worth keeping."""
    await admin_client.post("/api/settings/alarm-webhook-secret/rotate")

    result = await db_session.execute(select(AuditLog).where(AuditLog.resource_type == "setting"))
    entries = result.scalars().all()
    assert entries, "the rotation should be audited"

    revealed = await admin_client.get("/api/settings/alarm-webhook-secret")
    live_secret = revealed.json()["secret"]
    for entry in entries:
        assert live_secret not in str(entry.changes_json)
