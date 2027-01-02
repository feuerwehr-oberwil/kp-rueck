"""The lock order of ``crud/locking.py``, checked with real overlapping transactions.

Auftrag before incident before resource: completing a stop used to lock the stop and
then its Auftrag while a reorder locked them the other way round (audit 2026-10, F08),
an archive did not lock the resource an assignment was being written for (F02),
writers of several resources locked them in their own order, and a personnel delete
wrote the incidents pointing at the person only after locking the person, and a /feld
takeover inserted its Meldung (key-sharing the reporter) before locking their Auftrag, and a
merge held its target FOR UPDATE while an alarm attach flagged that target under the numbering
lock.
Independent, committed sessions (pattern from ``test_group_stop_undo_guard.py``) –
only a genuine second transaction shows who waits for whom.
"""

import asyncio
from collections.abc import AsyncGenerator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from unittest.mock import MagicMock
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from fastapi import BackgroundTasks
from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app import schemas
from app.api import divera as divera_api
from app.api import incidents as incidents_api
from app.api import journal as journal_api
from app.api import reko as reko_api
from app.crud import assignments as assignments_crud
from app.crud import auftrag_templates as auftrag_templates_crud
from app.crud import events as events_crud
from app.crud import feld as feld_crud
from app.crud import group_assignments as group_assignments_crud
from app.crud import groups as groups_crud
from app.crud import incidents as incidents_crud
from app.crud import materials as materials_crud
from app.crud import personnel as personnel_crud
from app.crud import personnel_checkin as checkin_crud
from app.crud import reko_assignment as reko_assignment_crud
from app.crud.feld.melden import create_field_report
from app.crud.locking import (
    lock_groups,
    lock_incident,
    lock_incident_numbering,
    lock_incident_with_group,
    lock_resource,
)
from app.models import (
    AuditLog,
    AuftragTemplate,
    AuftragTemplateResource,
    DiveraEmergency,
    Event,
    EventAttendance,
    EventSpecialFunction,
    Incident,
    IncidentAssignment,
    IncidentGroup,
    IncidentGroupAssignment,
    Material,
    Personnel,
    User,
)
from app.services import divera_responses
from app.utils.error_codes import DomainError, ErrorCode
from tests.conftest import wait_until_blocked


def _request() -> MagicMock:
    request = MagicMock()
    request.client = MagicMock()
    request.client.host = "127.0.0.1"
    request.headers.get = MagicMock(return_value=None)
    return request


@dataclass
class Board:
    sessions: async_sessionmaker[AsyncSession]
    user_id: UUID
    event_id: UUID
    group_id: UUID
    stop_id: UUID
    loose_id: UUID
    material_id: UUID
    second_material_id: UUID
    person_id: UUID


@pytest_asyncio.fixture
async def board(test_engine: AsyncEngine) -> AsyncGenerator[Board]:
    """One Auftrag with one stop, an ungrouped incident, two materials and a person – committed for real."""
    sessions = async_sessionmaker(test_engine, expire_on_commit=False)
    user_id, event_id, group_id, stop_id, loose_id, material_id, second_material_id, person_id = (
        uuid4() for _ in range(8)
    )
    material_ids = (material_id, second_material_id)
    async with sessions() as db:
        prior_audit_ids = set(await db.scalars(select(AuditLog.id)))
        db.add_all(
            [
                User(id=user_id, username=f"lock-order-{user_id}", password_hash=None, role="editor"),
                Event(id=event_id, name="Lock order", training_flag=False, created_at=datetime.now(UTC)),
                Material(id=material_id, name="Pumpe", type="Pumpe", location="Depot", status="available"),
                Material(id=second_material_id, name="Sauger", type="Sauger", location="Depot", status="available"),
                Personnel(id=person_id, name="Muster Max", status="available"),
            ]
        )
        await db.flush()
        db.add(IncidentGroup(id=group_id, event_id=event_id, name="Route"))
        await db.flush()
        for incident_id, grouped in ((stop_id, True), (loose_id, False)):
            db.add(
                Incident(
                    id=incident_id,
                    title="Stopp" if grouped else "Lose",
                    type="elementarereignis",
                    priority="medium",
                    status="active",
                    event_id=event_id,
                    created_by=user_id,
                    group_id=group_id if grouped else None,
                    group_position=0 if grouped else None,
                )
            )
        await db.commit()
    try:
        yield Board(
            sessions, user_id, event_id, group_id, stop_id, loose_id, material_id, second_material_id, person_id
        )
    finally:
        async with sessions() as db:
            await db.execute(
                delete(IncidentGroupAssignment).where(IncidentGroupAssignment.resource_id.in_(material_ids))
            )
            await db.execute(delete(Incident).where(Incident.event_id == event_id))
            await db.execute(delete(IncidentGroup).where(IncidentGroup.event_id == event_id))
            await db.execute(delete(Material).where(Material.id.in_(material_ids)))
            await db.execute(delete(Personnel).where(Personnel.id == person_id))
            await db.execute(delete(AuditLog).where(AuditLog.id.not_in(prior_audit_ids)))
            await db.execute(delete(Event).where(Event.id == event_id))
            await db.execute(delete(User).where(User.id == user_id))
            await db.commit()


