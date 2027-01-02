"""Incident CRUD operations."""

import logging
import uuid
from collections.abc import Iterable
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any

from fastapi import Request
from sqlalchemy import and_, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import schemas
from ..models import (
    AuditLog,
    EventAttendance,
    Incident,
    IncidentAssignment,
    IncidentGroup,
    IncidentGroupAssignment,
    Material,
    Personnel,
    RekoReport,
    SchadenplatzReport,
    StatusTransition,
    User,
    Vehicle,
)
from ..services import incident_notes, kp_front_link_view
from ..services.address_display import same_place
from ..services.audit import calculate_changes, log_action
from ..services.incident_dispatch import dispatched_incident_ids, is_dispatched
from ..services.incident_leader import effective_leader_id
from ..services.settings import HOME_CITY, read
from ..utils.error_codes import DomainError, ErrorCode
from . import events as events_crud
from . import feld as feld_crud
from .active_resources import active_deployments
from .locking import lock_groups, lock_incident_with_group, lock_resources

if TYPE_CHECKING:
    from .assignments import LeftElsewhere


class StatusChangedError(Exception):
    """A status move refused because the card moved after the client last saw it.

    Two operators, seconds apart: A closes the Einsatz, B's drag from the stale card
    lands four seconds later. Raised under the row lock by both status writers
    (``update_incident_status``, and ``update_incident`` when its body carries
    ``status`` + ``from_status``); the routes answer 409 ``incident_status_changed``.
    It carries what the board's «Gerade geändert» says: where the card is now, who put
    it there and when, and – when that move was a completion – the names a
    «Trotzdem …» would put back on the card. Nothing has changed when it is raised.
    """

    def __init__(self, status: str, changed_at: datetime | None, changed_by: str | None, released: list[str]) -> None:
        super().__init__(f"incident status changed to {status}")
        self.status = status
        self.changed_at = changed_at
        self.changed_by = changed_by
        self.released = released


class TextConflictError(Exception):
    """A free-text save refused because somebody else saved that field since the client saw it.

    Raised under the incident row lock by ``update_incident`` when the body's ``text_base``
    for a field no longer matches the stored text (review F05). The route answers 409
    ``text_conflict``; the board keeps the operator's draft and asks «Meinen Text
    speichern» / «Diese Fassung übernehmen». Nothing has changed when it is raised.
    """

    def __init__(self, field: str, current: str, changed_at: datetime | None, changed_by: str | None) -> None:
        super().__init__(f"incident text field {field} changed meanwhile")
        self.field = field
        self.current = current
        self.changed_at = changed_at
        self.changed_by = changed_by


# Every column the board writes as typed text: audited so a conflict can say who wrote last.
_TEXT_FIELDS = ("description", "contact", "contact_phone", "nachbarhilfe_note", "am_warten_note")


async def _guard_text_base(
    db: AsyncSession, incident: Incident, text_base: dict[schemas.IncidentTextField, str], update_data: dict[str, Any]
) -> None:
    """Refuse the update if a field in ``text_base`` was changed by somebody else meanwhile.

    The client's base is the text it last saw the server hold. A stored text equal to the
    base, or already equal to the new text (a replayed save), is no conflict. Who wrote
    the stored text comes from the newest audit row that changed that field; absent when
    nobody signed it (a /feld or intake write).
    """
    for field, base in text_base.items():
        if field not in update_data:
            continue
        current = getattr(incident, field) or ""
        # The base as the client typed it: the columns hold it stripped (`IncidentUpdate`).
        if current in (base, base.strip(), update_data[field] or ""):
            continue
        last = (
            await db.execute(
                select(AuditLog.timestamp, User)
                .outerjoin(User, User.id == AuditLog.user_id)
                .where(
                    AuditLog.resource_type == "incident",
                    AuditLog.resource_id == incident.id,
                    AuditLog.changes_json.has_key(field),
                )
                .order_by(AuditLog.timestamp.desc())
                .limit(1)
            )
        ).first()
        changed_at, user = (last[0], last[1]) if last else (None, None)
        changed_by = (user.display_name or user.username) if user is not None else None
        raise TextConflictError(field, current, changed_at, changed_by)


async def _released_resources(db: AsyncSession, entries: list[Any] | None) -> list[tuple[str, uuid.UUID]]:
    """``(resource_type, resource_id)`` of every row a completion released, from both tables."""
    from .assignments import parse_released_entries

    pairs: list[tuple[str, uuid.UUID]] = []
    for model, kind in ((IncidentAssignment, "incident"), (IncidentGroupAssignment, "group")):
        ids = parse_released_entries(entries, kind)
        if ids:
            rows = await db.execute(select(model.resource_type, model.resource_id).where(model.id.in_(ids)))
            pairs.extend((resource_type, resource_id) for resource_type, resource_id in rows.all())
    return pairs


async def _reopen_group_ids(db: AsyncSession, incident_id: uuid.UUID) -> set[uuid.UUID]:
    """The Aufträge a reopen of this card would write to: those whose rows or Danach its latest
    completion released. Locked by the caller with the card (groups before incidents), because
    the restore key-shares them after it has locked resources – a stop detached since then is
    no longer in the Auftrag whose lock the card brings (Sol review, kp-rueck-3).

    Read before the card's lock: a completion that lands in between is undone only by a later
    reopen, which reads it again."""
    from .assignments import parse_released_entries

    entries = await db.scalar(
        select(StatusTransition.released_assignments_json)
        .where(
            StatusTransition.incident_id == incident_id,
            StatusTransition.to_status == "complete",
            StatusTransition.released_assignments_json.isnot(None),
        )
        .order_by(StatusTransition.timestamp.desc())
        .limit(1)
    )
    group_ids: set[uuid.UUID] = set()
    released = parse_released_entries(entries, "group")
    if released:
        rows = await db.scalars(
            select(IncidentGroupAssignment.incident_group_id).where(IncidentGroupAssignment.id.in_(released))
        )
        group_ids.update(rows.all())
    for entry in entries or []:
        if isinstance(entry, dict) and entry.get("kind") == "planned" and entry.get("incident_group_id"):
            try:
                group_ids.add(uuid.UUID(str(entry["incident_group_id"])))
            except ValueError:
                continue
    return group_ids


async def _released_names(db: AsyncSession, transition: StatusTransition) -> list[str]:
    """Who and what a completion released and a reopen would put back: people first, then vehicles."""
    pairs = await _released_resources(db, transition.released_assignments_json)
    names: list[str] = []
    for resource_model, resource_type in ((Personnel, "personnel"), (Vehicle, "vehicle")):
        ids_of_type = {resource_id for kind, resource_id in pairs if kind == resource_type}
        if ids_of_type:
            found = await db.scalars(select(resource_model.name).where(resource_model.id.in_(ids_of_type)))
            names.extend(sorted(found.all()))
    return names


async def _guard_seen_status(
    db: AsyncSession,
    incident: Incident,
    new_status: str,
    seen_status: str | None,
    override_status: str | None,
) -> str | None:
    """Refuse a status move made from a stale board. Call it under the row lock.

    ``seen_status`` is the status the client showed when it sent the move; None means
    the caller did not say (the GPS automation, the field auto-move, scripts) and is
    never refused. A move from the real status, or one that leaves the card where it
    already is, passes. Anything else raises ``StatusChangedError`` – unless
    ``override_status`` names the card's real status: the operator was shown exactly
    this state in «Gerade geändert» and chose «Trotzdem …». A third move in between
    makes that override stale as well, and it is refused again.

    Returns the stale ``seen_status`` to record on the transition, or None.
    """
    current = incident.status
    if seen_status is None or seen_status == current or new_status == current:
        return None
    if override_status == current:
        return seen_status
    raise await _status_changed_error(db, incident)


