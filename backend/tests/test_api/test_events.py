"""Tests for Event API endpoints.

Tests cover:
- Event CRUD operations (create, read, update, delete)
- Event listing with pagination and filters
- Archive/unarchive workflow
- Permission enforcement (editor vs viewer)
- Incident count tracking
"""

from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
import pytest_asyncio
from httpx import AsyncClient
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app import schemas
from app.database import AppSession, Base
from app.models import AuditLog, Event, Incident, IncidentAssignment, Personnel, PrintJob, User
from app.seeds.demo import seed_demo_event_content, seed_demo_shared_resources
from app.services.photo_storage import photo_storage
from tests.conftest import statements


@pytest_asyncio.fixture
async def archived_event(db_session: AsyncSession) -> Event:
    """Create an archived test event."""
    event = Event(
        id=uuid4(),
        name="Archived Event",
        training_flag=False,
        archived_at=datetime.now(UTC),
    )
    db_session.add(event)
    await db_session.commit()
    await db_session.refresh(event)
    return event


@pytest_asyncio.fixture
async def event_with_incidents(db_session: AsyncSession, test_editor: User) -> Event:
    """Create an event with associated incidents."""
    event = Event(
        id=uuid4(),
        name="Event With Incidents",
        training_flag=True,
    )
    db_session.add(event)
    await db_session.commit()

    # Add incidents to the event
    for i in range(3):
        incident = Incident(
            id=uuid4(),
            event_id=event.id,
            title=f"Incident {i + 1}",
            type="brandbekaempfung",
            priority="medium",
            status="incoming",
            created_by=test_editor.id,
        )
        db_session.add(incident)

    await db_session.commit()
    await db_session.refresh(event)
    return event


# ============================================
# List Events Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_events_requires_auth(client: AsyncClient):
    """Test that listing events requires authentication."""
    response = await client.get("/api/events/")
    assert response.status_code == 401


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_events_empty(editor_client: AsyncClient):
    """Test listing events when none exist."""
    response = await editor_client.get("/api/events/")
    assert response.status_code == 200
    data = response.json()
    assert "events" in data
    assert "total" in data
    assert data["events"] == []
    assert data["total"] == 0


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_events_success(editor_client: AsyncClient, test_event: Event):
    """Test listing events successfully."""
    response = await editor_client.get("/api/events/")
    assert response.status_code == 200
    data = response.json()
    assert len(data["events"]) == 1
    assert data["events"][0]["id"] == str(test_event.id)
    assert data["events"][0]["name"] == test_event.name


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_events_excludes_archived_by_default(
    editor_client: AsyncClient, test_event: Event, archived_event: Event
):
    """Test that archived events are excluded by default."""
    response = await editor_client.get("/api/events/")
    assert response.status_code == 200
    data = response.json()

    event_ids = [e["id"] for e in data["events"]]
    assert str(test_event.id) in event_ids
    assert str(archived_event.id) not in event_ids


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_events_include_archived(editor_client: AsyncClient, test_event: Event, archived_event: Event):
    """Test including archived events in list."""
    response = await editor_client.get("/api/events/?include_archived=true")
    assert response.status_code == 200
    data = response.json()

    event_ids = [e["id"] for e in data["events"]]
    assert str(test_event.id) in event_ids
    assert str(archived_event.id) in event_ids


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_events_pagination(editor_client: AsyncClient, db_session: AsyncSession):
    """Test event list pagination."""
    # Create multiple events
    for i in range(5):
        event = Event(id=uuid4(), name=f"Event {i}", training_flag=False)
        db_session.add(event)
    await db_session.commit()

    # Test skip
    response = await editor_client.get("/api/events/?skip=2&limit=2")
    assert response.status_code == 200
    data = response.json()
    assert len(data["events"]) == 2
    # kp-rueck-22: `total` counts every event, not the page – the list can tell it got fewer.
    assert data["total"] == 5


@pytest.mark.asyncio
@pytest.mark.api
async def test_the_ereignis_list_asks_for_all_of_them_at_once(editor_client: AsyncClient, archived_event: Event):
    """kp-rueck-22: the Ereignis list asks for the server's maximum of 500 in one request (it
    stopped at 100); `total` honours the archive filter like the list."""
    everything = await editor_client.get("/api/events/?limit=500&include_archived=true")
    assert everything.status_code == 200, everything.text
    assert everything.json()["total"] == 1
    assert (await editor_client.get("/api/events/")).json()["total"] == 0
    assert (await editor_client.get("/api/events/?limit=501")).status_code == 422


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_events_viewer_can_read(viewer_client: AsyncClient, test_event: Event):
    """Test that viewers can list events."""
    response = await viewer_client.get("/api/events/")
    assert response.status_code == 200
    assert len(response.json()["events"]) == 1


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_events_with_incident_count(editor_client: AsyncClient, event_with_incidents: Event):
    """Test that incident count is included in event response."""
    response = await editor_client.get("/api/events/")
    assert response.status_code == 200
    data = response.json()

    event = next(e for e in data["events"] if e["id"] == str(event_with_incidents.id))
    assert event["incident_count"] == 3


@pytest.mark.asyncio
@pytest.mark.api
async def test_incident_count_leaves_out_deleted_incidents(
    editor_client: AsyncClient, db_session: AsyncSession, event_with_incidents: Event
):
    """A deleted or merged Einsatz (soft-deleted) is off the board, so it is off the count too."""
    first = (await db_session.scalars(select(Incident).where(Incident.event_id == event_with_incidents.id))).first()
    assert first is not None
    first.deleted_at = datetime.now(UTC)
    await db_session.commit()

    listed = (await editor_client.get("/api/events/")).json()["events"]
    assert next(e for e in listed if e["id"] == str(event_with_incidents.id))["incident_count"] == 2
    single = (await editor_client.get(f"/api/events/{event_with_incidents.id}")).json()
    assert single["incident_count"] == 2