async def test_completing_a_stop_queues_behind_a_reorder_instead_of_deadlocking(board: Board):
    async with board.sessions() as reorder, board.sessions() as completion:
        # A reorder is under way: it holds the Auftrag and is about to write the stop.
        await reorder.execute(select(IncidentGroup.id).where(IncidentGroup.id == board.group_id).with_for_update())
        user = await completion.get(User, board.user_id)
        completing = asyncio.create_task(
            incidents_crud.update_incident_status(completion, board.stop_id, "complete", user, _request())
        )
        await wait_until_blocked(board.sessions)

        # Completion must be waiting for the Auftrag, not sitting on the stop.
        await asyncio.wait_for(groups_crud.reorder_group_stops(reorder, board.group_id, [board.stop_id]), timeout=5)
        await reorder.commit()

        completed = await asyncio.wait_for(completing, timeout=10)
        await completion.commit()

    assert completed is not None
    assert completed.status == "complete"


async def test_a_field_report_on_a_stop_queues_behind_a_reorder_instead_of_deadlocking(board: Board):
    # «Einsatz beendet» from the crew writes the stop, then moves it (which takes the
    # Auftrag); it used to write the stop before the Auftrag lock (Sol review A2, S3).
    async with board.sessions() as reorder, board.sessions() as reporting:
        await reorder.execute(select(IncidentGroup.id).where(IncidentGroup.id == board.group_id).with_for_update())
        stop = await reporting.get(Incident, board.stop_id)
        assert stop is not None
        actor = feld_crud.FieldActor(personnel_id=board.person_id, personnel_name="Muster Max")
        report = asyncio.create_task(
            feld_crud.record_field_complete(reporting, stop, actor=actor, at=datetime.now(UTC), request=_request())
        )
        await wait_until_blocked(board.sessions)

        await asyncio.wait_for(groups_crud.reorder_group_stops(reorder, board.group_id, [board.stop_id]), timeout=5)
        await reorder.commit()

        assert await asyncio.wait_for(report, timeout=10)
        await reporting.commit()


async def test_a_stop_that_joins_an_auftrag_meanwhile_gets_that_auftrag_locked(board: Board):
    async with board.sessions() as mover, board.sessions() as locker, board.sessions() as probe:
        # Another request attaches the loose incident to the route and has not committed yet.
        await mover.execute(select(IncidentGroup.id).where(IncidentGroup.id == board.group_id).with_for_update())
        loose = await mover.get(Incident, board.loose_id)
        assert loose is not None
        loose.group_id, loose.group_position = board.group_id, 1
        await mover.flush()

        # Reads "no Auftrag", then queues for the incident behind the mover.
        locking = asyncio.create_task(lock_incident_with_group(locker, board.loose_id))
        await wait_until_blocked(board.sessions)
        await mover.commit()
        locked = await asyncio.wait_for(locking, timeout=10)

        assert locked is not None
        assert locked.group_id == board.group_id
        # It started over and now holds the Auftrag it found the stop in.
        held = await probe.execute(
            text("SELECT 1 FROM incident_groups WHERE id = :id FOR UPDATE SKIP LOCKED"), {"id": board.group_id}
        )
        assert held.first() is None
        await locker.rollback()


async def test_archive_waits_for_an_inflight_auftrag_assignment_and_refuses(board: Board):
    async with board.sessions() as assigning, board.sessions() as archiving:
        user = await assigning.get(User, board.user_id)
        assert user is not None
        await group_assignments_crud.assign_group_resource(
            assigning, board.group_id, "material", board.material_id, user, _request()
        )

        archive_user = await archiving.get(User, board.user_id)
        assert archive_user is not None
        archive = asyncio.create_task(
            materials_crud.archive_material(archiving, board.material_id, archive_user, _request())
        )
        await wait_until_blocked(board.sessions)
        await assigning.commit()

        outcome = await asyncio.wait_for(archive, timeout=10)
        await archiving.rollback()

    assert isinstance(outcome, materials_crud.ArchiveRefused)
    assert outcome.active_incidents == 1


async def test_transfer_and_a_standard_auftrag_lock_shared_resources_in_one_order(board: Board):
    first, second = sorted([board.material_id, board.second_material_id])
    template_id = uuid4()
    async with board.sessions() as db:
        db.add_all(
            [
                IncidentAssignment(incident_id=board.loose_id, resource_type="material", resource_id=material_id)
                for material_id in (first, second)
            ]
        )
        db.add(AuftragTemplate(id=template_id, name="Pumpen", auto_create=True))
        await db.flush()
        # The template lists them against the sorted order – the order it used to lock in.
        db.add_all(
            [
                AuftragTemplateResource(
                    template_id=template_id, resource_type="material", resource_id=second, position=0
                ),
                AuftragTemplateResource(
                    template_id=template_id, resource_type="material", resource_id=first, position=1
                ),
            ]
        )
        await db.commit()
    try:
        async with board.sessions() as holder, board.sessions() as transferring, board.sessions() as opening:
            await holder.execute(select(Material.id).where(Material.id == first).with_for_update())
            user = await transferring.get(User, board.user_id)
            assert user is not None
            transfer = asyncio.create_task(
                assignments_crud.transfer_assignments(transferring, board.loose_id, board.stop_id, user, _request())
            )
            await wait_until_blocked(board.sessions)
            templates = asyncio.create_task(
                auftrag_templates_crud.instantiate_auto_templates(opening, board.event_id, board.user_id)
            )
            await wait_until_blocked(board.sessions, count=2)
            await holder.rollback()

            moved = await asyncio.wait_for(transfer, timeout=10)
            await transferring.commit()
            opened = await asyncio.wait_for(templates, timeout=10)
            await opening.commit()

        assert moved["transferred_count"] == 2
        assert len(opened) == 1
    finally:
        async with board.sessions() as db:
            await db.execute(delete(AuftragTemplate).where(AuftragTemplate.id == template_id))
            await db.commit()


