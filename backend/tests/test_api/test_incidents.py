"""Tests for Incident API endpoints.

Tests cover:
- CRUD operations (create, read, update, delete)
- Status transitions
- Permission enforcement (editor vs viewer)
- Validation errors
- Edge cases (not found, invalid data)
"""

from datetime import datetime
from uuid import uuid4

import pytest
import pytest_asyncio
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.crud.external_identities import set_identity
from app.models import AuditLog, Event, FieldRequest, Incident, IncidentAssignment, StatusTransition, User

# ============================================
# Fixtures
# ============================================


@pytest_asyncio.fixture
async def test_incident(db_session: AsyncSession, test_event: Event, test_editor: User) -> Incident:
    """Overrides conftest's: the list tests assert the title «Test Incident»."""
    incident = Incident(
        id=uuid4(),
        event_id=test_event.id,
        title="Test Incident",
        type="brandbekaempfung",
        priority="medium",
        status="incoming",
        location_address="Test Street 123",
        created_by=test_editor.id,
    )
    db_session.add(incident)
    await db_session.commit()
    await db_session.refresh(incident)
    return incident


# ============================================
# List Incidents Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_incidents_requires_auth(client: AsyncClient, test_event: Event):
    """Test that listing incidents requires authentication."""
    response = await client.get(f"/api/incidents/?event_id={test_event.id}")
    assert response.status_code == 401


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_incidents_empty(editor_client: AsyncClient, test_event: Event):
    """Test listing incidents when none exist."""
    response = await editor_client.get(f"/api/incidents/?event_id={test_event.id}")
    assert response.status_code == 200
    assert response.json() == []


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_incidents_returns_incidents(editor_client: AsyncClient, test_event: Event, test_incident: Incident):
    """Test listing incidents returns existing incidents."""
    response = await editor_client.get(f"/api/incidents/?event_id={test_event.id}")
    assert response.status_code == 200
    incidents = response.json()
    assert len(incidents) == 1
    assert incidents[0]["id"] == str(test_incident.id)
    assert incidents[0]["title"] == "Test Incident"


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_incidents_requires_event_id(editor_client: AsyncClient):
    """Test that listing incidents requires event_id parameter."""
    response = await editor_client.get("/api/incidents/")
    assert response.status_code == 422  # Validation error


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_incidents_viewer_can_read(viewer_client: AsyncClient, test_event: Event, test_incident: Incident):
    """Test that viewers can list incidents."""
    response = await viewer_client.get(f"/api/incidents/?event_id={test_event.id}")
    assert response.status_code == 200
    assert len(response.json()) == 1


@pytest.mark.asyncio
@pytest.mark.api
async def test_board_read_has_every_incident_past_the_list_page(
    viewer_client: AsyncClient, db_session: AsyncSession, test_event: Event
):
    """504 Einsätze, the `large` storm preset (docs/FAT_EVENT_PERF.md): the board's read returns
    each one once, the closed ones too. The list route beside it keeps its page of 500."""
    db_session.add_all(
        Incident(
            event_id=test_event.id,
            title=f"Einsatz {number}",
            type="elementarereignis",
            priority="medium",
            status="complete" if number % 2 else "incoming",
            position=number,
        )
        for number in range(504)
    )
    await db_session.commit()

    board = await viewer_client.get(f"/api/incidents/board?event_id={test_event.id}")
    assert board.status_code == 200
    cards = board.json()
    assert len(cards) == len({card["id"] for card in cards}) == 504
    assert sum(card["status"] == "complete" for card in cards) == 252

    page = await viewer_client.get(f"/api/incidents/?event_id={test_event.id}")
    assert len(page.json()) == 500
    assert page.headers["X-Total-Count"] == "504"


# ============================================
# Get Single Incident Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_get_incident_success(editor_client: AsyncClient, test_incident: Incident):
    """Test getting a single incident by ID."""
    response = await editor_client.get(f"/api/incidents/{test_incident.id}")
    assert response.status_code == 200
    data = response.json()
    assert data["id"] == str(test_incident.id)
    assert data["title"] == "Test Incident"
    assert data["type"] == "brandbekaempfung"
    assert data["priority"] == "medium"
    assert data["status"] == "incoming"


@pytest.mark.asyncio
@pytest.mark.api
async def test_get_incident_not_found(editor_client: AsyncClient):
    """Test getting a non-existent incident returns 404."""
    response = await editor_client.get(f"/api/incidents/{uuid4()}")
    assert response.status_code == 404
    assert "nicht gefunden" in response.json()["detail"].lower()


