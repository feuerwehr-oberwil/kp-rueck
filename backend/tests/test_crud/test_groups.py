"""Tests for Auftrag (incident group) CRUD operations.

Covers:
- create/list/update/soft-delete a group; list excludes soft-deleted
- stop_ids returned in group_position order; progress counts done stops
- soft delete nulls group_id on stops (incidents survive)
- reorder groups & stops (enumerate positions; unknown ids ignored)
- add stops (append at end; cross-event rejected) / remove stop
- group-level assignments: assign/list/unassign, works with 0 stops,
  cross-incident conflict allowed, exact-duplicate active row rejected
"""

from datetime import UTC, datetime
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
import pytest_asyncio
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app import schemas
from app.crud import assignments as assignment_crud
from app.crud import group_assignments as group_assignments_crud
from app.crud import groups as groups_crud
from app.crud import incidents as incidents_crud
from app.crud import print_jobs as print_jobs_crud
from app.models import (
    Event,
    EventSpecialFunction,
    Incident,
    IncidentAssignment,
    IncidentGroup,
    IncidentGroupAssignment,
    Personnel,
    User,
    Vehicle,
)
from app.utils.error_codes import DomainError

# ============================================
# Fixtures
# ============================================


@pytest_asyncio.fixture
async def second_event(db_session: AsyncSession) -> Event:
    """A separate event for cross-event rejection tests."""
    event = Event(id=uuid4(), name="Other Event", training_flag=False)
    db_session.add(event)
    await db_session.commit()
    await db_session.refresh(event)
    return event


@pytest.fixture
def mock_request():
    """Create a mock FastAPI request (audit logging needs .client/.headers)."""
    request = MagicMock()
    request.client = MagicMock()
    request.client.host = "127.0.0.1"
    request.headers.get = MagicMock(return_value=None)
    return request


async def _make_incident(
    db: AsyncSession,
    event: Event,
    user: User,
    *,
    title: str = "Stop",
    status: str = "incoming",
) -> Incident:
    """Create and persist a plain incident belonging to ``event``."""
    incident = Incident(
        id=uuid4(),
        title=title,
        type="brandbekaempfung",
        priority="medium",
        location_address=f"{title} Street 1",
        status=status,
        event_id=event.id,
        created_by=user.id,
    )
    db.add(incident)
    await db.commit()
    await db.refresh(incident)
    return incident


async def _make_group(
    db: AsyncSession,
    event: Event,
    user: User,
    request,
    *,
    name: str = "Sturm-Route West",
) -> IncidentGroup:
    return await groups_crud.create_group(
        db,
        schemas.IncidentGroupCreate(name=name, event_id=event.id),
        user,
        request,
    )


# ============================================
# CRUD: create / list / update / soft-delete
# ============================================


class TestGroupLifecycle:
    async def test_create_and_list_group(self, db_session, test_event, test_user, mock_request):
        group = await _make_group(db_session, test_event, test_user, mock_request, name="Route A")
        assert group.id is not None
        assert group.name == "Route A"
        assert group.position == 0

        responses = await groups_crud.list_groups_by_event(db_session, test_event.id)
        assert len(responses) == 1
        assert responses[0].id == group.id
        assert responses[0].name == "Route A"
        assert responses[0].stop_ids == []
        assert responses[0].progress.total == 0
        assert responses[0].progress.done == 0
        assert responses[0].assignments == []

    async def test_create_appends_position(self, db_session, test_event, test_user, mock_request):
        g0 = await _make_group(db_session, test_event, test_user, mock_request, name="A")
        g1 = await _make_group(db_session, test_event, test_user, mock_request, name="B")
        assert g0.position == 0
        assert g1.position == 1

    async def test_update_group(self, db_session, test_event, test_user, mock_request):
        group = await _make_group(db_session, test_event, test_user, mock_request)
        updated = await groups_crud.update_group(
            db_session,
            group.id,
            schemas.IncidentGroupUpdate(name="Renamed", color="#ff0000"),
            test_user,
            mock_request,
        )
        assert updated is not None
        assert updated.name == "Renamed"
        assert updated.color == "#ff0000"

    async def test_list_excludes_soft_deleted(self, db_session, test_event, test_user, mock_request):
        keep = await _make_group(db_session, test_event, test_user, mock_request, name="Keep")
        drop = await _make_group(db_session, test_event, test_user, mock_request, name="Drop")

        await groups_crud.soft_delete_group(db_session, drop.id, test_user, mock_request)

        responses = await groups_crud.list_groups_by_event(db_session, test_event.id)
        assert [r.id for r in responses] == [keep.id]

    async def test_stop_ids_in_group_position_order_and_progress(self, db_session, test_event, test_user, mock_request):
        group = await _make_group(db_session, test_event, test_user, mock_request)
        i1 = await _make_incident(db_session, test_event, test_user, title="First", status="returning")
        i2 = await _make_incident(db_session, test_event, test_user, title="Second", status="complete")
        i3 = await _make_incident(db_session, test_event, test_user, title="Third", status="incoming")

        # Attach in a specific order -> group_position stamps 0,1,2 in that order.
        await groups_crud.add_stops_to_group(db_session, group.id, [i1.id, i2.id, i3.id], test_user, mock_request)

        response = await groups_crud.build_group_response(db_session, group)
        assert response.stop_ids == [i1.id, i2.id, i3.id]
        # done = stops in returning / complete (i1 + i2)
        assert response.progress.total == 3
        assert response.progress.done == 2

        # Reordering the stops re-orders stop_ids in the response.
        await groups_crud.reorder_group_stops(db_session, group.id, [i3.id, i1.id, i2.id])
        response2 = await groups_crud.build_group_response(db_session, group)
        assert response2.stop_ids == [i3.id, i1.id, i2.id]


# ============================================
# Delete leaves stops on the board
# ============================================


class TestSoftDeleteLeavesStops:
    async def test_soft_delete_nulls_group_id_and_keeps_incidents(
        self, db_session, test_event, test_user, mock_request
    ):
        group = await _make_group(db_session, test_event, test_user, mock_request)
        i1 = await _make_incident(db_session, test_event, test_user, title="A")
        i2 = await _make_incident(db_session, test_event, test_user, title="B")
        await groups_crud.add_stops_to_group(db_session, group.id, [i1.id, i2.id], test_user, mock_request)

        await groups_crud.soft_delete_group(db_session, group.id, test_user, mock_request)

        # Incidents still exist (not deleted), and their group_id is nulled.
        for inc in (i1, i2):
            await db_session.refresh(inc)
            assert inc.deleted_at is None
            assert inc.group_id is None

        # Group no longer listed.
        responses = await groups_crud.list_groups_by_event(db_session, test_event.id)
        assert responses == []

    async def test_soft_delete_releases_all_assignment_types(
        self, db_session, test_event, test_user, mock_request, test_vehicle, person_a, test_material
    ):
        group = await _make_group(db_session, test_event, test_user, mock_request)
        for resource_type, resource_id in (
            ("vehicle", test_vehicle.id),
            ("personnel", person_a.id),
            ("material", test_material.id),
        ):
            await group_assignments_crud.assign_group_resource(
                db_session, group.id, resource_type, resource_id, test_user, mock_request
            )

        await groups_crud.soft_delete_group(db_session, group.id, test_user, mock_request)

        rows = await db_session.execute(
            select(IncidentGroupAssignment).where(IncidentGroupAssignment.incident_group_id == group.id)
        )
        assert all(row.unassigned_at is not None for row in rows.scalars().all())