async def _status_changed_error(db: AsyncSession, incident: Incident) -> StatusChangedError:
    """«Gerade geändert» for this card: where it is now, who put it there and when."""
    current = incident.status
    result = await db.execute(
        select(StatusTransition, User)
        .outerjoin(User, StatusTransition.user_id == User.id)
        .where(StatusTransition.incident_id == incident.id)
        .order_by(StatusTransition.timestamp.desc())
        .limit(1)
    )
    row = result.first()
    if row is None:
        return StatusChangedError(current, None, None, [])
    last, user = row
    released = await _released_names(db, last) if current == "complete" and last.to_status == "complete" else []
    changed_by = (user.display_name or user.username) if user is not None else None
    return StatusChangedError(current, last.timestamp, changed_by, released)


async def _lock_for_status_write(
    db: AsyncSession,
    incident_id: uuid.UUID,
    new_status: str | None,
    extra_group_ids: Iterable[uuid.UUID | None] = (),
    *,
    key_share: bool = False,
) -> None:
    """The locks of a status write: the card's Aufträge, those a reopen would write to
    (`_reopen_group_ids`), then the card – in the order of `crud/locking.py`.

    The reopen's Aufträge are read before the card's lock. A completion that lands in between
    (the card closed, a stop detached) would be undone with an Auftrag nobody locked, so a
    reopen that finds it under the lock is refused as «Gerade geändert» (Sol review) – the
    board shows the closed card, and the next reopen locks the right Auftrag.

    ``key_share``: the card FOR NO KEY UPDATE – the caller holds the numbering lock, whose
    waiters may key-share the card (``crud/locking.py``)."""
    reopen_groups = await _reopen_group_ids(db, incident_id)
    await lock_incident_with_group(
        db, incident_id, extra_group_ids=[*extra_group_ids, *reopen_groups], key_share=key_share
    )
    if new_status is None or new_status == "complete":
        return
    if await _reopen_group_ids(db, incident_id) <= reopen_groups:
        return
    incident = await get_incident(db, incident_id)
    if incident is not None and incident.status == "complete":
        raise await _status_changed_error(db, incident)


#: The two statuses whose FIRST entry auto-prints the Einsatzzettel. Narrower than
#: `incident_dispatch.DISPATCHED_STATUSES` on purpose: that set answers "was a crew
#: ever out?" and includes `returning`; this pair names the moment the slip is
#: worth holding — a card cannot honestly begin its dispatch driving home.
AUTO_PRINT_STATUSES = ("enroute", "active")


async def _dispatch_print_due(db: AsyncSession, incident_id: uuid.UUID, old_status: str, new_status: str) -> bool:
    """Is this status change the incident's first dispatch — the auto-print moment?

    The trigger used to be `enroute` alone. That was the fix for the double print
    (enroute→active spat out two identical Einsatzzettel minutes apart, which at
    the command post looks like a second incident) — but it also un-printed the
    incident dragged straight to `active`, and Anfahrt is skippable while the
    Einsatzzettel is not. So: print when the card enters the dispatched pair from
    outside it, and never twice — the transition history remembers a card that was
    pulled back to «Eingegangen» and sent out again, and a later copy of the slip
    is printed deliberately, from the context menu.

    Must run BEFORE the new StatusTransition row joins the session, or the history
    query reads the very transition it is guarding against.
    """
    if new_status == old_status or new_status not in AUTO_PRINT_STATUSES:
        return False
    if old_status in AUTO_PRINT_STATUSES:
        return False
    prior = await db.execute(
        select(StatusTransition.id)
        .where(
            StatusTransition.incident_id == incident_id,
            StatusTransition.to_status.in_(AUTO_PRINT_STATUSES),
        )
        .limit(1)
    )
    return prior.scalar_one_or_none() is None


async def _validate_and_lock_group(db: AsyncSession, group_id: uuid.UUID, event_id: uuid.UUID) -> IncidentGroup:
    group = await db.scalar(select(IncidentGroup).where(IncidentGroup.id == group_id).with_for_update())
    if group is None or group.deleted_at is not None:
        raise DomainError(ErrorCode.AUFTRAG_NOT_FOUND, "Auftrag nicht gefunden oder gelöscht", status_code=400)
    if group.event_id != event_id:
        raise DomainError(ErrorCode.AUFTRAG_OTHER_EVENT, "Auftrag gehört zu einem anderen Ereignis", status_code=400)
    return group


async def count_incidents(
    db: AsyncSession,
    event_id: uuid.UUID | None = None,
    status: str | None = None,
) -> int:
    """
    Total incidents matching the same filters `get_incidents` applies, ignoring skip/limit.

    The paged list's `X-Total-Count`. Deliberately mirrors the filters of `get_incidents` – if
    a filter is added there it has to be added here too, or the count starts lying, which is
    worse than no count.
    """
    query = select(func.count()).select_from(Incident).where(Incident.deleted_at.is_(None))
    if event_id is not None:
        query = query.where(Incident.event_id == event_id)
    if status:
        query = query.where(Incident.status == status)
    return int((await db.execute(query)).scalar_one())