@pytest.mark.asyncio
@pytest.mark.api
async def test_sync_version_not_shadowed_by_incident_id_route(
    editor_client: AsyncClient, test_event: Event, test_incident: Incident
):
    """Regression: /sync-version must be routable, not parsed as an incident id.

    When the /{incident_id} route was declared first, "sync-version" was
    swallowed as a UUID path param and 422'd — which silently killed the
    polling fallback's change detection.
    """
    response = await editor_client.get(f"/api/incidents/sync-version?event_id={test_event.id}")
    assert response.status_code == 200
    version = response.json()["version"]
    assert version.startswith("1-")  # one incident in the event

    # Version must change when an incident changes.
    await editor_client.patch(f"/api/incidents/{test_incident.id}", json={"priority": "high"})
    response2 = await editor_client.get(f"/api/incidents/sync-version?event_id={test_event.id}")
    assert response2.status_code == 200
    assert response2.json()["version"] != version


@pytest.mark.asyncio
@pytest.mark.api
@pytest.mark.parametrize("change", ["readiness", "checkout", "driver_stay", "module_rename"])
async def test_sync_version_sees_readiness_and_attendance(
    editor_client: AsyncClient, test_event: Event, test_vehicle, test_personnel, test_incident: Incident, change: str
):
    """The REST fallback polls this version: a change it misses stays off the board – also a
    flag-only edit of an assignment («bleibt vor Ort»), which moves no count or timestamp – and
    a renamed material group (Modul), whose name the board shows on the depot list."""

    async def version() -> str:
        response = await editor_client.get("/api/incidents/sync-version", params={"event_id": str(test_event.id)})
        assert response.status_code == 200
        return response.json()["version"]

    checkin = f"/api/personnel/check-in/{test_personnel.id}"
    event = {"event_id": str(test_event.id)}
    if change == "checkout":
        assert (await editor_client.post(f"{checkin}/in", params=event)).status_code == 200
    if change == "driver_stay":
        vehicle = {"resource_type": "vehicle", "resource_id": str(test_vehicle.id)}
        assigned = await editor_client.post(f"/api/incidents/{test_incident.id}/assign", json=vehicle)
        assert assigned.status_code == 200
    if change == "module_rename":
        module = await editor_client.post("/api/material-groups/", json={"name": "Modul 1"})
        assert module.status_code in (200, 201)
    before = await version()

    if change == "readiness":
        response = await editor_client.put(f"/api/vehicles/{test_vehicle.id}", json={"out_of_service": True})
    elif change == "checkout":
        response = await editor_client.post(f"{checkin}/out", params=event)
    elif change == "module_rename":
        response = await editor_client.put(f"/api/material-groups/{module.json()['id']}", json={"name": "Pumpenmodul"})
    else:
        response = await editor_client.patch(
            f"/api/incidents/{test_incident.id}/assignments/{assigned.json()['id']}", json={"driver_stay": True}
        )
    assert response.status_code == 200

    assert await version() != before


@pytest.mark.asyncio
@pytest.mark.api
async def test_sync_version_sees_a_new_divera_link(
    editor_client: AsyncClient, db_session: AsyncSession, test_event: Event, test_personnel
):
    """A roster sync that only links a person to Divera touches no personnel row, but the board
    shows them as alarmable from then on: a board that resyncs by version must reload."""
    url = f"/api/incidents/sync-version?event_id={test_event.id}"
    before = (await editor_client.get(url)).json()["version"]

    await set_identity(db_session, test_personnel.id, "divera", "4711")
    await db_session.commit()

    assert (await editor_client.get(url)).json()["version"] != before


@pytest.mark.asyncio
@pytest.mark.api
async def test_sync_version_sees_a_field_request_change(
    editor_client: AsyncClient, db_session: AsyncSession, test_event: Event, test_incident: Incident
):
    """A Feld request («Material nötig») lives on the card but moves no incident row: a new one
    and one marked «erledigt» must both change the version."""
    url = f"/api/incidents/sync-version?event_id={test_event.id}"
    before = (await editor_client.get(url)).json()["version"]

    request = FieldRequest(incident_id=test_incident.id, kind="material", item="Tauchpumpe", quantity=2)
    db_session.add(request)
    await db_session.commit()
    opened = (await editor_client.get(url)).json()["version"]
    assert opened != before

    request.status = "done"
    await db_session.commit()
    assert (await editor_client.get(url)).json()["version"] != opened