# ============================================
# Reorder groups & stops
# ============================================


class TestReorder:
    async def test_reorder_groups_persists_positions(self, db_session, test_event, test_user, mock_request):
        g0 = await _make_group(db_session, test_event, test_user, mock_request, name="A")
        g1 = await _make_group(db_session, test_event, test_user, mock_request, name="B")
        g2 = await _make_group(db_session, test_event, test_user, mock_request, name="C")

        count = await groups_crud.reorder_groups(db_session, test_event.id, [g2.id, g0.id, g1.id])
        assert count == 3

        for g in (g0, g1, g2):
            await db_session.refresh(g)
        assert g2.position == 0
        assert g0.position == 1
        assert g1.position == 2

    async def test_reorder_groups_ignores_unknown_ids(self, db_session, test_event, test_user, mock_request):
        g0 = await _make_group(db_session, test_event, test_user, mock_request, name="A")
        g1 = await _make_group(db_session, test_event, test_user, mock_request, name="B")
        stale = uuid4()

        count = await groups_crud.reorder_groups(db_session, test_event.id, [stale, g1.id, g0.id])
        # Only the two real groups are repositioned; the stale id is skipped.
        assert count == 2
        for g in (g0, g1):
            await db_session.refresh(g)
        # stale occupies index 0 but is ignored; g1 gets index 1, g0 index 2.
        assert g1.position == 1
        assert g0.position == 2

    async def test_reorder_groups_ignores_cross_event(
        self, db_session, test_event, second_event, test_user, mock_request
    ):
        mine = await _make_group(db_session, test_event, test_user, mock_request, name="Mine")
        other = await _make_group(db_session, second_event, test_user, mock_request, name="Other")

        count = await groups_crud.reorder_groups(db_session, test_event.id, [other.id, mine.id])
        # The cross-event group is filtered out (not in test_event); only `mine` moves.
        assert count == 1
        await db_session.refresh(other)
        assert other.position == 0  # untouched

    async def test_reorder_group_stops_persists(self, db_session, test_event, test_user, mock_request):
        group = await _make_group(db_session, test_event, test_user, mock_request)
        i1 = await _make_incident(db_session, test_event, test_user, title="A")
        i2 = await _make_incident(db_session, test_event, test_user, title="B")
        i3 = await _make_incident(db_session, test_event, test_user, title="C")
        await groups_crud.add_stops_to_group(db_session, group.id, [i1.id, i2.id, i3.id], test_user, mock_request)

        stale = uuid4()
        count = await groups_crud.reorder_group_stops(db_session, group.id, [i3.id, stale, i1.id, i2.id])
        # stale ignored; the three real stops take 0, 1, 2 in that order.
        assert count == 3
        for inc in (i1, i2, i3):
            await db_session.refresh(inc)
        assert i3.group_position == 0
        assert i1.group_position == 1
        assert i2.group_position == 2


# ============================================
# Add / remove stops
# ============================================


class TestAddRemoveStops:
    async def test_add_stops_appends_at_end(self, db_session, test_event, test_user, mock_request):
        group = await _make_group(db_session, test_event, test_user, mock_request)
        i1 = await _make_incident(db_session, test_event, test_user, title="A")
        i2 = await _make_incident(db_session, test_event, test_user, title="B")
        await groups_crud.add_stops_to_group(db_session, group.id, [i1.id, i2.id], test_user, mock_request)

        i3 = await _make_incident(db_session, test_event, test_user, title="C")
        attached = await groups_crud.add_stops_to_group(db_session, group.id, [i3.id], test_user, mock_request)
        assert attached == [i3.id]
        await db_session.refresh(i3)
        assert i3.group_id == group.id
        assert i3.group_position == 2  # appended after the two existing stops

    async def test_add_stops_skips_already_member(self, db_session, test_event, test_user, mock_request):
        group = await _make_group(db_session, test_event, test_user, mock_request)
        i1 = await _make_incident(db_session, test_event, test_user, title="A")
        await groups_crud.add_stops_to_group(db_session, group.id, [i1.id], test_user, mock_request)
        # Re-adding an existing member is a no-op.
        attached = await groups_crud.add_stops_to_group(db_session, group.id, [i1.id], test_user, mock_request)
        assert attached == []

    async def test_add_stops_cross_event_rejected(self, db_session, test_event, second_event, test_user, mock_request):
        group = await _make_group(db_session, test_event, test_user, mock_request)
        foreign = await _make_incident(db_session, second_event, test_user, title="Foreign")

        with pytest.raises(DomainError, match="anderen Ereignis"):
            await groups_crud.add_stops_to_group(db_session, group.id, [foreign.id], test_user, mock_request)

    async def test_add_stops_unknown_group_returns_none(self, db_session, test_event, test_user, mock_request):
        i1 = await _make_incident(db_session, test_event, test_user, title="A")
        result = await groups_crud.add_stops_to_group(db_session, uuid4(), [i1.id], test_user, mock_request)
        assert result is None

    async def test_remove_stop_nulls_group_without_status_change(self, db_session, test_event, test_user, mock_request):
        group = await _make_group(db_session, test_event, test_user, mock_request)
        i1 = await _make_incident(db_session, test_event, test_user, title="A", status="active")
        await groups_crud.add_stops_to_group(db_session, group.id, [i1.id], test_user, mock_request)

        ok = await groups_crud.remove_stop_from_group(db_session, group.id, i1.id, test_user, mock_request)
        assert ok is True
        await db_session.refresh(i1)
        assert i1.group_id is None
        assert i1.status == "active"  # status untouched

    async def test_remove_stop_not_member_returns_false(self, db_session, test_event, test_user, mock_request):
        group = await _make_group(db_session, test_event, test_user, mock_request)
        i1 = await _make_incident(db_session, test_event, test_user, title="A")  # not attached
        ok = await groups_crud.remove_stop_from_group(db_session, group.id, i1.id, test_user, mock_request)
        assert ok is False


# ============================================
# Group-level (Auftrag) assignments
# ============================================


@pytest_asyncio.fixture
async def person_a(db_session: AsyncSession) -> Personnel:
    p = Personnel(id=uuid4(), name="Anna", role="Truppmann", status="available")
    db_session.add(p)
    await db_session.commit()
    await db_session.refresh(p)
    return p