# ============================================
# Get Event Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_get_event_requires_auth(client: AsyncClient, test_event: Event):
    """Test that getting event requires authentication."""
    response = await client.get(f"/api/events/{test_event.id}")
    assert response.status_code == 401


@pytest.mark.asyncio
@pytest.mark.api
async def test_get_event_success(editor_client: AsyncClient, test_event: Event):
    """Test getting a single event."""
    response = await editor_client.get(f"/api/events/{test_event.id}")
    assert response.status_code == 200
    data = response.json()
    assert data["id"] == str(test_event.id)
    assert data["name"] == test_event.name
    assert data["training_flag"] == test_event.training_flag
    assert "incident_count" in data


@pytest.mark.asyncio
@pytest.mark.api
async def test_get_event_not_found(editor_client: AsyncClient):
    """Test getting a non-existent event."""
    response = await editor_client.get(f"/api/events/{uuid4()}")
    assert response.status_code == 404


@pytest.mark.asyncio
@pytest.mark.api
async def test_get_event_viewer_can_read(viewer_client: AsyncClient, test_event: Event):
    """Test that viewers can get event details."""
    response = await viewer_client.get(f"/api/events/{test_event.id}")
    assert response.status_code == 200


# ============================================
# Create Event Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_create_event_requires_auth(client: AsyncClient):
    """Test that creating event requires authentication."""
    response = await client.post("/api/events/", json={"name": "New Event"})
    assert response.status_code == 401


@pytest.mark.asyncio
@pytest.mark.api
async def test_create_event_success(editor_client: AsyncClient):
    """Test creating an event successfully."""
    event_data = {
        "name": "New Event",
        "training_flag": True,
        "auto_attach_divera": False,
    }
    response = await editor_client.post("/api/events/", json=event_data)
    assert response.status_code == 201
    data = response.json()
    assert data["name"] == "New Event"
    assert data["training_flag"] is True
    assert data["auto_attach_divera"] is False
    assert data["archived_at"] is None
    assert data["incident_count"] == 0
    assert "id" in data
    assert "created_at" in data


@pytest.mark.asyncio
@pytest.mark.api
async def test_create_event_minimal(editor_client: AsyncClient):
    """Test creating event with minimal data."""
    response = await editor_client.post("/api/events/", json={"name": "Minimal Event"})
    assert response.status_code == 201
    data = response.json()
    assert data["name"] == "Minimal Event"
    # Defaults should be applied
    assert data["training_flag"] is False
    assert data["auto_attach_divera"] is False


@pytest.mark.asyncio
@pytest.mark.api
async def test_create_event_empty_name(editor_client: AsyncClient):
    """Test creating event with empty name.

    Note: Currently the API accepts empty names. This test documents
    the current behavior. Consider adding min_length=1 validation
    to EventCreate schema if empty names should be rejected.
    """
    response = await editor_client.post("/api/events/", json={"name": ""})
    # API currently accepts empty names - documenting behavior
    assert response.status_code == 201


# ============================================
# Update Event Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_update_event_requires_auth(client: AsyncClient, test_event: Event):
    """Test that updating event requires authentication."""
    response = await client.put(f"/api/events/{test_event.id}", json={"name": "Updated"})
    assert response.status_code == 401


@pytest.mark.asyncio
@pytest.mark.api
async def test_update_event_success(editor_client: AsyncClient, test_event: Event):
    """Test updating an event successfully."""
    update_data = {
        "name": "Updated Event Name",
        "training_flag": True,
    }
    response = await editor_client.put(f"/api/events/{test_event.id}", json=update_data)
    assert response.status_code == 200
    data = response.json()
    assert data["name"] == "Updated Event Name"
    assert data["training_flag"] is True


@pytest.mark.asyncio
@pytest.mark.api
async def test_update_event_partial(editor_client: AsyncClient, test_event: Event):
    """Test partial update of event."""
    response = await editor_client.put(
        f"/api/events/{test_event.id}",
        json={"auto_attach_divera": True},
    )
    assert response.status_code == 200
    data = response.json()
    # Name should remain unchanged
    assert data["name"] == test_event.name
    assert data["auto_attach_divera"] is True


@pytest.mark.asyncio
@pytest.mark.api
async def test_update_event_not_found(editor_client: AsyncClient):
    """Test updating a non-existent event."""
    response = await editor_client.put(f"/api/events/{uuid4()}", json={"name": "Updated"})
    assert response.status_code == 404


# ============================================
# Archive Event Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_archive_event_requires_auth(client: AsyncClient, test_event: Event):
    """Test that archiving event requires authentication."""
    response = await client.post(f"/api/events/{test_event.id}/archive")
    assert response.status_code == 401


@pytest.mark.asyncio
@pytest.mark.api
async def test_archive_event_success(editor_client: AsyncClient, test_event: Event):
    """Test archiving an event successfully."""
    response = await editor_client.post(f"/api/events/{test_event.id}/archive")
    assert response.status_code == 200
    data = response.json()
    assert data["archived_at"] is not None


@pytest.mark.asyncio
@pytest.mark.api
async def test_archive_with_checkout_attendees_stamps_the_ereignisende(
    editor_client: AsyncClient, db_session: AsyncSession, test_event: Event, test_personnel
):
    """`?checkout_attendees=true` sends everyone still present home, with
    Abmeldezeit = archived_at — the archive dialog's «automatisch abmelden»
    (field test 07.09.). Somebody who already left keeps their own clock.
    """
    from app.models import EventAttendance

    still_here = EventAttendance(
        event_id=test_event.id,
        personnel_id=test_personnel.id,
        checked_in=True,
        checked_in_at=datetime(2026, 9, 7, 6, 0, tzinfo=UTC),
    )
    db_session.add(still_here)
    await db_session.commit()

    response = await editor_client.post(f"/api/events/{test_event.id}/archive?checkout_attendees=true")
    assert response.status_code == 200
    archived_at = response.json()["archived_at"]

    await db_session.refresh(still_here)
    assert still_here.checked_in is False
    assert still_here.checked_out_at is not None
    assert still_here.checked_out_at.isoformat().replace("+00:00", "Z") == archived_at.replace("+00:00", "Z")