async def test_personnel_delete_locks_the_incidents_it_nulls_before_the_person(board: Board):
    async with board.sessions() as db:
        loose = await db.get(Incident, board.loose_id)
        assert loose is not None
        loose.leader_personnel_id = board.person_id
        await db.commit()

    async with board.sessions() as assigning, board.sessions() as deleting:
        # An assignment is under way: it holds the incident and is about to lock the person.
        await lock_incident_with_group(assigning, board.loose_id)
        user = await deleting.get(User, board.user_id)
        assert user is not None
        deletion = asyncio.create_task(personnel_crud.delete_personnel(deleting, board.person_id, user, _request()))
        await wait_until_blocked(board.sessions)

        # The delete must be queued for the incident, not sitting on the person.
        person = await asyncio.wait_for(lock_resource(assigning, "personnel", board.person_id), timeout=5)
        assert person is not None
        await assigning.commit()

        outcome = await asyncio.wait_for(deletion, timeout=10)
        await deleting.commit()

    assert outcome == "deleted"
    async with board.sessions() as db:
        assert await db.scalar(select(Incident.leader_personnel_id).where(Incident.id == board.loose_id)) is None


async def test_a_plan_write_waits_for_the_person_lock(board: Board):
    # A check-in holds the person while it writes the row; «geht um» must queue behind it and
    # then read the row fresh, not merge its plan into the row it saw before. The row exists
    # already: an insert would wait on the person through its foreign key, lock or no lock.
    async with board.sessions() as db:
        db.add(
            EventAttendance(
                event_id=board.event_id, personnel_id=board.person_id, checked_in=True, checked_in_at=datetime.now(UTC)
            )
        )
        await db.commit()
    async with board.sessions() as holding, board.sessions() as planning:
        await lock_resource(holding, "personnel", board.person_id)
        plan = asyncio.create_task(
            checkin_crud.set_attendance_plan(
                planning,
                board.event_id,
                board.person_id,
                schemas.AttendancePlanUpdate(planned_until=datetime.now(UTC) + timedelta(hours=2)),
                None,
                _request(),
            )
        )
        await wait_until_blocked(board.sessions)
        assert not plan.done()
        await holding.commit()

        assert await asyncio.wait_for(plan, timeout=10) is not None
        await planning.rollback()


async def test_an_exact_reko_release_waits_for_the_incident_lock(board: Board):
    # A completion (or any release) holds the Einsatz: the popover's exact-row release
    # queues behind it and then finds the row already gone, instead of writing it anyway.
    async with board.sessions() as db:
        row = IncidentAssignment(
            incident_id=board.loose_id, resource_type="personnel", resource_id=board.person_id, purpose="reko"
        )
        db.add(row)
        await db.commit()
    async with board.sessions() as holder, board.sessions() as releasing:
        await holder.execute(select(Incident.id).where(Incident.id == board.loose_id).with_for_update())
        release = asyncio.create_task(
            reko_assignment_crud.unassign_reko_personnel_from_incident(
                releasing, board.loose_id, board.person_id, row.id
            )
        )
        await wait_until_blocked(board.sessions)
        held = await holder.get(IncidentAssignment, row.id)
        assert held is not None
        held.unassigned_at = datetime.now(UTC)
        await holder.commit()

        assert await asyncio.wait_for(release, timeout=10) is False
        await releasing.rollback()


async def test_two_restores_serialize_and_recognize_their_shared_pump(board: Board):
    ids = (board.stop_id, board.loose_id)
    async with board.sessions() as setup:
        user = await setup.get(User, board.user_id)
        assert user is not None
        for incident_id in ids:
            await assignments_crud.assign_resource(setup, incident_id, "material", board.material_id, user, _request())
        await setup.commit()
        for incident_id in ids:
            assert await incidents_crud.delete_incident(setup, incident_id, user, _request())
            await setup.commit()

    async with board.sessions() as first, board.sessions() as second:
        user = await first.get(User, board.user_id)
        second_user = await second.get(User, board.user_id)
        assert user is not None and second_user is not None
        assert await incidents_crud.restore_incident(first, ids[0], user, _request())
        restoring = asyncio.create_task(incidents_crud.restore_incident(second, ids[1], second_user, _request()))
        await wait_until_blocked(board.sessions)
        await first.commit()
        assert await asyncio.wait_for(restoring, timeout=10)
        await second.commit()
        deployed_on = await first.scalars(
            select(Incident.id)
            .join(IncidentAssignment)
            .where(
                Incident.deleted_at.is_(None),
                IncidentAssignment.unassigned_at.is_(None),
                IncidentAssignment.resource_id == board.material_id,
            )
        )
        assert set(deployed_on) == set(ids)


async def _report_and_take_over(board: Board, db: AsyncSession) -> tuple[Incident, str]:
    """The /feld «Wir übernehmen» of ``board.person_id``, in ``db``."""
    person = await db.get(Personnel, board.person_id)
    assert person is not None
    payload = schemas.FeldIncidentCreate(title="Baum", type="elementarereignis", priority="medium", take_over=True)
    return await create_field_report(db, board.event_id, person, payload, _request())