@pytest_asyncio.fixture
async def person_b(db_session: AsyncSession) -> Personnel:
    p = Personnel(id=uuid4(), name="Bruno", role="Truppmann", status="available")
    db_session.add(p)
    await db_session.commit()
    await db_session.refresh(p)
    return p


async def _group_active_types(db, group_id):
    """Return the set of (resource_type, resource_id) actively assigned to an Auftrag."""
    assigns = await group_assignments_crud.get_group_assignments(db, group_id)
    return {(a.resource_type, a.resource_id) for a in assigns}


class TestGroupAssignments:
    async def test_assign_list_unassign(self, db_session, test_event, test_user, mock_request, test_vehicle, person_a):
        group = await _make_group(db_session, test_event, test_user, mock_request)
        veh = await group_assignments_crud.assign_group_resource(
            db_session, group.id, "vehicle", test_vehicle.id, test_user, mock_request
        )
        await group_assignments_crud.assign_group_resource(
            db_session, group.id, "personnel", person_a.id, test_user, mock_request
        )

        assert await _group_active_types(db_session, group.id) == {
            ("vehicle", test_vehicle.id),
            ("personnel", person_a.id),
        }

        # Soft-release the vehicle; only the person remains active.
        ok = await group_assignments_crud.unassign_group_resource(db_session, group.id, veh.id, test_user, mock_request)
        assert ok is True
        assert await _group_active_types(db_session, group.id) == {("personnel", person_a.id)}

    async def test_assign_works_with_zero_stops(self, db_session, test_event, test_user, mock_request, test_vehicle):
        # An Auftrag with NO stops can still carry resources.
        group = await _make_group(db_session, test_event, test_user, mock_request)
        assert (await groups_crud.build_group_response(db_session, group)).stop_ids == []

        await group_assignments_crud.assign_group_resource(
            db_session, group.id, "vehicle", test_vehicle.id, test_user, mock_request
        )

        response = await groups_crud.build_group_response(db_session, group)
        assert response.progress.total == 0
        assert [(a.resource_type, a.resource_id) for a in response.assignments] == [("vehicle", test_vehicle.id)]

    async def test_duplicate_active_row_rejected(self, db_session, test_event, test_user, mock_request, test_vehicle):
        group = await _make_group(db_session, test_event, test_user, mock_request)
        await group_assignments_crud.assign_group_resource(
            db_session, group.id, "vehicle", test_vehicle.id, test_user, mock_request
        )
        with pytest.raises(DomainError, match="bereits zugewiesen"):
            await group_assignments_crud.assign_group_resource(
                db_session, group.id, "vehicle", test_vehicle.id, test_user, mock_request
            )

    async def test_cross_incident_conflict_allowed(self, db_session, test_event, test_user, mock_request, test_vehicle):
        # The vehicle is already committed to an unrelated incident. Assigning it to
        # an Auftrag must still succeed (cross-incident conflict is warned, not blocked).
        unrelated = await _make_incident(db_session, test_event, test_user, title="Unrelated")
        await assignment_crud.assign_resource(
            db_session, unrelated.id, "vehicle", test_vehicle.id, test_user, mock_request
        )

        group = await _make_group(db_session, test_event, test_user, mock_request)
        result = await group_assignments_crud.assign_group_resource(
            db_session, group.id, "vehicle", test_vehicle.id, test_user, mock_request
        )
        assert result.id is not None
        assert ("vehicle", test_vehicle.id) in await _group_active_types(db_session, group.id)

    async def test_reassign_after_release(self, db_session, test_event, test_user, mock_request, test_vehicle):
        # Releasing then re-assigning the same resource is allowed (unassigned_at
        # scopes the active-row uniqueness).
        group = await _make_group(db_session, test_event, test_user, mock_request)
        first = await group_assignments_crud.assign_group_resource(
            db_session, group.id, "vehicle", test_vehicle.id, test_user, mock_request
        )
        await group_assignments_crud.unassign_group_resource(db_session, group.id, first.id, test_user, mock_request)
        again = await group_assignments_crud.assign_group_resource(
            db_session, group.id, "vehicle", test_vehicle.id, test_user, mock_request
        )
        assert again.id != first.id
        assert await _group_active_types(db_session, group.id) == {("vehicle", test_vehicle.id)}

    async def test_unassign_unknown_returns_false(self, db_session, test_event, test_user, mock_request):
        group = await _make_group(db_session, test_event, test_user, mock_request)
        ok = await group_assignments_crud.unassign_group_resource(
            db_session, group.id, uuid4(), test_user, mock_request
        )
        assert ok is False

    async def test_assignment_print_includes_route_resources_with_incident_precedence(
        self, db_session, test_event, test_user, mock_request, test_vehicle, person_a, test_material
    ):
        group = await _make_group(db_session, test_event, test_user, mock_request)
        incident = await _make_incident(db_session, test_event, test_user)
        await groups_crud.add_stops_to_group(db_session, group.id, [incident.id], test_user, mock_request)
        for resource_type, resource_id in (
            ("vehicle", test_vehicle.id),
            ("personnel", person_a.id),
            ("material", test_material.id),
        ):
            await group_assignments_crud.assign_group_resource(
                db_session, group.id, resource_type, resource_id, test_user, mock_request
            )
        direct = IncidentAssignment(
            incident_id=incident.id,
            resource_type="vehicle",
            resource_id=test_vehicle.id,
            assigned_by=test_user.id,
            driver_stay=True,
        )
        db_session.add(direct)
        await db_session.commit()

        job = await print_jobs_crud.queue_assignment_print(db_session, incident.id)

        assert job is not None
        assert [person["name"] for person in job.payload["crew"]] == [person_a.name]
        assert [material["name"] for material in job.payload["materials"]] == [test_material.name]
        assert len(job.payload["vehicles"]) == 1
        assert job.payload["vehicles"][0]["driver_stay"] is True


# ============================================
# Release route resources only on the LAST stop
# ============================================


