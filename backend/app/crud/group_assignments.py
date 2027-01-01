"""Auftrag (incident group)-level resource assignment CRUD operations.

Resources assigned here belong to the Auftrag itself and are shared across all of
its stops — including when the Auftrag currently has zero stops. Mirrors the
per-incident ``assignments`` CRUD: cross-incident/cross-group conflicts are
allowed (warned in the UI, never hard-blocked); only an exact duplicate ACTIVE
row on the same Auftrag is rejected.
"""

import uuid
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any

from fastapi import Request
from sqlalchemy import and_, func, select
from sqlalchemy import update as sa_update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from .. import schemas
from ..models import (
    Event,
    Incident,
    IncidentAssignment,
    IncidentGroup,
    IncidentGroupAssignment,
    Material,
    Personnel,
    User,
    Vehicle,
)
from ..services.audit import log_action
from ..utils.error_codes import DomainError, ErrorCode
from ..utils.errors import ErrorMessages
from .assignments import (
    _reko_personnel_ids,
    check_in_assignee,
    ensure_assignable,
    ensure_not_down_in_exercise,
    leader_not_personnel_error,
    leader_rank,
    open_event_for_check_in,
    released_error,
)
from .locking import lock_groups, lock_resource
from .planned_assignments import ensure_not_busy, fulfil

if TYPE_CHECKING:
    from .assignments import LeftElsewhere


async def mirror_to_auftrag(
    db: AsyncSession, group_id: uuid.UUID, *incident_ids: uuid.UUID
) -> list[IncidentGroupAssignment]:
    """Give the route everything its Schadenplätze already have; returns the new rows.

    Used by `/feld` «Wir übernehmen» (``crud/feld/melden.py``), which leaves the stop
    rows in place, and by «Übertragen» onto an Auftrag (``groups.transfer_to_auftrag``),
    which then releases them. A resource the Auftrag already holds is skipped. The
    caller holds the Auftrag lock and flushes.

    **Mirrored, not moved.** Releasing the incident-level rows would be the
    tidier data model and is what "lift to the route" sounds like, but it means
    releasing a crew from a job they are standing on — which runs the completion
    cascade, re-derives the Einsatzleiter and briefly frees the resource in the
    board's conflict model, all while somebody is holding a hose. The payload
    builder already expects a resource to exist at both levels and resolves it
    ("a direct incident assignment wins"), so the safe direction is to add.

    **Everything, not just the crew.** `purpose == 'crew'` is not a filter on
    people: vehicles and material carry that default too (see `models.py`), and
    only a Reko auftrag is excluded — it belongs to the Schadenplatz it was
    given for, not to a route somebody later built around it. So a squad that
    takes a second job on arrives there with the pump and the TLF as well.

    Takes several incidents because a route's resources can sit on any of its
    stops: appending a stop to an existing Auftrag mirrors from all of them, so
    the new stop inherits the whole squad rather than whichever stop the
    reporter happened to be standing on.

    **At most one Einsatzleiter survives the copy.** A route allows exactly one
    (`uq_group_assignments_single_leader`), while each stop has its own — so
    mirroring two stops that each name a leader would otherwise raise on the
    index. The first one seen in assignment order keeps the badge; the others
    come along as ordinary crew, which is what a squad merging two jobs looks
    like anyway.
    """
    if not incident_ids:
        return []
    existing = await db.execute(
        select(
            IncidentGroupAssignment.resource_type,
            IncidentGroupAssignment.resource_id,
            IncidentGroupAssignment.is_leader,
        ).where(
            IncidentGroupAssignment.incident_group_id == group_id,
            IncidentGroupAssignment.unassigned_at.is_(None),
        )
    )
    already: set[tuple[str, uuid.UUID]] = set()
    has_leader = False
    for resource_type, resource_id, is_leader in existing.all():
        already.add((resource_type, resource_id))
        has_leader = has_leader or is_leader

    rows = await db.execute(
        select(IncidentAssignment)
        .where(
            IncidentAssignment.incident_id.in_(incident_ids),
            IncidentAssignment.unassigned_at.is_(None),
            IncidentAssignment.purpose == "crew",
        )
        .order_by(IncidentAssignment.assigned_at)
    )
    created: list[IncidentGroupAssignment] = []
    for assignment in rows.scalars().all():
        key = (assignment.resource_type, assignment.resource_id)
        if key in already:
            continue
        # Within this batch too: two stops of one route can each carry the same
        # pump, and the partial unique index would refuse the second copy.
        already.add(key)
        leads = assignment.is_leader and not has_leader
        has_leader = has_leader or leads
        # No `ensure_assignable`: the resource is already on the stop, this only
        # mirrors it up – refusing a now out-of-service pump would split the squad.
        mirrored = IncidentGroupAssignment(
            incident_group_id=group_id,
            resource_type=assignment.resource_type,
            resource_id=assignment.resource_id,
            is_leader=leads,
            driver_stay=assignment.driver_stay,
        )
        db.add(mirrored)
        created.append(mirrored)
    return created