async def test_a_field_takeover_queues_behind_a_board_assignment_instead_of_deadlocking(board: Board):
    async with board.sessions() as db:
        db.add(
            IncidentGroupAssignment(
                incident_group_id=board.group_id, resource_type="personnel", resource_id=board.person_id
            )
        )
        await db.commit()

    async with board.sessions() as assigning, board.sessions() as reporting:
        # A board assignment holds the reporter's Auftrag and is about to lock the person.
        await lock_groups(assigning, [board.group_id])
        report = asyncio.create_task(_report_and_take_over(board, reporting))
        await wait_until_blocked(board.sessions)

        # The report must be queued for the Auftrag, not key-sharing the person already.
        person = await asyncio.wait_for(lock_resource(assigning, "personnel", board.person_id), timeout=5)
        assert person is not None
        await assigning.commit()

        incident, mode = await asyncio.wait_for(report, timeout=10)
        await reporting.commit()

    assert mode == "stop"
    assert incident.group_id == board.group_id


async def test_a_field_takeover_onto_an_auftrag_deleted_meanwhile_takes_it_on_alone(board: Board):
    async with board.sessions() as db:
        db.add(IncidentAssignment(incident_id=board.stop_id, resource_type="personnel", resource_id=board.person_id))
        await db.commit()

    async with board.sessions() as deleting, board.sessions() as reporting:
        user = await deleting.get(User, board.user_id)
        assert user is not None
        # The Auftrag is being deleted: it is locked and its stop already detached.
        assert await groups_crud.soft_delete_group(deleting, board.group_id, user, _request()) is not None
        report = asyncio.create_task(_report_and_take_over(board, reporting))
        await wait_until_blocked(board.sessions)
        await deleting.commit()

        incident, mode = await asyncio.wait_for(report, timeout=10)
        await reporting.commit()

    # Not a stop of the deleted Auftrag: the reporter is on the new Schadenplatz alone.
    assert mode == "solo"
    assert incident.group_id is None
    async with board.sessions() as db:
        crew = await db.scalars(
            select(IncidentAssignment.resource_id).where(
                IncidentAssignment.incident_id == incident.id, IncidentAssignment.unassigned_at.is_(None)
            )
        )
        assert list(crew) == [board.person_id]


@pytest.mark.parametrize("route", ["replace", "handover"])
async def test_a_reko_replacement_locks_the_incoming_person_with_the_crew_it_may_promote(board: Board, route: str):
    # Replacing a Reko who sits on a crew row releases that row, which promotes the next
    # Einsatzleiter and key-shares their person row. It used to hold the incoming person
    # first: against an incident delete that locks both persons sorted (the successor
    # first, here), a deadlock. Now it queues for the successor and holds nobody yet.
    successor_id, outgoing_id, incoming_id = sorted(uuid4() for _ in range(3))
    async with board.sessions() as db:
        db.add_all(
            [
                Personnel(id=successor_id, name="Folger Fritz", status="available"),
                Personnel(id=outgoing_id, name="Alt Anna", status="available"),
                Personnel(id=incoming_id, name="Neu Nina", status="available"),
            ]
        )
        await db.flush()
        db.add_all(
            [
                EventSpecialFunction(event_id=board.event_id, personnel_id=person_id, function_type="reko")
                for person_id in (outgoing_id, incoming_id)
            ]
            + [
                IncidentAssignment(
                    incident_id=board.loose_id, resource_type="personnel", resource_id=person_id, purpose="crew"
                )
                for person_id in (successor_id, outgoing_id)
            ]
        )
        loose = await db.get(Incident, board.loose_id)
        assert loose is not None
        loose.status = "reko"
        await db.commit()
    try:
        async with board.sessions() as deleting, board.sessions() as replacing:
            # An incident delete holds the successor and goes for the incoming person next.
            await lock_resource(deleting, "personnel", successor_id)
            user = await replacing.get(User, board.user_id)
            assert user is not None
            if route == "replace":
                body = schemas.AssignRekoPersonnelRequest(personnel_id=incoming_id)
                write = reko_api.assign_reko_personnel(
                    board.loose_id, body, _request(), BackgroundTasks(), user, replacing
                )
            else:
                write = reko_api.transfer_reko_assignments(
                    _request(),
                    BackgroundTasks(),
                    user,
                    outgoing_id,
                    incoming_id,
                    board.event_id,
                    replacing,
                    mark_as_reko=False,
                    check_in=False,
                )
            replacement = asyncio.create_task(write)
            await wait_until_blocked(board.sessions)

            assert await asyncio.wait_for(lock_resource(deleting, "personnel", incoming_id), timeout=5) is not None
            await deleting.commit()
            await asyncio.wait_for(replacement, timeout=10)
            await replacing.commit()

        async with board.sessions() as db:
            assert await db.scalar(select(Incident.leader_personnel_id).where(Incident.id == board.loose_id)) == (
                successor_id
            )
            active = await db.scalars(
                select(IncidentAssignment.resource_id).where(
                    IncidentAssignment.incident_id == board.loose_id, IncidentAssignment.unassigned_at.is_(None)
                )
            )
            assert set(active) == {successor_id, incoming_id}
    finally:
        async with board.sessions() as db:
            await db.execute(delete(IncidentAssignment).where(IncidentAssignment.incident_id == board.loose_id))
            await db.execute(delete(Personnel).where(Personnel.id.in_([successor_id, outgoing_id, incoming_id])))
            await db.commit()


