"""Resource assignment CRUD operations."""

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from fastapi import Request
from sqlalchemy import and_, select
from sqlalchemy import update as update_stmt
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from .. import schemas
from ..models import (
    AuditLog,
    Event,
    EventAttendance,
    EventSpecialFunction,
    Incident,
    IncidentAssignment,
    IncidentGroup,
    IncidentGroupAssignment,
    Material,
    Personnel,
    SchadenplatzReport,
    User,
    Vehicle,
)
from ..services.audit import log_action
from ..services.ranks import rank_tier
from ..services.rapport_rows import left_on_site_assignment_ids
from ..services.vehicle_facts import assignments_with_fact, vehicles_down_in
from ..utils.error_codes import DomainError, ErrorCode
from ..utils.errors import ErrorMessages
from . import events as events_crud
from . import personnel_checkin
from .locking import (
    AssignableResource,
    lock_incident_crew,
    lock_incident_with_group,
    lock_incidents_with_groups,
    lock_resource,
    lock_resources,
)
from .planned_assignments import JetztHolder, ensure_not_busy, fulfil, jetzt_holders, never_binds


def not_on_board_error() -> DomainError:
    """The incident was deleted or merged into another card — nothing goes onto it any more (409)."""
    return DomainError(
        ErrorCode.INCIDENT_NOT_ON_BOARD,
        "Dieser Einsatz ist nicht mehr auf dem Board (gelöscht oder zusammengeführt).",
    )


class ResourceNotAssignableError(DomainError):
    """``ensure_assignable`` refused the resource (409). ``str()`` is the German sentence.

    Callers that skip a refused resource instead of failing (a template's equipment, a
    `/feld` report) catch it; a route lets the handler answer it.
    """


def released_error() -> DomainError:
    """A stale edit reached an assignment after its responder was released (409)."""
    return DomainError(ErrorCode.ASSIGNMENT_RELEASED, "Diese Zuweisung wurde bereits freigegeben.")


def leader_not_personnel_error() -> DomainError:
    """The Einsatzleiter flag on a vehicle or material (422) – Einsatz and Auftrag alike."""
    return DomainError(
        ErrorCode.LEADER_NOT_PERSONNEL, "Nur Personal kann als Einsatzleiter markiert werden", status_code=422
    )


def ensure_assignable(
    resource: AssignableResource,
    *,
    event: Event,
    incident: Incident | None = None,
    auftrag_closed: bool = False,
) -> None:
    """The one place that decides whether a resource may go onto an Einsatz or an Auftrag.

    Called by ``assign_resource`` (``incident`` given) and
    ``group_assignments.assign_group_resource`` (Auftrag: ``incident`` None,
    ``auftrag_closed`` from ``group_assignments.auftrag_is_closed``) with the
    target and the resource row locked (``crud/locking.py``) – the resource lock is
    the one archive and purge take, so nothing changes between this check and the
    insert. ``event`` is the target's Ereignis, read without a lock: archiving one is
    a deliberate step, and locking its row here would invert ``delete_event``'s order.

    Hiding a resource in the picker does not stop a stale tab or a script, so the
    server refuses (owner decision, audit 2026-10 F13):

    * archived inventory,
    * a vehicle or material marked «Nicht einsatzbereit» (``out_of_service_since``),
    * anything onto an archived Ereignis,
    * a guest of another Ereignis (``Personnel.guest_event_id``) – nobody this one lists,
    * anything onto a closed Einsatz, or onto an Auftrag whose stops are all closed
      (owner feedback 23.11.2026 #7). Material left on site at the close keeps its
      row – that is the close, not a new assignment.

    Only new assignments pass through here (also the Reko assignment, a template's
    equipment, a `/feld` take-over and a transfer). Rows already assigned stay as they
    are, and the internal re-openers (the completion undo, merges, imports, seed, the
    `/feld` route mirror) write rows directly and do not ask.
    """
    name = {"name": resource.name}
    if isinstance(resource, Vehicle | Material):
        if resource.archived_at is not None:
            raise ResourceNotAssignableError(
                ErrorCode.RESOURCE_ARCHIVED,
                f"«{resource.name}» ist archiviert und kann nicht zugewiesen werden.",
                params=name,
            )
        if resource.out_of_service_since is not None:
            raise ResourceNotAssignableError(
                ErrorCode.RESOURCE_OUT_OF_SERVICE,
                f"«{resource.name}» ist nicht einsatzbereit und kann nicht zugewiesen werden.",
                params=name,
            )
    if event.archived_at is not None:
        raise ResourceNotAssignableError(
            ErrorCode.EVENT_ARCHIVED, "Das Ereignis ist archiviert – es kann nichts mehr zugewiesen werden."
        )
    if isinstance(resource, Personnel) and resource.guest_event_id not in (None, event.id):
        raise ResourceNotAssignableError(
            ErrorCode.PERSON_GUEST_ELSEWHERE, f"«{resource.name}» ist Gast eines anderen Ereignisses.", params=name
        )
    if incident is not None and incident.status == "complete":
        raise ResourceNotAssignableError(
            ErrorCode.INCIDENT_CLOSED, "Der Einsatz ist abgeschlossen – es kann nichts mehr zugewiesen werden."
        )
    if auftrag_closed:
        raise ResourceNotAssignableError(
            ErrorCode.AUFTRAG_CLOSED,
            "Alle Stopps des Auftrags sind abgeschlossen – es kann nichts mehr zugewiesen werden.",
        )


async def ensure_not_down_in_exercise(db: AsyncSession, resource: AssignableResource, event: Event) -> None:
    """Refuse a vehicle that broke down in this Übung (409) – next to ``ensure_assignable``.

    Called where a NEW row would make it drive again: the assign, the transfer and the Auftrag
    assign. The breakdown is an Übung fact (`vehicle_facts`), never the shared readiness, so it
    holds for this Übung only.
    """
    if not event.training_flag or not isinstance(resource, Vehicle):
        return
    if any(vehicle.id == resource.id for _, vehicle in await vehicles_down_in(db, [event.id])):
        raise ResourceNotAssignableError(
            ErrorCode.TRAINING_VEHICLE_DOWN,
            f"«{resource.name}» ist in dieser Übung ausgefallen und kann nicht mehr zugewiesen werden.",
            params={"name": resource.name},
        )


async def open_event_for_check_in(db: AsyncSession, event_id: uuid.UUID) -> None:
    """First half of «assign and check in»: the Ereignis' numbering lock, which a check-in takes
    before the person's row (``crud/locking.py``). Call it after the Auftrag and card locks and
    BEFORE ``lock_resource``; ``check_in_assignee`` follows once the assignment may be written.
    Refuses an archived Ereignis (409)."""
    await events_crud.ensure_event_open(db, event_id)


async def check_in_assignee(
    db: AsyncSession, event_id: uuid.UUID, personnel_id: uuid.UUID, current_user: User | None, request: Request | None
) -> None:
    """Second half of «assign and check in»: the operator picked a person who is not checked in,
    and knows they are there. The ordinary operator check-in (time = now, done by
    ``current_user``), in the transaction of the assignment: a refusal of either leaves neither.
    Somebody checked in meanwhile stays as they are. Releasing the assignment later does not
    check the person out. The caller holds the person's row and has refused a guest of another
    Ereignis, so the check-in finds them.

    Raises:
        DomainError: ``person_unavailable`` – marked «nicht verfügbar».
    """
    await personnel_checkin.check_in_personnel(
        db, event_id=event_id, personnel_id=personnel_id, current_user=current_user, request=request
    )


