"""Tests for Special Functions API endpoints.

Tests cover:
- Listing special function assignments
- Assigning special functions to personnel
- Removing special function assignments
- Permission enforcement
"""

from datetime import UTC, datetime
from uuid import uuid4

import pytest
import pytest_asyncio
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Event, EventSpecialFunction, Personnel, SpecialFunctionType, User, Vehicle


@pytest.mark.asyncio
async def test_station_defined_function_can_be_assigned_and_removed(
    db_session, editor_client, test_event, test_personnel
):
    db_session.add(SpecialFunctionType(key="verkehrsdienst", label_de="Verkehrsdienst"))
    await db_session.commit()
    path = f"/api/events/{test_event.id}/special-functions/"
    payload = {"personnel_id": str(test_personnel.id), "function_type": "verkehrsdienst"}
    created = await editor_client.post(path, json=payload)
    assert created.status_code == 201

    removed = await editor_client.request("DELETE", path, json=payload)
    assert removed.status_code == 204
    assert (await editor_client.get(path)).json() == []


@pytest.mark.asyncio
async def test_assigning_a_held_station_function_again_keeps_one_row(
    db_session, editor_client, test_event, test_personnel
):
    """A stale unticked Kommandoposten ticked twice: one row, and its removal still works."""
    path = f"/api/events/{test_event.id}/special-functions/"
    payload = {"personnel_id": str(test_personnel.id), "function_type": "kommandoposten"}
    first = await editor_client.post(path, json=payload)
    second = await editor_client.post(path, json=payload)

    assert first.status_code == second.status_code == 201
    assert second.json()["id"] == first.json()["id"]
    assert len((await editor_client.get(path)).json()) == 1

    removed = await editor_client.request("DELETE", path, json=payload)
    assert removed.status_code == 204
    assert (await editor_client.get(path)).json() == []


@pytest.mark.asyncio
async def test_removal_takes_every_copy_written_before_idempotency(
    db_session, editor_client, test_event, test_personnel
):
    """Doubled rows from before (NULL vehicle_id slips past the unique constraint) go together."""
    for _ in range(2):
        db_session.add(
            EventSpecialFunction(event_id=test_event.id, personnel_id=test_personnel.id, function_type="magazin")
        )
    await db_session.commit()
    path = f"/api/events/{test_event.id}/special-functions/"
    payload = {"personnel_id": str(test_personnel.id), "function_type": "magazin"}

    removed = await editor_client.request("DELETE", path, json=payload)

    assert removed.status_code == 204
    assert (await editor_client.get(path)).json() == []


@pytest_asyncio.fixture
async def test_assignment(
    db_session: AsyncSession, test_event: Event, test_personnel: Personnel, test_editor: User
) -> EventSpecialFunction:
    """Create a test special function assignment."""
    assignment = EventSpecialFunction(
        id=uuid4(),
        event_id=test_event.id,
        personnel_id=test_personnel.id,
        function_type="reko",  # Valid values: 'driver', 'reko', 'magazin'
        assigned_at=datetime.now(UTC),
        assigned_by=test_editor.id,
    )
    db_session.add(assignment)
    await db_session.commit()
    await db_session.refresh(assignment)
    return assignment