@pytest.mark.asyncio
@pytest.mark.api
async def test_sync_version_moves_when_a_resource_is_released(
    editor_client: AsyncClient, test_event: Event, test_incident: Incident, test_vehicle
):
    """A release only stamps unassigned_at – no new row, no newer assigned_at. Without it in
    the version, a board on the polling fallback kept showing the vehicle on the card."""
    assigned = await editor_client.post(
        f"/api/incidents/{test_incident.id}/assign",
        json={"resource_type": "vehicle", "resource_id": str(test_vehicle.id)},
    )
    assert assigned.status_code == 200
    url = f"/api/incidents/sync-version?event_id={test_event.id}"
    before = (await editor_client.get(url)).json()["version"]

    released = await editor_client.post(f"/api/incidents/{test_incident.id}/unassign/{assigned.json()['id']}")
    assert released.status_code == 204

    assert (await editor_client.get(url)).json()["version"] != before


@pytest.mark.asyncio
@pytest.mark.api
async def test_get_incident_invalid_uuid(editor_client: AsyncClient):
    """Test getting incident with invalid UUID returns 422."""
    response = await editor_client.get("/api/incidents/invalid-uuid")
    assert response.status_code == 422


# ============================================
# Create Incident Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_create_incident_success(editor_client: AsyncClient, test_event: Event):
    """Test creating an incident successfully."""
    incident_data = {
        "event_id": str(test_event.id),
        "title": "New Incident",
        "type": "brandbekaempfung",
        "priority": "high",
        "location_address": "Main Street 456",
        "description": "Test description",
    }
    response = await editor_client.post("/api/incidents/", json=incident_data)
    assert response.status_code == 201
    data = response.json()
    assert data["title"] == "New Incident"
    assert data["type"] == "brandbekaempfung"
    assert data["priority"] == "high"
    assert data["status"] == "incoming"  # Default status
    assert data["event_id"] == str(test_event.id)
    assert "id" in data
    # The Ereignis' first incident is number 1 – the database assigns it.
    assert data["number"] == 1

    second = await editor_client.post("/api/incidents/", json=incident_data)
    assert second.json()["number"] == 2
    listed = (await editor_client.get(f"/api/incidents/?event_id={test_event.id}")).json()
    assert sorted(incident["number"] for incident in listed) == [1, 2]


@pytest.mark.asyncio
@pytest.mark.api
async def test_create_incident_invalid_event(editor_client: AsyncClient):
    """Test creating incident with non-existent event returns 404."""
    incident_data = {
        "event_id": str(uuid4()),
        "title": "New Incident",
        "type": "brandbekaempfung",
        "priority": "high",
    }
    response = await editor_client.post("/api/incidents/", json=incident_data)
    assert response.status_code == 404
    assert "ereignis nicht gefunden" in response.json()["detail"].lower()


@pytest.mark.asyncio
@pytest.mark.api
async def test_create_incident_missing_required_fields(editor_client: AsyncClient, test_event: Event):
    """Test creating incident without required fields returns 422."""
    # Missing title
    incident_data = {
        "event_id": str(test_event.id),
        "type": "brandbekaempfung",
        "priority": "high",
    }
    response = await editor_client.post("/api/incidents/", json=incident_data)
    assert response.status_code == 422


@pytest.mark.asyncio
@pytest.mark.api
async def test_create_incident_invalid_type(editor_client: AsyncClient, test_event: Event):
    """Test creating incident with invalid type returns 422."""
    incident_data = {
        "event_id": str(test_event.id),
        "title": "New Incident",
        "type": "invalid_type",
        "priority": "high",
    }
    response = await editor_client.post("/api/incidents/", json=incident_data)
    assert response.status_code == 422


@pytest.mark.asyncio
@pytest.mark.api
async def test_create_incident_invalid_priority(editor_client: AsyncClient, test_event: Event):
    """Test creating incident with invalid priority returns 422."""
    incident_data = {
        "event_id": str(test_event.id),
        "title": "New Incident",
        "type": "brandbekaempfung",
        "priority": "invalid",
    }
    response = await editor_client.post("/api/incidents/", json=incident_data)
    assert response.status_code == 422