async def lock_for_new_assignment(
    db: AsyncSession,
    incident_id: uuid.UUID,
    resource_type: str,
    resource_id: uuid.UUID,
    *,
    with_crew: bool = False,
    check_in: bool = False,
) -> Incident:
    """Lock an Einsatz and a resource for a NEW assignment row the caller writes itself.

    For writers that build the row by hand (the Reko assignment). Lock order
    (``crud/locking.py``): the Einsatz with its Auftrag, then the resource row; then
    ``ensure_assignable``. Returns the locked Einsatz. ``with_crew`` (a person who may
    replace someone on it) locks the person together with the Einsatz's active crew,
    sorted (``lock_incident_crew``): the release it then does can promote one of them.
    ``check_in``: the caller checks the person in (``check_in_assignee``) – the Einsatz is
    held FOR NO KEY UPDATE and the Ereignis is opened before the person is locked.

    Raises:
        LookupError: the Einsatz or the resource does not exist.
        DomainError: ``incident_not_on_board`` – the Einsatz is deleted or merged.
        ResourceNotAssignableError: ``ensure_assignable`` refused the resource.
    """
    incident = await lock_incident_with_group(db, incident_id, key_share=check_in)
    if incident is None:
        raise LookupError(f"incident {incident_id} does not exist")
    if incident.deleted_at is not None or incident.merged_into_id is not None:
        raise not_on_board_error()
    if check_in:
        await open_event_for_check_in(db, incident.event_id)
    if with_crew:
        await lock_incident_crew(db, [incident_id], [resource_id])
    resource = await lock_resource(db, resource_type, resource_id)  # held already with_crew: a fresh read
    if resource is None:
        raise LookupError(f"{resource_type} {resource_id} does not exist")
    event = await db.get(Event, incident.event_id)
    if event is None:
        raise LookupError(f"event {incident.event_id} does not exist")
    ensure_assignable(resource, event=event, incident=incident)
    return incident