# ============================================
# List Special Functions Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_special_functions_requires_auth(client: AsyncClient, test_event: Event):
    """Test that listing special functions requires authentication."""
    response = await client.get(f"/api/events/{test_event.id}/special-functions/")
    assert response.status_code == 401


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_special_functions_viewer_can_access(viewer_client: AsyncClient, test_event: Event):
    """Test that viewers can list special functions."""
    response = await viewer_client.get(f"/api/events/{test_event.id}/special-functions/")
    assert response.status_code == 200


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_special_functions_empty(editor_client: AsyncClient, test_event: Event):
    """Test listing special functions when none exist."""
    response = await editor_client.get(f"/api/events/{test_event.id}/special-functions/")
    assert response.status_code == 200
    assert response.json() == []


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_special_functions_with_assignments(
    editor_client: AsyncClient, test_event: Event, test_assignment: EventSpecialFunction, test_personnel: Personnel
):
    """Test listing special functions with existing assignments."""
    response = await editor_client.get(f"/api/events/{test_event.id}/special-functions/")
    assert response.status_code == 200

    data = response.json()
    assert len(data) == 1
    assert data[0]["function_type"] == "reko"
    assert data[0]["personnel_name"] == test_personnel.name


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_special_functions_first_assigned_first(
    editor_client: AsyncClient, db_session: AsyncSession, test_event: Event
):
    """The board colours Reko people in this order («Färben nach Reko»), so it must be stable."""
    from datetime import timedelta

    now = datetime.now(UTC)
    names = ["Second", "First", "Third"]
    offsets = [10, 20, 0]  # minutes ago
    for name, minutes in zip(names, offsets, strict=True):
        person = Personnel(id=uuid4(), name=name, role="atemschutz", status="available")
        db_session.add(person)
        await db_session.flush()
        db_session.add(
            EventSpecialFunction(
                id=uuid4(),
                event_id=test_event.id,
                personnel_id=person.id,
                function_type="reko",
                assigned_at=now - timedelta(minutes=minutes),
            )
        )
    await db_session.commit()

    response = await editor_client.get(f"/api/events/{test_event.id}/special-functions/")
    assert [row["personnel_name"] for row in response.json()] == ["First", "Second", "Third"]


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_special_functions_includes_vehicle_name(
    db_session: AsyncSession,
    editor_client: AsyncClient,
    test_event: Event,
    test_personnel: Personnel,
    test_vehicle: Vehicle,
    test_editor: User,
):
    """Test that vehicle name is included for driver assignments."""
    # Create a driver assignment
    assignment = EventSpecialFunction(
        id=uuid4(),
        event_id=test_event.id,
        personnel_id=test_personnel.id,
        function_type="driver",  # Valid values: 'driver', 'reko', 'magazin'
        vehicle_id=test_vehicle.id,
        assigned_at=datetime.now(UTC),
        assigned_by=test_editor.id,
    )
    db_session.add(assignment)
    await db_session.commit()

    response = await editor_client.get(f"/api/events/{test_event.id}/special-functions/")
    assert response.status_code == 200

    data = response.json()
    driver_assignment = next((a for a in data if a["function_type"] == "driver"), None)
    assert driver_assignment is not None
    assert driver_assignment["vehicle_name"] == test_vehicle.name


# ============================================
# List Personnel Special Functions Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_personnel_special_functions(
    editor_client: AsyncClient, test_event: Event, test_assignment: EventSpecialFunction, test_personnel: Personnel
):
    """Test listing special functions for a specific personnel."""
    response = await editor_client.get(f"/api/events/{test_event.id}/special-functions/personnel/{test_personnel.id}")
    assert response.status_code == 200

    data = response.json()
    assert len(data) == 1
    assert data[0]["personnel_id"] == str(test_personnel.id)


@pytest.mark.asyncio
@pytest.mark.api
async def test_list_personnel_special_functions_empty(
    editor_client: AsyncClient, test_event: Event, test_personnel: Personnel
):
    """Test listing special functions for personnel with no assignments."""
    response = await editor_client.get(f"/api/events/{test_event.id}/special-functions/personnel/{test_personnel.id}")
    assert response.status_code == 200
    assert response.json() == []


# ============================================
# Assign Special Function Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_assign_special_function_requires_auth(client: AsyncClient, test_event: Event, test_personnel: Personnel):
    """Test that assigning special functions requires authentication."""
    response = await client.post(
        f"/api/events/{test_event.id}/special-functions/",
        json={"personnel_id": str(test_personnel.id), "function_type": "einsatzleiter"},
    )
    assert response.status_code == 401


@pytest.mark.asyncio
@pytest.mark.api
async def test_assign_special_function_success(
    editor_client: AsyncClient, test_event: Event, test_personnel: Personnel
):
    """Test successful special function assignment."""
    response = await editor_client.post(
        f"/api/events/{test_event.id}/special-functions/",
        json={"personnel_id": str(test_personnel.id), "function_type": "magazin"},
    )
    assert response.status_code == 201

    data = response.json()
    assert data["function_type"] == "magazin"
    assert data["personnel_id"] == str(test_personnel.id)
    assert data["personnel_name"] == test_personnel.name


@pytest.mark.asyncio
@pytest.mark.api
async def test_assign_special_function_with_vehicle(
    editor_client: AsyncClient, test_event: Event, test_personnel: Personnel, test_vehicle: Vehicle
):
    """Test assigning driver function with vehicle."""
    response = await editor_client.post(
        f"/api/events/{test_event.id}/special-functions/",
        json={
            "personnel_id": str(test_personnel.id),
            "function_type": "driver",
            "vehicle_id": str(test_vehicle.id),
        },
    )
    assert response.status_code == 201

    data = response.json()
    assert data["function_type"] == "driver"
    assert data["vehicle_id"] == str(test_vehicle.id)
    assert data["vehicle_name"] == test_vehicle.name