@pytest.mark.asyncio
@pytest.mark.api
async def test_create_incident_with_coordinates(editor_client: AsyncClient, test_event: Event):
    """Test creating incident with lat/lng coordinates."""
    incident_data = {
        "event_id": str(test_event.id),
        "title": "Incident with Location",
        "type": "brandbekaempfung",
        "priority": "medium",
        "location_address": "Test Address",
        "location_lat": "47.5596",
        "location_lng": "7.5886",
    }
    response = await editor_client.post("/api/incidents/", json=incident_data)
    assert response.status_code == 201
    data = response.json()
    # Database may add trailing zeros, so compare as floats
    assert float(data["location_lat"]) == pytest.approx(47.5596)
    assert float(data["location_lng"]) == pytest.approx(7.5886)


@pytest.mark.asyncio
@pytest.mark.api
async def test_create_incident_invalid_latitude(editor_client: AsyncClient, test_event: Event):
    """Test creating incident with invalid latitude returns 422."""
    incident_data = {
        "event_id": str(test_event.id),
        "title": "New Incident",
        "type": "brandbekaempfung",
        "priority": "high",
        "location_lat": "100.0",  # Invalid: > 90
    }
    response = await editor_client.post("/api/incidents/", json=incident_data)
    assert response.status_code == 422


# ============================================
# Update Incident Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_update_incident_success(editor_client: AsyncClient, test_incident: Incident):
    """Test updating an incident successfully."""
    update_data = {
        "title": "Updated Title",
        "priority": "high",
    }
    response = await editor_client.patch(f"/api/incidents/{test_incident.id}", json=update_data)
    assert response.status_code == 200
    data = response.json()
    assert data["title"] == "Updated Title"
    assert data["priority"] == "high"
    # Unchanged fields should remain
    assert data["type"] == "brandbekaempfung"


@pytest.mark.asyncio
@pytest.mark.api
async def test_update_incident_not_found(editor_client: AsyncClient):
    """Test updating non-existent incident returns 404."""
    update_data = {"title": "Updated Title"}
    response = await editor_client.patch(f"/api/incidents/{uuid4()}", json=update_data)
    assert response.status_code == 404


@pytest.mark.asyncio
@pytest.mark.api
async def test_abschnitt_is_set_stripped_and_cleared(editor_client: AsyncClient, test_incident: Incident):
    """The Einsatzabschnitt: stripped, on the board read, «""» takes it away, 41 characters are refused."""
    url = f"/api/incidents/{test_incident.id}"
    assert (await editor_client.patch(url, json={"abschnitt": "  Nord "})).json()["abschnitt"] == "Nord"
    board = await editor_client.get("/api/incidents/board", params={"event_id": str(test_incident.event_id)})
    assert [i["abschnitt"] for i in board.json()] == ["Nord"]
    assert (await editor_client.patch(url, json={"abschnitt": "x" * 41})).status_code == 422
    assert (await editor_client.patch(url, json={"abschnitt": ""})).json()["abschnitt"] is None


@pytest.mark.asyncio
@pytest.mark.api
async def test_update_incident_partial(editor_client: AsyncClient, test_incident: Incident):
    """Test partial update only changes specified fields."""
    original_type = test_incident.type
    update_data = {"description": "New description"}
    response = await editor_client.patch(f"/api/incidents/{test_incident.id}", json=update_data)
    assert response.status_code == 200
    data = response.json()
    assert data["description"] == "New description"
    assert data["type"] == original_type  # Unchanged


# ============================================
# Status Update Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_update_status_success(editor_client: AsyncClient, test_incident: Incident):
    """Test updating incident status."""
    status_data = {
        "from_status": "incoming",
        "to_status": "reko",
        "notes": "Sending reko team",
    }
    response = await editor_client.post(f"/api/incidents/{test_incident.id}/status", json=status_data)
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "reko"


async def _transitions(db_session: AsyncSession, incident_id) -> list[tuple[str, str, str | None]]:
    rows = await db_session.execute(
        select(StatusTransition).where(StatusTransition.incident_id == incident_id).order_by(StatusTransition.timestamp)
    )
    return [(t.from_status, t.to_status, t.seen_status) for t in rows.scalars()]


@pytest.mark.asyncio
@pytest.mark.api
async def test_stale_status_move_is_refused_with_who_and_when(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident
):
    """Two operators, seconds apart (TESTS-01, owner pick B): the second move, sent from a
    board that still showed «Eingegangen», is refused and changes nothing. The 409 says
    where the card is now, who moved it and how long ago – what «Gerade geändert» shows."""
    url = f"/api/incidents/{test_incident.id}/status"
    assert (await editor_client.post(url, json={"from_status": "incoming", "to_status": "reko"})).status_code == 200

    stale = await editor_client.post(url, json={"from_status": "incoming", "to_status": "enroute"})

    assert stale.status_code == 409
    body = stale.json()
    assert body["code"] == "incident_status_changed"
    assert body["params"]["status"] == "reko"
    assert body["params"]["changed_by"] == "fixture_editor"
    assert 0 <= body["params"]["seconds_ago"] < 60
    assert "released" not in body["params"]
    assert await _transitions(db_session, test_incident.id) == [("incoming", "reko", None)]