async def get_incidents(
    db: AsyncSession,
    event_id: uuid.UUID | None = None,
    skip: int = 0,
    limit: int | None = 500,
    status: str | None = None,
) -> list[Incident]:
    """
    Get incidents with optional filters.

    Args:
        db: Database session
        event_id: Filter by event ID (required in API, optional here for flexibility)
        skip: Pagination offset
        limit: Max results; None for the whole Ereignis (the board, the wall, the Übungs-Regie)
        status: Filter by status

    Returns:
        List of incidents with status_changed_at and assigned_vehicles populated (excludes soft-deleted incidents)
    """
    # No selectinload of the collections: the batch queries below read exactly
    # what the board needs, and nothing reads `.assignments` etc. off these rows.
    query = (
        select(Incident)
        .where(Incident.deleted_at.is_(None))
        # Manual board order first; created_at DESC breaks ties (e.g. brand-new
        # cards that share the default position 0 — newest on top).
        .order_by(Incident.position.asc(), Incident.created_at.desc())
    )

    # Filter by event if provided
    if event_id is not None:
        query = query.where(Incident.event_id == event_id)

    if status:
        query = query.where(Incident.status == status)

    query = query.offset(skip).limit(limit)

    result = await db.execute(query)
    incidents = list(result.scalars().all())

    if not incidents:
        return incidents

    # Batch load status transitions for all incidents in one query
    incident_ids = [incident.id for incident in incidents]

    # Subquery to get latest status transition timestamp for each incident

    latest_transitions_query = (
        select(StatusTransition.incident_id, func.max(StatusTransition.timestamp).label("latest_timestamp"))
        .where(StatusTransition.incident_id.in_(incident_ids))
        .group_by(StatusTransition.incident_id)
    )

    transitions_result = await db.execute(latest_transitions_query)
    transitions_map = {row.incident_id: row.latest_timestamp for row in transitions_result}

    # Batch load all assignments and vehicles in one query
    assignments_query = (
        select(IncidentAssignment, Vehicle)
        .outerjoin(
            Vehicle, and_(Vehicle.id == IncidentAssignment.resource_id, IncidentAssignment.resource_type == "vehicle")
        )
        .where(
            and_(
                IncidentAssignment.incident_id.in_(incident_ids),
                IncidentAssignment.resource_type == "vehicle",
                IncidentAssignment.unassigned_at.is_(None),
            )
        )
        .order_by(IncidentAssignment.assigned_at.asc())
    )

    assignments_result = await db.execute(assignments_query)

    # Group assignments by incident_id
    vehicles_by_incident: dict[uuid.UUID, list[Any]] = {}
    for assignment, vehicle in assignments_result.all():
        if assignment.incident_id not in vehicles_by_incident:
            vehicles_by_incident[assignment.incident_id] = []

        if vehicle:  # Vehicle might be None if not found
            vehicles_by_incident[assignment.incident_id].append(
                schemas.AssignedVehicle(
                    assignment_id=assignment.id,
                    vehicle_id=vehicle.id,
                    name=vehicle.name,
                    type=vehicle.type,
                    assigned_at=assignment.assigned_at,
                    driver_stay=assignment.driver_stay,
                )
            )

    # Batch load reko completion status and arrived_at for all incidents
    reko_query = select(
        RekoReport.incident_id,
        RekoReport.is_draft,
        RekoReport.arrived_at,
        RekoReport.arrived_reported_by_user_id,
    ).where(RekoReport.incident_id.in_(incident_ids))
    reko_result = await db.execute(reko_query)
    incidents_with_completed_reko = set()
    reko_arrived_at_map: dict[uuid.UUID, datetime] = {}
    # Which channel reported it — carried alongside the timestamp so the detail's
    # Feldmeldungen row can say "(Funkmeldung)" without a second request.
    reko_arrived_by_kp: set[uuid.UUID] = set()
    for row in reko_result:
        if not row.is_draft:
            incidents_with_completed_reko.add(row.incident_id)
        # Keep the earliest arrived_at for each incident
        if row.arrived_at and (
            row.incident_id not in reko_arrived_at_map or row.arrived_at < reko_arrived_at_map[row.incident_id]
        ):
            reko_arrived_at_map[row.incident_id] = row.arrived_at
            if row.arrived_reported_by_user_id is not None:
                reko_arrived_by_kp.add(row.incident_id)
            else:
                reko_arrived_by_kp.discard(row.incident_id)

    # Batch load the /feld arrival ("Angekommen") and whether a rapport exists.
    # One row per incident (UNIQUE(incident_id)), so this is a plain map.
    feld_query = select(
        SchadenplatzReport.incident_id,
        SchadenplatzReport.arrived_at,
        SchadenplatzReport.is_draft,
        SchadenplatzReport.arrived_by_personnel_id,
        SchadenplatzReport.arrived_by_user_id,
    ).where(SchadenplatzReport.incident_id.in_(incident_ids))
    feld_result = await db.execute(feld_query)
    field_arrived_map: dict[uuid.UUID, tuple[datetime | None, uuid.UUID | None, bool]] = {}
    submitted_rapports: set[uuid.UUID] = set()
    # Kept apart rather than derived from each other: "nobody has filed" and
    # "somebody started and walked away" are different states on the board.
    draft_rapports: set[uuid.UUID] = set()
    # Own loop variable: `row` above is a differently-shaped Row and mypy holds
    # the first binding's type for the whole function.
    for feld_row in feld_result:
        field_arrived_map[feld_row.incident_id] = (
            feld_row.arrived_at,
            feld_row.arrived_by_personnel_id,
            feld_crud.is_automation_user(feld_row.arrived_by_user_id),
        )
        if feld_row.is_draft:
            draft_rapports.add(feld_row.incident_id)
        else:
            submitted_rapports.add(feld_row.incident_id)

    # Was this Schadenplatz ever disponiert? One query for the whole board, on
    # the same principle as the flags above — the rapport surfaces read it per
    # card and a query per card is what a storm night cannot afford.
    dispatched = await dispatched_incident_ids(db, incidents)

    # The effective Einsatzleiter per incident (services.incident_leader):
    # active `is_leader` assignments first, `leader_personnel_id` as the record
    # behind them — a completed incident's assignments are released, so the
    # record is the only way a closed card can still say who led it. Batched:
    # one query for the flags, one for the names, never one per card.
    leader_rows = await db.execute(
        select(IncidentAssignment.incident_id, IncidentAssignment.resource_id).where(
            and_(
                IncidentAssignment.incident_id.in_(incident_ids),
                IncidentAssignment.resource_type == "personnel",
                IncidentAssignment.is_leader.is_(True),
                IncidentAssignment.unassigned_at.is_(None),
            )
        )
    )
    active_leaders: dict[uuid.UUID, set[uuid.UUID]] = {}
    for leader_row in leader_rows:
        active_leaders.setdefault(leader_row.incident_id, set()).add(leader_row.resource_id)
    leader_by_incident = {
        incident.id: effective_leader_id(incident, active_leaders.get(incident.id, set())) for incident in incidents
    }
    leader_ids = {pid for pid in leader_by_incident.values() if pid is not None}
    leader_names: dict[uuid.UUID, str] = {}
    if leader_ids:
        name_rows = await db.execute(select(Personnel.id, Personnel.name).where(Personnel.id.in_(leader_ids)))
        leader_names = {row.id: row.name for row in name_rows}

    # The field's open requests (R13) — what the card shows as still owed.
    open_requests = await feld_crud.open_requests_for_incidents(db, incident_ids)

    # Populate status_changed_at, assigned_vehicles, has_completed_reko, and reko_arrived_at for each incident
    for incident in incidents:
        incident.field_requests = open_requests.get(incident.id, [])
        arrival = field_arrived_map.get(incident.id)
        incident.field_arrived_at = arrival[0] if arrival else None
        incident.field_arrived_by = arrival[1] if arrival else None
        incident.field_arrived_by_automation = bool(arrival and arrival[2])
        incident.has_schadenplatz_rapport = incident.id in submitted_rapports
        incident.has_schadenplatz_rapport_draft = incident.id in draft_rapports
        incident.has_been_dispatched = incident.id in dispatched
        # Set status_changed_at from batch-loaded map
        incident.status_changed_at = transitions_map.get(incident.id, incident.created_at)

        # Set assigned vehicles from batch-loaded map
        incident.assigned_vehicles = vehicles_by_incident.get(incident.id, [])

        # Set has_completed_reko flag
        incident.has_completed_reko = incident.id in incidents_with_completed_reko

        # Set reko_arrived_at timestamp
        incident.reko_arrived_at = reko_arrived_at_map.get(incident.id)
        incident.reko_arrived_by_kp = incident.id in reko_arrived_by_kp

        leader_id = leader_by_incident.get(incident.id)
        incident.effective_leader_id = leader_id
        incident.leader_name = leader_names.get(leader_id) if leader_id else None

    await kp_front_link_view.attach(db, incidents)
    return incidents