class TestReleaseOnLastStop:
    async def test_group_resources_released_only_on_last_stop(self, db_session, test_event, test_user, mock_request):
        from app.crud import incidents as incidents_crud

        group = await _make_group(db_session, test_event, test_user, mock_request)
        i1 = await _make_incident(db_session, test_event, test_user, title="Stop1", status="active")
        i2 = await _make_incident(db_session, test_event, test_user, title="Stop2", status="active")
        await groups_crud.add_stops_to_group(db_session, group.id, [i1.id, i2.id], test_user, mock_request)
        vehicle = Vehicle(id=uuid4(), name="Route Vehicle", type="TLF", status="available")
        db_session.add(vehicle)
        await db_session.commit()
        await group_assignments_crud.assign_group_resource(
            db_session, group.id, "vehicle", vehicle.id, test_user, mock_request
        )
        assert len(await group_assignments_crud.get_group_assignments(db_session, group.id)) == 1

        # First stop completed → not the last, route keeps its resources.
        await incidents_crud.update_incident_status(db_session, i1.id, "complete", test_user, mock_request)
        assert len(await group_assignments_crud.get_group_assignments(db_session, group.id)) == 1

        # Last stop completed → route vehicle released.
        await incidents_crud.update_incident_status(db_session, i2.id, "complete", test_user, mock_request)
        assert len(await group_assignments_crud.get_group_assignments(db_session, group.id)) == 0

    async def test_material_kept_when_route_finishes(
        self, db_session, test_event, test_user, mock_request, test_material, test_vehicle
    ):
        from app.crud import incidents as incidents_crud

        group = await _make_group(db_session, test_event, test_user, mock_request)
        only = await _make_incident(db_session, test_event, test_user, title="Only", status="active")
        await groups_crud.add_stops_to_group(db_session, group.id, [only.id], test_user, mock_request)
        await group_assignments_crud.assign_group_resource(
            db_session, group.id, "material", test_material.id, test_user, mock_request
        )
        await group_assignments_crud.assign_group_resource(
            db_session, group.id, "vehicle", test_vehicle.id, test_user, mock_request
        )
        await incidents_crud.update_incident_status(db_session, only.id, "complete", test_user, mock_request)
        remaining = await group_assignments_crud.get_group_assignments(db_session, group.id)
        # Vehicle auto-released; material stays on site for manual return.
        assert [a.resource_type for a in remaining] == ["material"]

    async def test_reopen_then_reclose_runs_final_release_again(
        self, db_session, test_event, test_user, mock_request, test_vehicle
    ):
        from app.crud import incidents as incidents_crud

        group = await _make_group(db_session, test_event, test_user, mock_request)
        incident = await _make_incident(db_session, test_event, test_user, status="active")
        await groups_crud.add_stops_to_group(db_session, group.id, [incident.id], test_user, mock_request)
        await incidents_crud.update_incident_status(db_session, incident.id, "complete", test_user, mock_request)
        await incidents_crud.update_incident_status(db_session, incident.id, "active", test_user, mock_request)
        await db_session.refresh(incident)
        assert incident.completed_at is None

        await group_assignments_crud.assign_group_resource(
            db_session, group.id, "vehicle", test_vehicle.id, test_user, mock_request
        )
        await incidents_crud.update_incident_status(db_session, incident.id, "complete", test_user, mock_request)
        assert await group_assignments_crud.get_group_assignments(db_session, group.id) == []

    async def test_reopen_leaves_a_vehicle_that_went_to_another_auftrag(
        self, db_session, test_event, test_user, mock_request, test_vehicle
    ):
        """Astra hunt 2026-12-12, kp-rueck-3: A's last stop releases the TLF, B takes it, A's stop
        reopens – the TLF stays on B alone."""
        from app.crud import incidents as incidents_crud

        route_a = await _make_group(db_session, test_event, test_user, mock_request, name="A")
        route_b = await _make_group(db_session, test_event, test_user, mock_request, name="B")
        stop_a = await _make_incident(db_session, test_event, test_user, title="A1", status="active")
        stop_b = await _make_incident(db_session, test_event, test_user, title="B1", status="active")
        await groups_crud.add_stops_to_group(db_session, route_a.id, [stop_a.id], test_user, mock_request)
        await groups_crud.add_stops_to_group(db_session, route_b.id, [stop_b.id], test_user, mock_request)
        await group_assignments_crud.assign_group_resource(
            db_session, route_a.id, "vehicle", test_vehicle.id, test_user, mock_request
        )
        await incidents_crud.update_incident_status(db_session, stop_a.id, "complete", test_user, mock_request)
        await group_assignments_crud.assign_group_resource(
            db_session, route_b.id, "vehicle", test_vehicle.id, test_user, mock_request
        )

        reopened = await incidents_crud.update_incident_status(db_session, stop_a.id, "active", test_user, mock_request)

        assert await group_assignments_crud.get_group_assignments(db_session, route_a.id) == []
        assert len(await group_assignments_crud.get_group_assignments(db_session, route_b.id)) == 1
        # The board's toast: «TLF bleibt bei Auftrag «B» – nicht zurückgeholt.»
        assert [
            (k.resource_id, k.name, k.holder_kind, k.holder_id, k.holder_label) for k in reopened.kept_elsewhere
        ] == [(test_vehicle.id, test_vehicle.name, "group", route_b.id, "B")]

    async def test_reopen_leaves_a_person_who_went_to_an_auftrag(
        self, db_session, test_event, test_user, mock_request, test_personnel
    ):
        """The direct twin: a card's crew member, released by its completion, now on an Auftrag."""
        from app.crud import assignments as assignments_crud
        from app.crud import incidents as incidents_crud

        card = await _make_incident(db_session, test_event, test_user, title="Karte", status="active")
        route = await _make_group(db_session, test_event, test_user, mock_request, name="B")
        stop = await _make_incident(db_session, test_event, test_user, title="B1", status="active")
        await groups_crud.add_stops_to_group(db_session, route.id, [stop.id], test_user, mock_request)
        await assignments_crud.assign_resource(
            db_session, card.id, "personnel", test_personnel.id, test_user, mock_request
        )
        await incidents_crud.update_incident_status(db_session, card.id, "complete", test_user, mock_request)
        await group_assignments_crud.assign_group_resource(
            db_session, route.id, "personnel", test_personnel.id, test_user, mock_request
        )

        reopened = await incidents_crud.update_incident_status(db_session, card.id, "active", test_user, mock_request)

        on_card = await db_session.scalar(
            select(IncidentAssignment.id).where(
                IncidentAssignment.incident_id == card.id, IncidentAssignment.unassigned_at.is_(None)
            )
        )
        assert on_card is None
        assert len(await group_assignments_crud.get_group_assignments(db_session, route.id)) == 1
        assert [(k.resource_type, k.resource_id, k.holder_id) for k in reopened.kept_elsewhere] == [
            ("personnel", test_personnel.id, route.id)
        ]

    async def test_reopen_puts_a_mirrored_vehicle_back_on_the_card_and_the_auftrag(
        self, db_session, test_event, test_user, mock_request, test_vehicle
    ):
        """Sol review: a `/feld` takeover mirrored the stop's TLF onto the Auftrag. The last stop's
        completion released both rows; its reopen puts both back – the card's own row must not
        keep the Auftrag's from returning."""
        from app.crud import incidents as incidents_crud

        route = await _make_group(db_session, test_event, test_user, mock_request, name="G")
        stop = await _make_incident(db_session, test_event, test_user, title="A", status="active")
        await groups_crud.add_stops_to_group(db_session, route.id, [stop.id], test_user, mock_request)
        await assignment_crud.assign_resource(db_session, stop.id, "vehicle", test_vehicle.id, test_user, mock_request)
        await group_assignments_crud.mirror_to_auftrag(db_session, route.id, stop.id)
        await db_session.flush()
        await incidents_crud.update_incident_status(db_session, stop.id, "complete", test_user, mock_request)
        assert await group_assignments_crud.get_group_assignments(db_session, route.id) == []

        reopened = await incidents_crud.update_incident_status(db_session, stop.id, "active", test_user, mock_request)

        assert reopened.kept_elsewhere == []
        assert len(await group_assignments_crud.get_group_assignments(db_session, route.id)) == 1
        on_card = await db_session.scalar(
            select(IncidentAssignment.id).where(
                IncidentAssignment.incident_id == stop.id, IncidentAssignment.unassigned_at.is_(None)
            )
        )
        assert on_card is not None

    async def test_reopen_names_a_mirrored_vehicle_that_went_elsewhere_once(
        self, db_session, test_event, test_user, mock_request, test_vehicle
    ):
        """Block 17: the stop's TLF was mirrored onto its Auftrag, both rows were released, and the TLF
        went to Auftrag B. Both restores skip it – the toast names it once."""
        from app.crud import incidents as incidents_crud

        route = await _make_group(db_session, test_event, test_user, mock_request, name="G")
        route_b = await _make_group(db_session, test_event, test_user, mock_request, name="B")
        stop = await _make_incident(db_session, test_event, test_user, title="A", status="active")
        stop_b = await _make_incident(db_session, test_event, test_user, title="B1", status="active")
        await groups_crud.add_stops_to_group(db_session, route.id, [stop.id], test_user, mock_request)
        await groups_crud.add_stops_to_group(db_session, route_b.id, [stop_b.id], test_user, mock_request)
        await assignment_crud.assign_resource(db_session, stop.id, "vehicle", test_vehicle.id, test_user, mock_request)
        await group_assignments_crud.mirror_to_auftrag(db_session, route.id, stop.id)
        await db_session.flush()
        await incidents_crud.update_incident_status(db_session, stop.id, "complete", test_user, mock_request)
        await group_assignments_crud.assign_group_resource(
            db_session, route_b.id, "vehicle", test_vehicle.id, test_user, mock_request
        )

        reopened = await incidents_crud.update_incident_status(db_session, stop.id, "active", test_user, mock_request)

        assert [(k.resource_id, k.holder_id) for k in reopened.kept_elsewhere] == [(test_vehicle.id, route_b.id)]

    async def test_reopen_leaves_a_mirrored_vehicle_on_an_einsatz_of_another_ereignis(
        self, db_session, test_event, test_user, mock_request, test_vehicle
    ):
        """Sol review: the mirrored TLF went to an Einsatz of another Ereignis. The card's row stays
        off, and so does the Auftrag's mirror – the TLF is named as kept, not half back."""
        from app.crud import incidents as incidents_crud

        route = await _make_group(db_session, test_event, test_user, mock_request, name="G")
        stop = await _make_incident(db_session, test_event, test_user, title="A", status="active")
        await groups_crud.add_stops_to_group(db_session, route.id, [stop.id], test_user, mock_request)
        await assignment_crud.assign_resource(db_session, stop.id, "vehicle", test_vehicle.id, test_user, mock_request)
        await group_assignments_crud.mirror_to_auftrag(db_session, route.id, stop.id)
        await db_session.flush()
        await incidents_crud.update_incident_status(db_session, stop.id, "complete", test_user, mock_request)
        other_event = Event(id=uuid4(), name="Nachbarort", training_flag=False)
        db_session.add(other_event)
        await db_session.flush()
        far = await _make_incident(db_session, other_event, test_user, title="Fern", status="active")
        await assignment_crud.assign_resource(db_session, far.id, "vehicle", test_vehicle.id, test_user, mock_request)

        reopened = await incidents_crud.update_incident_status(db_session, stop.id, "active", test_user, mock_request)

        assert await group_assignments_crud.get_group_assignments(db_session, route.id) == []
        assert [(k.resource_id, k.holder_kind) for k in reopened.kept_elsewhere] == [(test_vehicle.id, None)]

    async def test_a_repeated_completion_keeps_the_record_for_the_reopen(
        self, db_session, test_event, test_user, mock_request, test_vehicle
    ):
        """Sol review: «Abgeschlossen» sent again used to run the undo – the crew back on a closed card,
        the record spent. It changes nothing; the reopen after it still names what stayed elsewhere."""
        from app.crud import incidents as incidents_crud

        route_a = await _make_group(db_session, test_event, test_user, mock_request, name="A")
        route_b = await _make_group(db_session, test_event, test_user, mock_request, name="B")
        stop_a = await _make_incident(db_session, test_event, test_user, title="A1", status="active")
        await groups_crud.add_stops_to_group(db_session, route_a.id, [stop_a.id], test_user, mock_request)
        await group_assignments_crud.assign_group_resource(
            db_session, route_a.id, "vehicle", test_vehicle.id, test_user, mock_request
        )
        await incidents_crud.update_incident_status(db_session, stop_a.id, "complete", test_user, mock_request)
        await group_assignments_crud.assign_group_resource(
            db_session, route_b.id, "vehicle", test_vehicle.id, test_user, mock_request
        )

        again = await incidents_crud.update_incident_status(db_session, stop_a.id, "complete", test_user, mock_request)
        assert again.status == "complete"
        assert getattr(again, "kept_elsewhere", []) == []

        reopened = await incidents_crud.update_incident_status(db_session, stop_a.id, "active", test_user, mock_request)
        assert [k.holder_id for k in reopened.kept_elsewhere] == [route_b.id]

    async def test_reopen_names_nobody_deleted_since(
        self, db_session, test_event, test_user, mock_request, test_personnel
    ):
        """Sol review: a person deleted since the move is nobody's to bring back – no nameless line."""
        from app.crud import assignments as assignments_crud
        from app.crud import incidents as incidents_crud

        card = await _make_incident(db_session, test_event, test_user, title="Karte", status="active")
        other = await _make_incident(db_session, test_event, test_user, title="Anderswo", status="active")
        await assignments_crud.assign_resource(
            db_session, card.id, "personnel", test_personnel.id, test_user, mock_request
        )
        await incidents_crud.update_incident_status(db_session, card.id, "complete", test_user, mock_request)
        await assignments_crud.assign_resource(
            db_session, other.id, "personnel", test_personnel.id, test_user, mock_request
        )
        await db_session.delete(test_personnel)
        await db_session.flush()

        reopened = await incidents_crud.update_incident_status(db_session, card.id, "active", test_user, mock_request)

        assert reopened.kept_elsewhere == []
        # …and not put back either (Sol review r2): no row on the card for a person who is gone.
        on_card = await db_session.scalar(
            select(IncidentAssignment.id).where(
                IncidentAssignment.incident_id == card.id, IncidentAssignment.unassigned_at.is_(None)
            )
        )
        assert on_card is None

    async def test_reopen_leaves_an_auftrag_vehicle_on_an_auftrag_of_another_ereignis(
        self, db_session, test_event, test_user, mock_request, test_vehicle
    ):
        """Sol review r2: the TLF released by A's last stop went to an Auftrag of another Ereignis.
        The reopen leaves it there – never on two Aufträge – and names it."""
        from app.crud import incidents as incidents_crud

        route = await _make_group(db_session, test_event, test_user, mock_request, name="A")
        stop = await _make_incident(db_session, test_event, test_user, title="A1", status="active")
        await groups_crud.add_stops_to_group(db_session, route.id, [stop.id], test_user, mock_request)
        await group_assignments_crud.assign_group_resource(
            db_session, route.id, "vehicle", test_vehicle.id, test_user, mock_request
        )
        await incidents_crud.update_incident_status(db_session, stop.id, "complete", test_user, mock_request)
        other_event = Event(id=uuid4(), name="Nachbarort", training_flag=False)
        db_session.add(other_event)
        await db_session.flush()
        far_route = await _make_group(db_session, other_event, test_user, mock_request, name="Fern")
        await group_assignments_crud.assign_group_resource(
            db_session, far_route.id, "vehicle", test_vehicle.id, test_user, mock_request
        )

        reopened = await incidents_crud.update_incident_status(db_session, stop.id, "active", test_user, mock_request)

        assert await group_assignments_crud.get_group_assignments(db_session, route.id) == []
        assert [(k.resource_id, k.holder_kind) for k in reopened.kept_elsewhere] == [(test_vehicle.id, None)]

    async def test_reopen_leaves_a_vehicle_on_an_einsatz_of_an_archived_ereignis(
        self, db_session, test_event, test_user, mock_request, test_vehicle
    ):
        """Sol review r3: archiving the other Ereignis does not free the TLF – unarchiving it would
        put the TLF on two cards (#491 counted it too)."""
        from app.crud import incidents as incidents_crud

        route = await _make_group(db_session, test_event, test_user, mock_request, name="A")
        stop = await _make_incident(db_session, test_event, test_user, title="A1", status="active")
        await groups_crud.add_stops_to_group(db_session, route.id, [stop.id], test_user, mock_request)
        await group_assignments_crud.assign_group_resource(
            db_session, route.id, "vehicle", test_vehicle.id, test_user, mock_request
        )
        await incidents_crud.update_incident_status(db_session, stop.id, "complete", test_user, mock_request)
        other_event = Event(id=uuid4(), name="Nachbarort", training_flag=False)
        db_session.add(other_event)
        await db_session.flush()
        far = await _make_incident(db_session, other_event, test_user, title="Fern", status="active")
        await assignment_crud.assign_resource(db_session, far.id, "vehicle", test_vehicle.id, test_user, mock_request)
        other_event.archived_at = datetime.now(UTC)
        await db_session.flush()

        reopened = await incidents_crud.update_incident_status(db_session, stop.id, "active", test_user, mock_request)

        assert await group_assignments_crud.get_group_assignments(db_session, route.id) == []
        assert [k.resource_id for k in reopened.kept_elsewhere] == [test_vehicle.id]

    async def test_reopen_puts_the_squad_back_beside_a_reko(
        self, db_session, test_event, test_user, mock_request, test_personnel
    ):
        """Sol review r3: a person serves on the Auftrag and holds a Reko at once. An immediate reopen
        puts them back on the Auftrag – a Reko row is no hold there (#491's rule)."""
        from app.crud import incidents as incidents_crud

        route = await _make_group(db_session, test_event, test_user, mock_request, name="A")
        stop = await _make_incident(db_session, test_event, test_user, title="A1", status="active")
        reko = await _make_incident(db_session, test_event, test_user, title="Reko", status="active")
        await groups_crud.add_stops_to_group(db_session, route.id, [stop.id], test_user, mock_request)
        await group_assignments_crud.assign_group_resource(
            db_session, route.id, "personnel", test_personnel.id, test_user, mock_request
        )
        db_session.add(
            IncidentAssignment(
                incident_id=reko.id,
                resource_type="personnel",
                resource_id=test_personnel.id,
                assigned_by=test_user.id,
                purpose="reko",
            )
        )
        await db_session.flush()
        await incidents_crud.update_incident_status(db_session, stop.id, "complete", test_user, mock_request)

        reopened = await incidents_crud.update_incident_status(db_session, stop.id, "active", test_user, mock_request)

        assert reopened.kept_elsewhere == []
        assert len(await group_assignments_crud.get_group_assignments(db_session, route.id)) == 1

    async def test_reopen_names_nothing_assigned_to_its_own_auftrag_again(
        self, db_session, test_event, test_user, mock_request, test_vehicle
    ):
        """Sol review r3: after the last stop closed, the TLF went back to the same Auftrag (for a
        new stop). The reopen finds it there – one row, and no «bleibt bei Auftrag» about itself."""
        from app.crud import incidents as incidents_crud

        route = await _make_group(db_session, test_event, test_user, mock_request, name="A")
        stop = await _make_incident(db_session, test_event, test_user, title="A1", status="active")
        await groups_crud.add_stops_to_group(db_session, route.id, [stop.id], test_user, mock_request)
        await group_assignments_crud.assign_group_resource(
            db_session, route.id, "vehicle", test_vehicle.id, test_user, mock_request
        )
        await incidents_crud.update_incident_status(db_session, stop.id, "complete", test_user, mock_request)
        new_stop = await _make_incident(db_session, test_event, test_user, title="A2", status="active")
        await groups_crud.add_stops_to_group(db_session, route.id, [new_stop.id], test_user, mock_request)
        await group_assignments_crud.assign_group_resource(
            db_session, route.id, "vehicle", test_vehicle.id, test_user, mock_request
        )

        reopened = await incidents_crud.update_incident_status(db_session, stop.id, "active", test_user, mock_request)

        assert reopened.kept_elsewhere == []
        assert len(await group_assignments_crud.get_group_assignments(db_session, route.id)) == 1

    async def test_reopen_puts_no_deleted_vehicle_back_on_the_auftrag(
        self, db_session, test_event, test_user, mock_request, test_vehicle
    ):
        """Sol review r2, the Auftrag side: a vehicle deleted after the last stop closed does not come
        back as a row pointing at nothing."""
        from app.crud import incidents as incidents_crud

        route = await _make_group(db_session, test_event, test_user, mock_request, name="A")
        stop = await _make_incident(db_session, test_event, test_user, title="A1", status="active")
        await groups_crud.add_stops_to_group(db_session, route.id, [stop.id], test_user, mock_request)
        await group_assignments_crud.assign_group_resource(
            db_session, route.id, "vehicle", test_vehicle.id, test_user, mock_request
        )
        await incidents_crud.update_incident_status(db_session, stop.id, "complete", test_user, mock_request)
        await db_session.delete(test_vehicle)
        await db_session.flush()

        reopened = await incidents_crud.update_incident_status(db_session, stop.id, "active", test_user, mock_request)

        assert reopened.kept_elsewhere == []
        assert await group_assignments_crud.get_group_assignments(db_session, route.id) == []

    async def test_reopen_brings_back_a_vehicle_whose_new_einsatz_was_deleted(
        self, db_session, test_event, test_user, mock_request, test_vehicle
    ):
        """Sol review r2: a deleted Einsatz holds nothing – its leftover row does not keep the TLF
        off the reopened Auftrag, and the toast names nothing."""
        from app.crud import incidents as incidents_crud

        route = await _make_group(db_session, test_event, test_user, mock_request, name="A")
        stop = await _make_incident(db_session, test_event, test_user, title="A1", status="active")
        other = await _make_incident(db_session, test_event, test_user, title="B", status="active")
        await groups_crud.add_stops_to_group(db_session, route.id, [stop.id], test_user, mock_request)
        await group_assignments_crud.assign_group_resource(
            db_session, route.id, "vehicle", test_vehicle.id, test_user, mock_request
        )
        await incidents_crud.update_incident_status(db_session, stop.id, "complete", test_user, mock_request)
        await assignment_crud.assign_resource(db_session, other.id, "vehicle", test_vehicle.id, test_user, mock_request)
        other.deleted_at = datetime.now(UTC)
        await db_session.flush()

        reopened = await incidents_crud.update_incident_status(db_session, stop.id, "active", test_user, mock_request)

        assert reopened.kept_elsewhere == []
        assert len(await group_assignments_crud.get_group_assignments(db_session, route.id)) == 1

    async def test_reopen_gives_a_stop_back_the_vehicle_its_auftrag_still_mirrors(
        self, db_session, test_event, test_user, mock_request, test_vehicle
    ):
        """The Auftrag keeps the mirrored TLF while another stop is open. The reopened stop gets its
        own row back: the Auftrag's row is the mirror of it, not a holder somewhere else."""
        from app.crud import incidents as incidents_crud

        route = await _make_group(db_session, test_event, test_user, mock_request, name="G")
        stop = await _make_incident(db_session, test_event, test_user, title="A", status="active")
        other = await _make_incident(db_session, test_event, test_user, title="B", status="active")
        await groups_crud.add_stops_to_group(db_session, route.id, [stop.id, other.id], test_user, mock_request)
        await assignment_crud.assign_resource(db_session, stop.id, "vehicle", test_vehicle.id, test_user, mock_request)
        await group_assignments_crud.mirror_to_auftrag(db_session, route.id, stop.id)
        await db_session.flush()
        await incidents_crud.update_incident_status(db_session, stop.id, "complete", test_user, mock_request)
        assert len(await group_assignments_crud.get_group_assignments(db_session, route.id)) == 1

        await incidents_crud.update_incident_status(db_session, stop.id, "active", test_user, mock_request)

        on_card = await db_session.scalar(
            select(IncidentAssignment.id).where(
                IncidentAssignment.incident_id == stop.id, IncidentAssignment.unassigned_at.is_(None)
            )
        )
        assert on_card is not None

    async def test_a_detached_stop_reopen_locks_the_auftrag_it_writes_to(
        self, db_session, test_event, test_user, mock_request, test_vehicle, monkeypatch
    ):
        """Sol review: the stop left the Auftrag after its completion; the reopen still restores
        the Auftrag's rows, so it names that Auftrag for the lock it takes with the card."""
        from app.crud import incidents as incidents_crud

        route = await _make_group(db_session, test_event, test_user, mock_request, name="G")
        stop = await _make_incident(db_session, test_event, test_user, title="A", status="active")
        await groups_crud.add_stops_to_group(db_session, route.id, [stop.id], test_user, mock_request)
        await group_assignments_crud.assign_group_resource(
            db_session, route.id, "vehicle", test_vehicle.id, test_user, mock_request
        )
        await incidents_crud.update_incident_status(db_session, stop.id, "complete", test_user, mock_request)
        await groups_crud.remove_stop_from_group(db_session, route.id, stop.id, test_user, mock_request)

        assert await incidents_crud._reopen_group_ids(db_session, stop.id) == {route.id}
        # The card's own save (`update_incident`) brings it to the lock it takes with the card
        # (`update_incident_status`: the next test).
        locked: list[set] = []
        real_lock = incidents_crud.lock_incident_with_group

        async def spy(db, incident_id, extra_group_ids=(), **more):
            extra = list(extra_group_ids)
            locked.append({g for g in extra if g is not None})
            return await real_lock(db, incident_id, extra_group_ids=extra, **more)

        monkeypatch.setattr(incidents_crud, "lock_incident_with_group", spy)
        await incidents_crud.update_incident(
            db_session, stop.id, schemas.IncidentUpdate(status="active"), test_user, mock_request
        )
        assert route.id in locked[0]

    async def test_a_reopen_refuses_a_completion_that_landed_after_its_lock_read(
        self, db_session, test_event, test_user, mock_request, test_vehicle, monkeypatch
    ):
        """Sol review r2: the reopen read its Aufträge before the card's lock, and the card was
        completed (and the stop detached) in between. Restoring would write to an Auftrag it did
        not lock – it answers «Gerade geändert» instead, and nothing changes."""
        from app.crud import incidents as incidents_crud

        route = await _make_group(db_session, test_event, test_user, mock_request, name="G")
        stop = await _make_incident(db_session, test_event, test_user, title="A", status="active")
        await groups_crud.add_stops_to_group(db_session, route.id, [stop.id], test_user, mock_request)
        await group_assignments_crud.assign_group_resource(
            db_session, route.id, "vehicle", test_vehicle.id, test_user, mock_request
        )
        await incidents_crud.update_incident_status(db_session, stop.id, "complete", test_user, mock_request)
        await groups_crud.remove_stop_from_group(db_session, route.id, stop.id, test_user, mock_request)

        real_read = incidents_crud._reopen_group_ids
        calls = 0

        async def before_then_now(db, incident_id):
            nonlocal calls
            calls += 1
            # The first read (before the card's lock) predates the completion.
            return set() if calls == 1 else await real_read(db, incident_id)

        monkeypatch.setattr(incidents_crud, "_reopen_group_ids", before_then_now)
        with pytest.raises(incidents_crud.StatusChangedError):
            await incidents_crud.update_incident_status(db_session, stop.id, "active", test_user, mock_request)
        assert await group_assignments_crud.get_group_assignments(db_session, route.id) == []