@pytest.mark.parametrize("route", ["replace", "handover"])
async def test_a_reko_pick_with_check_in_does_not_wait_for_a_pendenz_on_its_card(board: Board, route: str):
    # A Pendenz key-shares its card, then waits for the numbering lock. The Reko pick holds that
    # lock for its check-in: the release of the old Reko and the move to «Reko» keep the card
    # FOR NO KEY UPDATE, or each would wait for the other.
    outgoing_id, incoming_id = uuid4(), uuid4()
    async with board.sessions() as db:
        db.add_all(
            [
                Personnel(id=outgoing_id, name="Alt Anna", status="available"),
                Personnel(id=incoming_id, name="Neu Nina", status="available"),
            ]
        )
        await db.flush()
        db.add_all(
            [
                EventSpecialFunction(event_id=board.event_id, personnel_id=person_id, function_type="reko")
                for person_id in (outgoing_id, incoming_id)
            ]
        )
        db.add(
            IncidentAssignment(
                incident_id=board.loose_id, resource_type="personnel", resource_id=outgoing_id, purpose="reko"
            )
        )
        loose = await db.get(Incident, board.loose_id)
        assert loose is not None
        loose.status = "incoming"
        await db.commit()
    try:
        async with board.sessions() as pendenz, board.sessions() as picking:
            await pendenz.execute(
                select(Incident.id).where(Incident.id == board.loose_id).with_for_update(read=True, key_share=True)
            )
            user = await picking.get(User, board.user_id)
            assert user is not None
            if route == "replace":
                body = schemas.AssignRekoPersonnelRequest(personnel_id=incoming_id, check_in=True)
                write = reko_api.assign_reko_personnel(
                    board.loose_id, body, _request(), BackgroundTasks(), user, picking
                )
            else:
                write = reko_api.transfer_reko_assignments(
                    _request(),
                    BackgroundTasks(),
                    user,
                    outgoing_id,
                    incoming_id,
                    board.event_id,
                    picking,
                    mark_as_reko=False,
                    check_in=True,
                )
            await asyncio.wait_for(write, timeout=5)
            await picking.commit()
            await pendenz.commit()

        async with board.sessions() as db:
            active = await db.scalars(
                select(IncidentAssignment.resource_id).where(
                    IncidentAssignment.incident_id == board.loose_id, IncidentAssignment.unassigned_at.is_(None)
                )
            )
            assert set(active) == {incoming_id}
    finally:
        async with board.sessions() as db:
            await db.execute(delete(IncidentAssignment).where(IncidentAssignment.incident_id == board.loose_id))
            await db.execute(delete(EventAttendance).where(EventAttendance.personnel_id == incoming_id))
            await db.execute(delete(Personnel).where(Personnel.id.in_([outgoing_id, incoming_id])))
            await db.commit()


async def test_a_handover_leaves_a_reko_that_was_released_while_it_waited(board: Board):
    # The handover reads the source's Rekos, then waits for a card another desk holds. That desk
    # releases the source there: under the locks only the other Reko is left to hand over.
    outgoing_id, incoming_id = uuid4(), uuid4()
    async with board.sessions() as db:
        db.add_all(
            [
                Personnel(id=outgoing_id, name="Alt Anna", status="available"),
                Personnel(id=incoming_id, name="Neu Nina", status="available"),
            ]
        )
        await db.flush()
        db.add_all(
            [
                EventSpecialFunction(event_id=board.event_id, personnel_id=person_id, function_type="reko")
                for person_id in (outgoing_id, incoming_id)
            ]
            + [
                IncidentAssignment(
                    incident_id=incident_id, resource_type="personnel", resource_id=outgoing_id, purpose="reko"
                )
                for incident_id in (board.loose_id, board.stop_id)
            ]
        )
        for incident_id in (board.loose_id, board.stop_id):
            incident = await db.get(Incident, incident_id)
            assert incident is not None
            incident.status = "reko"
        await db.commit()
    try:
        async with board.sessions() as releasing, board.sessions() as handing:
            await releasing.execute(select(Incident.id).where(Incident.id == board.loose_id).with_for_update())
            user = await handing.get(User, board.user_id)
            assert user is not None
            handover = asyncio.create_task(
                reko_api.transfer_reko_assignments(
                    _request(),
                    BackgroundTasks(),
                    user,
                    outgoing_id,
                    incoming_id,
                    board.event_id,
                    handing,
                    mark_as_reko=False,
                    check_in=False,
                )
            )
            await wait_until_blocked(board.sessions)
            assert await reko_assignment_crud.unassign_reko_personnel_from_incident(
                releasing, board.loose_id, outgoing_id
            )
            await releasing.commit()

            result = await asyncio.wait_for(handover, timeout=10)
            await handing.commit()

        assert result == {"transferred_count": 1, "incident_ids": [str(board.stop_id)]}
        async with board.sessions() as db:
            active = await db.execute(
                select(IncidentAssignment.incident_id, IncidentAssignment.resource_id).where(
                    IncidentAssignment.incident_id.in_([board.loose_id, board.stop_id]),
                    IncidentAssignment.unassigned_at.is_(None),
                )
            )
            assert set(active.tuples()) == {(board.stop_id, incoming_id)}
    finally:
        async with board.sessions() as db:
            await db.execute(
                delete(IncidentAssignment).where(IncidentAssignment.incident_id.in_([board.loose_id, board.stop_id]))
            )
            await db.execute(delete(Personnel).where(Personnel.id.in_([outgoing_id, incoming_id])))
            await db.commit()