async def get_incident(db: AsyncSession, incident_id: uuid.UUID) -> Incident | None:
    """Get incident by ID with status_changed_at, assigned_vehicles, and has_completed_reko populated."""
    # The derived fields below come from their own small queries; the collections
    # themselves are not loaded (no caller reads them off this object).
    incident = (await db.execute(select(Incident).where(Incident.id == incident_id))).scalar_one_or_none()

    if incident:
        # Get latest status transition timestamp (single query)
        latest_transition_query = (
            select(StatusTransition.timestamp)
            .where(StatusTransition.incident_id == incident.id)
            .order_by(StatusTransition.timestamp.desc())
            .limit(1)
        )
        transition_result = await db.execute(latest_transition_query)
        latest_timestamp = transition_result.scalar_one_or_none()

        # Set status_changed_at to latest transition timestamp, or created_at if no transitions exist
        incident.status_changed_at = latest_timestamp if latest_timestamp else incident.created_at

        # Load assigned vehicles (reuse helper function - acceptable for single incident)
        incident.assigned_vehicles = await _get_assigned_vehicles(db, incident.id)

        # Check for completed reko report and arrived_at
        reko_check = await db.execute(
            select(
                RekoReport.id,
                RekoReport.is_draft,
                RekoReport.arrived_at,
                RekoReport.arrived_reported_by_user_id,
            )
            .where(RekoReport.incident_id == incident.id)
            .order_by(RekoReport.arrived_at.asc().nullslast())
        )
        reko_rows = reko_check.all()
        incident.has_completed_reko = any(not row.is_draft for row in reko_rows)
        # Get the earliest arrived_at timestamp, and which channel reported it
        arrival_row = next((row for row in reko_rows if row.arrived_at), None)
        incident.reko_arrived_at = arrival_row.arrived_at if arrival_row else None
        incident.reko_arrived_by_kp = bool(arrival_row and arrival_row.arrived_reported_by_user_id is not None)

        # The /feld arrival + rapport state (one row per incident).
        feld_check = await db.execute(
            select(
                SchadenplatzReport.arrived_at,
                SchadenplatzReport.is_draft,
                SchadenplatzReport.arrived_by_personnel_id,
                SchadenplatzReport.arrived_by_user_id,
            ).where(SchadenplatzReport.incident_id == incident.id)
        )
        feld_row = feld_check.first()
        incident.field_arrived_at = feld_row.arrived_at if feld_row else None
        incident.field_arrived_by = feld_row.arrived_by_personnel_id if feld_row else None
        incident.field_arrived_by_automation = bool(
            feld_row and feld_crud.is_automation_user(feld_row.arrived_by_user_id)
        )
        incident.has_schadenplatz_rapport = bool(feld_row and not feld_row.is_draft)
        incident.has_schadenplatz_rapport_draft = bool(feld_row and feld_row.is_draft)
        incident.has_been_dispatched = await is_dispatched(db, incident)
        incident.field_requests = (await feld_crud.open_requests_for_incidents(db, [incident.id])).get(incident.id, [])

        # Effective Einsatzleiter, same rule as the batched list above.
        active_leader_rows = await db.execute(
            select(IncidentAssignment.resource_id).where(
                and_(
                    IncidentAssignment.incident_id == incident.id,
                    IncidentAssignment.resource_type == "personnel",
                    IncidentAssignment.is_leader.is_(True),
                    IncidentAssignment.unassigned_at.is_(None),
                )
            )
        )
        leader_id = effective_leader_id(incident, {row[0] for row in active_leader_rows})
        incident.effective_leader_id = leader_id
        incident.leader_name = (
            await db.scalar(select(Personnel.name).where(Personnel.id == leader_id)) if leader_id else None
        )
        await kp_front_link_view.attach(db, [incident])

    return incident


async def create_incident(
    db: AsyncSession,
    incident: schemas.IncidentCreate,
    current_user: User | None,
    request: Request | None,
    *,
    source: str | None = None,
    source_ref: str | None = None,
    possible_duplicate_of_id: uuid.UUID | None = None,
    audit_extra: dict[str, Any] | None = None,
    touch_event: bool = True,
) -> Incident:
    """Create new incident with audit logging. Flushes; the caller (the request) commits.

    ``touch_event=False`` leaves the Ereignis's ``last_activity_at`` to the caller: a writer of
    several cards stamps it once, after its last card lock (``crud/locking.py`` step 4).

    ``current_user=None`` is the system (the alarm auto-attach); ``audit_extra`` joins the
    audit row's changes (``{"auto_attach_divera": True}``). ``possible_duplicate_of_id`` is the
    «mögliches Duplikat» flag an alarm attach found before the card existed.

    ``source``/``source_ref`` carry alarm provenance when the incident is
    created from a pool alarm ("divera" or a generic-webhook slug + the
    alarm's id in that system). It wins over the schema's ``source``, which
    only ever carries what an editor may claim ("operator"/"intake") and is
    the modal's "Telefonisch gemeldet" toggle — the pool path builds its
    payload with the default and names its real sender here.

    When ``group_id`` is set (streamlined "add stop"), the new incident is
    appended to the end of that Auftrag (``group_position = max + 1``).
    """
    # When attaching to an Auftrag on create, append at the end of the route.
    group_position = 0
    if incident.group_id is not None:
        await _validate_and_lock_group(db, incident.group_id, incident.event_id)
        max_pos = await db.scalar(
            select(func.max(Incident.group_position)).where(
                Incident.group_id == incident.group_id,
                Incident.deleted_at.is_(None),
            )
        )
        group_position = (max_pos + 1) if max_pos is not None else 0

    # Takes the numbering lock the INSERT takes anyway, so a concurrent archive is either
    # committed and seen here, or waits.
    await events_crud.ensure_event_open(db, incident.event_id)

    incident_data = incident.model_dump()
    editor_source = incident_data.pop("source")

    db_incident = Incident(
        **incident_data,
        created_by=current_user.id if current_user else None,
        group_position=group_position,
        source=source or editor_source,
        source_ref=source_ref,
        possible_duplicate_of_id=possible_duplicate_of_id,
    )

    db.add(db_incident)
    await db.flush()

    # Log creation
    await log_action(
        db=db,
        action_type="create",
        resource_type="incident",
        resource_id=db_incident.id,
        user=current_user,
        changes={
            "created": incident.model_dump(mode="json", exclude={"client_request_id"}),
            **(audit_extra or {}),
        },
        request=request,
    )

    if touch_event:
        await events_crud.update_event_activity(db, db_incident.event_id)

    await db.flush()
    await db.refresh(db_incident)

    return db_incident


async def create_public_incident(
    db: AsyncSession,
    event_id: uuid.UUID,
    incident: schemas.PublicIncidentCreate,
    request: Request,
) -> Incident:
    """Create an incident from the public token-gated intake form.

    No authenticated user: ``created_by`` is None and ``source`` is "intake" so
    operators can see the alarm came from an untrusted source and verify it. The
    audit log records the action with IP/user-agent but no user_id.

    Refuses an archived Ereignis (``events.ensure_event_open``): the caller's own check ran
    before the numbering lock, and an archive may have committed since.
    """
    await events_crud.ensure_event_open(db, event_id)
    db_incident = Incident(
        **incident.model_dump(exclude={"internal_notes"}),
        event_id=event_id,
        status="incoming",
        source="intake",
        created_by=None,
    )

    db.add(db_incident)
    await db.flush()
    # «Weitere Hinweise» is the first Notiz of the card.
    await incident_notes.add_note(
        db, db_incident, incident.internal_notes, author=incident_notes.ALARM_AUTHOR, origin="alarm"
    )

    # Log creation (no user — audit service captures IP/user-agent from request)
    await log_action(
        db=db,
        action_type="create",
        resource_type="incident",
        resource_id=db_incident.id,
        user=None,
        changes={"created": incident.model_dump(mode="json"), "source": "intake"},
        request=request,
    )

    # Update event activity timestamp
    await events_crud.update_event_activity(db, db_incident.event_id)

    await db.flush()
    await db.refresh(db_incident)

    return db_incident


async def _apply_completion_release(
    db: AsyncSession,
    incident: Incident,
    transition: StatusTransition,
    current_user: User,
    request: Request | None,
) -> None:
    """Completion's release side effects, recorded on the transition that caused them.

    Releases personnel and vehicles (materials stay — they may be on site) and,
    when this was the Auftrag's last open stop, the route's shared resources. It
    freezes the Einsatzleiter of record before releasing anyone: after that call
    nothing else knows who led the incident.

    Everything it closed is written to ``transition.released_assignments_json``.
    That record is what makes the move undoable — see ``_undo_completion_release``.
    """
    from . import assignments as assignments_crud
    from . import group_assignments as group_assignments_crud
    from . import planned_assignments as planned_crud

    released = await assignments_crud.auto_release_incident_resources(
        db=db,
        incident_id=incident.id,
        current_user=current_user,
        request=request,
        exclude_materials=True,
    )

    group_released, group_entries = await group_assignments_crud.auto_release_group_resources_if_last_stop(
        db=db, incident=incident, current_user=current_user, request=request
    )
    incident.group_resources_released = group_released

    # Its Danach go with it (the queues move up), and the route's when this was its last stop.
    planned = await planned_crud.drop_for_incident(db, incident.id, current_user, request)
    planned += await planned_crud.drop_for_group_if_last_stop(db, incident, current_user, request)

    transition.released_assignments_json = released + group_entries + planned or None

    # The field's open Meldungen (sentences) close with the place (R13, owner
    # decision); Material, Verstärkung and Abholung stay open on purpose.
    await feld_crud.close_messages_on_completion(db, incident, user=current_user, request=request)