@pytest.mark.asyncio
@pytest.mark.api
async def test_archive_event_is_idempotent(editor_client: AsyncClient, db_session: AsyncSession, test_event: Event):
    """Archiving twice must not move `archived_at`.

    The timestamp is when the Ereignis was closed, and the archive list is sorted and read by
    it. A second archive — a double-click, a retried request, two operators on the same card
    — used to overwrite it with "now", silently rewriting that answer with no trace.
    """
    first = await editor_client.post(f"/api/events/{test_event.id}/archive")
    assert first.status_code == 200
    archived_at = first.json()["archived_at"]
    assert archived_at is not None

    second = await editor_client.post(f"/api/events/{test_event.id}/archive")
    assert second.status_code == 200
    assert second.json()["archived_at"] == archived_at

    stored = await db_session.scalar(select(Event.archived_at).where(Event.id == test_event.id))
    assert stored == datetime.fromisoformat(archived_at)


@pytest.mark.asyncio
@pytest.mark.api
async def test_an_archive_names_who_and_tells_every_board(
    editor_client: AsyncClient, db_session: AsyncSession, test_event: Event, monkeypatch: pytest.MonkeyPatch
):
    """Another desk still on the Ereignis shows «Meier Hans hat archiviert» at once (mock pick
    14): the name is kept with the first archive, and the boards hear it after the commit.
    A restore takes the name away again and is heard the same way."""
    sent = _spy_on_event_updates(monkeypatch)

    archived = await editor_client.post(f"/api/events/{test_event.id}/archive")
    assert archived.json()["archived_by"] == "fixture_editor"
    assert sent == [str(test_event.id)]
    listed = await editor_client.get(f"/api/events/{test_event.id}")
    assert listed.json()["archived_by"] == "fixture_editor"

    restored = await editor_client.post(f"/api/events/{test_event.id}/unarchive")
    assert restored.json()["archived_by"] is None
    assert sent == [str(test_event.id)] * 2
    assert await db_session.scalar(select(Event.archived_by).where(Event.id == test_event.id)) is None


@pytest.mark.asyncio
@pytest.mark.api
async def test_an_archive_and_a_restore_move_the_sync_version(editor_client: AsyncClient, test_event: Event):
    """A board on the polling fallback hears no push: the version it polls moves, and it reads
    the Ereignis again (the archived strip)."""

    async def version() -> str:
        return (await editor_client.get(f"/api/incidents/sync-version?event_id={test_event.id}")).json()["version"]

    before = await version()
    await editor_client.post(f"/api/events/{test_event.id}/archive")
    archived = await version()
    await editor_client.post(f"/api/events/{test_event.id}/unarchive")

    assert before != archived != await version()


logins: list[str | None] = []  # the `login` of each spied push, in order


