"""«Assign and check in»: the operator picks a person who is not checked in (`check_in`).

One step on the server: the person is on the Einsatz, the Auftrag or in the function AND checked
in by the operator, or neither.
"""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    Event,
    EventAttendance,
    EventSpecialFunction,
    Incident,
    IncidentAssignment,
    IncidentGroup,
    IncidentGroupAssignment,
    Personnel,
    User,
    Vehicle,
)

pytestmark = pytest.mark.asyncio


async def _attendance(db: AsyncSession, event: Event, person: Personnel) -> EventAttendance | None:
    return await db.scalar(
        select(EventAttendance)
        .where(EventAttendance.event_id == event.id, EventAttendance.personnel_id == person.id)
        .execution_options(populate_existing=True)
    )


def _is_operator_check_in(attendance: EventAttendance | None, operator: User) -> bool:
    return (
        attendance is not None
        and attendance.checked_in
        and attendance.checked_in_by_user_id == operator.id
        and attendance.checked_in_at is not None
        and datetime.now(UTC) - attendance.checked_in_at < timedelta(minutes=1)
    )


async def test_einsatz_assign_checks_the_person_in(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    test_editor: User,
    test_event: Event,
    test_incident: Incident,
    test_personnel: Personnel,
):
    response = await editor_client.post(
        f"/api/incidents/{test_incident.id}/assign",
        json={"resource_type": "personnel", "resource_id": str(test_personnel.id), "check_in": True},
    )

    assert response.status_code == 200, response.text
    assert _is_operator_check_in(await _attendance(db_session, test_event, test_personnel), test_editor)

    # Taking the person off again leaves them checked in.
    released = await editor_client.post(f"/api/incidents/{test_incident.id}/unassign/{response.json()['id']}")
    assert released.status_code == 204
    attendance = await _attendance(db_session, test_event, test_personnel)
    assert attendance is not None and attendance.checked_in


async def test_plain_assign_checks_nobody_in(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    test_event: Event,
    test_incident: Incident,
    test_personnel: Personnel,
):
    response = await editor_client.post(
        f"/api/incidents/{test_incident.id}/assign",
        json={"resource_type": "personnel", "resource_id": str(test_personnel.id)},
    )

    assert response.status_code == 200
    assert await _attendance(db_session, test_event, test_personnel) is None


async def test_auftrag_assign_checks_the_person_in(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    test_editor: User,
    test_event: Event,
    test_personnel: Personnel,
):
    group = IncidentGroup(id=uuid4(), event_id=test_event.id, name="Route Nord")
    db_session.add(group)
    await db_session.commit()

    response = await editor_client.post(
        f"/api/incident-groups/{group.id}/assign",
        json={"resource_type": "personnel", "resource_id": str(test_personnel.id), "check_in": True},
    )

    assert response.status_code == 200, response.text
    assert _is_operator_check_in(await _attendance(db_session, test_event, test_personnel), test_editor)
    assert await db_session.scalar(
        select(IncidentGroupAssignment.id).where(IncidentGroupAssignment.resource_id == test_personnel.id)
    )


async def test_driver_pick_checks_the_person_in(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    test_editor: User,
    test_event: Event,
    test_personnel: Personnel,
    test_vehicle: Vehicle,
):
    response = await editor_client.post(
        f"/api/events/{test_event.id}/special-functions/",
        json={
            "personnel_id": str(test_personnel.id),
            "function_type": "driver",
            "vehicle_id": str(test_vehicle.id),
            "check_in": True,
        },
    )

    assert response.status_code == 201, response.text
    assert _is_operator_check_in(await _attendance(db_session, test_event, test_personnel), test_editor)


class TestNothingIsHalfDone:
    async def test_refused_driver_pick_leaves_the_person_not_checked_in(
        self,
        editor_client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_personnel: Personnel,
        test_vehicle: Vehicle,
    ):
        """The vehicle got a driver on another desk: the refusal comes after the check-in was
        written, and takes it back."""
        other = Personnel(id=uuid4(), name="Anna Fahrer", role="Soldat", status="available")
        db_session.add(other)
        await db_session.flush()
        db_session.add(
            EventSpecialFunction(
                event_id=test_event.id, personnel_id=other.id, function_type="driver", vehicle_id=test_vehicle.id
            )
        )
        await db_session.commit()

        response = await editor_client.post(
            f"/api/events/{test_event.id}/special-functions/",
            json={
                "personnel_id": str(test_personnel.id),
                "function_type": "driver",
                "vehicle_id": str(test_vehicle.id),
                "check_in": True,
            },
        )

        assert response.status_code == 409
        assert response.json()["code"] == "vehicle_has_driver"
        assert await _attendance(db_session, test_event, test_personnel) is None

    async def test_unavailable_person_is_neither_checked_in_nor_assigned(
        self,
        editor_client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_incident: Incident,
        test_personnel: Personnel,
    ):
        test_personnel.status = "unavailable"
        await db_session.commit()

        response = await editor_client.post(
            f"/api/incidents/{test_incident.id}/assign",
            json={"resource_type": "personnel", "resource_id": str(test_personnel.id), "check_in": True},
        )

        assert response.status_code == 409
        assert response.json()["code"] == "person_unavailable"
        assert await _attendance(db_session, test_event, test_personnel) is None
        assert (
            await db_session.scalar(
                select(IncidentAssignment.id).where(IncidentAssignment.resource_id == test_personnel.id)
            )
            is None
        )

    async def test_closed_einsatz_checks_nobody_in(
        self,
        editor_client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_incident: Incident,
        test_personnel: Personnel,
    ):
        test_incident.status = "complete"
        await db_session.commit()

        response = await editor_client.post(
            f"/api/incidents/{test_incident.id}/assign",
            json={"resource_type": "personnel", "resource_id": str(test_personnel.id), "check_in": True},
        )

        assert response.status_code == 409
        assert await _attendance(db_session, test_event, test_personnel) is None