@pytest.mark.asyncio
@pytest.mark.api
async def test_only_the_driver_function_takes_a_vehicle(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    test_event: Event,
    test_personnel: Personnel,
    test_vehicle: Vehicle,
):
    """A vehicle has one row in an Ereignis, and it is its driver's: the Magazin function with a
    vehicle is refused, and the vehicle takes its driver."""
    driver = Personnel(id=uuid4(), name="Fahrer Muster", role="atemschutz", status="available")
    db_session.add(driver)
    await db_session.commit()
    url = f"/api/events/{test_event.id}/special-functions/"
    on_vehicle = {"personnel_id": str(test_personnel.id), "vehicle_id": str(test_vehicle.id)}

    magazin = await editor_client.post(url, json={**on_vehicle, "function_type": "magazin"})
    drives = await editor_client.post(
        url, json={**on_vehicle, "personnel_id": str(driver.id), "function_type": "driver"}
    )

    assert (magazin.status_code, drives.status_code) == (422, 201), (magazin.text, drives.text)
    assert magazin.json() == {"detail": "Nur ein Fahrer hat ein Fahrzeug.", "code": "vehicle_only_for_driver"}


@pytest.mark.asyncio
@pytest.mark.api
async def test_a_second_driver_on_a_vehicle_is_refused_with_its_code(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    test_event: Event,
    test_personnel: Personnel,
    test_vehicle: Vehicle,
):
    """The refusal reaches the board as a coded 409 the client says in its language –
    it used to be a 400 «Ungültige Anfrage» that hid the reason."""
    other = Personnel(id=uuid4(), name="Zweiter Fahrer", role="atemschutz", status="available")
    db_session.add(other)
    await db_session.commit()
    url = f"/api/events/{test_event.id}/special-functions/"
    first = {"personnel_id": str(test_personnel.id), "function_type": "driver", "vehicle_id": str(test_vehicle.id)}
    assert (await editor_client.post(url, json=first)).status_code == 201

    response = await editor_client.post(url, json={**first, "personnel_id": str(other.id)})
    assert response.status_code == 409
    assert response.json() == {"detail": "Dieses Fahrzeug hat bereits einen Fahrer.", "code": "vehicle_has_driver"}


@pytest_asyncio.fixture
async def two_drivers(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    test_event: Event,
    test_personnel: Personnel,
    test_vehicle: Vehicle,
) -> dict[str, str]:
    """The first person drives the first vehicle, the second person the second one. Ids by name."""
    second = Personnel(id=uuid4(), name="Zweiter Fahrer", role="atemschutz", status="available")
    other = Vehicle(
        id=uuid4(), name="Zweites Fahrzeug", type="MTW", display_order=99, status="available", radio_call_sign="Omega 9"
    )
    db_session.add_all([second, other])
    await db_session.commit()
    ids = {
        "first": str(test_personnel.id),
        "second": str(second.id),
        "vehicle": str(test_vehicle.id),
        "other_vehicle": str(other.id),
    }
    for person, vehicle in (("first", "vehicle"), ("second", "other_vehicle")):
        created = await editor_client.post(
            f"/api/events/{test_event.id}/special-functions/",
            json={"personnel_id": ids[person], "function_type": "driver", "vehicle_id": ids[vehicle]},
        )
        assert created.status_code == 201, created.text
    return ids


async def _drivers(client: AsyncClient, event: Event) -> dict[str, str]:
    """Who drives which vehicle: vehicle id → person id."""
    rows = (await client.get(f"/api/events/{event.id}/special-functions/")).json()
    return {row["vehicle_id"]: row["personnel_id"] for row in rows}


@pytest.mark.asyncio
@pytest.mark.api
async def test_a_driver_change_moves_the_person_in_one_request(
    editor_client: AsyncClient, test_event: Event, two_drivers: dict[str, str]
):
    ids = two_drivers
    change = {
        "personnel_id": ids["second"],
        "function_type": "driver",
        "vehicle_id": ids["vehicle"],
        "replaces_personnel_id": ids["first"],
        "from_vehicle_id": ids["other_vehicle"],
    }
    url = f"/api/events/{test_event.id}/special-functions/"
    first = await editor_client.post(url, json=change)
    assert first.status_code == 201, first.text
    assert await _drivers(editor_client, test_event) == {ids["vehicle"]: ids["second"]}

    # Sent again, because the first answer got lost: the same row.
    again = await editor_client.post(url, json=change)
    assert (again.status_code, again.json()["id"]) == (201, first.json()["id"])