async def auftrag_is_closed(db: AsyncSession, group_id: uuid.UUID) -> bool:
    """Whether every stop of this Auftrag is closed – then it takes no new assignment.

    An Auftrag has no closed state of its own (progress is derived from its stops). One
    with no stop yet is open: a squad is often put on a route before it has a stop.
    """
    statuses = (
        await db.scalars(select(Incident.status).where(Incident.group_id == group_id, Incident.deleted_at.is_(None)))
    ).all()
    return bool(statuses) and all(status == "complete" for status in statuses)


async def assign_group_resource(
    db: AsyncSession,
    group_id: uuid.UUID,
    resource_type: str,  # 'personnel', 'vehicle', 'material'
    resource_id: uuid.UUID,
    current_user: User,
    request: Request,
    *,
    exclusive: bool = False,
    check_in: bool = False,
) -> IncidentGroupAssignment:
    """Assign a resource to an Auftrag with transaction isolation.

    ``check_in``: as in ``assignments.assign_resource`` – a person who is not checked in is
    checked in with the assignment.

    ``exclusive``: as in ``assignments.assign_resource`` – the board refuses a resource that is
    Jetzt elsewhere (owner pick 2B). A Danach of the resource on this Auftrag is fulfilled.

    Locks the Auftrag (there may be no assignment row to lock yet), then the resource
    row – the order in ``crud/locking.py``, and the resource lock archive and purge
    take too. Cross-incident / cross-group conflicts are allowed (the UI warns
    first); only an exact active duplicate on THIS Auftrag is rejected.

    Raises:
        LookupError: the Auftrag is gone (deleted meanwhile).
        DomainError: unknown id (``resource_not_found``), the id of another resource kind
            (``resource_type_mismatch``), already on this Auftrag (``assignment_race``).
        ResourceNotAssignableError: ``assignments.ensure_assignable`` refused it.
    """
    group = await db.scalar(
        select(IncidentGroup)
        .where(IncidentGroup.id == group_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if group is None or group.deleted_at is not None:
        raise LookupError(f"incident group {group_id} does not exist")
    check_in = check_in and resource_type == "personnel"
    if check_in:
        await open_event_for_check_in(db, group.event_id)
    resource = await lock_resource(db, resource_type, resource_id)
    if resource is None:
        model_by_type: dict[str, type[Any]] = {"personnel": Personnel, "vehicle": Vehicle, "material": Material}
        for candidate_type, model in model_by_type.items():
            if (
                candidate_type != resource_type
                and await db.scalar(select(model.id).where(model.id == resource_id)) is not None
            ):
                raise DomainError(
                    ErrorCode.RESOURCE_TYPE_MISMATCH, "Ressource passt nicht zum Ressourcentyp", status_code=422
                )
        raise DomainError(ErrorCode.RESOURCE_NOT_FOUND, "Ressource nicht gefunden", status_code=404)
    event = await db.get(Event, group.event_id)
    if event is None:
        raise LookupError(f"event {group.event_id} does not exist")
    # The Auftrag row is locked, and every stop add/remove takes that lock first, so
    # its stop list holds still until the commit.
    ensure_assignable(resource, event=event, auftrag_closed=await auftrag_is_closed(db, group_id))
    await ensure_not_down_in_exercise(db, resource, event)
    if exclusive:
        await ensure_not_busy(db, resource, resource_type, event_id=group.event_id, group_id=group_id)

    existing = await db.execute(
        select(IncidentGroupAssignment)
        .where(
            and_(
                IncidentGroupAssignment.incident_group_id == group_id,
                IncidentGroupAssignment.resource_type == resource_type,
                IncidentGroupAssignment.resource_id == resource_id,
                IncidentGroupAssignment.unassigned_at.is_(None),  # Active assignment
            )
        )
        .with_for_update()  # Row-level locking for transaction isolation
    )
    if existing.scalar_one_or_none() is not None:
        raise DomainError(ErrorCode.ASSIGNMENT_RACE, ErrorMessages.RESOURCE_ALREADY_ASSIGNED)

    if check_in:
        await check_in_assignee(db, group.event_id, resource_id, current_user, request)

    assignment = IncidentGroupAssignment(
        incident_group_id=group_id,
        resource_type=resource_type,
        resource_id=resource_id,
        assigned_by=current_user.id,
    )
    db.add(assignment)
    try:
        await db.flush()
    except IntegrityError as exc:
        await db.rollback()
        raise DomainError(ErrorCode.ASSIGNMENT_RACE, ErrorMessages.RESOURCE_ALREADY_ASSIGNED) from exc
    await fulfil(db, resource_type, resource_id, group_id=group_id)

    await log_action(
        db=db,
        action_type="assign",
        resource_type=f"{resource_type}_group_assignment",
        resource_id=assignment.id,
        user=current_user,
        changes={
            "incident_group_id": str(group_id),
            "resource_type": resource_type,
            "resource_id": str(resource_id),
        },
        request=request,
    )

    if resource_type == "personnel":
        await sync_auto_group_leader(db, group_id)

    await db.flush()
    await db.refresh(assignment)
    return assignment


async def unassign_group_resource(
    db: AsyncSession,
    group_id: uuid.UUID,
    assignment_id: uuid.UUID,
    current_user: User,
    request: Request | None,
) -> bool:
    """Soft-release a resource from an Auftrag (set ``unassigned_at``).

    Scoped to ``group_id`` so a stale/mismatched assignment id cannot release a
    row on a different Auftrag. Locks the Auftrag before writing its rows (order in
    ``crud/locking.py``). Flushes the release. Returns False if no active matching
    assignment exists – unlike the per-incident release, a repeated release is a 404.
    """
    await lock_groups(db, [group_id])
    result = await db.execute(
        select(IncidentGroupAssignment).where(
            and_(
                IncidentGroupAssignment.id == assignment_id,
                IncidentGroupAssignment.incident_group_id == group_id,
                IncidentGroupAssignment.unassigned_at.is_(None),
            )
        )
    )
    assignment = result.scalar_one_or_none()
    if assignment is None:
        return False

    # The Einsatzleiter flag does not travel on a released row — see
    # `crud.assignments.unassign_resource` for why.
    assignment.unassigned_at = datetime.now(UTC)
    assignment.is_leader = False

    await log_action(
        db=db,
        action_type="unassign",
        resource_type=f"{assignment.resource_type}_group_assignment",
        resource_id=assignment.id,
        user=current_user,
        request=request,
    )

    # Releasing the leader hands the role on rather than leaving the route
    # without one.
    if assignment.resource_type == "personnel":
        await sync_auto_group_leader(db, assignment.incident_group_id)

    await db.flush()
    return True


async def auto_release_group_resources_if_last_stop(
    db: AsyncSession,
    incident: Incident,
    current_user: User | None,
    request: Request | None,
) -> tuple[bool, list[dict[str, Any]]]:
    """Release an Auftrag's shared resources once its LAST stop is completed.

    Route resources belong to the whole Auftrag, so they must not be released
    when a single stop closes — only when the incident just moved to ``complete``
    is the last still-open stop of its group. Mirrors the per-incident auto-release
    (``exclude_materials``): vehicles + personnel are released, materials stay on
    site for manual return. Flushes only — the caller owns the commit.

    Returns ``(released, entries)``: whether this was the last stop, and the rows
    it closed in ``StatusTransition.released_assignments_json`` shape so reopening
    the stop can put the route's squad back (see ``restore_released_assignments``).
    """
    if incident.group_id is None:
        return False, []

    # Serialize competing final-stop transitions before checking route state. The
    # caller already holds this lock, taken BEFORE the incident's (`crud/locking.py`);
    # taking it first here, after the incident, is what used to deadlock a reorder.
    group = await db.scalar(
        select(IncidentGroup)
        .where(IncidentGroup.id == incident.group_id, IncidentGroup.deleted_at.is_(None))
        .with_for_update()
    )
    if group is None:
        return False, []

    # Any other stop of this group still open (not completed, not deleted)?
    other_open = await db.execute(
        select(func.count())
        .select_from(Incident)
        .where(
            Incident.group_id == incident.group_id,
            Incident.id != incident.id,
            Incident.deleted_at.is_(None),
            Incident.status != "complete",
        )
    )
    if (other_open.scalar() or 0) > 0:
        return False, []  # not the last stop — keep the route's resources

    # Last stop: soft-release the group's active vehicle + personnel assignments.
    result = await db.execute(
        select(IncidentGroupAssignment).where(
            and_(
                IncidentGroupAssignment.incident_group_id == incident.group_id,
                IncidentGroupAssignment.unassigned_at.is_(None),
                IncidentGroupAssignment.resource_type != "material",
            )
        )
    )
    entries: list[dict[str, Any]] = []
    now = datetime.now(UTC)
    for assignment in result.scalars().all():
        assignment.unassigned_at = now
        entries.append({"kind": "group", "id": str(assignment.id), "was_leader": assignment.is_leader})
        await log_action(
            db=db,
            action_type="unassign",
            resource_type=f"{assignment.resource_type}_group_assignment",
            resource_id=assignment.id,
            user=current_user,
            request=request,
            changes={"reason": "auftrag_last_stop_completed"},
        )
    if entries:
        await db.flush()
    return bool(entries), entries


async def restore_released_group_resources(
    db: AsyncSession,
    entries: list[Any] | None,
    event_id: uuid.UUID,
    current_user: User | None,
    request: Request | None,
    reopened_incident_id: uuid.UUID | None = None,
    kept: "list[LeftElsewhere] | None" = None,
) -> int:
    """Undo the last-stop release when the stop is reopened — the group twin of
    ``assignments.restore_released_assignments``.

    Simpler than the per-incident one: the release here only stamps
    ``unassigned_at`` and never touches ``is_leader``, so putting the row back is
    literally clearing the stamp. Rows whose resource is Jetzt on any Einsatz or
    Auftrag of the Ereignis are skipped for the same reason as there – the other
    table included (kp-rueck-3) – except on ``reopened_incident_id``: its own rows, put back
    just before, held the resource next to the Auftrag before the completion too (a `/feld`
    takeover mirrors a stop's vehicle onto the route). Flushes only; the caller holds the
    resource locks. A row is skipped as well while an Einsatz or Auftrag of another Ereignis holds
    the resource (`held_elsewhere`, as the twin), for a resource deleted since, and – quietly – for
    one assigned to this Auftrag again since. ``kept`` collects each skipped resource with where it
    is.
    """
    from .assignments import LeftElsewhere, held_elsewhere, holders_elsewhere, parse_released_entries, resource_exists

    wanted = parse_released_entries(entries, "group")
    if not wanted:
        return 0

    result = await db.execute(select(IncidentGroupAssignment).where(IncidentGroupAssignment.id.in_(wanted)))

    restored = 0
    for assignment in result.scalars().all():
        if assignment.unassigned_at is None:
            continue
        if not await resource_exists(db, assignment.resource_type, assignment.resource_id):
            continue  # deleted since: nobody to put back, nobody to name
        back_already = await db.scalar(
            select(IncidentGroupAssignment.id).where(
                IncidentGroupAssignment.incident_group_id == assignment.incident_group_id,
                IncidentGroupAssignment.resource_type == assignment.resource_type,
                IncidentGroupAssignment.resource_id == assignment.resource_id,
                IncidentGroupAssignment.unassigned_at.is_(None),
            )
        )
        if back_already is not None:
            continue  # assigned to this Auftrag again since: it is here, nothing to restore or name
        holders = await holders_elsewhere(
            db, event_id, assignment.resource_type, assignment.resource_id, except_incident_id=reopened_incident_id
        )
        # The same check as the twin's, so a mirrored row never comes back on one side only.
        if holders or await held_elsewhere(
            db,
            event_id,
            assignment.resource_type,
            assignment.resource_id,
            except_incident_id=reopened_incident_id,
            except_group_id=assignment.incident_group_id,
            reko_holds=False,
        ):
            if kept is not None:
                kept.append(
                    LeftElsewhere(assignment.resource_type, assignment.resource_id, holders[0] if holders else None)
                )
            continue
        assignment.unassigned_at = None
        restored += 1
        await log_action(
            db=db,
            action_type="assign",
            resource_type=f"{assignment.resource_type}_group_assignment",
            resource_id=assignment.id,
            user=current_user,
            request=request,
            changes={"reason": "completion_undone"},
        )

    if restored:
        await db.flush()
    return restored


async def get_group_assignments(db: AsyncSession, group_id: uuid.UUID) -> list[IncidentGroupAssignment]:
    """Get all active assignments for an Auftrag, in assignment order."""
    result = await db.execute(
        select(IncidentGroupAssignment)
        .where(
            and_(
                IncidentGroupAssignment.incident_group_id == group_id,
                IncidentGroupAssignment.unassigned_at.is_(None),
            )
        )
        .order_by(IncidentGroupAssignment.assigned_at.asc())
    )
    return list(result.scalars().all())


async def get_active_assignments_by_groups(
    db: AsyncSession, group_ids: list[uuid.UUID]
) -> dict[uuid.UUID, list[schemas.GroupAssignmentResponse]]:
    """Batch-load active assignments for several Aufträge, grouped by group id.

    Used by ``list_groups_by_event`` / ``build_group_response`` so each group
    response carries its route-level assignments without N+1 queries.
    """
    if not group_ids:
        return {}

    result = await db.execute(
        select(IncidentGroupAssignment)
        .where(
            and_(
                IncidentGroupAssignment.incident_group_id.in_(group_ids),
                IncidentGroupAssignment.unassigned_at.is_(None),
            )
        )
        .order_by(IncidentGroupAssignment.assigned_at.asc())
    )
    by_group: dict[uuid.UUID, list[schemas.GroupAssignmentResponse]] = {}
    for assignment in result.scalars().all():
        by_group.setdefault(assignment.incident_group_id, []).append(
            schemas.GroupAssignmentResponse.model_validate(assignment)
        )
    return by_group


async def update_group_assignment(
    db: AsyncSession,
    group_id: uuid.UUID,
    assignment_id: uuid.UUID,
    update: schemas.GroupAssignmentUpdate,
) -> schemas.GroupAssignmentResponse | None:
    """Update a route-level assignment: the Einsatzleiter flag or a vehicle's driver stay.

    Mirrors ``crud.assignments.update_assignment``. The role is single-holder and
    guarded by a partial unique index, so the previous holder is demoted in the
    same transaction — writing the new one first would collide with the index
    rather than replace the role. ``None`` when the assignment is not on
    ``group_id``: the write is scoped before anything changes.
    """
    group = await db.scalar(
        select(IncidentGroup)
        .where(IncidentGroup.id == group_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if group is None or group.deleted_at is not None:
        return None
    assignment = await db.scalar(
        select(IncidentGroupAssignment)
        .where(
            IncidentGroupAssignment.id == assignment_id,
            IncidentGroupAssignment.incident_group_id == group_id,
        )
        .execution_options(populate_existing=True)
    )
    if assignment is None:
        return None
    if assignment.unassigned_at is not None:
        raise released_error()

    update_data = update.model_dump(exclude_unset=True)

    if "driver_stay" in update_data and assignment.resource_type != "vehicle":
        raise DomainError(
            ErrorCode.DRIVER_STAY_NOT_VEHICLE, "Nur ein Fahrzeug hat einen Fahrer, der vor Ort bleibt", status_code=422
        )

    if "is_leader" in update_data:
        # Only a person can lead a route — see `crud.assignments.update_assignment`.
        if assignment.resource_type != "personnel":
            raise leader_not_personnel_error()

        if not update_data["is_leader"]:
            # Explicit demote hands the choice back to the board.
            group.leader_manual = False
        else:
            group.leader_manual = True
            await db.execute(
                sa_update(IncidentGroupAssignment)
                .where(
                    IncidentGroupAssignment.incident_group_id == assignment.incident_group_id,
                    IncidentGroupAssignment.id != assignment.id,
                    IncidentGroupAssignment.unassigned_at.is_(None),
                    IncidentGroupAssignment.is_leader.is_(True),
                )
                .values(is_leader=False)
            )

    for key, value in update_data.items():
        setattr(assignment, key, value)

    # Un-pinning has to re-derive before the transaction closes.
    if update_data.get("is_leader") is False:
        await db.flush()
        await sync_auto_group_leader(db, assignment.incident_group_id)

    await db.flush()
    await db.refresh(assignment)
    return schemas.GroupAssignmentResponse.model_validate(assignment)


async def sync_auto_group_leader(db: AsyncSession, group_id: uuid.UUID) -> None:
    """`sync_auto_leader` for a route — see there for the reasoning.

    One level up because the route owns the people: a stop has none of its own,
    so an Auftrag with no EL means every one of its stops has no EL.
    """
    group = (await db.execute(select(IncidentGroup).where(IncidentGroup.id == group_id))).scalar_one_or_none()
    if group is None or group.leader_manual:
        return

    # Reko personnel excluded — see `sync_auto_leader` for why.
    reko_ids = await _reko_personnel_ids(db, group.event_id)

    rows = [
        row
        for row in (
            await db.execute(
                select(IncidentGroupAssignment, Personnel)
                .join(Personnel, Personnel.id == IncidentGroupAssignment.resource_id)
                .where(
                    IncidentGroupAssignment.incident_group_id == group_id,
                    IncidentGroupAssignment.resource_type == "personnel",
                    IncidentGroupAssignment.unassigned_at.is_(None),
                )
                .order_by(IncidentGroupAssignment.assigned_at.asc())
            )
        ).all()
        if row[1].id not in reko_ids
    ]

    rows.sort(key=lambda row: (leader_rank(row[1]), row[0].assigned_at))
    winner = rows[0][0] if rows else None

    await db.execute(
        sa_update(IncidentGroupAssignment)
        .where(
            IncidentGroupAssignment.incident_group_id == group_id,
            IncidentGroupAssignment.resource_type == "personnel",
            IncidentGroupAssignment.unassigned_at.is_(None),
        )
        .values(is_leader=False)
    )
    if winner is not None:
        winner.is_leader = True

    await db.flush()