def _spy_on_event_updates(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """The Ereignis ids of every `event_update` sent. Wraps the transport, so the real broadcaster
    still runs through the conftest check that nothing is sent before the commit."""
    from app.websocket_manager import WebSocketManager

    sent: list[str] = []
    checked = WebSocketManager.broadcast_update

    async def spy(self, event_name, data, room=None, **to):
        if event_name == "event_update":
            sent.append(data["event_id"])
            logins.append(to.get("login"))
        await checked(self, event_name, data, room, **to)

    logins.clear()
    monkeypatch.setattr(WebSocketManager, "broadcast_update", spy)
    return sent


@pytest.mark.asyncio
@pytest.mark.api
async def test_a_viewer_reads_archived_but_not_who(
    viewer_client: AsyncClient, db_session: AsyncSession, test_event: Event
):
    """The signed-in wall (viewer role) says «archiviert» and names nobody, like a share link."""
    test_event.archived_at = datetime.now(UTC)
    test_event.archived_by = "Meier Hans"
    await db_session.commit()

    detail = (await viewer_client.get(f"/api/events/{test_event.id}")).json()
    listed = next(
        e
        for e in (await viewer_client.get("/api/events/?include_archived=true")).json()["events"]
        if e["id"] == str(test_event.id)
    )

    assert detail["archived_at"] and listed["archived_at"]
    assert detail["archived_by"] is None and listed["archived_by"] is None


@pytest.mark.asyncio
@pytest.mark.api
async def test_a_second_archive_keeps_the_first_name(
    editor_client: AsyncClient, db_session: AsyncSession, test_event: Event
):
    """Like its timestamp: a retried or second archive does not rename who closed it."""
    await editor_client.post(f"/api/events/{test_event.id}/archive")
    await db_session.execute(update(User).where(User.username == "fixture_editor").values(display_name="Meier Hans"))
    await db_session.commit()

    again = await editor_client.post(f"/api/events/{test_event.id}/archive")
    assert again.json()["archived_by"] == "fixture_editor"


@pytest.mark.asyncio
@pytest.mark.api
async def test_archive_event_not_found(editor_client: AsyncClient):
    """Test archiving a non-existent event."""
    response = await editor_client.post(f"/api/events/{uuid4()}/archive")
    assert response.status_code == 404


@pytest.mark.asyncio
@pytest.mark.api
async def test_archive_removes_from_default_list(editor_client: AsyncClient, test_event: Event):
    """Test that archived events don't appear in default list."""
    # Archive the event
    await editor_client.post(f"/api/events/{test_event.id}/archive")

    # Check it's not in default list
    response = await editor_client.get("/api/events/")
    event_ids = [e["id"] for e in response.json()["events"]]
    assert str(test_event.id) not in event_ids


# ============================================
# Unarchive Event Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_unarchive_event_requires_auth(client: AsyncClient, archived_event: Event):
    """Test that unarchiving event requires authentication."""
    response = await client.post(f"/api/events/{archived_event.id}/unarchive")
    assert response.status_code == 401


@pytest.mark.asyncio
@pytest.mark.api
async def test_unarchive_event_success(editor_client: AsyncClient, archived_event: Event):
    """Test unarchiving an event successfully."""
    response = await editor_client.post(f"/api/events/{archived_event.id}/unarchive")
    assert response.status_code == 200
    data = response.json()
    assert data["archived_at"] is None


@pytest.mark.asyncio
@pytest.mark.api
async def test_unarchive_event_not_found(editor_client: AsyncClient):
    """Test unarchiving a non-existent event."""
    response = await editor_client.post(f"/api/events/{uuid4()}/unarchive")
    assert response.status_code == 404


@pytest.mark.asyncio
@pytest.mark.api
async def test_unarchive_restores_to_default_list(editor_client: AsyncClient, archived_event: Event):
    """Test that unarchived events appear in default list."""
    # Unarchive the event
    await editor_client.post(f"/api/events/{archived_event.id}/unarchive")

    # Check it's in default list
    response = await editor_client.get("/api/events/")
    event_ids = [e["id"] for e in response.json()["events"]]
    assert str(archived_event.id) in event_ids


# ============================================
# Delete Event Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_delete_event_requires_auth(client: AsyncClient, archived_event: Event):
    """Test that deleting event requires authentication."""
    response = await client.delete(f"/api/events/{archived_event.id}")
    assert response.status_code == 401


@pytest.mark.asyncio
@pytest.mark.api
async def test_a_deleted_event_tells_the_boards_still_on_it(
    admin_client: AsyncClient, archived_event: Event, monkeypatch: pytest.MonkeyPatch
):
    """A desk still showing the Ereignis reads it again, gets the 404 and lets it go."""
    sent = _spy_on_event_updates(monkeypatch)

    response = await admin_client.delete(f"/api/events/{archived_event.id}")

    assert response.status_code == 204
    assert sent == [str(archived_event.id)]


@pytest.mark.asyncio
@pytest.mark.api
async def test_a_deleted_demo_event_tells_its_visitor(
    admin_client: AsyncClient, db_session: AsyncSession, archived_event: Event, monkeypatch: pytest.MonkeyPatch
):
    """On the demo the push goes to the visitor who owned it – looked up before the delete, as
    nobody owns it after."""
    from app.api import events as events_api

    archived_event.demo_session = "visitor-login"
    await db_session.commit()

    real = events_api.settings

    class DemoSettings:  # the route's demo switch only – the Ereignis reads stay unscoped here
        demo_mode = True

        def __getattr__(self, name: str) -> object:
            return getattr(real, name)

    monkeypatch.setattr(events_api, "settings", DemoSettings())
    sent = _spy_on_event_updates(monkeypatch)

    assert (await admin_client.delete(f"/api/events/{archived_event.id}")).status_code == 204

    assert (sent, logins) == ([str(archived_event.id)], ["visitor-login"])


@pytest.mark.asyncio
@pytest.mark.api
async def test_delete_event_success(admin_client: AsyncClient, archived_event: Event):
    """Test deleting an archived event successfully."""
    response = await admin_client.delete(f"/api/events/{archived_event.id}")
    assert response.status_code == 204

    # Verify event is gone (even with include_archived)
    response = await admin_client.get("/api/events/?include_archived=true")
    event_ids = [e["id"] for e in response.json()["events"]]
    assert str(archived_event.id) not in event_ids


@pytest.mark.asyncio
@pytest.mark.api
async def test_delete_event_is_recorded_in_the_audit_log(
    admin_client: AsyncClient,
    db_session: AsyncSession,
    archived_event: Event,
    test_admin: User,
):
    """Deleting an Ereignis is the one destructive action with no Undo — it has to leave a record.

    The cascade itself is intended and the dialog says so ("dauerhaft", plus the incident
    count). But `events.py` wrote nothing to the audit log, so every incident under the event
    — with its assignments, Rapporte, status transitions and notifications — could vanish with
    no trace of who did it or what went with it. An incident deletion at least has restore;
    this has nothing.

    The entry must also SURVIVE the cascade, which it does because `audit_log.resource_id`
    carries no foreign key.
    """
    doomed = Incident(
        id=uuid4(),
        title="Wasser im Keller, Hauptstrasse 4",
        type="elementarereignis",
        priority="medium",
        location_address="Hauptstrasse 4",
        status="incoming",
        event_id=archived_event.id,
        created_by=test_admin.id,
    )
    db_session.add(doomed)
    await db_session.commit()

    response = await admin_client.delete(f"/api/events/{archived_event.id}")
    assert response.status_code == 204

    entry = (
        (
            await db_session.execute(
                select(AuditLog)
                .where(AuditLog.resource_type == "event")
                .where(AuditLog.action_type == "delete")
                .where(AuditLog.resource_id == archived_event.id)
            )
        )
        .scalars()
        .one()
    )
    assert entry.user_id == test_admin.id
    assert entry.changes_json is not None
    assert entry.changes_json["name"] == "Archived Event"
    assert entry.changes_json["incident_count"] == 1
    # The titles matter more than the ids: after the cascade the ids resolve to nothing.
    assert entry.changes_json["incidents"] == [{"id": str(doomed.id), "title": "Wasser im Keller, Hauptstrasse 4"}]

    # And the incident really is gone — this test must not be read as "delete got softer".
    # Asked from the database: this session still holds the object that it added above.
    assert await db_session.scalar(select(func.count()).select_from(Incident).where(Incident.id == doomed.id)) == 0


@pytest.mark.asyncio
@pytest.mark.api
async def test_delete_event_removes_its_photo_files_and_no_others(
    admin_client: AsyncClient,
    db_session: AsyncSession,
    archived_event: Event,
    test_event: Event,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setattr(photo_storage, "photos_dir", tmp_path)
    doomed, off_the_board, other = (
        Incident(
            id=uuid4(),
            event_id=event.id,
            title="Keller",
            type="elementarereignis",
            priority="medium",
            status="incoming",
            deleted_at=deleted_at,
        )
        for event, deleted_at in ((archived_event, None), (archived_event, datetime.now(UTC)), (test_event, None))
    )
    db_session.add_all([doomed, off_the_board, other])
    await db_session.commit()
    files = {}
    for incident in (doomed, off_the_board, other):
        files[incident.id] = tmp_path / str(incident.id) / f"{uuid4()}.jpg"
        files[incident.id].parent.mkdir()
        files[incident.id].write_bytes(b"jpeg")

    # Refused (not archived): nothing goes.
    assert (await admin_client.delete(f"/api/events/{test_event.id}")).status_code == 409
    assert all(f.is_file() for f in files.values())

    doomed_id, off_id, other_id = doomed.id, off_the_board.id, other.id
    kept_until_commit = []
    commit = AppSession.commit

    async def spy(self: AppSession) -> None:
        kept_until_commit.append(files[doomed_id].is_file())
        await commit(self)

    monkeypatch.setattr(AppSession, "commit", spy)
    assert (await admin_client.delete(f"/api/events/{archived_event.id}")).status_code == 204

    assert kept_until_commit[0]
    assert not files[doomed_id].parent.exists()
    assert not files[off_id].parent.exists()
    assert files[other_id].is_file()


@pytest.mark.asyncio
@pytest.mark.api
async def test_delete_event_takes_its_print_jobs_along(
    admin_client: AsyncClient, db_session: AsyncSession, archived_event: Event, test_admin: User
):
    """A deleted Ereignis leaves no print job behind: a queued slip would still print, with its
    crew and Feld-Code. Another Ereignis's jobs and a test print stay."""
    doomed = Incident(
        id=uuid4(),
        title="Keller",
        type="elementarereignis",
        priority="medium",
        status="incoming",
        event_id=archived_event.id,
        created_by=test_admin.id,
    )
    other = Event(id=uuid4(), name="Andere", training_flag=False)
    db_session.add_all([doomed, other])
    await db_session.flush()
    jobs = {
        "board": PrintJob(job_type="board", payload={}, event_id=archived_event.id),
        # Found by its Einsatz alone.
        "slip": PrintJob(job_type="assignment", payload={}, incident_id=doomed.id),
        "other": PrintJob(job_type="board", payload={}, event_id=other.id),
        "test": PrintJob(job_type="test", payload={}),
    }
    db_session.add_all(jobs.values())
    await db_session.commit()

    response = await admin_client.delete(f"/api/events/{archived_event.id}")
    assert response.status_code == 204

    left = set((await db_session.scalars(select(PrintJob.id))).all())
    assert left == {jobs["other"].id, jobs["test"].id}


async def _rows_of_each_table(db: AsyncSession) -> dict[str, int]:
    return {
        name: await db.scalar(select(func.count()).select_from(table)) for name, table in Base.metadata.tables.items()
    }


@pytest.mark.asyncio
@pytest.mark.api
async def test_delete_event_takes_each_row_under_it_and_no_other(admin_client: AsyncClient, db_session: AsyncSession):
    """Two Ereignisse with the demo Lage. The database removes the rows under the deleted one
    (ON DELETE CASCADE): each table is back at its count from before that Ereignis, so the
    other Ereignis keeps each of its rows. Only the audit log grows: it records the delete."""
    await seed_demo_shared_resources(db_session)
    for name in ("Bleibt", "Geht"):
        lage = Event(id=uuid4(), name=name)
        db_session.add(lage)
        await db_session.flush()
        await seed_demo_event_content(db_session, lage)
        await db_session.commit()
        if name == "Bleibt":
            before = await _rows_of_each_table(db_session)
    lage.archived_at = datetime.now(UTC)
    await db_session.commit()
    with_it = await _rows_of_each_table(db_session)
    # The tables that the Lage fills, and that hang on the Ereignis over one or two foreign keys.
    under_the_ereignis = {
        "incidents",
        "incident_assignments",
        "status_transitions",
        "reko_reports",
        "schadenplatz_reports",
        "incident_groups",
        "incident_group_assignments",
        "event_attendance",
        "event_special_functions",
        "journal_entries",
    }
    assert {name for name in before if with_it[name] > before[name]} == {"events", *under_the_ereignis}

    response = await admin_client.delete(f"/api/events/{lage.id}")

    assert response.status_code == 204, response.text
    after = await _rows_of_each_table(db_session)
    assert after == {**before, "audit_log": after["audit_log"]}
    assert after["audit_log"] > before["audit_log"]


@pytest.mark.asyncio
@pytest.mark.api
async def test_more_einsaetze_cost_the_delete_of_an_ereignis_no_more_statements(
    admin_client: AsyncClient, db_session: AsyncSession, test_personnel: Personnel
):
    """The delete is one statement for the Ereignis, and the database removes the rows under it."""

    async def statements_of_a_delete(einsaetze: int) -> int:
        doomed = Event(id=uuid4(), name=f"{einsaetze} Einsätze", archived_at=datetime.now(UTC))
        db_session.add(doomed)
        await db_session.flush()
        for number in range(einsaetze):
            incident = Incident(
                id=uuid4(), event_id=doomed.id, title=f"Keller {number}", type="elementarereignis", priority="low"
            )
            db_session.add(incident)
            await db_session.flush()
            db_session.add(
                IncidentAssignment(incident_id=incident.id, resource_type="personnel", resource_id=test_personnel.id)
            )
        await db_session.commit()
        with statements(db_session) as seen:
            response = await admin_client.delete(f"/api/events/{doomed.id}")
        assert response.status_code == 204, response.text
        return len(seen)

    two, twelve = await statements_of_a_delete(2), await statements_of_a_delete(12)

    assert twelve <= two, f"{two} statements for 2 Einsätze, {twelve} for 12"


@pytest.mark.asyncio
@pytest.mark.api
async def test_delete_event_must_be_archived_first(admin_client: AsyncClient, test_event: Event):
    """A non-archived event cannot be deleted – and the refusal says why, with its code."""
    response = await admin_client.delete(f"/api/events/{test_event.id}")
    assert response.status_code == 409
    assert response.json() == {
        "detail": "Das Ereignis muss vor dem Löschen archiviert werden.",
        "code": "event_not_archived",
    }


@pytest.mark.asyncio
@pytest.mark.api
async def test_delete_event_not_found(admin_client: AsyncClient):
    """Test deleting a non-existent event."""
    response = await admin_client.delete(f"/api/events/{uuid4()}")
    assert response.status_code == 404


@pytest.mark.asyncio
@pytest.mark.api
async def test_delete_event_editor_forbidden(editor_client: AsyncClient, archived_event: Event):
    """Permanent deletion is admin-only; an editor can archive but not delete."""
    response = await editor_client.delete(f"/api/events/{archived_event.id}")
    assert response.status_code == 403


# ============================================
# Event Response Structure Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_event_response_structure(editor_client: AsyncClient, test_event: Event):
    """Test that event response contains all expected fields."""
    response = await editor_client.get(f"/api/events/{test_event.id}")
    assert response.status_code == 200
    data = response.json()

    # Verify all expected fields are present
    expected_fields = [
        "id",
        "name",
        "training_flag",
        "auto_attach_divera",
        "created_at",
        "updated_at",
        "archived_at",
        "last_activity_at",
        "incident_count",
    ]
    for field in expected_fields:
        assert field in data, f"Missing field: {field}"


@pytest.mark.asyncio
@pytest.mark.api
async def test_archived_event_takes_no_new_einsatz_or_auftrag(editor_client: AsyncClient, archived_event: Event):
    """A desk that still shows the archived board cannot add to it (Astra hunt 2026-12-12, kp-rueck-12)."""
    einsatz = await editor_client.post(
        "/api/incidents/",
        json={
            "event_id": str(archived_event.id),
            "title": "Nachzügler",
            "type": "brandbekaempfung",
            "priority": "medium",
        },
    )
    auftrag = await editor_client.post(
        "/api/incident-groups/", json={"event_id": str(archived_event.id), "name": "Route West"}
    )

    for refused in (einsatz, auftrag):
        assert refused.status_code == 409, refused.text
        assert refused.json()["code"] == "event_archived_no_new"


@pytest.mark.asyncio
async def test_archived_event_takes_no_intake_or_training_card(db_session: AsyncSession, archived_event: Event):
    """Sol review: the public intake and the Übung generator insert cards without
    `create_incident` – they refuse an archived Ereignis too."""
    from app.crud.incidents import create_public_incident
    from app.models import EmergencyTemplate
    from app.services.training import TrainingGenerator
    from app.utils.error_codes import DomainError

    template = EmergencyTemplate(
        title_pattern="Wasser im Keller",
        message_pattern="Keller 20 cm",
        incident_type="elementarereignis",
        category="normal",
    )
    attempts = {
        "intake": lambda: create_public_incident(
            db_session,
            archived_event.id,
            schemas.PublicIncidentCreate(title="Nachzügler", type="elementarereignis", priority="medium"),
            request=None,
        ),
        "training": lambda: TrainingGenerator(db_session)._create_incident_from(
            archived_event.id, template, address="Hauptstrasse 1", latitude=None, longitude=None
        ),
    }
    for name, attempt in attempts.items():
        with pytest.raises(DomainError) as refused:
            await attempt()
        assert refused.value.code == "event_archived_no_new", name


@pytest.mark.asyncio
async def test_a_second_archive_that_waited_returns_the_first(db_session: AsyncSession, test_event: Event):
    """Sol review: two archives read the Ereignis before either wrote it. The second, let
    through the numbering lock after the first committed, returns the archived Ereignis –
    not a stale-check 409 against the check-out the first one did."""
    from sqlalchemy import update

    from app.crud.events import archive_event, get_event_by_id

    stale = await get_event_by_id(db_session, test_event.id)
    assert stale is not None and stale.archived_at is None
    # The first archive, committed meanwhile; this session's copy still says «open».
    await db_session.execute(
        update(Event)
        .where(Event.id == test_event.id)
        .values(archived_at=datetime.now(UTC))
        .execution_options(synchronize_session=False)
    )
    assert stale.archived_at is None

    archived = await archive_event(db_session, test_event.id, revision="shown-before-the-first")

    assert archived is not None and archived.archived_at is not None


@pytest.mark.asyncio
async def test_an_alarm_attached_while_the_archive_waits_sends_the_dialog_back(
    db_session: AsyncSession, test_event: Event, monkeypatch: pytest.MonkeyPatch
):
    """Sol review round 2: an alarm attached between the archive's alarm lock and its numbering
    lock is not locked, and the purge must not wait for it – the archive refuses with the
    stale-check 409 instead, and nothing is archived."""
    from app.crud import events as events_crud
    from app.models import DiveraEmergency
    from app.utils.error_codes import DomainError

    real_lock = events_crud.lock_incident_numbering

    async def attach_meanwhile(db: AsyncSession, event_id) -> None:
        db.add(DiveraEmergency(id=uuid4(), divera_id=4242, title="Spät", attached_to_event_id=event_id))
        await db.flush()
        await real_lock(db, event_id)

    monkeypatch.setattr(events_crud, "lock_incident_numbering", attach_meanwhile)

    with pytest.raises(DomainError) as refused:
        await events_crud.archive_event(db_session, test_event.id, revision=None)

    assert refused.value.code == "event_archive_check_changed"
    assert await db_session.scalar(select(Event.archived_at).where(Event.id == test_event.id)) is None


async def _card_on(db: AsyncSession, event: Event, user: User, **fields: object) -> Incident:
    defaults: dict[str, object] = {"title": "Keller", "type": "elementarereignis", "priority": "medium"}
    card = Incident(**(defaults | fields), status="active", event_id=event.id, created_by=user.id)
    db.add(card)
    await db.commit()
    return card


@pytest.mark.asyncio
async def test_archived_event_takes_no_check_in(editor_client: AsyncClient, archived_event: Event, test_personnel):
    """q30: nobody arrives at an archived Ereignis – the roll call was closed with it."""
    refused = await editor_client.post(
        f"/api/personnel/check-in/{test_personnel.id}/in", params={"event_id": str(archived_event.id)}
    )

    assert (refused.status_code, refused.json()["code"]) == (409, "event_archived_no_new"), refused.text


@pytest.mark.asyncio
async def test_archived_event_takes_no_pendenz_but_a_plain_line(editor_client: AsyncClient, archived_event: Event):
    """q30: a Pendenz is open work and would never ring; a plain Nachtrag stays allowed."""
    url = f"/api/events/{archived_event.id}/journal"
    due = datetime.now(UTC).isoformat()

    pendenz = await editor_client.post(url, json={"client_id": "p-1", "text": "Schlüssel zurück", "due_at": due})
    line = await editor_client.post(url, json={"client_id": "l-1", "text": "Nachtrag: Hauswart informiert"})

    assert (pendenz.status_code, pendenz.json()["code"]) == (409, "event_archived_no_new"), pendenz.text
    assert line.status_code == 201, line.text


@pytest.mark.asyncio
async def test_a_pendenz_retried_after_the_archive_gets_its_row(
    editor_client: AsyncClient, db_session: AsyncSession, test_event: Event
):
    """Sol review: the answer was lost, the Ereignis archived, the retry comes – it lands once."""
    url = f"/api/events/{test_event.id}/journal"
    body = {"client_id": "p-lost", "text": "Schlüssel zurück", "due_at": datetime.now(UTC).isoformat()}
    first = await editor_client.post(url, json=body)
    assert first.status_code == 201, first.text
    test_event.archived_at = datetime.now(UTC)
    await db_session.commit()

    retry = await editor_client.post(url, json=body)

    assert (retry.status_code, retry.json()["id"]) == (201, first.json()["id"]), retry.text


@pytest.mark.asyncio
async def test_archived_event_takes_no_new_abholung(
    editor_client: AsyncClient, db_session: AsyncSession, archived_event: Event, test_editor: User
):
    """q30: a crew left waiting for a lift on a closed Ereignis would wait forever."""
    card = await _card_on(db_session, archived_event, test_editor)

    refused = await editor_client.post(f"/api/incidents/{card.id}/field-report", json={"pickup_needed": True})

    assert (refused.status_code, refused.json()["code"]) == (409, "event_archived_no_new"), refused.text


@pytest.mark.asyncio
async def test_archived_event_restores_no_deleted_card(
    editor_client: AsyncClient, db_session: AsyncSession, archived_event: Event, test_editor: User
):
    """q30: «Rückgängig» on a delete would put an open card on a closed Ereignis."""
    card = await _card_on(db_session, archived_event, test_editor, deleted_at=datetime.now(UTC))

    refused = await editor_client.post(f"/api/incidents/{card.id}/restore")

    assert (refused.status_code, refused.json()["code"]) == (409, "event_archived_no_new"), refused.text


@pytest.mark.asyncio
async def test_archived_event_unmerges_no_card(
    editor_client: AsyncClient, db_session: AsyncSession, test_event: Event, test_editor: User
):
    """q30: «Trennen» after the archive would bring the merged report back as an open card."""
    target = await _card_on(db_session, test_event, test_editor)
    report = await _card_on(db_session, test_event, test_editor, title="Wasser im Keller")
    merged = await editor_client.post(f"/api/incidents/{report.id}/merge", json={"target_id": str(target.id)})
    assert merged.status_code == 200, merged.text
    test_event.archived_at = datetime.now(UTC)
    await db_session.commit()

    refused = await editor_client.post(f"/api/incidents/{report.id}/unmerge")

    assert (refused.status_code, refused.json()["code"]) == (409, "event_archived_no_new"), refused.text


_TYPED = {
    "einsatzleiter": "Beispiel Bea",
    "rueckmeldung_elz": "21:40 per Telefon",
    "partner": "Förster",
    "kurzbericht": "Drei Bäume entfernt.\nKeine Verletzten.",
}


@pytest.mark.asyncio
@pytest.mark.api
async def test_the_values_for_the_einsatztagebuch_are_typed_and_emptied(editor_client: AsyncClient, test_event: Event):
    """An editor types the four values; "" empties one, and a field that was not sent stays."""
    url = f"/api/events/{test_event.id}"
    typed = await editor_client.put(url, json=_TYPED | {"einsatzleiter": "  Beispiel Bea  "})
    assert typed.status_code == 200, typed.text
    assert {key: typed.json()[key] for key in _TYPED} == _TYPED

    emptied = await editor_client.put(url, json={"partner": ""})
    assert emptied.json()["partner"] is None
    assert emptied.json()["einsatzleiter"] == "Beispiel Bea"


@pytest.mark.asyncio
@pytest.mark.api
async def test_a_viewer_reads_none_of_the_values_for_the_einsatztagebuch(
    viewer_client: AsyncClient, db_session: AsyncSession, test_event: Event
):
    """They name people: the signed-in wall gets them as little as a share link."""
    for key, value in _TYPED.items():
        setattr(test_event, key, value)
    await db_session.commit()

    detail = (await viewer_client.get(f"/api/events/{test_event.id}")).json()
    assert [detail[key] for key in _TYPED] == [None] * 4


@pytest.mark.asyncio
@pytest.mark.api
@pytest.mark.parametrize(("field", "limit"), [("einsatzleiter", 100), ("rueckmeldung_elz", 255), ("kurzbericht", 2000)])
async def test_a_value_for_the_einsatztagebuch_has_a_length_limit(
    editor_client: AsyncClient, test_event: Event, field: str, limit: int
):
    url = f"/api/events/{test_event.id}"
    assert (await editor_client.put(url, json={field: "x" * limit})).status_code == 200
    assert (await editor_client.put(url, json={field: "x" * (limit + 1)})).status_code == 422


@pytest.mark.asyncio
@pytest.mark.api
async def test_the_values_for_the_einsatztagebuch_save_on_an_archived_ereignis(
    editor_client: AsyncClient, db_session: AsyncSession, test_event: Event
):
    """The paper is often made after the Ereignis was archived; typing does not reopen it."""
    test_event.archived_at = datetime(2026, 3, 1, 22, 0, tzinfo=UTC)
    await db_session.commit()

    typed = await editor_client.put(f"/api/events/{test_event.id}", json={"einsatzleiter": "Beispiel Bea"})
    assert typed.status_code == 200, typed.text
    assert typed.json()["einsatzleiter"] == "Beispiel Bea"
    assert typed.json()["archived_at"] is not None


@pytest.mark.asyncio
@pytest.mark.api
async def test_a_character_no_database_stores_does_not_cost_a_typed_value(
    editor_client: AsyncClient, test_event: Event
):
    """A zero byte or half an emoji from a paste is dropped; the rest is saved."""
    typed = await editor_client.put(
        f"/api/events/{test_event.id}",
        content=b'{"kurzbericht": "Baum\\u0000 entfernt \\ud83d", "partner": "\\u0000"}',
        headers={"content-type": "application/json"},
    )
    assert typed.status_code == 200, typed.text
    assert typed.json()["kurzbericht"] == "Baum entfernt"
    assert typed.json()["partner"] is None


@pytest.mark.asyncio
@pytest.mark.api
async def test_a_one_line_value_for_the_einsatztagebuch_is_stored_on_one_line(
    editor_client: AsyncClient, test_event: Event
):
    """Line breaks and runs of white space become one space; the Kurzbericht keeps its lines."""
    typed = await editor_client.put(
        f"/api/events/{test_event.id}",
        json={
            "einsatzleiter": "Beispiel\n\n  Bea",
            "rueckmeldung_elz": "21:40\tper  Telefon\n",
            "kurzbericht": "Erste Zeile\nZweite Zeile",
        },
    )
    assert typed.status_code == 200, typed.text
    assert typed.json()["einsatzleiter"] == "Beispiel Bea"
    assert typed.json()["rueckmeldung_elz"] == "21:40 per Telefon"
    assert typed.json()["kurzbericht"] == "Erste Zeile\nZweite Zeile"
    # A value of nothing but line breaks is empty.
    assert (await editor_client.put(f"/api/events/{test_event.id}", json={"partner": "\n" * 100})).json()[
        "partner"
    ] is None


@pytest.mark.asyncio
@pytest.mark.api
async def test_the_einsatzende_is_typed_later_than_the_archive_time_and_taken_away(
    editor_client: AsyncClient, db_session: AsyncSession, test_event: Event
):
    """Cleaning up goes on after the Ereignis was archived: a later Einsatzende is stored."""
    test_event.archived_at = test_event.created_at + timedelta(hours=3)
    await db_session.commit()
    url = f"/api/events/{test_event.id}"
    later = test_event.archived_at + timedelta(hours=2)

    typed = await editor_client.put(url, json={"einsatzende": later.isoformat()})
    assert typed.status_code == 200, typed.text
    assert datetime.fromisoformat(typed.json()["einsatzende"]) == later
    # Another value saved alone leaves it.
    assert (await editor_client.put(url, json={"partner": "Förster"})).json()["einsatzende"] is not None
    assert (await editor_client.put(url, json={"einsatzende": None})).json()["einsatzende"] is None


@pytest.mark.asyncio
@pytest.mark.api
async def test_an_einsatzende_before_the_ereignis_began_is_refused(editor_client: AsyncClient, test_event: Event):
    url = f"/api/events/{test_event.id}"
    refused = await editor_client.put(
        url, json={"einsatzende": (test_event.created_at - timedelta(minutes=1)).isoformat(), "partner": "Förster"}
    )
    assert refused.status_code == 422
    assert refused.json()["detail"] == "Das Einsatzende liegt vor dem Beginn des Ereignisses"
    # Nothing of the refused request is stored.
    assert (await editor_client.get(url)).json()["partner"] is None
    # A time without a zone has two readings: refused too.
    assert (await editor_client.put(url, json={"einsatzende": "2026-06-01T10:00:00"})).status_code == 422