@pytest.mark.asyncio
@pytest.mark.api
async def test_confirmed_stale_move_is_applied_and_flagged(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident
):
    """«Trotzdem …» resends with `override_status` = the status the 409 named: the move is
    applied, and the transition, the audit row and the Verlauf keep what the board showed."""
    url = f"/api/incidents/{test_incident.id}/status"
    await editor_client.post(url, json={"from_status": "incoming", "to_status": "reko"})

    confirmed = await editor_client.post(
        url, json={"from_status": "incoming", "to_status": "enroute", "override_status": "reko"}
    )

    assert confirmed.status_code == 200
    assert confirmed.json()["status"] == "enroute"
    assert await _transitions(db_session, test_incident.id) == [
        ("incoming", "reko", None),
        ("reko", "enroute", "incoming"),
    ]
    audits = (
        await db_session.execute(
            select(AuditLog)
            .where(AuditLog.resource_id == test_incident.id, AuditLog.action_type == "status_change")
            .order_by(AuditLog.timestamp)
        )
    ).scalars()
    assert [a.changes_json.get("seen_status") for a in audits] == [None, "incoming"]

    timeline = (await editor_client.get(f"/api/incidents/{test_incident.id}/timeline")).json()["events"]
    moves = {e["to_status"]: e for e in timeline if e["event_type"] == "status_change"}
    assert moves["enroute"]["seen_status"] == "incoming"
    assert moves["enroute"]["stale_seconds"] is not None
    assert moves["reko"]["seen_status"] is None
    assert moves["reko"]["stale_seconds"] is None


@pytest.mark.asyncio
@pytest.mark.api
async def test_override_for_a_state_that_moved_on_is_refused_again(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident
):
    """The confirm is for the state the operator was shown: a third move in between makes it stale too."""
    url = f"/api/incidents/{test_incident.id}/status"
    await editor_client.post(url, json={"from_status": "incoming", "to_status": "reko"})
    await editor_client.post(url, json={"from_status": "reko", "to_status": "reko_done"})

    late = await editor_client.post(
        url, json={"from_status": "incoming", "to_status": "enroute", "override_status": "reko"}
    )

    assert late.status_code == 409
    assert late.json()["params"]["status"] == "reko_done"
    assert len(await _transitions(db_session, test_incident.id)) == 2


@pytest.mark.asyncio
@pytest.mark.api
async def test_board_patch_refuses_a_stale_move_and_names_who_a_reopen_puts_back(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident, test_personnel
):
    """The board moves cards through PATCH: same rule. A stale reopen of a closed Einsatz
    names the crew the completion released, because «Trotzdem» assigns them again."""
    await editor_client.post(
        f"/api/incidents/{test_incident.id}/assign",
        json={"resource_type": "personnel", "resource_id": str(test_personnel.id)},
    )
    url = f"/api/incidents/{test_incident.id}"
    assert (await editor_client.patch(url, json={"status": "complete", "from_status": "incoming"})).status_code == 200

    stale = await editor_client.patch(url, json={"status": "enroute", "from_status": "incoming", "description": "x"})

    assert stale.status_code == 409
    assert stale.json()["params"]["status"] == "complete"
    assert stale.json()["params"]["released"] == test_personnel.name
    await db_session.refresh(test_incident)
    assert test_incident.status == "complete"
    assert test_incident.description != "x"

    confirmed = await editor_client.patch(
        url, json={"status": "enroute", "from_status": "incoming", "override_status": "complete"}
    )
    assert confirmed.status_code == 200
    active = await db_session.scalars(
        select(IncidentAssignment.resource_id).where(
            IncidentAssignment.incident_id == test_incident.id, IncidentAssignment.unassigned_at.is_(None)
        )
    )
    assert list(active) == [test_personnel.id]
    assert (await _transitions(db_session, test_incident.id))[-1] == ("complete", "enroute", "incoming")