class TestJetztVerschieben:
    """Astra hunt 2026-12-12, kp-rueck-6: the board's «Jetzt verschieben» moves ONE row through
    the transfer (``only_assignment_ids``)."""

    async def _row(self, db, incident_id, vehicle_id):
        return await db.scalar(
            select(IncidentAssignment).where(
                IncidentAssignment.incident_id == incident_id,
                IncidentAssignment.resource_id == vehicle_id,
                IncidentAssignment.unassigned_at.is_(None),
            )
        )

    async def test_a_vehicle_an_auftrag_took_meanwhile_is_not_moved_onto_two(
        self, db_session, test_event, test_user, mock_request, test_vehicle
    ):
        """Sol review P1: a takeover mirrored A's TLF onto an Auftrag while the prompt was open –
        the move is refused like an assign, and the TLF stays where it was."""
        source = await _make_incident(db_session, test_event, test_user, title="A", status="active")
        target = await _make_incident(db_session, test_event, test_user, title="B", status="active")
        route = await _make_group(db_session, test_event, test_user, mock_request, name="G")
        row = await assignment_crud.assign_resource(
            db_session, source.id, "vehicle", test_vehicle.id, test_user, mock_request
        )
        await group_assignments_crud.mirror_to_auftrag(db_session, route.id, source.id)
        await db_session.flush()

        with pytest.raises(DomainError) as refused:
            await assignment_crud.transfer_assignments(
                db_session, source.id, target.id, test_user, mock_request, only_assignment_ids=[row.id], exclusive=True
            )

        assert refused.value.code == "resource_busy"
        assert await self._row(db_session, source.id, test_vehicle.id) is not None
        assert await self._row(db_session, target.id, test_vehicle.id) is None

    async def test_a_transfer_and_its_undo_leave_a_third_holder_as_they_found_it(
        self, db_session, test_event, test_user, mock_request, test_vehicle
    ):
        """Sol review r2: the Auftrag also holds A's TLF. «Übertragen» A → B moves it; the undo
        of exactly that is not refused for the holder the transfer itself left in place."""
        source = await _make_incident(db_session, test_event, test_user, title="A", status="active")
        target = await _make_incident(db_session, test_event, test_user, title="B", status="active")
        route = await _make_group(db_session, test_event, test_user, mock_request, name="G")
        await assignment_crud.assign_resource(
            db_session, source.id, "vehicle", test_vehicle.id, test_user, mock_request
        )
        await group_assignments_crud.mirror_to_auftrag(db_session, route.id, source.id)
        await db_session.flush()

        moved = await assignment_crud.transfer_assignments(db_session, source.id, target.id, test_user, mock_request)
        await assignment_crud.transfer_assignments(
            db_session, target.id, source.id, test_user, mock_request, only_assignment_ids=moved["assignment_ids"]
        )

        assert await self._row(db_session, source.id, test_vehicle.id) is not None
        assert await self._row(db_session, target.id, test_vehicle.id) is None

    async def test_the_move_fulfils_the_targets_danach(
        self, db_session, test_event, test_user, mock_request, test_vehicle
    ):
        """Sol review: planned for B, then moved to B – B's Danach is done, as after an assign."""
        from app.crud import planned_assignments as planned_crud
        from app.models import PlannedAssignment

        source = await _make_incident(db_session, test_event, test_user, title="A", status="active")
        target = await _make_incident(db_session, test_event, test_user, title="B", status="active")
        row = await assignment_crud.assign_resource(
            db_session, source.id, "vehicle", test_vehicle.id, test_user, mock_request
        )
        await planned_crud.plan_resource(
            db_session,
            resource_type="vehicle",
            resource_id=test_vehicle.id,
            incident_id=target.id,
            group_id=None,
            current_user=test_user,
            request=mock_request,
        )

        await assignment_crud.transfer_assignments(
            db_session, source.id, target.id, test_user, mock_request, only_assignment_ids=[row.id]
        )

        assert await self._row(db_session, target.id, test_vehicle.id) is not None
        assert (
            await db_session.scalar(select(PlannedAssignment.id).where(PlannedAssignment.incident_id == target.id))
            is None
        )

    async def test_the_vehicles_fahrer_moves_along_and_the_rest_of_the_crew_stays(
        self, db_session, test_event, test_user, mock_request, test_vehicle, person_a, person_b
    ):
        """Sign-off q33: Anna drives A's TLF and leads A's crew. Moving the TLF to B takes her
        along – on A she would be double-booked – and A's lead passes to Bruno, as when she moves."""
        source = await _make_incident(db_session, test_event, test_user, title="A", status="active")
        target = await _make_incident(db_session, test_event, test_user, title="B", status="active")
        row = await assignment_crud.assign_resource(
            db_session, source.id, "vehicle", test_vehicle.id, test_user, mock_request
        )
        for person in (person_a, person_b):
            await assignment_crud.assign_resource(
                db_session, source.id, "personnel", person.id, test_user, mock_request
            )
        db_session.add(
            EventSpecialFunction(
                event_id=test_event.id, personnel_id=person_a.id, function_type="driver", vehicle_id=test_vehicle.id
            )
        )
        await db_session.flush()
        assert (await self._row(db_session, source.id, person_a.id)).is_leader

        moved = await assignment_crud.transfer_assignments(
            db_session, source.id, target.id, test_user, mock_request, only_assignment_ids=[row.id], exclusive=True
        )

        assert moved["assignment_ids"][0] == (await self._row(db_session, target.id, test_vehicle.id)).id
        assert await self._row(db_session, target.id, person_a.id) is not None
        assert await self._row(db_session, source.id, person_a.id) is None
        assert (await self._row(db_session, source.id, person_b.id)).is_leader