async def _kept_elsewhere(db: AsyncSession, left: list["LeftElsewhere"]) -> list[schemas.KeptElsewhere]:
    """What the restores skipped, named, once per resource: a crew member released from both the
    card and its Auftrag is skipped by both restores but stayed in one place."""
    from ..services.incident_history import resource_names  # lazy: that module imports crud

    first: dict[tuple[str, uuid.UUID], LeftElsewhere] = {}
    for item in left:
        first.setdefault((item.resource_type, item.resource_id), item)
    unique = list(first.values())
    names = await resource_names(db, unique)
    return [
        schemas.KeptElsewhere.model_validate(
            {
                "resource_type": item.resource_type,
                "resource_id": item.resource_id,
                "name": names.get((item.resource_type, item.resource_id), ""),
                "holder_kind": item.holder.kind if item.holder else None,
                "holder_id": item.holder.holder_id if item.holder else None,
                "holder_label": item.holder.label if item.holder else None,
            }
        )
        for item in unique
    ]


async def _undo_completion_release(
    db: AsyncSession,
    incident: Incident,
    current_user: User,
    request: Request | None,
) -> None:
    """Leaving ``complete`` puts the crew back.

    Completing an incident empties its card — every person and every vehicle is
    released, and the Auftrag's squad with them on the last stop. Until this
    existed, reverting the move (the Abbrechen of any completion gate, or simply
    dragging the card back out of Abgeschlossen) restored the status and nothing
    else: the incident reappeared with no crew, no vehicles, no Einsatzleiter, and
    the operator had to rebuild it from memory.

    It runs inside the same transaction as the status change, which is the whole
    point of doing it here rather than as a second call from the browser: there is
    no window in which the incident is open again but its crew is still released.

    Only the most recent completion is undone, and only once — its record is
    cleared as it is consumed, so a later reopen cannot replay it.

    Raises:
        DomainError: ``event_archived_no_new`` – the Ereignis is archived
    """
    from . import assignments as assignments_crud
    from . import group_assignments as group_assignments_crud
    from . import planned_assignments as planned_crud

    # A reopened card is open work again, like a new one: it waits for an archive under way
    # and is refused on an archived Ereignis, so the archive's check cannot miss it. After the
    # card's lock (the caller's), before the resource locks below (`crud/locking.py`).
    await events_crud.ensure_event_open(db, incident.event_id)
    result = await db.execute(
        select(StatusTransition)
        .where(
            StatusTransition.incident_id == incident.id,
            StatusTransition.to_status == "complete",
            StatusTransition.released_assignments_json.isnot(None),
        )
        .order_by(StatusTransition.timestamp.desc())
        .limit(1)
    )
    completion = result.scalar_one_or_none()
    if completion is not None:
        entries = completion.released_assignments_json
        # One lock over every released resource, in the global order, before either table is read:
        # an assign of one of them that runs meanwhile is seen, not raced (Astra hunt 2026-12-12,
        # kp-rueck-3). Both restores then skip what is Jetzt on another Einsatz or Auftrag.
        await lock_resources(db, await _released_resources(db, entries))
        left: list[LeftElsewhere] = []
        await assignments_crud.restore_released_assignments(
            db, entries, incident.event_id, current_user, request, own_group_id=incident.group_id, kept=left
        )
        group_restored = await group_assignments_crud.restore_released_group_resources(
            db, entries, incident.event_id, current_user, request, reopened_incident_id=incident.id, kept=left
        )
        incident.kept_elsewhere = await _kept_elsewhere(db, left)
        await planned_crud.restore_dropped(db, entries, incident.event_id)
        completion.released_assignments_json = None
        # Same flag the release sets: it is what makes the caller broadcast the
        # Auftrag, and the route's card changed here just as much as it did there.
        incident.group_resources_released = group_restored > 0
        await db.flush()