@pytest.mark.asyncio
@pytest.mark.api
async def test_status_patch_without_from_status_is_not_checked(editor_client: AsyncClient, test_incident: Incident):
    """Scripts and older clients that never said what they saw keep working as before."""
    response = await editor_client.patch(f"/api/incidents/{test_incident.id}", json={"status": "active"})
    assert response.status_code == 200
    assert response.json()["status"] == "active"


@pytest.mark.asyncio
@pytest.mark.api
async def test_update_status_not_found(editor_client: AsyncClient):
    """Test updating status of non-existent incident returns 404."""
    status_data = {
        "from_status": "incoming",
        "to_status": "reko",
    }
    response = await editor_client.post(f"/api/incidents/{uuid4()}/status", json=status_data)
    assert response.status_code == 404


# ============================================
# Delete Incident Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_delete_incident_success(editor_client: AsyncClient, test_incident: Incident, test_event: Event):
    """Test deleting an incident successfully (soft delete)."""
    response = await editor_client.delete(f"/api/incidents/{test_incident.id}")
    assert response.status_code == 204

    # Verify it's no longer in the list (soft deleted incidents are excluded from list)
    response = await editor_client.get(f"/api/incidents/?event_id={test_event.id}")
    assert response.status_code == 200
    incidents = response.json()
    incident_ids = [i["id"] for i in incidents]
    assert str(test_incident.id) not in incident_ids


@pytest.mark.asyncio
@pytest.mark.api
async def test_delete_incident_not_found(editor_client: AsyncClient):
    """Test deleting non-existent incident returns 404."""
    response = await editor_client.delete(f"/api/incidents/{uuid4()}")
    assert response.status_code == 404


# ============================================
# Restore Incident Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_restore_incident_round_trip(
    editor_client: AsyncClient, test_incident: Incident, test_event: Event, db_session: AsyncSession
):
    """Delete then restore: the card leaves and re-enters the list, deleted_at cleared."""
    # Delete
    response = await editor_client.delete(f"/api/incidents/{test_incident.id}")
    assert response.status_code == 204

    # Excluded from list
    response = await editor_client.get(f"/api/incidents/?event_id={test_event.id}")
    assert str(test_incident.id) not in [i["id"] for i in response.json()]

    # Restore
    response = await editor_client.post(f"/api/incidents/{test_incident.id}/restore")
    assert response.status_code == 200
    assert response.json()["id"] == str(test_incident.id)

    # Back in the list
    response = await editor_client.get(f"/api/incidents/?event_id={test_event.id}")
    assert str(test_incident.id) in [i["id"] for i in response.json()]

    # deleted_at cleared in the DB
    await db_session.refresh(test_incident)
    assert test_incident.deleted_at is None


@pytest.mark.asyncio
@pytest.mark.api
async def test_restore_incident_clears_side_effect_completed_at(
    editor_client: AsyncClient, test_incident: Incident, db_session: AsyncSession
):
    """An incident without completed_at → delete (stamps it) → restore clears it."""
    assert test_incident.completed_at is None

    response = await editor_client.delete(f"/api/incidents/{test_incident.id}")
    assert response.status_code == 204

    # Delete stamped completed_at as a side effect (== deleted_at)
    await db_session.refresh(test_incident)
    assert test_incident.completed_at is not None
    assert test_incident.completed_at == test_incident.deleted_at

    response = await editor_client.post(f"/api/incidents/{test_incident.id}/restore")
    assert response.status_code == 200

    # Restore recognized it as a side effect and cleared it
    await db_session.refresh(test_incident)
    assert test_incident.completed_at is None


@pytest.mark.asyncio
@pytest.mark.api
async def test_restore_incident_preserves_prior_completed_at(
    editor_client: AsyncClient, test_incident: Incident, db_session: AsyncSession
):
    """An incident with a pre-existing completed_at keeps it through delete+restore."""
    test_incident.completed_at = datetime(2026, 1, 1, 12, 0, 0)
    await db_session.commit()
    # Capture the canonical DB form (tz-aware) so later comparisons are like-for-like.
    await db_session.refresh(test_incident)
    completed = test_incident.completed_at
    assert completed is not None

    response = await editor_client.delete(f"/api/incidents/{test_incident.id}")
    assert response.status_code == 204

    # deleted_at differs from the pre-existing completed_at
    await db_session.refresh(test_incident)
    assert test_incident.completed_at == completed
    assert test_incident.deleted_at != completed

    response = await editor_client.post(f"/api/incidents/{test_incident.id}/restore")
    assert response.status_code == 200

    await db_session.refresh(test_incident)
    assert test_incident.completed_at == completed