# ============================================
# Restore a deleted stop without colliding on the
# partial unique index uq_incidents_group_position_active
# ============================================


class TestRestoreStopPosition:
    async def test_restore_deleted_stop_appends_and_avoids_position_collision(
        self, db_session, test_event, test_user, mock_request
    ):
        """Deleting the only stop, adding a replacement (which reuses slot 0),
        then restoring the deleted stop must not violate the active-position
        unique index. The restored stop is appended at the end instead."""
        group = await _make_group(db_session, test_event, test_user, mock_request)
        a = await _make_incident(db_session, test_event, test_user, title="A")
        await groups_crud.add_stops_to_group(db_session, group.id, [a.id], test_user, mock_request)
        assert a.group_position == 0

        # Soft-delete A. It keeps group_id + group_position=0 but drops out of
        # the partial index (deleted_at IS NOT NULL).
        await incidents_crud.delete_incident(db_session, a.id, test_user, mock_request)

        # Replacement C is appended over *active* stops only -> reuses slot 0.
        c = await _make_incident(db_session, test_event, test_user, title="C")
        await groups_crud.add_stops_to_group(db_session, group.id, [c.id], test_user, mock_request)
        assert c.group_position == 0

        # Restoring A must succeed (no IntegrityError) and append past C.
        restored = await incidents_crud.restore_incident(db_session, a.id, test_user, mock_request)
        assert restored is not None
        assert restored.deleted_at is None
        assert restored.group_id == group.id
        assert restored.group_position == 1  # appended after C(0)

        # Both stops are now active with distinct positions.
        response = await groups_crud.build_group_response(db_session, group)
        assert set(response.stop_ids) == {a.id, c.id}
        assert response.progress.total == 2