async def test_a_bulk_attach_and_a_status_update_on_a_flagged_card_do_not_deadlock(board: Board):
    # A status update holds its card, then writes the Ereignis row. A bulk attach wrote that row
    # with its first card, and its second alarm then flags the held card as its duplicate (the
    # flag's foreign key waits for the card): each waited for the other.
    first_alarm, second_alarm = uuid4(), uuid4()
    address = "Hauptstrasse 1, 4104 Oberwil"
    async with board.sessions() as db:
        loose = await db.get(Incident, board.loose_id)
        assert loose is not None
        loose.location_address = address
        db.add_all(
            [
                DiveraEmergency(
                    id=alarm_id,
                    divera_id=divera_id,
                    title=title,
                    address=alarm_address,
                    received_at=datetime.now(UTC),
                    is_archived=False,
                )
                for alarm_id, divera_id, title, alarm_address in (
                    (first_alarm, 910_001, "Wasser im Keller", "Bahnhofstrasse 9, 4104 Oberwil"),
                    (second_alarm, 910_002, "Keller überflutet", address),
                )
            ]
        )
        await db.commit()
    try:
        async with board.sessions() as holder, board.sessions() as attaching, board.sessions() as moving:
            # The bulk attach stops between its two alarms: the second one's row is taken.
            await holder.execute(select(DiveraEmergency.id).where(DiveraEmergency.id == second_alarm).with_for_update())
            user = await attaching.get(User, board.user_id)
            assert user is not None
            body = schemas.BulkAttachEmergenciesRequest(
                event_id=board.event_id, emergency_ids=[first_alarm, second_alarm]
            )
            bulk = asyncio.create_task(divera_api.bulk_attach_emergencies(body, _request(), attaching, user))
            await wait_until_blocked(board.sessions)

            # The status update takes its card now, and writes the Ereignis row once the bulk goes on.
            mover = await moving.get(User, board.user_id)
            await lock_incident_with_group(moving, board.loose_id)
            await holder.rollback()
            moved = await asyncio.wait_for(
                incidents_crud.update_incident_status(moving, board.loose_id, "enroute", mover, _request()), timeout=10
            )
            await moving.commit()
            attached = await asyncio.wait_for(bulk, timeout=10)
            await attaching.commit()

        assert moved is not None and moved.status == "enroute"
        assert attached.errors == []
        assert [card.possible_duplicate_of_id for card in attached.created] == [None, board.loose_id]
    finally:
        async with board.sessions() as db:
            # The board fixture removes the cards; the alarms point at them.
            await db.execute(delete(DiveraEmergency).where(DiveraEmergency.id.in_([first_alarm, second_alarm])))
            await db.commit()


async def test_a_bulk_attach_and_a_single_attach_of_one_of_its_alarms_do_not_deadlock(board: Board):
    # A single attach holds its alarm, then waits for the Ereignis' numbering lock. A bulk attach
    # took that lock with its first card and then waited for the same alarm: each waited for the other.
    first_alarm, second_alarm = sorted((uuid4(), uuid4()))
    async with board.sessions() as db:
        db.add_all(
            [
                DiveraEmergency(
                    id=alarm_id,
                    divera_id=divera_id,
                    title=title,
                    address=address,
                    received_at=datetime.now(UTC),
                    is_archived=False,
                )
                for alarm_id, divera_id, title, address in (
                    (first_alarm, 910_011, "Wasser im Keller", "Bahnhofstrasse 9, 4104 Oberwil"),
                    (second_alarm, 910_012, "Baum auf Strasse", "Mühlemattstrasse 3, 4104 Oberwil"),
                )
            ]
        )
        await db.commit()
    try:
        async with board.sessions() as single, board.sessions() as bulk_db:
            # The single attach has its alarm (the second of the bulk's) and is about to go on.
            await single.execute(select(DiveraEmergency.id).where(DiveraEmergency.id == second_alarm).with_for_update())
            user = await bulk_db.get(User, board.user_id)
            operator = await single.get(User, board.user_id)
            assert user is not None and operator is not None
            body = schemas.BulkAttachEmergenciesRequest(
                event_id=board.event_id, emergency_ids=[first_alarm, second_alarm]
            )
            bulk = asyncio.create_task(divera_api.bulk_attach_emergencies(body, _request(), bulk_db, user))
            await wait_until_blocked(board.sessions)

            card = await asyncio.wait_for(
                divera_api.attach_emergency_to_event(
                    second_alarm,
                    schemas.AttachEmergencyRequest(event_id=board.event_id),
                    _request(),
                    MagicMock(),
                    single,
                    operator,
                ),
                timeout=10,
            )
            await single.commit()
            attached = await asyncio.wait_for(bulk, timeout=10)
            await bulk_db.commit()

        assert card.title == "Baum auf Strasse"
        assert attached.errors == ["«Baum auf Strasse»: Alarm ist diesem Ereignis bereits zugeordnet"]
        assert [created.title for created in attached.created] == ["Wasser im Keller"]
    finally:
        async with board.sessions() as db:
            await db.execute(delete(DiveraEmergency).where(DiveraEmergency.id.in_([first_alarm, second_alarm])))
            await db.commit()


async def _numbering_lock_held(sessions: async_sessionmaker[AsyncSession], pid: int) -> None:
    """Until backend ``pid`` holds an advisory lock – the Ereignis' numbering lock."""
    async with sessions() as probe:
        for _ in range(100):
            held = await probe.scalar(
                text("SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND granted AND pid = :pid"),
                {"pid": pid},
            )
            await probe.rollback()
            if held:
                return
            await asyncio.sleep(0.05)
    raise AssertionError("the attach never took the numbering lock")


async def _flagging_alarm(board: Board) -> UUID:
    """An alarm at the address of ``board.loose_id``: its attach flags that card (committed)."""
    alarm_id = uuid4()
    address = "Hauptstrasse 1, 4104 Oberwil"
    async with board.sessions() as db:
        loose = await db.get(Incident, board.loose_id)
        assert loose is not None
        loose.location_address = address
        db.add(
            DiveraEmergency(
                id=alarm_id,
                divera_id=910_031,
                title="Keller überflutet",
                address=address,
                received_at=datetime.now(UTC),
                is_archived=False,
            )
        )
        await db.commit()
    return alarm_id