@pytest.mark.asyncio
@pytest.mark.api
async def test_restore_incident_not_deleted_conflict(editor_client: AsyncClient, test_incident: Incident):
    """Restoring an incident that is not deleted returns 409 (idempotency guard)."""
    response = await editor_client.post(f"/api/incidents/{test_incident.id}/restore")
    assert response.status_code == 409


@pytest.mark.asyncio
@pytest.mark.api
async def test_restore_incident_double_click_is_harmless(editor_client: AsyncClient, test_incident: Incident):
    """A double-click on undo: first restore succeeds, second 409s harmlessly."""
    await editor_client.delete(f"/api/incidents/{test_incident.id}")

    first = await editor_client.post(f"/api/incidents/{test_incident.id}/restore")
    assert first.status_code == 200

    second = await editor_client.post(f"/api/incidents/{test_incident.id}/restore")
    assert second.status_code == 409


@pytest.mark.asyncio
@pytest.mark.api
async def test_restore_incident_not_found(editor_client: AsyncClient):
    """Restoring an unknown incident returns 404."""
    response = await editor_client.post(f"/api/incidents/{uuid4()}/restore")
    assert response.status_code == 404


@pytest.mark.asyncio
@pytest.mark.api
async def test_restore_incident_requires_auth(client: AsyncClient, test_incident: Incident):
    """Unauthenticated restore is rejected."""
    response = await client.post(f"/api/incidents/{test_incident.id}/restore")
    assert response.status_code == 401


@pytest.mark.asyncio
@pytest.mark.api
async def test_restore_incident_writes_audit_log(
    editor_client: AsyncClient, test_incident: Incident, db_session: AsyncSession
):
    """A successful restore writes an audit_log row with action 'restore'."""
    await editor_client.delete(f"/api/incidents/{test_incident.id}")
    response = await editor_client.post(f"/api/incidents/{test_incident.id}/restore")
    assert response.status_code == 200

    result = await db_session.execute(
        select(AuditLog).where(
            AuditLog.action_type == "restore",
            AuditLog.resource_id == test_incident.id,
        )
    )
    audit_rows = result.scalars().all()
    assert len(audit_rows) >= 1
    assert audit_rows[0].resource_type == "incident"


# ============================================
# Edge Cases and Validation Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_create_incident_empty_title(editor_client: AsyncClient, test_event: Event):
    """Test that empty title is rejected."""
    incident_data = {
        "event_id": str(test_event.id),
        "title": "",
        "type": "brandbekaempfung",
        "priority": "high",
    }
    response = await editor_client.post("/api/incidents/", json=incident_data)
    assert response.status_code == 422


@pytest.mark.asyncio
@pytest.mark.api
async def test_create_incident_whitespace_title(editor_client: AsyncClient, test_event: Event):
    """Test that whitespace-only title is rejected."""
    incident_data = {
        "event_id": str(test_event.id),
        "title": "   ",
        "type": "brandbekaempfung",
        "priority": "high",
    }
    response = await editor_client.post("/api/incidents/", json=incident_data)
    assert response.status_code == 422


@pytest.mark.asyncio
@pytest.mark.api
async def test_create_incident_all_types(editor_client: AsyncClient, test_event: Event):
    """Test creating incidents with all valid incident types."""
    valid_types = [
        "brandbekaempfung",
        "elementarereignis",
        "strassenrettung",
        "technische_hilfeleistung",
        "oelwehr",
        "chemiewehr",
        "strahlenwehr",
        "einsatz_bahnanlagen",
        "bma_unechte_alarme",
        "dienstleistungen",
        "diverse_einsaetze",
        "gerettete_menschen",
        "gerettete_tiere",
    ]
    for incident_type in valid_types:
        incident_data = {
            "event_id": str(test_event.id),
            "title": f"Test {incident_type}",
            "type": incident_type,
            "priority": "medium",
        }
        response = await editor_client.post("/api/incidents/", json=incident_data)
        assert response.status_code == 201, f"Failed for type: {incident_type}"


@pytest.mark.asyncio
@pytest.mark.api
async def test_create_incident_all_priorities(editor_client: AsyncClient, test_event: Event):
    """Test creating incidents with all valid priorities."""
    priorities = ["low", "medium", "high"]
    for priority in priorities:
        incident_data = {
            "event_id": str(test_event.id),
            "title": f"Test {priority}",
            "type": "brandbekaempfung",
            "priority": priority,
        }
        response = await editor_client.post("/api/incidents/", json=incident_data)
        assert response.status_code == 201, f"Failed for priority: {priority}"