@pytest.mark.asyncio
@pytest.mark.api
@pytest.mark.parametrize(
    ("stale", "code"), [("replaces_personnel_id", "vehicle_has_driver"), ("from_vehicle_id", "driver_moved")]
)
async def test_a_refused_driver_change_leaves_both_vehicles_as_they_were(
    editor_client: AsyncClient, test_event: Event, two_drivers: dict[str, str], stale: str, code: str
):
    """The board shows a driver, or a vehicle the person drives, that is not true any more: the
    change is refused, and everybody still drives what they drove."""
    ids = two_drivers
    before = await _drivers(editor_client, test_event)
    response = await editor_client.post(
        f"/api/events/{test_event.id}/special-functions/",
        json={
            "personnel_id": ids["second"],
            "function_type": "driver",
            "vehicle_id": ids["vehicle"],
            "replaces_personnel_id": ids["first"],
            "from_vehicle_id": ids["other_vehicle"],
            stale: str(uuid4()),
        },
    )
    assert (response.status_code, response.json()["code"]) == (409, code)
    assert await _drivers(editor_client, test_event) == before


@pytest.mark.asyncio
@pytest.mark.api
async def test_assign_special_function_duplicate(
    editor_client: AsyncClient, test_event: Event, test_personnel: Personnel, test_assignment: EventSpecialFunction
):
    """Test that duplicate assignments are handled."""
    response = await editor_client.post(
        f"/api/events/{test_event.id}/special-functions/",
        json={"personnel_id": str(test_personnel.id), "function_type": "reko"},
    )
    # Assigning the same function again is accepted
    assert response.status_code == 201


# ============================================
# Unassign Special Function Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_unassign_special_function_requires_auth(
    client: AsyncClient, test_event: Event, test_personnel: Personnel
):
    """Test that unassigning special functions requires authentication."""
    response = await client.request(
        "DELETE",
        f"/api/events/{test_event.id}/special-functions/",
        json={"personnel_id": str(test_personnel.id), "function_type": "reko"},
    )
    assert response.status_code == 401


@pytest.mark.asyncio
@pytest.mark.api
async def test_unassign_special_function_success(
    editor_client: AsyncClient, test_event: Event, test_personnel: Personnel, test_assignment: EventSpecialFunction
):
    """Test successful special function unassignment."""
    response = await editor_client.request(
        "DELETE",
        f"/api/events/{test_event.id}/special-functions/",
        json={"personnel_id": str(test_personnel.id), "function_type": "reko"},
    )
    assert response.status_code == 204


@pytest.mark.asyncio
@pytest.mark.api
async def test_unassign_special_function_not_found(
    editor_client: AsyncClient, test_event: Event, test_personnel: Personnel
):
    """Test unassigning non-existent assignment."""
    response = await editor_client.request(
        "DELETE",
        f"/api/events/{test_event.id}/special-functions/",
        json={"personnel_id": str(test_personnel.id), "function_type": "magazin"},
    )
    assert response.status_code == 404


@pytest.mark.asyncio
@pytest.mark.api
async def test_unassign_driver_with_vehicle(
    db_session: AsyncSession,
    editor_client: AsyncClient,
    test_event: Event,
    test_personnel: Personnel,
    test_vehicle: Vehicle,
    test_editor: User,
):
    """Test unassigning driver function with specific vehicle."""
    # Create a driver assignment
    assignment = EventSpecialFunction(
        id=uuid4(),
        event_id=test_event.id,
        personnel_id=test_personnel.id,
        function_type="driver",  # Valid values: 'driver', 'reko', 'magazin'
        vehicle_id=test_vehicle.id,
        assigned_at=datetime.now(UTC),
        assigned_by=test_editor.id,
    )
    db_session.add(assignment)
    await db_session.commit()

    response = await editor_client.request(
        "DELETE",
        f"/api/events/{test_event.id}/special-functions/",
        json={
            "personnel_id": str(test_personnel.id),
            "function_type": "driver",
            "vehicle_id": str(test_vehicle.id),
        },
    )
    assert response.status_code == 204


# ============================================
# Response Format Tests
# ============================================


@pytest.mark.asyncio
@pytest.mark.api
async def test_assignment_response_format(
    editor_client: AsyncClient, test_event: Event, test_assignment: EventSpecialFunction
):
    """Test that assignment response has correct format."""
    response = await editor_client.get(f"/api/events/{test_event.id}/special-functions/")
    assert response.status_code == 200

    data = response.json()
    assignment = data[0]

    assert "id" in assignment
    assert "event_id" in assignment
    assert "personnel_id" in assignment
    assert "personnel_name" in assignment
    assert "function_type" in assignment
    assert "assigned_at" in assignment
    assert "assigned_by" in assignment