async def _attach(board: Board, db: AsyncSession, alarm_id: UUID) -> schemas.IncidentResponse:
    """The board's single attach of ``alarm_id``, in ``db``, without a merge."""
    operator = await db.get(User, board.user_id)
    assert operator is not None
    return await divera_api.attach_emergency_to_event(
        alarm_id, schemas.AttachEmergencyRequest(event_id=board.event_id), _request(), MagicMock(), db, operator
    )


async def test_an_alarm_attach_and_a_field_merge_into_its_duplicate_do_not_deadlock(board: Board):
    # An attach takes the Ereignis' numbering lock, then flags the card at the same place (the
    # flag's foreign key key-shares it). A /feld «Zusammenführen» into that card held it FOR
    # UPDATE and then waited for the numbering lock with its Meldung: each waited for the other.
    alarm_id = await _flagging_alarm(board)
    try:
        async with board.sessions() as merging, board.sessions() as attaching:
            # The /feld merge has its target and is about to write its Meldung.
            target = await lock_incident(merging, board.loose_id)
            assert target is not None
            pid = await attaching.scalar(text("SELECT pg_backend_pid()"))
            attach = asyncio.create_task(_attach(board, attaching, alarm_id))
            await _numbering_lock_held(board.sessions, pid)

            reporter = await merging.get(Personnel, board.person_id)
            assert reporter is not None
            payload = schemas.FeldIncidentCreate(title="Wasser", type="elementarereignis", priority="medium")
            report = asyncio.create_task(
                create_field_report(merging, board.event_id, reporter, payload, _request(), merge_target=target)
            )
            await wait_until_blocked(board.sessions)

            card = await asyncio.wait_for(attach, timeout=10)
            await attaching.commit()
            merged, _mode = await asyncio.wait_for(report, timeout=10)
            await merging.commit()

        assert card.possible_duplicate_of_id == board.loose_id
        assert merged.merged_into_id == board.loose_id
    finally:
        async with board.sessions() as db:
            await db.execute(delete(DiveraEmergency).where(DiveraEmergency.id == alarm_id))
            await db.commit()


async def test_merging_a_card_away_waits_for_a_flag_on_it_and_moves_the_flag(board: Board):
    # The card a merge folds away stays FOR UPDATE: its merge moves every flag that points at it
    # to the target, so an attach that flagged it and has not committed must go first (Sol review).
    alarm_id = await _flagging_alarm(board)
    try:
        async with board.sessions() as attaching, board.sessions() as merging:
            card = await _attach(board, attaching, alarm_id)
            assert card.possible_duplicate_of_id == board.loose_id
            user = await merging.get(User, board.user_id)
            assert user is not None
            merge = asyncio.create_task(
                incidents_api.merge_incident_into(
                    board.loose_id,
                    schemas.MergeIntoRequest(target_id=board.stop_id),
                    _request(),
                    BackgroundTasks(),
                    merging,
                    user,
                )
            )
            await wait_until_blocked(board.sessions)
            await attaching.commit()
            await asyncio.wait_for(merge, timeout=10)
            await merging.commit()

        async with board.sessions() as db:
            flag = await db.scalar(select(Incident.possible_duplicate_of_id).where(Incident.id == card.id))
        assert flag == board.stop_id
    finally:
        async with board.sessions() as db:
            await db.execute(delete(DiveraEmergency).where(DiveraEmergency.id == alarm_id))
            await db.commit()


async def test_a_reopen_waits_for_an_archive_under_way_and_is_refused(board: Board):
    # Reopening a card after the archive dialog's check slipped past it: the Ereignis closed
    # with an open Einsatz (Sol review). A reopen is open work again, like a new card.
    async with board.sessions() as db:
        user = await db.get(User, board.user_id)
        await incidents_crud.update_incident_status(db, board.loose_id, "complete", user, _request())
        await db.commit()
    async with board.sessions() as archiving, board.sessions() as reopening:
        assert await events_crud.archive_event(archiving, board.event_id) is not None
        user = await reopening.get(User, board.user_id)
        reopen = asyncio.create_task(
            incidents_crud.update_incident_status(reopening, board.loose_id, "active", user, _request())
        )
        await wait_until_blocked(board.sessions)
        await archiving.commit()

        with pytest.raises(DomainError) as refused:
            await asyncio.wait_for(reopen, timeout=10)
        await reopening.rollback()

    assert refused.value.code == ErrorCode.EVENT_ARCHIVED_NO_NEW


async def test_a_check_in_waits_for_an_archive_under_way_and_is_refused(board: Board):
    # q30: a check-in committing in the same moment as the archive slipped past its check-out of
    # everyone present – the Ereignis closed with somebody «anwesend» forever.
    async with board.sessions() as archiving, board.sessions() as arriving:
        assert await events_crud.archive_event(archiving, board.event_id) is not None
        check_in = asyncio.create_task(checkin_crud.check_in_personnel(arriving, board.event_id, board.person_id))
        await wait_until_blocked(board.sessions)
        await archiving.commit()

        with pytest.raises(DomainError) as refused:
            await asyncio.wait_for(check_in, timeout=10)
        await arriving.rollback()

    assert refused.value.code == ErrorCode.EVENT_ARCHIVED_NO_NEW


def _crews_abholung(db: AsyncSession, board: Board) -> asyncio.Task[bool]:
    """A crew's «Abholung nötig» on the loose card: card lock, numbering lock, then the reporter."""

    async def ask() -> bool:
        loose = await db.get(Incident, board.loose_id)
        assert loose is not None
        actor = feld_crud.FieldActor(personnel_id=board.person_id, personnel_name="Muster Max")
        return await feld_crud.record_pickup(db, loose, actor=actor, needed=True)

    return asyncio.create_task(ask())