async def update_incident(
    db: AsyncSession,
    incident_id: uuid.UUID,
    incident_update: schemas.IncidentUpdate,
    current_user: User,
    request: Request,
) -> Incident | None:
    """
    Update incident with audit logging.

    Raises:
        StatusChangedError: The body moves the status from a ``from_status`` that is
            no longer the card's (see ``_guard_seen_status``)
        TextConflictError: A text field in ``text_base`` was saved by somebody else
            since the client saw it (see ``_guard_text_base``)
    """
    text_base = incident_update.text_base or {}
    if incident_update.status is not None or text_base or "location_address" in incident_update.model_fields_set:
        # A status move is compared with the card's real status, and a guarded text with
        # the stored text, so two near-simultaneous writes must serialise – the same locks
        # `update_incident_status` takes, in the order of `crud/locking.py`: the Auftrag it
        # is on and the one the body moves it into, then the incident. Completion releases
        # the route's squad under that lock. A new address may settle «Neue Adresse».
        await _lock_for_status_write(db, incident_id, incident_update.status, [incident_update.group_id])
    incident = await get_incident(db, incident_id)
    if not incident:
        return None

    # Capture before state
    before_state = {
        "title": incident.title,
        "type": incident.type,
        "priority": incident.priority,
        "status": incident.status,
        "location_address": incident.location_address,
        "group_id": str(incident.group_id) if incident.group_id else None,
        # "Telefonisch gemeldet" is a claim, not evidence (plan 26 §11), so a
        # correction of one has to be readable in the audit trail.
        "source": incident.source,
        "abschnitt": incident.abschnitt,
        **{field: getattr(incident, field) for field in _TEXT_FIELDS},
    }

    old_status = incident.status

    # Apply updates. `from_status` / `override_status` describe the move and `text_base`
    # the texts the client saw – none of them are columns.
    update_data = incident_update.model_dump(exclude_unset=True)
    seen_status = update_data.pop("from_status", None)
    override_status = update_data.pop("override_status", None)
    update_data.pop("text_base", None)
    await _guard_text_base(db, incident, text_base, update_data)
    stale_seen_status = (
        await _guard_seen_status(db, incident, update_data["status"], seen_status, override_status)
        if update_data.get("status") is not None
        else None
    )
    # Leaving an Auftrag changes that route's stop list too: lock it like every
    # other stop mutation, so the guarded undo-restore in
    # ``groups.reorder_group_stops`` cannot interleave with the detach. Both
    # Aufträge in id order, before the incident row is written (``crud/locking.py``);
    # after a status lock above these are already held.
    leaving_group_id = incident.group_id if "group_id" in update_data else None
    if leaving_group_id is not None and leaving_group_id != update_data.get("group_id"):
        joining_group_id = update_data.get("group_id")
        await lock_groups(db, [leaving_group_id, joining_group_id])
        if joining_group_id is not None:
            await _validate_and_lock_group(db, joining_group_id, incident.event_id)  # held already: a check
    elif update_data.get("group_id") is not None:
        await _validate_and_lock_group(db, update_data["group_id"], incident.event_id)

    # Detect an Auftrag (incident group) attach: when moving into a new group,
    # stamp group_position to the end of that route after the field is applied.
    attaching_group_id = None
    if "group_id" in update_data:
        new_group_id = update_data["group_id"]
        if new_group_id is not None and new_group_id != incident.group_id:
            attaching_group_id = new_group_id

    for field, value in update_data.items():
        setattr(incident, field, value)
    offer = incident.address_offer
    if (
        offer
        and offer["answer"] is None
        and not offer.get("pin")
        and "location_address" in update_data
        and same_place(incident.location_address, offer["address"], await read(db, HOME_CITY))
    ):
        # Somebody typed the offered address: that is the answer, with the point they set.
        incident.address_offer = {**offer, "answer": "taken"}
    # The schema checks each coordinate; only the merged row shows half a pair – a pin nobody
    # can place.
    if (incident.location_lat is None) != (incident.location_lng is None):
        raise DomainError(
            ErrorCode.COORDINATES_INCOMPLETE,
            "Koordinaten nur als Paar: Breiten- und Längengrad angeben oder beide leeren.",
            status_code=422,
        )

    if attaching_group_id is not None:
        max_pos = await db.scalar(
            select(func.max(Incident.group_position)).where(
                Incident.group_id == attaching_group_id,
                Incident.id != incident.id,
                Incident.deleted_at.is_(None),
            )
        )
        incident.group_position = (max_pos + 1) if max_pos is not None else 0

    # Joining an Auftrag moves the STOP, never its resources. Whatever was
    # assigned to this incident before the grouping keeps hanging on the incident
    # — see `TestJoiningAnAuftragLeavesTheStopsOwnResources`.
    #
    # This is a decision, not an omission. The two ownerships mean different
    # things at the one moment where it counts: completing a stop releases the
    # incident's own personnel and vehicles (`_apply_completion_release`), while
    # the route's squad is only released on the LAST stop. Re-parenting the rows
    # onto the Auftrag would therefore silently widen their scope — the Kettensäge
    # somebody put on THIS Schadenplatz would ride to the next one and stay out —
    # as a side effect of a drag, and detaching the stop again would not undo it.
    # Keeping them is also the reversible half: remove the stop from the Auftrag
    # and the incident is exactly what it was.
    #
    # What was missing was never the data, only the surface: the detail rendered
    # the route's roll-up *exclusively*, so those rows were invisible and could
    # not be released. That is now the «Nur dieser Einsatz» block in
    # `operation-detail-content.tsx`, which needs no migration — nothing was ever
    # destroyed, so every already-grouped incident's own resources reappear the
    # moment the new detail is deployed.

    incident.updated_at = datetime.now(UTC)

    # If status changed, create a status transition record
    print_due = False
    if incident.status != old_status:
        # Decided before the transition row joins the session — see the helper.
        print_due = await _dispatch_print_due(db, incident.id, old_status, incident.status)
        transition = StatusTransition(
            incident_id=incident.id,
            from_status=old_status,
            to_status=incident.status,
            user_id=current_user.id,
            notes=None,
            seen_status=stale_seen_status,
        )
        db.add(transition)

        # Entering complete always runs release side effects, even after reopening.
        if incident.status == "complete":
            incident.completed_at = datetime.now(UTC)
            await _apply_completion_release(db, incident, transition, current_user, request)
        elif old_status == "complete":
            incident.completed_at = None
            await _undo_completion_release(db, incident, current_user, request)
        # After the reopen above put its vehicles back.
        from ..services import training_end  # circular: it reaches the Regie, which reads incidents

        await training_end.stop_drives_on_real_dispatch(db, incident, old_status)

    # Capture after state
    after_state = {
        "title": incident.title,
        "type": incident.type,
        "priority": incident.priority,
        "status": incident.status,
        "location_address": incident.location_address,
        "group_id": str(incident.group_id) if incident.group_id else None,
        "source": incident.source,
        "abschnitt": incident.abschnitt,
        **{field: getattr(incident, field) for field in _TEXT_FIELDS},
    }

    # Calculate changes
    changes = calculate_changes(before_state, after_state)
    if stale_seen_status is not None:
        # Same key the status route writes: the board showed another status (see `_guard_seen_status`).
        changes["seen_status"] = stale_seen_status

    # Log if changed
    if changes:
        await log_action(
            db=db,
            action_type="update",
            resource_type="incident",
            resource_id=incident.id,
            user=current_user,
            changes=changes,
            request=request,
        )

    # Update event activity timestamp
    await events_crud.update_event_activity(db, incident.event_id)

    # Auto-print the assignment slip on the incident's FIRST dispatch — into `enroute`
    # OR straight into `active` (Anfahrt is skippable), never twice. The rule and its
    # history live in `_dispatch_print_due`.
    if print_due:
        from ..services import settings as settings_service
        from . import print_jobs as print_crud

        if await settings_service.read(db, settings_service.PRINTER_ENABLED) and await settings_service.read(
            db, settings_service.PRINTER_AUTO_ANFAHRT
        ):
            try:
                # Wakes the agent after the commit itself (`print_crud.enqueue`).
                await print_crud.queue_assignment_print(db, incident_id)
            except Exception as e:
                logger = logging.getLogger(__name__)
                logger.warning(f"Auto-print failed for incident {incident_id}: {e}")

    await db.flush()
    await db.refresh(incident)
    await kp_front_link_view.attach(db, [incident])  # the status decides what the card asks

    return incident