async def assign_resource(
    db: AsyncSession,
    incident_id: uuid.UUID,
    resource_type: str,  # 'personnel', 'vehicle', 'material'
    resource_id: uuid.UUID,
    current_user: User | None,
    request: Request | None,
    *,
    exclusive: bool = False,
    check_in: bool = False,
) -> IncidentAssignment:
    """
    Assign resource to incident with transaction isolation.

    ``check_in``: a person who is not checked in at the Ereignis is checked in with the
    assignment (``check_in_assignee``). Read for a person only.

    ``exclusive``: the board's assign (and «Zuteilen» of a Danach) – refuse while the resource
    is Jetzt on another Einsatz or Auftrag (owner pick 2B, 24.11.2026: never on two;
    ``planned_assignments.ensure_not_busy``). Internal writers leave it off. Either way a
    Danach of the resource on this incident is fulfilled by the new row.

    Uses SELECT FOR UPDATE to prevent race conditions when multiple requests
    try to assign the same resource concurrently. This ensures atomic
    check-and-create operations.

    Checks for conflicts (resource already assigned elsewhere).
    Updates the resource status field.

    Lock order (``crud/locking.py``): the incident, then the resource row.

    Returns:
        Created assignment

    Raises:
        DomainError: ``assignment_race`` – the resource is on this incident already
        LookupError: If the incident or the resource does not exist
        ResourceNotAssignableError: ``ensure_assignable`` refused the resource
        ResourceBusyError: ``exclusive`` and the resource is Jetzt elsewhere
    """
    # Both ends must exist before anything is written. Without the incident check the INSERT
    # died on a foreign-key violation, i.e. a 500 for what is plainly a stale id; without the
    # resource check it SUCCEEDED and stored an assignment pointing at nothing, which is worse
    # — an orphan row that shows up on the board as a resource nobody can find.
    # Locked, and it must still be on the board: a merge (services/duplicates.py)
    # soft-deletes the losing card under the same row lock after checking it has
    # nobody on it — without the lock here, a crew assigned in that instant would
    # land on a card nobody can see any more.
    # With a check-in FOR NO KEY UPDATE: the writer then waits for the numbering lock, whose
    # holder may key-share this card (``crud/locking.py``).
    check_in = check_in and resource_type == "personnel"
    incident = (
        await db.execute(
            select(Incident)
            .where(Incident.id == incident_id)
            .with_for_update(key_share=check_in)
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if incident is None:
        raise LookupError(f"incident {incident_id} does not exist")
    if incident.deleted_at is not None or incident.merged_into_id is not None:
        raise not_on_board_error()

    if check_in:
        await open_event_for_check_in(db, incident.event_id)
    resource = await lock_resource(db, resource_type, resource_id)
    if resource is None:
        raise LookupError(f"{resource_type} {resource_id} does not exist")
    event = await db.get(Event, incident.event_id)
    if event is None:
        raise LookupError(f"event {incident.event_id} does not exist")
    ensure_assignable(resource, event=event, incident=incident)
    await ensure_not_down_in_exercise(db, resource, event)
    if exclusive:
        await ensure_not_busy(db, resource, resource_type, event_id=incident.event_id, incident_id=incident_id)

    # Use FOR UPDATE to lock rows and prevent race conditions
    # This ensures that if two concurrent requests try to assign the same
    # resource, only one will succeed - the other will wait for the lock
    # and then see the newly created assignment.
    existing = await db.execute(
        select(IncidentAssignment)
        .where(
            and_(
                IncidentAssignment.resource_type == resource_type,
                IncidentAssignment.resource_id == resource_id,
                IncidentAssignment.unassigned_at.is_(None),  # Active assignment
            )
        )
        .with_for_update()  # Row-level locking for transaction isolation
    )
    existing_assignments = existing.scalars().all()

    # Check if already assigned to THIS incident
    already_assigned_to_this = any(assignment.incident_id == incident_id for assignment in existing_assignments)
    if already_assigned_to_this:
        raise DomainError(ErrorCode.ASSIGNMENT_RACE, ErrorMessages.RESOURCE_ALREADY_ASSIGNED)

    # Check if assigned to OTHER incidents (conflict)
    # Note: We allow override with warning (UI should show warning to user before calling this)
    # The lock ensures we have accurate conflict information even under concurrent access

    if check_in:
        await check_in_assignee(db, incident.event_id, resource_id, current_user, request)

    # Create assignment
    assignment = IncidentAssignment(
        incident_id=incident_id,
        resource_type=resource_type,
        resource_id=resource_id,
        assigned_by=current_user.id if current_user else None,
    )
    db.add(assignment)
    try:
        await db.flush()
    except IntegrityError as exc:
        # The SELECT ... FOR UPDATE above cannot serialise the FIRST assignment: there are no
        # rows yet, so it locks nothing and two concurrent transactions both read an empty
        # result and both insert. `uq_assignments_active_resource` is what actually decides,
        # and the loser lands here. Same outcome the check above produces, so say the same
        # thing — the resource IS on the incident, the caller just did not win the insert.
        await db.rollback()
        raise DomainError(ErrorCode.ASSIGNMENT_RACE, ErrorMessages.RESOURCE_ALREADY_ASSIGNED) from exc
    await fulfil(db, resource_type, resource_id, incident_id=incident_id)

    # Note: We no longer update resource base status - assignment is tracked via incident_assignments table

    # Log assignment
    await log_action(
        db=db,
        action_type="assign",
        resource_type=f"{resource_type}_assignment",
        resource_id=assignment.id,
        user=current_user,
        changes={
            "incident_id": str(incident_id),
            "resource_type": resource_type,
            "resource_id": str(resource_id),
        },
        request=request,
    )

    if resource_type == "personnel":
        await sync_auto_leader(db, incident_id)

    await db.flush()
    await db.refresh(assignment)

    return assignment


async def update_assignment(
    db: AsyncSession,
    assignment_id: uuid.UUID,
    update: schemas.AssignmentUpdate,
    incident_id: uuid.UUID | None = None,
    user: User | None = None,
) -> schemas.AssignmentResponse | None:
    """Update assignment properties (e.g., driver_stay, Einsatzleiter).

    ``incident_id`` is the one from the request path. It is checked against the
    assignment so a valid assignment id cannot be used to write to an incident
    the caller did not name — the route-level twin already did this, and
    `is_leader` turns the omission into a cross-incident write.
    """
    if incident_id is None:
        incident_id = await db.scalar(
            select(IncidentAssignment.incident_id).where(IncidentAssignment.id == assignment_id)
        )
    if incident_id is None:
        return None
    incident = await lock_incident_with_group(db, incident_id)
    if incident is None or incident.deleted_at is not None:
        return None
    assignment = await db.scalar(
        select(IncidentAssignment)
        .where(
            IncidentAssignment.id == assignment_id,
            IncidentAssignment.incident_id == incident_id,
        )
        .execution_options(populate_existing=True)
    )
    if assignment is None:
        return None
    if assignment.unassigned_at is not None:
        raise released_error()

    update_data = update.model_dump(exclude_unset=True)

    if "is_leader" in update_data:
        # Only a person can lead an incident. The unique index is on
        # `incident_id` alone, so a vehicle or a pallet of Ölbindemittel marked
        # is_leader occupies the incident's one leader slot — and the automatic
        # resolver, which only ever looks at personnel rows, can neither see it
        # nor clear it. The incident is then stuck with a truck as its
        # Einsatzleiter and no way back through the UI.
        if assignment.resource_type != "personnel":
            raise leader_not_personnel_error()

        if update_data["is_leader"]:
            # A hand-picked leader pins the choice: automatic re-selection stops
            # for this incident until someone explicitly hands it back.
            incident.leader_manual = True
            # The most deliberate choose-site there is, so it stamps the
            # leader of record directly — `sync_auto_leader` does not run on
            # this branch (it would immediately undo the pin).
            incident.leader_personnel_id = assignment.resource_id
            # Single-holder, guarded by a partial unique index, so the old holder
            # has to be demoted in the SAME transaction — writing the new one
            # first would hit the index instead of replacing the role. Not
            # filtered by resource_type on purpose: it must also clear a stray
            # flag left on a non-personnel row by an older build.
            await db.execute(
                update_stmt(IncidentAssignment)
                .where(
                    IncidentAssignment.incident_id == assignment.incident_id,
                    IncidentAssignment.id != assignment.id,
                    IncidentAssignment.unassigned_at.is_(None),
                    IncidentAssignment.is_leader.is_(True),
                )
                .values(is_leader=False)
            )
        else:
            # Explicitly demoting hands the choice BACK to the board rather than
            # leaving the incident permanently leaderless — otherwise the pin is
            # a one-way door with no way out through the UI.
            incident.leader_manual = False

    for key, value in update_data.items():
        setattr(assignment, key, value)
    if assignment.assigned_by is None and user is not None:
        # Nobody had put them here, as with the live link to KP Front. Now it is this person's row, and
        # the link leaves it alone (services/kp_front_link_fields).
        assignment.assigned_by = user.id

    # Un-pinning has to re-derive before the transaction closes, or the incident
    # sits with no leader until the next crew change.
    if update_data.get("is_leader") is False:
        await db.flush()
        await sync_auto_leader(db, assignment.incident_id)

    await db.flush()
    await db.refresh(assignment)
    return schemas.AssignmentResponse.model_validate(assignment)


async def unassign_resource(
    db: AsyncSession,
    assignment_id: uuid.UUID,
    current_user: User | None,
    request: Request | None,
    *,
    incident_id: uuid.UUID,
    stamp_leader_of_record: bool = True,
    key_share: bool = False,
) -> IncidentAssignment | None:
    """
    Release a resource from the incident ``incident_id``; returns the released row.

    Sets ``unassigned_at`` and clears the Einsatzleiter flag. ``None`` when no
    assignment ``assignment_id`` belongs to ``incident_id`` – a stale or mismatched
    id must not release a row on another incident (audit 2026-10, F03); the route
    turns that into its 404. Releasing an already released row of the right
    incident is a no-op: its original release time and audit record survive a retry.

    Locks the incident first, then writes the assignment – the order in
    ``crud/locking.py``, the same one completion takes.

    Flushes only — the CALLER owns the commit. This runs inside larger
    operations (incident completion auto-release); a commit here would let a
    crash mid-completion leave status=complete with crew still assigned and
    no StatusTransition/audit row (audit H3).

    ``stamp_leader_of_record=False`` is for the bulk release only — see
    ``auto_release_incident_resources``. A single release IS a leader change
    (the EL drives off, the next person takes over) and must move the record.

    ``key_share``: the card FOR NO KEY UPDATE – the caller holds the numbering lock, whose
    waiters may key-share the card (``crud/locking.py``).
    """
    await db.execute(select(Incident.id).where(Incident.id == incident_id).with_for_update(key_share=key_share))
    assignment = await db.scalar(
        select(IncidentAssignment)
        .where(
            IncidentAssignment.id == assignment_id,
            IncidentAssignment.incident_id == incident_id,
        )
        .execution_options(populate_existing=True)
    )

    if assignment is None or assignment.unassigned_at is not None:
        return assignment

    # Mark unassigned. The Einsatzleiter flag goes with it: the index only
    # counts active rows, so a released row keeping `is_leader` is legal — but
    # `/participants` ORs the flag across a resource's rows, and completion
    # releases the crew ONE AT A TIME, each release promoting the next person.
    # Left alone, an incident finishes with every single person on it flagged as
    # having led it, which is exactly the record "Bisher im Einsatz" is there to
    # get right.
    assignment.unassigned_at = datetime.now(UTC)
    assignment.is_leader = False

    # Note: We no longer update resource base status - assignment is tracked via incident_assignments table

    # Log unassignment
    await log_action(
        db=db,
        action_type="unassign",
        resource_type=f"{assignment.resource_type}_assignment",
        resource_id=assignment.id,
        user=current_user,
        request=request,
    )

    await db.flush()

    # Releasing the leader must hand the role on, not leave the incident without
    # one — unless an operator picked deliberately, in which case it stays gone
    # until they pick again.
    if assignment.resource_type == "personnel":
        await sync_auto_leader(db, assignment.incident_id, stamp_leader_of_record=stamp_leader_of_record)

    return assignment


class MaterialCollectRefusedError(Exception):
    """«Abgeholt» or its undo cannot run on this row now; ``str()`` is the German reason (409)."""


async def _lock_material_assignment(
    db: AsyncSession, incident_id: uuid.UUID, assignment_id: uuid.UUID
) -> tuple[Incident, IncidentAssignment | IncidentGroupAssignment, Material | None] | None:
    """The material assignment ``assignment_id`` with the Einsatz ``incident_id`` the Restliste
    names it at and its (locked) material, locked in the order of ``crud/locking.py``: the
    Auftrag, the Einsatz, then the material row. The assignment is the Einsatz's own or an
    live Auftrag's in the same Ereignis – whether its unit was left at THIS stop is
    ``_still_left_on_site``. None when there is no such row. The material is None when its row is
    gone (purged)."""
    group_id = await db.scalar(
        select(IncidentGroupAssignment.incident_group_id).where(IncidentGroupAssignment.id == assignment_id)
    )
    incident = await lock_incident_with_group(db, incident_id, (group_id,))
    if incident is None:
        return None
    assignment: IncidentAssignment | IncidentGroupAssignment | None
    if group_id is not None:
        assignment = await db.scalar(
            select(IncidentGroupAssignment)
            .join(IncidentGroup, IncidentGroup.id == IncidentGroupAssignment.incident_group_id)
            .where(
                IncidentGroupAssignment.id == assignment_id,
                IncidentGroup.event_id == incident.event_id,
                IncidentGroup.deleted_at.is_(None),
            )
            .execution_options(populate_existing=True)
        )
    else:
        assignment = await db.scalar(
            select(IncidentAssignment)
            .where(IncidentAssignment.id == assignment_id, IncidentAssignment.incident_id == incident_id)
            .execution_options(populate_existing=True)
        )
    if assignment is None or assignment.resource_type != "material":
        return None
    material = await lock_resource(db, "material", assignment.resource_id)
    return incident, assignment, material


async def _still_left_on_site(
    db: AsyncSession,
    incident: Incident,
    assignment: IncidentAssignment | IncidentGroupAssignment,
    material: Material | None,
) -> bool:
    """The Restliste's test for this one open row (``crud/feld/material.event_restliste``):
    the card is on the board, the unit exists and is no consumable, and the FILED rapport
    still marks this assignment «vor Ort verblieben» – read fresh, so an amendment the crew
    filed after the operator opened the confirm counts."""
    if incident.deleted_at is not None or material is None or material.consumable:
        return False
    report = await db.scalar(
        select(SchadenplatzReport)
        .where(SchadenplatzReport.incident_id == incident.id)
        .execution_options(populate_existing=True)
    )
    return assignment.id in left_on_site_assignment_ids(report)


async def _collection_recorded(
    db: AsyncSession, incident_id: uuid.UUID, assignment_id: uuid.UUID, released_at: datetime
) -> bool:
    """True when ``collect_material`` recorded THIS release: a ``material_collected`` audit row
    of the incident names the assignment and exactly ``released_at``. The audit row is the
    collection's provenance – a regular release also stamps ``unassigned_at`` (and the
    participants API shows it), so the time alone proves nothing. Audit rows survive a purge."""
    records = await db.scalars(
        select(AuditLog.changes_json).where(
            AuditLog.action_type == "material_collected",
            AuditLog.resource_type == "incident",
            AuditLog.resource_id == incident_id,
            AuditLog.changes_json["assignment_id"].astext == str(assignment_id),
        )
    )
    for changes in records:
        recorded = (changes or {}).get("released_at")
        if isinstance(recorded, str) and datetime.fromisoformat(recorded) == released_at:
            return True
    return False


async def collect_material(
    db: AsyncSession,
    *,
    incident_id: uuid.UUID,
    assignment_id: uuid.UUID,
    current_user: User,
    request: Request | None,
) -> datetime | None:
    """«Abgeholt – freigeben» from the «Gerät vor Ort» roll-up (owner pick 6A, 24.11.2026).

    Releases exactly this material assignment and records the collection as a field fact
    (audit ``material_collected`` → journal and Chronik: «Abgeholt: Tauchpumpe»), with the
    release time in it. Returns that time – the undo's token: ``undo_collect_material`` only
    reverses a release that carries it AND that this audit row names. None when the row is no material assignment of the incident (404).
    Refused (409) when it is already released – somebody else took it back first, and a
    second «abgeholt» line would lie – or when the Restliste no longer lists it (the crew
    amended the rapport, so the unit is not «vor Ort» any more). Flushes only; the request
    commits.
    """
    locked = await _lock_material_assignment(db, incident_id, assignment_id)
    if locked is None:
        return None
    incident, assignment, material = locked
    if assignment.unassigned_at is not None:
        raise MaterialCollectRefusedError("Dieses Material ist schon freigegeben.")
    if not await _still_left_on_site(db, incident, assignment, material):
        raise MaterialCollectRefusedError("Laut Rapport ist dieses Material nicht mehr vor Ort.")
    if isinstance(assignment, IncidentGroupAssignment):
        from .group_assignments import unassign_group_resource  # that module imports this one

        await unassign_group_resource(db, assignment.incident_group_id, assignment_id, current_user, request)
    else:
        await unassign_resource(db, assignment_id, current_user, request, incident_id=incident_id)
    released_at = assignment.unassigned_at
    if released_at is None:  # unassign_resource stamps it; this is for the type checker
        raise MaterialCollectRefusedError("Dieses Material ist schon freigegeben.")
    await log_action(
        db=db,
        action_type="material_collected",
        resource_type="incident",
        resource_id=incident_id,
        user=current_user,
        changes={
            "assignment_id": str(assignment_id),
            "released_at": released_at.isoformat(),
            "material_name": material.name if material else None,
            "source": "kp",
        },
        request=request,
    )
    await db.flush()
    return released_at


async def undo_collect_material(
    db: AsyncSession,
    *,
    incident_id: uuid.UUID,
    assignment_id: uuid.UUID,
    released_at: datetime,
    current_user: User,
    request: Request | None,
) -> IncidentAssignment | IncidentGroupAssignment | None:
    """The undo of ``collect_material``: re-opens the SAME row (``unassigned_at`` back to NULL).

    The same row, not a new assignment: the Schadenplatz-Rapport names this assignment as
    left on site, and the Restliste finds the unit only through it. Like the completion undo
    (``restore_released_assignments``) it is an internal re-opener, so it skips
    ``ensure_assignable`` (the Einsatz is usually closed). Under the material's row lock,
    which every assignment and lifecycle writer takes, it refuses (409):

    * unless the row's current release IS the collection: ``released_at`` is the row's
      ``unassigned_at`` and a ``material_collected`` record names it
      (``_collection_recorded``). A regular release, a row already re-opened, or a later
      release of the same row after an undo do not match;
    * when the unit is archived or gone – also when a purge took the row with it but the
      collection record is still there (409, not 404: the undo existed, it is just too late);
    * when the Restliste would no longer list the row (``_still_left_on_site``: Einsatz
      deleted, or the crew cleared «vor Ort verblieben» after the collection);
    * when the unit has since gone onto another Einsatz or an Auftrag.

    Records ``material_collected_cleared``. Flushes only.
    """
    locked = await _lock_material_assignment(db, incident_id, assignment_id)
    if locked is None:
        if await _collection_recorded(db, incident_id, assignment_id, released_at):
            raise MaterialCollectRefusedError("Das Material ist archiviert oder gelöscht.")
        return None
    incident, assignment, material = locked
    if assignment.unassigned_at != released_at or not await _collection_recorded(
        db, incident_id, assignment_id, released_at
    ):
        raise MaterialCollectRefusedError("Diese Freigabe war kein «Abgeholt» – nichts zurückzunehmen.")
    if material is None or material.archived_at is not None:
        raise MaterialCollectRefusedError("Das Material ist archiviert oder gelöscht.")
    if not await _still_left_on_site(db, incident, assignment, material):
        raise MaterialCollectRefusedError("Das Material steht nicht mehr auf der Restliste.")
    on_incident = await db.scalar(
        select(IncidentAssignment.id).where(
            IncidentAssignment.resource_type == "material",
            IncidentAssignment.resource_id == material.id,
            IncidentAssignment.unassigned_at.is_(None),
        )
    )
    if on_incident is not None:
        raise MaterialCollectRefusedError("Das Material ist inzwischen einem anderen Einsatz zugewiesen.")
    on_auftrag = await db.scalar(
        select(IncidentGroupAssignment.id).where(
            IncidentGroupAssignment.resource_type == "material",
            IncidentGroupAssignment.resource_id == material.id,
            IncidentGroupAssignment.unassigned_at.is_(None),
        )
    )
    if on_auftrag is not None:
        raise MaterialCollectRefusedError("Das Material ist inzwischen einem Auftrag zugewiesen.")
    assignment.unassigned_at = None
    await log_action(
        db=db,
        action_type="material_collected_cleared",
        resource_type="incident",
        resource_id=incident_id,
        user=current_user,
        changes={
            "assignment_id": str(assignment_id),
            "material_name": material.name,
            "source": "kp",
        },
        request=request,
    )
    await db.flush()
    return assignment


# `update_resource_status(db, resource_type, resource_id, new_status)` used to sit
# here and wrote `Vehicle.status` / `Material.status` straight. It is gone rather
# than fixed. Nothing in `app/` ever called it — assignment is tracked in this
# table, which is what the two "we no longer update resource base status" notes
# above mean — and a single setter across all three resource kinds cannot be
# right any more: `status` on a vehicle or a material is now only a legacy mirror
# of `out_of_service_since` (see `crud/materials.apply_out_of_service`), so this
# was a second, unaudited door onto readiness that left the timestamp stale. A
# caller that means readiness wants `apply_out_of_service`; one that means
# deployment wants `assign_resource` / `unassign_resource`.


async def get_incident_assignments(db: AsyncSession, incident_id: uuid.UUID) -> list[IncidentAssignment]:
    """Get all active assignments for an incident."""
    result = await db.execute(
        select(IncidentAssignment)
        .where(
            and_(
                IncidentAssignment.incident_id == incident_id,
                IncidentAssignment.unassigned_at.is_(None),
            )
        )
        .order_by(IncidentAssignment.assigned_at.asc())
    )
    return list(result.scalars().all())


async def get_assignments_by_event(
    db: AsyncSession, event_id: uuid.UUID
) -> dict[uuid.UUID, list[schemas.AssignmentResponse]]:
    """
    Get all active assignments for all incidents in an event.

    Optimizes the frontend by fetching all assignments in one query
    instead of N separate queries (one per incident).

    Returns:
        Dictionary mapping incident_id to list of assignments
    """
    from ..models import Incident

    # Get all incidents for this event
    incidents_query = select(Incident.id).where(
        and_(
            Incident.event_id == event_id,
            Incident.deleted_at.is_(None),
        )
    )
    incidents_result = await db.execute(incidents_query)
    incident_ids = [row[0] for row in incidents_result.all()]

    if not incident_ids:
        return {}

    # Fetch all assignments for these incidents in one query
    assignments_query = (
        select(IncidentAssignment)
        .where(
            and_(
                IncidentAssignment.incident_id.in_(incident_ids),
                IncidentAssignment.unassigned_at.is_(None),
            )
        )
        .order_by(IncidentAssignment.assigned_at.asc())
    )

    result = await db.execute(assignments_query)
    assignments = result.scalars().all()
    not_present = await _not_present(
        db, event_id, {a.resource_id for a in assignments if a.resource_type == "personnel"}
    )
    # The vehicles that broke down in the Übung: the card says «ausgefallen (Übung)».
    broken_down = await assignments_with_fact(db, incident_ids, "vehicle_down")

    # Group by incident_id
    assignments_by_incident: dict[uuid.UUID, list[schemas.AssignmentResponse]] = {}
    for assignment in assignments:
        row = schemas.AssignmentResponse.model_validate(assignment)
        if assignment.resource_type == "personnel":
            row.not_present = not_present.get(assignment.resource_id)
        row.down_in_exercise = assignment.id in broken_down
        assignments_by_incident.setdefault(assignment.incident_id, []).append(row)

    return assignments_by_incident


async def _not_present(
    db: AsyncSession, event_id: uuid.UUID, personnel_ids: set[uuid.UUID]
) -> dict[uuid.UUID, schemas.NotPresent]:
    """Of these assigned people, who is not checked in at the Ereignis – with the departure of
    somebody who went home. A check-out keeps the assignment on purpose (kp-rueck-8); the card
    shows it so the desk releases it."""
    if not personnel_ids:
        return {}
    rows = await db.execute(
        select(Personnel.id, Personnel.name, EventAttendance.checked_in, EventAttendance.checked_out_at)
        .outerjoin(
            EventAttendance,
            and_(EventAttendance.personnel_id == Personnel.id, EventAttendance.event_id == event_id),
        )
        .where(Personnel.id.in_(personnel_ids))
    )
    return {
        person_id: schemas.NotPresent(name=name, checked_out_at=checked_out_at)
        for person_id, name, checked_in, checked_out_at in rows.all()
        if not checked_in
    }


async def auto_release_incident_resources(
    db: AsyncSession,
    incident_id: uuid.UUID,
    current_user: User,
    request: Request | None,
    exclude_materials: bool = True,
) -> list[dict[str, Any]]:
    """
    Automatically release resources when incident completed.

    Called when incident status moves to 'complete'.

    Args:
        db: Database session
        incident_id: ID of the incident
        current_user: User performing the action
        request: HTTP request for audit logging
        exclude_materials: If True, only release personnel and vehicles (keep materials assigned)
                          Default: True (materials may be left on site)

    Returns the rows it closed, in the shape ``StatusTransition.released_assignments_json``
    stores — the completing caller stamps them on the transition so that reopening
    the incident can undo exactly this release and nothing else.

    Freezes the Einsatzleiter of record FIRST, then releases with the stamp
    switched off. Both halves matter:

    * The crew leaves one row at a time and every release promotes whoever is
      still there, so a stamping cascade would walk the record through the whole
      crew and leave it on whoever happened to go last. That is the same bug the
      comment in ``unassign_resource`` describes, one level up.
    * Nothing else can answer the question afterwards: the flag is gone from
      every row by the time this returns.

    The guard lives here rather than at the call sites so a future bulk-release
    caller cannot forget it — this function *is* "the crew is done here", and a
    bulk release is never a leader decision.
    """
    incident = (await db.execute(select(Incident).where(Incident.id == incident_id))).scalar_one_or_none()
    if incident is not None:
        active_leader_id = await db.scalar(
            select(IncidentAssignment.resource_id).where(
                IncidentAssignment.incident_id == incident_id,
                IncidentAssignment.resource_type == "personnel",
                IncidentAssignment.unassigned_at.is_(None),
                IncidentAssignment.is_leader.is_(True),
            )
        )
        # Only ever overwritten by a real answer: an incident finishing with
        # nobody flagged keeps whatever the last genuine choice was.
        if active_leader_id is not None:
            incident.leader_personnel_id = active_leader_id
            await db.flush()

    assignments = await get_incident_assignments(db, incident_id)

    released: list[dict[str, Any]] = []
    for assignment in assignments:
        # Skip materials if exclude_materials is True
        if exclude_materials and assignment.resource_type == "material":
            continue

        # Read the flag BEFORE the release clears it — restoring a crew without
        # its Einsatzleiter puts the card back minus the one thing the operator
        # is most likely to look for.
        was_leader = assignment.is_leader
        if await unassign_resource(
            db, assignment.id, current_user, request, incident_id=incident_id, stamp_leader_of_record=False
        ):
            released.append({"kind": "incident", "id": str(assignment.id), "was_leader": was_leader})

    return released


@dataclass(frozen=True)
class LeftElsewhere:
    """A released resource a reopen left where it is now. ``holder``: the Einsatz or Auftrag of
    this Ereignis that has it; None when it is Jetzt only outside this Ereignis."""

    resource_type: str
    resource_id: uuid.UUID
    holder: JetztHolder | None


async def restore_released_assignments(
    db: AsyncSession,
    entries: list[Any] | None,
    event_id: uuid.UUID,
    current_user: User | None,
    request: Request | None,
    own_group_id: uuid.UUID | None = None,
    kept: list[LeftElsewhere] | None = None,
) -> int:
    """Undo the release a completion performed — the other half of the record above.

    Re-opens the listed rows (``unassigned_at`` back to NULL) and gives the
    Einsatzleiter flag back to whoever carried it. Flushes only; the caller owns
    the commit, so the reopen and the restore land in one transaction and a crash
    between them is impossible.

    A row is skipped when the resource has since been assigned somewhere else: on
    another incident, or on an Auftrag of this Ereignis (Astra hunt 2026-12-12,
    kp-rueck-3 – the TLF released by A's last stop and sent to B came back to A too).
    An undo seconds after the completion finds nothing reassigned and restores
    everything; a reopen an hour later must not silently put a person back on two
    incidents at once behind the operator's back. The skip is deliberate; the reopen
    names what stayed where (``kept``, the board's toast). The caller holds the resource locks (`_undo_completion_release`).
    ``own_group_id``: the reopened card's Auftrag. Its row is the mirror of the card's own row
    (the Auftrag keeps it while another stop is open), not somewhere else. ``kept`` collects
    each skipped resource with where it is, so the reopen can say so (the board's toast).

    Only ``kind == "incident"`` entries are this module's business; the Auftrag's
    shared rows live in another table and are restored by the group twin.

    Returns the number of rows restored.
    """
    wanted = parse_released_entries(entries, "incident")
    if not wanted:
        return 0

    result = await db.execute(select(IncidentAssignment).where(IncidentAssignment.id.in_(wanted)))
    rows = list(result.scalars().all())

    restored = 0
    touched_incident_ids: set[uuid.UUID] = set()
    for assignment in rows:
        if assignment.unassigned_at is None:
            continue  # already active — nothing to undo
        if not await resource_exists(db, assignment.resource_type, assignment.resource_id):
            continue  # deleted since: nobody to put back, nobody to name
        holders = await holders_elsewhere(
            db, event_id, assignment.resource_type, assignment.resource_id, except_group_id=own_group_id
        )
        if holders or await held_elsewhere(
            db,
            event_id,
            assignment.resource_type,
            assignment.resource_id,
            except_incident_id=assignment.incident_id,
            except_group_id=own_group_id,
            reko_holds=True,
        ):
            if kept is not None:
                kept.append(
                    LeftElsewhere(assignment.resource_type, assignment.resource_id, holders[0] if holders else None)
                )
            continue
        assignment.unassigned_at = None
        assignment.is_leader = False  # claimed below, once the incident is known to be free
        restored += 1
        touched_incident_ids.add(assignment.incident_id)
        await log_action(
            db=db,
            action_type="assign",
            resource_type=f"{assignment.resource_type}_assignment",
            resource_id=assignment.id,
            user=current_user,
            changes={"reason": "completion_undone"},
            request=request,
        )

    if not restored:
        return 0
    await db.flush()

    # Give the pin back — but never to a second holder. Somebody may have been
    # assigned and promoted while the incident sat in Abgeschlossen; the partial
    # unique index would reject the row and, worse, an operator's deliberate pick
    # must not lose to an undo.
    for incident_id in touched_incident_ids:
        existing_leader = await db.scalar(
            select(IncidentAssignment.id).where(
                IncidentAssignment.incident_id == incident_id,
                IncidentAssignment.resource_type == "personnel",
                IncidentAssignment.unassigned_at.is_(None),
                IncidentAssignment.is_leader.is_(True),
            )
        )
        if existing_leader is not None:
            continue
        former_leader = next(
            (
                assignment
                for assignment in rows
                if assignment.incident_id == incident_id
                and assignment.unassigned_at is None
                and assignment.resource_type == "personnel"
                and wanted.get(assignment.id)
            ),
            None,
        )
        if former_leader is not None:
            former_leader.is_leader = True
        else:
            # The EL is on another incident now — derive one from who did come
            # back rather than showing a crew with nobody in charge. Stamping is
            # off: the completion already froze the leader of record, and this is
            # not a fresh human decision.
            await sync_auto_leader(db, incident_id, stamp_leader_of_record=False)

    await db.flush()
    return restored


_RESOURCE_MODELS: dict[str, type[Personnel] | type[Vehicle] | type[Material]] = {
    "personnel": Personnel,
    "vehicle": Vehicle,
    "material": Material,
}


async def resource_exists(db: AsyncSession, resource_type: str, resource_id: uuid.UUID) -> bool:
    """Whether the person, vehicle or material still exists (deletion is permanent)."""
    model = _RESOURCE_MODELS.get(resource_type)
    return model is not None and await db.scalar(select(model.id).where(model.id == resource_id)) is not None


async def held_elsewhere(
    db: AsyncSession,
    event_id: uuid.UUID,
    resource_type: str,
    resource_id: uuid.UUID,
    *,
    except_incident_id: uuid.UUID | None,
    except_group_id: uuid.UUID | None,
    reko_holds: bool,
) -> bool:
    """Whether a reopen must leave this resource off: active on any Einsatz or Auftrag, in any
    Ereignis, other than the reopened card and its Auftrag. `holders_elsewhere` names the holder in
    this Ereignis; this also sees the others – an archived one included, since unarchiving it would
    put the resource on two cards. A deleted card or Auftrag holds nothing. ``reko_holds``: whether
    a Reko row counts (#491's rules: it does for the card's own crew, not for the Auftrag's squad,
    which serves alongside a Reko)."""
    on_incident = (
        select(IncidentAssignment.id)
        .join(Incident, Incident.id == IncidentAssignment.incident_id)
        .where(
            IncidentAssignment.resource_type == resource_type,
            IncidentAssignment.resource_id == resource_id,
            IncidentAssignment.unassigned_at.is_(None),
            Incident.deleted_at.is_(None),
        )
    )
    if not reko_holds:
        on_incident = on_incident.where(IncidentAssignment.purpose != "reko")
    if except_incident_id is not None:
        on_incident = on_incident.where(IncidentAssignment.incident_id != except_incident_id)
    on_group = (
        select(IncidentGroupAssignment.id)
        .join(IncidentGroup, IncidentGroup.id == IncidentGroupAssignment.incident_group_id)
        .where(
            IncidentGroupAssignment.resource_type == resource_type,
            IncidentGroupAssignment.resource_id == resource_id,
            IncidentGroupAssignment.unassigned_at.is_(None),
            IncidentGroup.deleted_at.is_(None),
        )
    )
    if except_group_id is not None:
        on_group = on_group.where(IncidentGroupAssignment.incident_group_id != except_group_id)
    return (await db.scalar(on_incident.limit(1))) is not None or (await db.scalar(on_group.limit(1))) is not None


async def holders_elsewhere(
    db: AsyncSession,
    event_id: uuid.UUID,
    resource_type: str,
    resource_id: uuid.UUID,
    except_incident_id: uuid.UUID | None = None,
    except_group_id: uuid.UUID | None = None,
) -> list[JetztHolder]:
    """Where a reopen must leave this resource: every Einsatz or Auftrag of the Ereignis it is
    Jetzt on (`jetzt_holders`, Reko rows excluded as everywhere) other than
    ``except_incident_id`` – the reopened card, whose own rows were just put back – and
    ``except_group_id`` – the reopened card's own Auftrag. Empty: it may come back."""
    holders = (await jetzt_holders(db, event_id, resource_type, [resource_id]))[resource_id]
    return [
        h
        for h in holders
        if not (h.kind == "incident" and h.holder_id == except_incident_id)
        and not (h.kind == "group" and h.holder_id == except_group_id)
    ]


async def _ensure_held_only_by(
    db: AsyncSession,
    resources: dict[tuple[str, uuid.UUID], AssignableResource],
    event_id: uuid.UUID,
    holder_ids: set[uuid.UUID],
) -> None:
    """A single-row move («Jetzt verschieben») leaves nothing behind on a third holder: a
    resource Jetzt on another Einsatz or an Auftrag as well (a `/feld` takeover mirrored it while
    the prompt was open) is refused like an assign (``resource_busy``), not moved onto two.
    The caller holds the resource locks."""
    for (resource_type, resource_id), resource in resources.items():
        if never_binds(resource):
            continue
        holders = (await jetzt_holders(db, event_id, resource_type, [resource_id]))[resource_id]
        others = [h.label for h in holders if not (h.kind == "incident" and h.holder_id in holder_ids)]
        if others:
            raise DomainError(
                ErrorCode.RESOURCE_BUSY,
                f"Ressource ist schon im Einsatz: {', '.join(others)}",
                params={"holders": ", ".join(others)},
            )


def parse_released_entries(entries: list[Any] | None, kind: str) -> dict[uuid.UUID, bool]:
    """``released_assignments_json`` → ``{assignment_id: was_leader}`` for one kind.

    Tolerant by design: the column is JSONB written by an older release of this
    code as much as by this one, and a row it cannot parse must be skipped rather
    than turn a reopen into a 500.
    """
    parsed: dict[uuid.UUID, bool] = {}
    for entry in entries or []:
        if not isinstance(entry, dict) or entry.get("kind") != kind:
            continue
        try:
            parsed[uuid.UUID(str(entry.get("id")))] = bool(entry.get("was_leader"))
        except (TypeError, ValueError):
            continue
    return parsed


_RESOURCE_TYPE_LABELS = {"personnel": "Person", "vehicle": "Fahrzeug", "material": "Material"}


async def _resolve_resource_label(db: AsyncSession, resource_type: str, resource_id: uuid.UUID) -> str:
    """Human-readable 'Typ Name' for a resource, for user-facing error messages."""
    model: type[Any] | None = {"personnel": Personnel, "vehicle": Vehicle, "material": Material}.get(resource_type)
    type_label = _RESOURCE_TYPE_LABELS.get(resource_type, resource_type)
    if model is None:
        return f"{type_label} {resource_id}"
    result = await db.execute(select(model).where(model.id == resource_id))
    obj = result.scalar_one_or_none()
    return f"{type_label} {obj.name}" if obj is not None else f"{type_label} {resource_id}"


def transfer_changed_error() -> DomainError:
    """The undo of a transfer found its rows changed meanwhile (409) – Einsatz and Auftrag alike."""
    return DomainError(ErrorCode.TRANSFER_CHANGED, "Nicht mehr rückgängig machbar – inzwischen geändert.")


def closed_source_error() -> DomainError:
    """Lead's call on review B (24.11.2026): a closed Einsatz is no transfer source (409).

    Its material left on site would move, and «Rückgängig» could not put it back onto the
    closed Einsatz.
    """
    return DomainError(
        ErrorCode.TRANSFER_SOURCE_CLOSED, "Der Einsatz ist abgeschlossen – seine Ressourcen werden nicht übertragen."
    )


async def _fahrer_rows(
    db: AsyncSession,
    event_id: uuid.UUID,
    moving: list[IncidentAssignment],
    held: list[IncidentAssignment],
    target: list[IncidentAssignment],
) -> list[IncidentAssignment]:
    """«Jetzt verschieben» of a vehicle: the crew row of its Fahrer moves along (sign-off q33,
    13.12.2026) – driving it on the target while still on the old crew was two places at once.
    The rest of the crew stays. A Fahrer who is not on the source crew, or is on the target crew
    already, is left as is. The caller holds the locks of every resource on the source, the
    Fahrer's among them."""
    vehicle_ids = [a.resource_id for a in moving if a.resource_type == "vehicle"]
    if not vehicle_ids:
        return []
    drivers = set(
        (
            await db.scalars(
                select(EventSpecialFunction.personnel_id).where(
                    EventSpecialFunction.event_id == event_id,
                    EventSpecialFunction.function_type == "driver",
                    EventSpecialFunction.vehicle_id.in_(vehicle_ids),
                )
            )
        ).all()
    )
    drivers -= {a.resource_id for a in target if a.resource_type == "personnel"}
    return [a for a in held if a.resource_type == "personnel" and a.resource_id in drivers and a not in moving]


def _incident_not_found() -> DomainError:
    return DomainError(ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND, status_code=404)


async def transfer_assignments(
    db: AsyncSession,
    source_incident_id: uuid.UUID,
    target_incident_id: uuid.UUID,
    current_user: User,
    request: Request | None,
    only_assignment_ids: list[uuid.UUID] | None = None,
    exclusive: bool = False,
) -> dict[str, Any]:
    """
    Transfer all active assignments from source incident to target incident.

    This function:
    1. Gets all active assignments from source incident
    2. Checks for conflicts (resources already assigned to target)
    3. Creates new assignments for target incident
    4. Marks source assignments as unassigned
    5. Logs the transfer action

    Args:
        db: Database session
        source_incident_id: ID of source incident
        target_incident_id: ID of target incident
        current_user: User performing the transfer
        request: HTTP request for audit logging

    Returns:
        Dictionary with:
        - transferred_count: Number of assignments transferred
        - assignment_ids: List of new assignment IDs

    The rows are NEW assignments on the target, so ``ensure_assignable`` applies to
    each resource (a closed or archived target, a vehicle now «nicht einsatzbereit»)
    and refuses the whole transfer. A closed source is refused too (``closed_source_error``).
    Lock order (``crud/locking.py``): both Einsätze
    with their Aufträge, then all resource rows (``lock_resources``) – every resource on the
    source and every person on the target's crew, whom the leader re-derivation may stamp – and
    only then the rows and the Reko roster are read. A moved resource's Danach on the target is
    fulfilled (``fulfil``).

    ``only_assignment_ids`` is the undo of a transfer, or the board's «Jetzt verschieben» of
    one row: exactly those rows move, and only if every one of them is still active on the
    source – an undo is a new write that must still be valid now, so a crew somebody has since
    released or re-sorted stays put.

    ``exclusive`` (the board's «Jetzt verschieben»): also refused when a third Einsatz or
    Auftrag holds a moved resource Jetzt (``resource_busy``) – the move must not leave it on
    two. A transfer and its undo leave such a holder as they found it. A moved vehicle takes
    its Fahrer's crew row along (``_fahrer_rows``); a Fahrer who leads the source drops the role
    there as any moved person does (``sync_auto_leader`` below).

    Raises ``DomainError``: an Einsatz is gone (404), the source is closed or has nothing to
    move, a resource is on the target already, the undo's rows are no longer all there, or
    ``ensure_assignable`` refused a resource (``ResourceNotAssignableError``).
    """
    locked = await lock_incidents_with_groups(db, [source_incident_id, target_incident_id])
    source_incident = locked.get(source_incident_id)
    if source_incident is None:
        raise _incident_not_found()
    if source_incident.status == "complete":
        raise closed_source_error()

    target_incident = locked.get(target_incident_id)
    if target_incident is None or target_incident.deleted_at is not None or target_incident.merged_into_id is not None:
        raise _incident_not_found()

    source_rows = await get_incident_assignments(db, source_incident_id)
    target_assignments = await get_incident_assignments(db, target_incident_id)
    target_event = await db.get(Event, target_incident.event_id)
    if target_event is None:
        raise _incident_not_found()

    # Every resource on the source and the target's crew, locked in the global order before any
    # of them is checked: `sync_auto_leader` below stamps a staying person as leader (a foreign
    # key on their row), and a role granted meanwhile (Reko) is written under the person lock –
    # so the roster below is read after it (Sol review).
    resources = await lock_resources(
        db,
        [
            *((a.resource_type, a.resource_id) for a in source_rows),
            *(("personnel", a.resource_id) for a in target_assignments if a.resource_type == "personnel"),
        ],
    )

    # Exclude reko personnel: a reko person is stored as a normal personnel
    # IncidentAssignment, but their reko role belongs to the event (not the incident).
    # They must neither be transferred nor block the transfer as a conflict.
    reko_result = await db.execute(
        select(EventSpecialFunction.personnel_id).where(
            and_(
                EventSpecialFunction.event_id == source_incident.event_id,
                EventSpecialFunction.function_type == "reko",
            )
        )
    )
    reko_personnel_ids = set(reko_result.scalars().all())
    source_assignments = [
        a for a in source_rows if not (a.resource_type == "personnel" and a.resource_id in reko_personnel_ids)
    ]

    if only_assignment_ids is not None:
        # Named rows (the board's «Jetzt verschieben», an undo) move only if every one is still
        # there; `exclusive` (the board) also refuses a resource a third holder has Jetzt.
        wanted = set(only_assignment_ids)
        held = source_assignments
        source_assignments = [a for a in held if a.id in wanted]
        if len(source_assignments) != len(wanted):
            raise transfer_changed_error()
        if exclusive:
            # After the named rows: the board reads the vehicle's new row as the first id.
            source_assignments += await _fahrer_rows(
                db, source_incident.event_id, source_assignments, held, target_assignments
            )

    if not source_assignments:
        raise DomainError(ErrorCode.TRANSFER_NOTHING, "Der Einsatz hat keine aktiven Ressourcen zum Übertragen.")

    # Check for conflicts - resources already assigned to target
    target_resources = {(a.resource_type, a.resource_id) for a in target_assignments}

    conflicts = []
    for assignment in source_assignments:
        resource_key = (assignment.resource_type, assignment.resource_id)
        if resource_key in target_resources:
            conflicts.append(await _resolve_resource_label(db, assignment.resource_type, assignment.resource_id))

    if conflicts:
        names = ", ".join(conflicts)
        raise DomainError(
            ErrorCode.TRANSFER_CONFLICT,
            f"Übertragen nicht möglich – im Ziel-Einsatz bereits zugewiesen: {names}",
            params={"names": names},
        )

    moved_keys = [(a.resource_type, a.resource_id) for a in source_assignments]
    # A row pointing at a deleted resource is absent here and moves as it is.
    moved = {key: resources[key] for key in moved_keys if key in resources}
    for resource in moved.values():
        ensure_assignable(resource, event=target_event, incident=target_incident)
        await ensure_not_down_in_exercise(db, resource, target_event)
    if exclusive:
        await _ensure_held_only_by(db, moved, target_event.id, {source_incident_id, target_incident_id})

    # Transfer assignments
    new_assignment_ids = []

    for assignment in source_assignments:
        # Create new assignment for target
        new_assignment = IncidentAssignment(
            incident_id=target_incident_id,
            resource_type=assignment.resource_type,
            resource_id=assignment.resource_id,
            assigned_by=current_user.id,
        )
        db.add(new_assignment)
        await db.flush()
        new_assignment_ids.append(new_assignment.id)
        # Jetzt on the target now: its Danach there is done, as after an assign (Sol review).
        await fulfil(db, assignment.resource_type, assignment.resource_id, incident_id=target_incident_id)

        # Mark old assignment as unassigned (same reasoning as unassign_resource:
        # the role does not travel on a released row).
        assignment.unassigned_at = datetime.now(UTC)
        assignment.is_leader = False

    # Log transfer action
    await log_action(
        db=db,
        action_type="assignments_transferred",
        resource_type="incident",
        resource_id=source_incident_id,
        user=current_user,
        changes={
            "source_incident_id": str(source_incident_id),
            "target_incident_id": str(target_incident_id),
            "count": len(new_assignment_ids),
            "assignment_ids": [str(aid) for aid in new_assignment_ids],
        },
        request=request,
    )

    # Both incidents changed crew, so both need their Einsatzleiter re-derived:
    # the source just lost its leader with the rest of its people, and the
    # target's new rows arrived with the flag defaulted to false. Without this a
    # transferred crew has nobody leading it until the next unrelated assign.
    await db.flush()
    await sync_auto_leader(db, source_incident_id)
    await sync_auto_leader(db, target_incident_id)

    await db.flush()

    return {
        "transferred_count": len(new_assignment_ids),
        "assignment_ids": new_assignment_ids,
    }


def leader_rank(person: Personnel) -> int:
    """Lower is more senior. Unknown roles sort last but still ahead of nothing.

    An explicit non-zero ``Personnel.role_sort_order`` wins. It is 0 for everyone on most
    stations (set by the importer or in Einstellungen), so the Grad's tier
    (``services.ranks``) stands in: without it the "highest ranking person" rule silently
    decays into "whoever was assigned first", which looks like a bug the first time an
    Offizier joins a crew and stays unmarked.
    """
    if person.role_sort_order:
        return person.role_sort_order
    return rank_tier(person.role) or 99


async def _reko_personnel_ids(db: AsyncSession, event_id: uuid.UUID | None) -> set[uuid.UUID]:
    """Personnel holding the Reko function for an event."""
    if event_id is None:
        return set()
    rows = await db.execute(
        select(EventSpecialFunction.personnel_id).where(
            EventSpecialFunction.event_id == event_id,
            EventSpecialFunction.function_type == "reko",
        )
    )
    return {row[0] for row in rows.all()}


async def sync_auto_leader(
    db: AsyncSession,
    incident_id: uuid.UUID,
    *,
    stamp_leader_of_record: bool = True,
) -> None:
    """Keep the Einsatzleiter on the highest-ranking person present.

    An incident that nobody has explicitly assigned a leader to still has one in
    practice — whoever outranks the rest of the crew. Leaving `is_leader` unset
    until someone remembers to click means the Funkspruch and the printed slip
    go out with no EL at all, which is the case where naming one matters most.

    So the role is derived on every crew change: highest rank wins
    (``Personnel.role_sort_order``, lower = more senior), earliest assigned
    breaks a tie. The moment an operator picks someone by hand,
    ``Incident.leader_manual`` is set and this stops touching it — a human
    decision must not be undone by the next person to arrive.

    Every pick here is a genuine one — somebody joined, somebody left, a pin was
    handed back — so it also stamps ``Incident.leader_personnel_id``, the leader
    of record that outlives the assignment rows. Stamping is the DEFAULT on
    purpose: a call site added later gets the right behaviour without knowing
    this exists, and the one exception (the completion cascade, which walks the
    whole crew and would end on whoever left last) opts out explicitly in
    ``auto_release_incident_resources``. Do not invert this.

    A pick with no candidates never clears the record: an incident whose crew
    has all gone home still had a leader.

    Flushes only; the caller owns the transaction.
    """
    incident = (await db.execute(select(Incident).where(Incident.id == incident_id))).scalar_one_or_none()
    if incident is None or incident.leader_manual:
        return

    # Reko personnel are excluded: they are on reconnaissance, not crew — the
    # board, the print slip and the WhatsApp text all already treat them as a
    # separate role, and an incident whose only assignment is its Reko has no
    # Einsatzleiter yet rather than one who is out looking at it.
    reko_ids = await _reko_personnel_ids(db, incident.event_id)

    rows = [
        row
        for row in (
            await db.execute(
                select(IncidentAssignment, Personnel)
                .join(Personnel, Personnel.id == IncidentAssignment.resource_id)
                .where(
                    IncidentAssignment.incident_id == incident_id,
                    IncidentAssignment.resource_type == "personnel",
                    IncidentAssignment.unassigned_at.is_(None),
                )
                .order_by(IncidentAssignment.assigned_at.asc())
            )
        ).all()
        if row[1].id not in reko_ids
    ]

    # Sorted in Python, not SQL: the rank fallback above cannot be expressed as
    # a column, and a crew is a handful of rows.
    rows.sort(key=lambda row: (leader_rank(row[1]), row[0].assigned_at))
    winner = rows[0][0] if rows else None

    # Clear across ALL active personnel rows, not just the candidates: someone
    # who has since become the Reko must not keep a stale marker.
    await db.execute(
        update_stmt(IncidentAssignment)
        .where(
            IncidentAssignment.incident_id == incident_id,
            IncidentAssignment.resource_type == "personnel",
            IncidentAssignment.unassigned_at.is_(None),
        )
        .values(is_leader=False)
    )
    if winner is not None:
        winner.is_leader = True
        if stamp_leader_of_record:
            incident.leader_personnel_id = winner.resource_id

    await db.flush()