async def test_a_check_in_and_a_crews_abholung_do_not_deadlock(board: Board):
    # Sol review: the Abholung holds the numbering lock and key-shares its reporter. A check-in
    # that held the reporter FOR UPDATE while it waited for that lock deadlocked with it.
    async with board.sessions() as holder, board.sessions() as asking, board.sessions() as arriving:
        await lock_incident_numbering(holder, board.event_id)
        pickup = _crews_abholung(asking, board)
        await wait_until_blocked(board.sessions)
        check_in = asyncio.create_task(checkin_crud.check_in_personnel(arriving, board.event_id, board.person_id))
        await wait_until_blocked(board.sessions, count=2)
        await holder.commit()

        assert await asyncio.wait_for(pickup, timeout=10)
        await asking.commit()
        assert await asyncio.wait_for(check_in, timeout=10) is not None
        await arriving.commit()


async def test_an_assign_with_check_in_and_an_alarm_flagging_the_card_do_not_deadlock(board: Board):
    # An attach holds the numbering lock and then key-shares the card its new card duplicates.
    # The assign holds that card while it waits for the numbering lock: FOR NO KEY UPDATE.
    async with board.sessions() as attach, board.sessions() as assigning:
        await lock_incident_numbering(attach, board.event_id)
        user = await assigning.get(User, board.user_id)
        assert user is not None
        assign = asyncio.create_task(
            assignments_crud.assign_resource(
                assigning, board.loose_id, "personnel", board.person_id, user, _request(), check_in=True
            )
        )
        await wait_until_blocked(board.sessions)

        await asyncio.wait_for(
            attach.execute(
                select(Incident.id).where(Incident.id == board.loose_id).with_for_update(read=True, key_share=True)
            ),
            timeout=5,
        )
        await attach.commit()

        assert (await asyncio.wait_for(assign, timeout=10)).resource_id == board.person_id
        await assigning.commit()


async def test_a_check_in_and_a_solo_takeover_do_not_deadlock(board: Board):
    # Sol review round 2: «Wir übernehmen» alone holds the numbering lock and then locks its
    # reporter; a check-in that held the person while it waited for that lock deadlocked with it.
    async with board.sessions() as holder, board.sessions() as reporting, board.sessions() as arriving:
        await lock_incident_numbering(holder, board.event_id)
        takeover = asyncio.create_task(_report_and_take_over(board, reporting))
        await wait_until_blocked(board.sessions)
        check_in = asyncio.create_task(checkin_crud.check_in_personnel(arriving, board.event_id, board.person_id))
        await wait_until_blocked(board.sessions, count=2)
        await holder.commit()

        await asyncio.wait_for(takeover, timeout=10)
        await reporting.commit()
        assert await asyncio.wait_for(check_in, timeout=10) is not None
        await arriving.commit()


async def test_a_card_pendenz_and_a_crews_abholung_do_not_deadlock(board: Board):
    # Sol review: a Pendenz on a card took the numbering lock and then key-shared the card, which
    # the Abholung held while it waited for that lock. The Pendenz locks the card first now.
    payload = schemas.JournalEntryCreate(
        client_id="pendenz-1", text="Schlüssel zurück", incident_id=board.loose_id, due_at=datetime.now(UTC)
    )
    async with board.sessions() as holder, board.sessions() as writing, board.sessions() as asking:
        await lock_incident_numbering(holder, board.event_id)
        user = await writing.get(User, board.user_id)
        assert user is not None
        pendenz = asyncio.create_task(
            journal_api.append_journal_line(board.event_id, payload, BackgroundTasks(), writing, user)
        )
        await wait_until_blocked(board.sessions)
        pickup = _crews_abholung(asking, board)
        await wait_until_blocked(board.sessions, count=2)
        await holder.commit()

        assert (await asyncio.wait_for(pendenz, timeout=10)).due_at is not None
        await writing.commit()
        assert await asyncio.wait_for(pickup, timeout=10)
        await asking.commit()


async def test_a_poll_that_read_before_an_archive_does_not_store_its_answers_again(board: Board):
    # The poller read the Ereignis as open, the archive purged the answers, and the poll's
    # write brought them back until its next purge (Sol review).
    alarm_id = uuid4()
    async with board.sessions() as db:
        db.add(
            DiveraEmergency(
                id=alarm_id,
                divera_id=910_021,
                title="Brand Wohnhaus",
                received_at=datetime.now(UTC),
                is_archived=False,
                attached_to_event_id=board.event_id,
                responses_json={"stored": "before the archive"},
            )
        )
        await db.commit()
    try:
        async with board.sessions() as archiving, board.sessions() as polling:
            assert await events_crud.archive_event(archiving, board.event_id) is not None
            poll = asyncio.create_task(
                divera_responses.store_snapshots(polling, {910_021: divera_responses.parse_alarm({"ucr_answered": []})})
            )
            await wait_until_blocked(board.sessions)
            await archiving.commit()

            assert await asyncio.wait_for(poll, timeout=10) == (set(), set())
            await polling.commit()

        async with board.sessions() as db:
            assert await db.scalar(select(DiveraEmergency.responses_json).where(DiveraEmergency.id == alarm_id)) is None
    finally:
        async with board.sessions() as db:
            await db.execute(delete(DiveraEmergency).where(DiveraEmergency.id == alarm_id))
            await db.commit()
