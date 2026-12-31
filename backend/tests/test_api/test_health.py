"""Tests for Health Check API endpoints.

Tests cover:
- Simple health check endpoint
- Detailed health check with component status
- Database connectivity verification
- WebSocket manager status
- Sync scheduler status
"""

from contextlib import nullcontext
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from httpx import ASGITransport, AsyncClient

from app import database
from app.config import settings
from app.database import get_db
from app.main import app
from app.models import Vehicle
from app.services.gps_simulation import gps_simulation
from app.services.traccar_poller import POSITION_CACHE_MAX_AGE_SECONDS, TraccarPoller, traccar_poller

# ============================================
# Simple Health Check Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_health_check_success(client: AsyncClient):
    """Test simple health check returns healthy status."""
    response = await client.get("/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "healthy"


@pytest.mark.asyncio
@pytest.mark.api
async def test_health_check_names_the_running_commit(client: AsyncClient, monkeypatch):
    """The live check after a deploy compares this with the expected deployment commit."""
    monkeypatch.setattr(settings, "git_sha", "4a5fa49")
    response = await client.get("/health")
    assert response.json()["commit"] == "4a5fa49"


@pytest.mark.asyncio
@pytest.mark.api
async def test_health_check_counts_the_vehicles_that_find_their_tracker(client: AsyncClient, db_session, monkeypatch):
    """A renamed tracker lowers the number; no recent answer from Traccar is «not known», not zero."""
    monkeypatch.setattr(traccar_poller, "_matched", None)
    now = datetime.now(UTC)
    db_session.add_all(
        [
            Vehicle(name="WAGEN1", type="TLF", status="available"),
            Vehicle(name="Wagen2", type="TLF", status="available"),
            Vehicle(name="ALT", type="TLF", status="available", archived_at=now),
        ]
    )
    await db_session.commit()

    monkeypatch.setattr(TraccarPoller, "is_configured", True)
    monkeypatch.setattr(database, "async_session_maker", lambda: nullcontext(db_session))

    async def answer(*trackers: str, seconds_ago: int = 0) -> int | None:
        monkeypatch.setattr(traccar_poller, "_last_positions_at", now - timedelta(seconds=seconds_ago))
        await traccar_poller._count_matched([SimpleNamespace(device_name=name) for name in trackers])
        response = await client.get("/health")
        assert response.status_code == 200
        return response.json()["vehicles_with_tracker"]

    assert await answer("wagen1", "WAGEN2", "ALT", "Privat") == 2
    assert await answer("wagen1", "Wagen zwei") == 1
    assert await answer() == 0, "Traccar answers, and shares no tracker"
    assert await answer("wagen1", seconds_ago=POSITION_CACHE_MAX_AGE_SECONDS + 5) is None
    monkeypatch.setattr(gps_simulation, "any_active", lambda: True)
    assert await answer("wagen1") is None, "a simulated drive can hide a missing tracker"


@pytest.mark.asyncio
@pytest.mark.api
async def test_health_check_database_failure(client: AsyncClient):
    """Test health check returns 503 when database is unreachable."""

    # Override the dependency to simulate database failure
    async def failing_db():
        mock_session = AsyncMock()
        mock_session.execute.side_effect = Exception("Database connection failed")
        yield mock_session

    app.dependency_overrides[get_db] = failing_db

    try:
        response = await client.get("/health")
        assert response.status_code == 503
        data = response.json()
        assert "Datenbankverbindung fehlgeschlagen" in data["detail"]
    finally:
        app.dependency_overrides.clear()


# ============================================
# Detailed Health Check Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_detailed_health_check_success(client: AsyncClient):
    """Test detailed health check returns component status."""
    response = await client.get("/health/detailed")
    assert response.status_code == 200
    data = response.json()

    # Check top-level status
    assert "status" in data
    assert data["status"] in ["healthy", "degraded"]

    # Check components exist
    assert "components" in data
    assert "database" in data["components"]
    assert "websocket" in data["components"]


@pytest.mark.asyncio
@pytest.mark.api
async def test_detailed_health_check_database_status(client: AsyncClient):
    """Test detailed health check includes database status."""
    response = await client.get("/health/detailed")
    assert response.status_code == 200
    data = response.json()

    db_status = data["components"]["database"]
    assert db_status["status"] == "healthy"
    assert "pool" in db_status


@pytest.mark.asyncio
@pytest.mark.api
async def test_detailed_health_check_websocket_status(client: AsyncClient):
    """Test detailed health check includes WebSocket status."""
    response = await client.get("/health/detailed")
    assert response.status_code == 200
    data = response.json()

    ws_status = data["components"]["websocket"]
    assert ws_status["status"] == "healthy"
    assert "connections" in ws_status
    assert "rooms" in ws_status


@pytest.mark.asyncio
@pytest.mark.api
async def test_detailed_health_check_pool_stats(client: AsyncClient):
    """Test detailed health check includes connection pool statistics."""
    response = await client.get("/health/detailed")
    assert response.status_code == 200
    data = response.json()

    db_pool = data["components"]["database"].get("pool", {})
    # Pool stats may have different keys depending on implementation
    # At minimum we expect the pool dict to exist
    assert isinstance(db_pool, dict)


@pytest.mark.asyncio
@pytest.mark.api
async def test_detailed_health_check_degraded_on_db_failure():
    """Test detailed health check returns degraded when database fails."""

    # Create a client with failing database
    async def failing_db():
        mock_session = AsyncMock()
        mock_session.execute.side_effect = Exception("Connection timeout")
        yield mock_session

    app.dependency_overrides[get_db] = failing_db

    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            response = await client.get("/health/detailed")
            assert response.status_code == 200
            data = response.json()
            assert data["status"] == "degraded"
            assert data["components"]["database"]["status"] == "unhealthy"
    finally:
        app.dependency_overrides.clear()


@pytest.mark.asyncio
@pytest.mark.api
async def test_detailed_health_names_the_failure_without_its_text():
    """The endpoint is unauthenticated: a failed component says WHAT failed, not the message.

    An exception's text can carry a DSN, a host or a path. It goes to the log; the response
    carries only the exception class.
    """

    async def failing_db():
        mock_session = AsyncMock()
        mock_session.execute.side_effect = ConnectionError("postgresql://kprueck:s3cret@db-host:5432/kprueck")
        yield mock_session

    app.dependency_overrides[get_db] = failing_db

    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            response = await client.get("/health/detailed")
            assert response.status_code == 200
            database = response.json()["components"]["database"]
            assert database == {"status": "unhealthy", "error": "ConnectionError"}
            assert "s3cret" not in response.text
            assert "db-host" not in response.text
    finally:
        app.dependency_overrides.clear()


# ============================================
# Pool Statistics Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_pool_stats_structure(client: AsyncClient):
    """Test that pool stats have expected structure."""
    response = await client.get("/health/detailed")
    assert response.status_code == 200
    data = response.json()

    pool = data["components"]["database"].get("pool", {})
    # If pool stats are available, check structure
    if "error" not in pool:
        # Standard pool stats
        expected_keys = ["size", "checked_in", "checked_out", "overflow"]
        for key in expected_keys:
            assert key in pool


@pytest.mark.asyncio
@pytest.mark.api
async def test_audit_pool_stats(client: AsyncClient):
    """Test that audit pool stats are included."""
    response = await client.get("/health/detailed")
    assert response.status_code == 200
    data = response.json()

    assert "audit_pool" in data["components"]
    audit_pool = data["components"]["audit_pool"]
    assert audit_pool["status"] == "healthy"


# ============================================
# Room Statistics Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_websocket_room_stats(client: AsyncClient):
    """Test that WebSocket room stats are included."""
    response = await client.get("/health/detailed")
    assert response.status_code == 200
    data = response.json()

    ws_status = data["components"]["websocket"]
    rooms = ws_status.get("rooms", {})

    # Default rooms should exist
    assert "operations" in rooms
    assert "admin" in rooms


# ============================================
# Edge Cases Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_health_check_no_auth_required(client: AsyncClient):
    """Test that health check endpoints don't require authentication."""
    # Simple health check
    response = await client.get("/health")
    assert response.status_code == 200

    # Detailed health check
    response = await client.get("/health/detailed")
    assert response.status_code == 200


@pytest.mark.asyncio
@pytest.mark.api
async def test_health_check_multiple_calls(client: AsyncClient):
    """Test that multiple health check calls work correctly."""
    for _ in range(5):
        response = await client.get("/health")
        assert response.status_code == 200
        assert response.json()["status"] == "healthy"


@pytest.mark.asyncio
@pytest.mark.api
async def test_detailed_health_check_json_format(client: AsyncClient):
    """Test that detailed health check returns valid JSON structure."""
    response = await client.get("/health/detailed")
    assert response.status_code == 200
    assert response.headers["content-type"] == "application/json"

    data = response.json()
    assert isinstance(data, dict)
    assert isinstance(data["components"], dict)


# ============================================
# Demo Reset Endpoint Auth Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_demo_reset_unauthenticated(client: AsyncClient, monkeypatch):
    """Unauthenticated callers get 401."""
    from app.config import settings as app_settings

    monkeypatch.setattr(app_settings, "demo_mode", True)
    response = await client.post("/api/demo/reset")
    assert response.status_code == 401


@pytest.mark.asyncio
@pytest.mark.api
async def test_demo_reset_editor_forbidden(editor_client: AsyncClient, monkeypatch):
    """Editors (= every demo visitor via demo-editor) get 403."""
    from app.config import settings as app_settings

    monkeypatch.setattr(app_settings, "demo_mode", True)
    response = await editor_client.post("/api/demo/reset")
    assert response.status_code == 403


@pytest.mark.asyncio
@pytest.mark.api
async def test_demo_reset_admin_allowed(admin_client: AsyncClient, monkeypatch):
    """An admin can trigger a reset – the nightly one, so open boards hear `demo_reset` too."""
    from unittest.mock import patch

    from app.config import settings as app_settings

    monkeypatch.setattr(app_settings, "demo_mode", True)

    with (
        patch("app.background.demo_reset.assert_disposable_database", new_callable=AsyncMock),
        patch("app.background.demo_reset._truncate_all_tables", new_callable=AsyncMock),
        patch("app.background.demo_reset._clear_photos"),
        patch("app.seeds.demo.seed_demo_database", new_callable=AsyncMock),
        patch("app.websocket_manager.broadcast_message", new_callable=AsyncMock) as broadcast,
    ):
        response = await admin_client.post("/api/demo/reset")

    assert response.status_code == 200
    assert response.json() == {"status": "reset_complete"}
    broadcast.assert_awaited_once_with("demo_reset", {})


@pytest.mark.asyncio
@pytest.mark.api
async def test_demo_reset_404_outside_demo_mode(admin_client: AsyncClient, monkeypatch):
    """Outside demo mode the endpoint does not exist (404), even for admins."""
    from app.config import settings as app_settings

    monkeypatch.setattr(app_settings, "demo_mode", False)
    response = await admin_client.post("/api/demo/reset")
    assert response.status_code == 404