async def update_incident_status(
    db: AsyncSession,
    incident_id: uuid.UUID,
    new_status: str,
    current_user: User | None,
    request: Request | None,
    notes: str | None = None,
    seen_status: str | None = None,
    override_status: str | None = None,
    *,
    key_share: bool = False,
) -> Incident | None:
    """
    Update incident status and create status transition record.

    ``key_share``: see ``_lock_for_status_write`` – for a caller that holds the numbering lock.

    Used for Kanban drag-and-drop.

    The row is locked first (after its Auftrag), so two near-simultaneous moves of
    the same card serialise: the second one reads the status the first one left. ``seen_status``
    is the status the caller's client showed; a move from a stale view is refused
    with ``StatusChangedError`` unless ``override_status`` confirms the real status
    (``_guard_seen_status``). A confirmed stale move keeps what the client saw on
    the transition and in the audit row (``seen_status``).

    ``request`` is None for system-initiated transitions (GPS automation) — there is no
    HTTP request to attribute, and ``log_action`` already handles a missing one by
    recording no IP/user-agent. The chain below (auto-release, unassign) accepts the
    same None for the same reason.

    ``current_user`` is None for a FIELD-originated transition (sweep 27 §P3.3):
    a crew tapping «Angekommen»/«Einsatz beendet» on `/feld` moves the card
    itself, and attributing that to any user would fake provenance — the GPS
    automation has a system user because it IS a system, but a field tap is a
    named crew member who holds no user row. The transition and audit rows carry
    no user then; `notes` and the audit's `source: feld` say who and why.
    Such transitions never enter or leave `complete` — closing a Schadenplatz
    stays the operator's decision, and the release cascade requires an actor.

    When status is changed to 'complete', automatically releases personnel
    and vehicles (but keeps materials assigned as they may be left on site).
    """
    # The incident's Auftrag first, then the incident (`crud/locking.py`): completing
    # the last stop releases the route's squad under the Auftrag lock, and a stop
    # reorder takes the same two rows in the same order. The rows are re-read
    # (populate_existing), so a copy the caller loaded earlier cannot hide a commit
    # that landed while this request waited. A reopen also writes to the Aufträge its
    # completion released (`_reopen_group_ids`), so they are locked here too.
    await _lock_for_status_write(db, incident_id, new_status, key_share=key_share)
    incident = await get_incident(db, incident_id)
    if not incident:
        return None

    stale_seen_status = await _guard_seen_status(db, incident, new_status, seen_status, override_status)
    old_status = incident.status

    # Update status
    incident.status = new_status
    incident.updated_at = datetime.now(UTC)

    # Decided before the transition row joins the session — see the helper.
    print_due = await _dispatch_print_due(db, incident.id, old_status, new_status)

    # Create status transition record. It is written BEFORE the release below so
    # the release has a transition to hang its record on — undoing a completion
    # means undoing exactly what THAT completion closed.
    transition = StatusTransition(
        incident_id=incident.id,
        from_status=old_status,
        to_status=new_status,
        user_id=current_user.id if current_user else None,
        notes=notes,
        seen_status=stale_seen_status,
    )
    db.add(transition)

    # Entering complete always runs release side effects, even after reopening.
    if new_status == "complete" and old_status != "complete":
        if current_user is None:
            raise ValueError("Completing an incident requires an acting user")
        incident.completed_at = datetime.now(UTC)
        await _apply_completion_release(db, incident, transition, current_user, request)
    elif old_status == "complete" and new_status != "complete":
        # Only a real reopen: «Abgeschlossen» sent again (a retried completion) keeps the record
        # for the reopen that comes later and puts nobody back on a closed card.
        if current_user is None:
            raise ValueError("Reopening a completed incident requires an acting user")
        incident.completed_at = None
        await _undo_completion_release(db, incident, current_user, request)
    # After the reopen above put its vehicles back.
    from ..services import training_end  # circular: it reaches the Regie, which reads incidents

    await training_end.stop_drives_on_real_dispatch(db, incident, old_status)

    # Log to audit
    await log_action(
        db=db,
        action_type="status_change",
        resource_type="incident",
        resource_id=incident.id,
        user=current_user,
        changes={
            "status": {"before": old_status, "after": new_status},
            "notes": notes,
            # The operator moved a card whose status their board showed as something else,
            # after «Gerade geändert» told them so.
            **({"seen_status": stale_seen_status} if stale_seen_status is not None else {}),
            # The one caller that passes no user is the field auto-move; the
            # Einsatztagebuch tells the provenances apart by this.
            **({"source": "feld"} if current_user is None else {}),
        },
        request=request,
    )

    # The GPS automation is nobody at work (`events.active_at`).
    from ..services.gps_automation import GPS_SYSTEM_USER_ID  # circular: it moves cards through here

    if current_user is None or current_user.id != GPS_SYSTEM_USER_ID:
        await events_crud.update_event_activity(db, incident.event_id)

    # Auto-print the assignment slip on the first dispatch — same rule as
    # update_incident above (`_dispatch_print_due`): into `enroute` or straight
    # into `active`, once per incident, ever.
    if print_due:
        from ..services import settings as settings_service
        from . import print_jobs as print_crud

        if await settings_service.read(db, settings_service.PRINTER_ENABLED) and await settings_service.read(
            db, settings_service.PRINTER_AUTO_ANFAHRT
        ):
            try:
                # Wakes the agent after the commit itself (`print_crud.enqueue`).
                await print_crud.queue_assignment_print(db, incident_id)
            except Exception as e:
                logger = logging.getLogger(__name__)
                logger.warning(f"Auto-print failed for incident {incident_id}: {e}")

    await db.flush()
    await db.refresh(incident)
    await kp_front_link_view.attach(db, [incident])  # the status decides what the card asks

    return incident


async def _incident_resource_rows(db: AsyncSession, incident_id: uuid.UUID) -> dict[tuple[str, uuid.UUID], uuid.UUID]:
    rows = await db.execute(
        select(IncidentAssignment.resource_type, IncidentAssignment.resource_id, IncidentAssignment.id).where(
            IncidentAssignment.incident_id == incident_id,
            IncidentAssignment.unassigned_at.is_(None),
        )
    )
    return {(kind, resource_id): assignment_id for kind, resource_id, assignment_id in rows}


async def _other_deployments(
    db: AsyncSession, refs: set[tuple[str, uuid.UUID]]
) -> list[tuple[str, uuid.UUID, uuid.UUID, datetime]]:
    """The deleted card is hidden before this read. Include legitimate parallel deployments."""
    rows: list[tuple[str, uuid.UUID, uuid.UUID, datetime]] = []
    for kind in sorted({kind for kind, _ in refs}):
        ids = {rid for resource_type, rid in refs if resource_type == kind}
        deployed = active_deployments(kind)
        deployments = await db.execute(select(deployed).where(deployed.c.resource_id.in_(ids)))
        rows.extend((kind, rid, assignment_id, assigned_at) for rid, assignment_id, assigned_at in deployments)
    return rows


async def _unconfirmed_shares(
    db: AsyncSession, pairs: dict[tuple[uuid.UUID, uuid.UUID], tuple[str, uuid.UUID]]
) -> set[tuple[str, uuid.UUID]]:
    """A snapshot on either card can attest a pair of assignment rows.

    Deleting the first card hides its deployment from the second delete. Both
    rows survive, so the first deletion still proves they were shared even after
    several undo cycles. A release and new assignment has a different id.
    """
    if not pairs:
        return set()
    ids = {row_id for pair in pairs for row_id in pair}
    snapshots = await db.execute(
        select(IncidentAssignment.id, AuditLog.changes_json)
        .join(AuditLog, AuditLog.resource_id == IncidentAssignment.incident_id)
        .where(
            IncidentAssignment.id.in_(ids),
            AuditLog.resource_type == "incident",
            AuditLog.action_type.in_(("archive", "delete")),
            AuditLog.timestamp >= IncidentAssignment.assigned_at,
            AuditLog.changes_json.has_key("shared_assignments"),
        )
    )
    known: set[tuple[str, str]] = set()
    for held_id, snapshot in snapshots:
        held = str(held_id)
        if not snapshot:
            continue
        # Older snapshots named only the other rows. For those, the join
        # above requires this row to belong to the card already at its delete.
        if "held_assignments" in snapshot and held not in snapshot["held_assignments"]:
            continue
        known.update((held, shared) for shared in snapshot["shared_assignments"])
    return {
        ref
        for (ours, theirs), ref in pairs.items()
        if (str(ours), str(theirs)) not in known and (str(theirs), str(ours)) not in known
    }


async def delete_incident(
    db: AsyncSession,
    incident_id: uuid.UUID,
    current_user: User,
    request: Request,
) -> bool:
    """
    Soft delete incident (mark as deleted).

    All incidents are soft deleted by setting deleted_at timestamp.
    """
    incident = await lock_incident_with_group(db, incident_id)
    if incident is None or incident.merged_into_id is not None:
        return False
    if incident.deleted_at is not None:
        return True

    # Soft delete (mark deleted). Use ONE `now` for both columns so a later
    # restore can tell whether `completed_at` was stamped as a side effect of
    # the delete (completed_at == deleted_at) versus a pre-existing completion.
    own_rows = await _incident_resource_rows(db, incident_id)
    refs = set(own_rows)
    await lock_resources(db, refs)
    now = datetime.now(UTC)
    incident.deleted_at = now
    if not incident.completed_at:
        incident.completed_at = now

    await db.flush()
    shared_assignments = [str(aid) for _, _, aid, _ in await _other_deployments(db, refs)]
    await log_action(
        db=db,
        action_type="archive",
        resource_type="incident",
        resource_id=incident.id,
        changes={
            "held_assignments": [str(row_id) for row_id in own_rows.values()],
            "shared_assignments": shared_assignments,
        },
        user=current_user,
        request=request,
    )

    # Update event activity timestamp
    await events_crud.update_event_activity(db, incident.event_id)

    await db.flush()
    return True


def _restore_conflict(name: str) -> DomainError:
    return DomainError(
        ErrorCode.INCIDENT_RESTORE_RESOURCE_CONFLICT,
        f"«{name}» ist nicht verfügbar. Die aktuelle Zuweisung bleibt bestehen.",
        params={"name": name},
    )