# ============================================
# Reorder Tests (manual board ordering)
# ============================================


@pytest_asyncio.fixture
async def three_incidents(db_session: AsyncSession, test_event: Event, test_editor: User) -> list[Incident]:
    """Three incidents in the same status column, positions 0,1,2."""
    incidents = []
    for i in range(3):
        incident = Incident(
            id=uuid4(),
            event_id=test_event.id,
            title=f"Incident {i}",
            type="brandbekaempfung",
            priority="medium",
            status="incoming",
            position=i,
            created_by=test_editor.id,
        )
        db_session.add(incident)
        incidents.append(incident)
    await db_session.commit()
    for incident in incidents:
        await db_session.refresh(incident)
    return incidents


@pytest.mark.asyncio
@pytest.mark.api
async def test_reorder_incidents_persists_order(
    editor_client: AsyncClient, test_event: Event, three_incidents: list[Incident]
):
    """Reordering writes positions so the next GET reproduces the new order."""
    # Reverse the column order: [2, 1, 0]
    new_order = [str(three_incidents[2].id), str(three_incidents[1].id), str(three_incidents[0].id)]
    response = await editor_client.post(
        "/api/incidents/reorder",
        json={"event_id": str(test_event.id), "ordered_ids": new_order},
    )
    assert response.status_code == 204

    listed = await editor_client.get(f"/api/incidents/?event_id={test_event.id}")
    returned_ids = [inc["id"] for inc in listed.json()]
    assert returned_ids == new_order
    # Positions are 0,1,2 in the new order.
    by_id = {inc["id"]: inc["position"] for inc in listed.json()}
    assert [by_id[i] for i in new_order] == [0, 1, 2]


@pytest.mark.asyncio
@pytest.mark.api
async def test_reorder_incidents_ignores_foreign_ids(
    editor_client: AsyncClient, test_event: Event, three_incidents: list[Incident]
):
    """Unknown / other-event ids are ignored rather than corrupting order."""
    response = await editor_client.post(
        "/api/incidents/reorder",
        json={
            "event_id": str(test_event.id),
            "ordered_ids": [str(three_incidents[1].id), str(uuid4()), str(three_incidents[0].id)],
        },
    )
    assert response.status_code == 204

    listed = await editor_client.get(f"/api/incidents/?event_id={test_event.id}")
    by_id = {inc["id"]: inc["position"] for inc in listed.json()}
    # Index 0 and 2 in the request → positions 0 and 2; the stray uuid at index 1 is skipped.
    assert by_id[str(three_incidents[1].id)] == 0
    assert by_id[str(three_incidents[0].id)] == 2


# ============================================
# Participants roll-up ("Bisher im Einsatz")
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_participants_still_names_the_leader_after_completion(
    editor_client: AsyncClient, db_session: AsyncSession, test_event: Event, test_incident: Incident
):
    """The one view whose job is "who was here" must survive the crew going home.

    Completing an incident releases every assignment, and releasing clears
    ``is_leader``. Rolling the raw flag up therefore left a finished incident
    with nobody flagged as having led it — see plan 25, decision 29.
    """
    from app.models import Personnel

    leader = Personnel(id=uuid4(), name="Offi Olivia", role="Offizier", status="available")
    hand = Personnel(id=uuid4(), name="Mann Milo", role="Mannschaft", status="available")
    db_session.add_all([leader, hand])
    await db_session.commit()

    for person in (hand, leader):
        response = await editor_client.post(
            f"/api/incidents/{test_incident.id}/assign",
            json={"resource_type": "personnel", "resource_id": str(person.id)},
        )
        assert response.status_code == 200, response.text

    # The Offizier outranks the Mannschaft, so the board auto-picks them.
    participants = (await editor_client.get(f"/api/incidents/{test_incident.id}/participants")).json()
    assert [p["name"] for p in participants["participants"] if p["is_leader"]] == ["Offi Olivia"]

    response = await editor_client.post(
        f"/api/incidents/{test_incident.id}/status",
        json={"from_status": test_incident.status, "to_status": "complete"},
    )
    assert response.status_code == 200, response.text

    participants = (await editor_client.get(f"/api/incidents/{test_incident.id}/participants")).json()
    assert [p["name"] for p in participants["participants"] if p["is_leader"]] == ["Offi Olivia"]