async def restore_incident(
    db: AsyncSession,
    incident_id: uuid.UUID,
    current_user: User,
    request: Request,
) -> Incident | None:
    """Restore a soft-deleted incident.

    Loads the incident directly (the default query helpers exclude soft-deleted
    rows, so we query the model without the ``deleted_at`` filter).

    Returns:
        The restored incident on success.
        ``None`` if the incident does not exist (endpoint maps to 404).

    Raises ``DomainError`` (409): the incident is not deleted (``incident_already_restored`` –
    a double-click on the undo toast is harmless), it was merged (``incident_restore_merged``),
    an old assignment would conflict with the current deployment or inventory
    (``incident_restore_resource_conflict``), or the Ereignis is archived
    (``event_archived_no_new``).
    """
    incident = await lock_incident_with_group(db, incident_id)
    if incident is None:
        return None

    if incident.deleted_at is None:
        raise DomainError(ErrorCode.INCIDENT_ALREADY_RESTORED, "Der Einsatz ist bereits wiederhergestellt.")
    # A merged report comes back through «Trennen» (POST /unmerge), which also
    # takes its Nachtrag back out of the card it went into. A plain restore
    # would leave the same report on the board twice.
    if incident.merged_into_id is not None:
        raise DomainError(
            ErrorCode.INCIDENT_RESTORE_MERGED,
            "Diese Meldung wurde zusammengeführt. Im Ziel-Einsatz kann sie getrennt werden.",
        )

    # A restored card is open work again, like a new one (``events.ensure_event_open``):
    # after the card's lock, before the resource locks below (`crud/locking.py`) – and before
    # their check, so a person the archive checked out does not hide its reason.
    await events_crud.ensure_event_open(db, incident.event_id)

    # The undo preserves the old assignment rows. Verify inventory under the same
    # locks as assignment and archival before making those rows visible again.
    own_rows = await _incident_resource_rows(db, incident_id)
    refs = set(own_rows)
    resources = await lock_resources(db, refs)
    if refs:
        audit = await db.scalar(
            select(AuditLog.changes_json)
            .where(
                AuditLog.resource_type == "incident",
                AuditLog.resource_id == incident_id,
                AuditLog.action_type.in_(("archive", "delete")),
            )
            .order_by(AuditLog.timestamp.desc())
            .limit(1)
        )
        # Legacy deletes have no inventory snapshot. An assignment that already
        # existed at deletion was an explicit shared deployment and can resume.
        previous = (audit or {}).get("shared_assignments")
        disputed = {}
        for kind, resource_id, assignment_id, assigned_at in await _other_deployments(db, refs):
            if previous is None:
                newly_deployed = assigned_at >= incident.deleted_at
            else:
                newly_deployed = str(assignment_id) not in previous
            if newly_deployed:
                ref = (kind, resource_id)
                disputed[own_rows[ref], assignment_id] = ref
        busy = await _unconfirmed_shares(db, disputed)
        checked_out = set(
            await db.scalars(
                select(EventAttendance.personnel_id).where(
                    EventAttendance.event_id == incident.event_id,
                    EventAttendance.checked_in.is_(False),
                    EventAttendance.personnel_id.in_([rid for kind, rid in refs if kind == "personnel"]),
                )
            )
        )
        for ref in sorted(refs):
            resource = resources.get(ref)
            if (
                resource is None
                or (
                    isinstance(resource, Vehicle | Material)
                    and (resource.archived_at is not None or resource.out_of_service_since is not None)
                )
                or (
                    isinstance(resource, Personnel) and (resource.id in checked_out or resource.status == "unavailable")
                )
            ):
                raise _restore_conflict(resource.name if resource else str(ref[1]))
            if ref in busy and not (isinstance(resource, Material) and resource.consumable):
                raise _restore_conflict(resource.name)

    # If the delete stamped `completed_at` as a side effect (both timestamps set
    # to the same `now`), clear it so the restored incident isn't wrongly
    # "completed". A pre-existing completion (different timestamp) is preserved.
    if incident.completed_at == incident.deleted_at:
        incident.completed_at = None

    # If this incident is a route stop, its old `group_position` slot may have
    # been reused while it was deleted (a replacement stop was added, or the
    # remaining stops were reindexed). Restoring it into the stale slot would
    # collide with the partial unique index `uq_incidents_group_position_active`
    # and raise an IntegrityError. Append it at the end of the active route
    # instead — collision-free regardless of what happened to its old slot.
    # This must run *before* clearing `deleted_at`: the max() query autoflushes
    # pending changes, and we don't want the row re-entering the partial index
    # (which only covers deleted_at IS NULL rows) at its stale slot mid-flush.
    if incident.group_id is not None:
        max_pos = await db.scalar(
            select(func.max(Incident.group_position)).where(
                Incident.group_id == incident.group_id,
                Incident.deleted_at.is_(None),
                Incident.id != incident.id,
            )
        )
        incident.group_position = (max_pos + 1) if max_pos is not None else 0

    incident.deleted_at = None

    await log_action(
        db=db,
        action_type="restore",
        resource_type="incident",
        resource_id=incident.id,
        user=current_user,
        request=request,
    )

    # Update event activity timestamp
    await events_crud.update_event_activity(db, incident.event_id)

    await db.flush()
    await db.refresh(incident)
    await kp_front_link_view.attach(db, [incident])  # the status decides what the card asks

    return incident


async def reorder_incidents(
    db: AsyncSession,
    event_id: uuid.UUID,
    ordered_ids: list[uuid.UUID],
) -> int:
    """Persist a manual board order for a status column.

    `ordered_ids` is the target column's cards top-to-bottom; each card's
    `position` is set to its index. Only incidents belonging to `event_id`
    (and not soft-deleted) are touched — unknown ids are ignored so a stale
    client can't corrupt another event's order. Status is intentionally NOT
    changed here; a cross-column move persists status via the normal update
    path, keeping its side effects (status transitions, auto-release) intact.

    Returns the number of cards repositioned.
    """
    if not ordered_ids:
        return 0

    result = await db.execute(
        select(Incident).where(
            Incident.event_id == event_id,
            Incident.id.in_(ordered_ids),
            Incident.deleted_at.is_(None),
        )
    )
    incidents_by_id = {incident.id: incident for incident in result.scalars().all()}

    updated = 0
    for index, incident_id in enumerate(ordered_ids):
        incident = incidents_by_id.get(incident_id)
        if incident is None:
            continue
        if incident.position != index:
            incident.position = index
        updated += 1

    if updated:
        await events_crud.update_event_activity(db, event_id)
        await db.flush()

    return updated


async def _get_assigned_vehicles(db: AsyncSession, incident_id: uuid.UUID) -> list[schemas.AssignedVehicle]:
    """
    Get all assigned vehicles for an incident with vehicle details.

    Internal helper function to populate assigned_vehicles in incident responses.
    """
    # Query active vehicle assignments with vehicle details
    result = await db.execute(
        select(IncidentAssignment, Vehicle)
        .join(Vehicle, Vehicle.id == IncidentAssignment.resource_id)
        .where(
            and_(
                IncidentAssignment.incident_id == incident_id,
                IncidentAssignment.resource_type == "vehicle",
                IncidentAssignment.unassigned_at.is_(None),
            )
        )
        .order_by(IncidentAssignment.assigned_at.asc())
    )

    assigned_vehicles = []
    for assignment, vehicle in result.all():
        assigned_vehicles.append(
            schemas.AssignedVehicle(
                assignment_id=assignment.id,
                vehicle_id=vehicle.id,
                name=vehicle.name,
                type=vehicle.type,
                assigned_at=assignment.assigned_at,
                driver_stay=assignment.driver_stay,
            )
        )

    return assigned_vehicles
