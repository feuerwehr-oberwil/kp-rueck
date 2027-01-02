"""Incident API endpoints."""

import logging
import uuid
from datetime import UTC, datetime
from decimal import Decimal
from typing import Annotated, Any

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    File,
    Form,
    Query,
    Request,
    Response,
    UploadFile,
    status,
)
from sqlalchemy import func as sa_func
from sqlalchemy import literal, select
from sqlalchemy.dialects.postgresql import aggregate_order_by
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute
from sqlalchemy.sql.elements import ColumnElement
from sqlalchemy.sql.selectable import ScalarSelect

from .. import models, schemas
from ..auth.dependencies import CurrentEditor, CurrentUser
from ..crud import events as events_crud
from ..crud import feld as feld_crud
from ..crud import incidents as crud
from ..crud import kp_messages as kp_messages_crud
from ..crud import reko as reko_crud
from ..crud.locking import lock_incident, lock_incident_with_group, lock_pair
from ..crud.repeats import already_sent
from ..database import get_db
from ..middleware.rate_limit import RateLimits, limiter
from ..schemas.kp_front_link import LinkAnswer
from ..services import duplicates, incident_display, incident_history, kp_front_handoff, kp_front_link, new_address
from ..services.audit import log_action
from ..services.board_cards import board_response, broadcast_repointed
from ..services.rapport_rows import STATUS_LABELS
from ..storable_body import StorableRoute
from ..utils.answers import EVENT_ARCHIVED, NO_EVENT, NO_INCIDENT, refusals
from ..utils.error_codes import CodedHTTPException, ErrorCode
from ..utils.errors import ErrorMessages
from ..websocket_manager import (
    broadcast_assignment_update,
    broadcast_group_update,
    broadcast_incident_update,
    broadcast_kp_message_update,
    broadcast_reko_update,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/incidents", tags=["incidents"], route_class=StorableRoute)


@router.get("/", response_model=list[schemas.IncidentResponse])
async def list_incidents(
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentUser,
    response: Response,
    event_id: uuid.UUID,  # Required: filter by event
    status: str | None = None,
    skip: int = Query(default=0, ge=0),
    # 500 is an asserted security boundary (tests/test_security/test_input_validation.py).
    # The board does not page through this route: it reads `GET /board`.
    limit: int = Query(default=500, ge=1, le=500),
) -> list[schemas.IncidentResponse]:
    """
    List incidents for a specific event, one page of at most 500.

    Sets `X-Total-Count` to the number of incidents matching the filters before
    skip/limit, so a caller can tell a full list from one page of it: the body is a
    plain array either way.

    Args:
        event_id: Event ID to filter incidents (required)
        status: Optional status filter
        skip: Pagination offset
        limit: Max number of results (default 500, max 500)
    """
    incidents = await crud.get_incidents(
        db=db,
        event_id=event_id,
        skip=skip,
        limit=limit,
        status=status,
    )
    # A first page that is not full IS the whole list – no second query for it.
    if skip == 0 and len(incidents) < limit:
        total = len(incidents)
    else:
        total = await crud.count_incidents(db=db, event_id=event_id, status=status)
    response.headers["X-Total-Count"] = str(total)
    return await incident_display.incidents_with_display(db, incidents)


# MUST be declared before /{incident_id} for the same reason as /sync-version.
@router.get("/board", response_model=list[schemas.IncidentResponse])
async def list_board_incidents(
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentUser,
    event_id: uuid.UUID,
) -> list[schemas.IncidentResponse]:
    """
    Every Einsatz of an Ereignis in one read, the closed ones too: what the board draws.

    No page and no limit. A board has no «next page», so a card that is not in the answer
    cannot be reached. One statement selects the rows: a card that another desk moves
    meanwhile is neither left out nor returned twice, which pages over `position` could not
    promise. The token wall reads the same way (`api/viewer.py`). `GET /` is the paged list.
    """
    incidents = await crud.get_incidents(db=db, event_id=event_id, limit=None)
    return await incident_display.incidents_with_display(db, incidents)


def _count_and_latest(
    stamp: InstrumentedAttribute[datetime], *where: ColumnElement[bool]
) -> tuple[ScalarSelect[int], ScalarSelect[datetime]]:
    """How many rows `stamp`'s table has (matching `where`) and their newest `stamp` – a part of
    `get_sync_version`, as two scalar subqueries for one round trip."""
    return (
        select(sa_func.count()).select_from(stamp.class_).where(*where).scalar_subquery(),
        select(sa_func.max(stamp)).where(*where).scalar_subquery(),
    )


def _fingerprint(
    row_id: InstrumentedAttribute[uuid.UUID], fields: list[InstrumentedAttribute[Any]], *where: ColumnElement[bool]
) -> ScalarSelect[str]:
    """md5 over `fields` of the matching rows, ordered by `row_id` – a part of `get_sync_version`
    for edits that change neither a count nor a timestamp."""
    row = sa_func.concat_ws(":", row_id, *fields)
    return (
        select(sa_func.md5(sa_func.coalesce(sa_func.string_agg(row, aggregate_order_by(literal(","), row_id)), "")))
        .where(*where)
        .scalar_subquery()
    )


@router.get("/sync-version", response_model=schemas.SyncVersion)
async def get_sync_version(
    current_user: CurrentUser,
    event_id: str = Query(...),
    db: AsyncSession = Depends(get_db),
) -> schemas.SyncVersion:
    """Return a quick hash of the current state for change detection.

    Lightweight endpoint that returns a version string based on incident count
    and latest update timestamp. Clients can poll this cheaply and only do a
    full refresh when the version changes.

    MUST be declared before /{incident_id}: a path param route declared first
    would swallow "sync-version" as an incident id and 422 — which silently
    killed the polling fallback's change detection.
    """
    result = await db.execute(
        select(
            sa_func.count(models.Incident.id),
            sa_func.max(models.Incident.updated_at),
        )
        .where(models.Incident.event_id == event_id)
        .where(models.Incident.deleted_at.is_(None))
    )
    row = result.one()
    count = row[0] or 0
    latest = row[1]

    # Also check assignment changes (crew/vehicle/material changes). A release only stamps
    # unassigned_at – count and max(assigned_at) stay put – so it is part of the version too.
    assignment_result = await db.execute(
        select(
            sa_func.count(models.IncidentAssignment.id),
            sa_func.max(models.IncidentAssignment.assigned_at),
            sa_func.max(models.IncidentAssignment.unassigned_at),
        )
        .join(models.Incident, models.IncidentAssignment.incident_id == models.Incident.id)
        .where(models.Incident.event_id == event_id)
        .where(models.Incident.deleted_at.is_(None))
    )
    a_row = assignment_result.one()
    a_count = a_row[0] or 0
    a_latest = a_row[1]
    a_unassigned_latest = a_row[2]

    # Also fold in Auftrag (incident group) changes so the polling fallback
    # notices group create/rename/reorder even if a group_update WS event is missed.
    group_result = await db.execute(
        select(
            sa_func.count(models.IncidentGroup.id),
            sa_func.max(models.IncidentGroup.updated_at),
        )
        .where(models.IncidentGroup.event_id == event_id)
        .where(models.IncidentGroup.deleted_at.is_(None))
    )
    g_row = group_result.one()
    g_count = g_row[0] or 0
    g_latest = g_row[1]

    group_assignment_result = await db.execute(
        select(
            sa_func.count(models.IncidentGroupAssignment.id),
            sa_func.max(models.IncidentGroupAssignment.assigned_at),
            sa_func.max(models.IncidentGroupAssignment.unassigned_at),
        )
        .join(
            models.IncidentGroup,
            models.IncidentGroupAssignment.incident_group_id == models.IncidentGroup.id,
        )
        .where(models.IncidentGroup.event_id == event_id)
    )
    ga_row = group_assignment_result.one()
    ga_count = ga_row[0] or 0
    ga_assigned_latest = ga_row[1]
    ga_unassigned_latest = ga_row[2]

    # Field-report tables: Reko (arrived_at, submission) and Schadenplatz-Rapport
    # (arrival, pickup, rapport filing) don't touch Incident.updated_at, so without
    # this the polling fallback never noticed them — with the WebSocket down, the
    # board and the Übungssteuerung showed stale field state until a manual reload.
    reko_result = await db.execute(
        select(sa_func.max(models.RekoReport.updated_at))
        .join(models.Incident, models.RekoReport.incident_id == models.Incident.id)
        .where(models.Incident.event_id == event_id)
        .where(models.Incident.deleted_at.is_(None))
    )
    reko_latest = reko_result.scalar_one_or_none()

    report_result = await db.execute(
        select(sa_func.max(models.SchadenplatzReport.updated_at))
        .join(models.Incident, models.SchadenplatzReport.incident_id == models.Incident.id)
        .where(models.Incident.event_id == event_id)
        .where(models.Incident.deleted_at.is_(None))
    )
    report_latest = report_result.scalar_one_or_none()

    # Everything else the board's snapshot reads (hunt 2026-11-24): readiness, the roster,
    # the depot, attendance, the special functions and the settings. Without them a REST
    # fallback poll saw «same version» while another desk marked a vehicle not ready or
    # checked somebody out – and certified the stale board as current. Station-wide tables
    # count for every Ereignis.
    inputs: list[ScalarSelect[int] | ScalarSelect[datetime] | ScalarSelect[datetime | None] | ScalarSelect[str]] = [
        *_count_and_latest(models.Vehicle.updated_at),
        *_count_and_latest(models.Personnel.updated_at),
        *_count_and_latest(models.Material.updated_at),
        *_count_and_latest(models.Setting.updated_at),
        *_count_and_latest(models.EventAttendance.updated_at, models.EventAttendance.event_id == event_id),
        *_count_and_latest(models.EventSpecialFunction.assigned_at, models.EventSpecialFunction.event_id == event_id),
        # «Notizen» on the cards: a hand-written Verlauf line on an Einsatz, and its correction,
        # touch no incident row.
        *_count_and_latest(
            models.JournalEntry.created_at,
            models.JournalEntry.event_id == event_id,
            models.JournalEntry.kind == "manual",
            models.JournalEntry.incident_id.is_not(None),
        ),
        # An archive or restore (mock pick 14): the polling board reads the Ereignis again.
        select(models.Event.archived_at).where(models.Event.id == event_id).scalar_subquery(),
    ]
    # A flag-only edit of a live assignment («bleibt vor Ort», a new EL, the Reko's purpose)
    # moves no count and no timestamp: a fingerprint of those fields does.
    ia, ga = models.IncidentAssignment, models.IncidentGroupAssignment
    mg, pei, fr = models.MaterialGroup, models.PersonnelExternalIdentity, models.FieldRequest
    inputs += [
        # The material groups (Module) the depot list is grouped by: a rename touches no
        # material row (station-wide, like the depot).
        _fingerprint(mg.id, [mg.name, mg.location, mg.location_sort_order]),
        # Who is linked to Divera and so can be alarmed (`divera_linked`): a roster sync that
        # only links a person touches no personnel row.
        _fingerprint(pei.id, [pei.personnel_id, pei.provider]),
        # The Feld requests on the cards («Material nötig», gesehen, in Arbeit, erledigt): a
        # request has no `updated_at`, and the incident row does not move with it.
        _fingerprint(
            fr.id,
            [fr.status, fr.item, fr.quantity, fr.text, fr.seen_at, fr.in_progress_at],
            fr.incident_id.in_(select(models.Incident.id).where(models.Incident.event_id == event_id)),
        ),
        _fingerprint(
            ia.id,
            [ia.driver_stay, ia.is_leader, ia.purpose, ia.reko_position],
            ia.incident_id.in_(select(models.Incident.id).where(models.Incident.event_id == event_id)),
            ia.unassigned_at.is_(None),
        ),
        _fingerprint(
            ga.id,
            [ga.driver_stay, ga.is_leader],
            ga.incident_group_id.in_(select(models.IncidentGroup.id).where(models.IncidentGroup.event_id == event_id)),
            ga.unassigned_at.is_(None),
        ),
    ]
    inputs_row = (await db.execute(select(*inputs))).one()
    inputs_str = "-".join(value.isoformat() if isinstance(value, datetime) else str(value or 0) for value in inputs_row)

    # Combine into version string
    latest_str = latest.isoformat() if latest else "0"
    a_latest_str = a_latest.isoformat() if a_latest else "0"
    a_unassigned_str = a_unassigned_latest.isoformat() if a_unassigned_latest else "0"
    g_latest_str = g_latest.isoformat() if g_latest else "0"
    ga_assigned_str = ga_assigned_latest.isoformat() if ga_assigned_latest else "0"
    ga_unassigned_str = ga_unassigned_latest.isoformat() if ga_unassigned_latest else "0"
    reko_str = reko_latest.isoformat() if reko_latest else "0"
    report_str = report_latest.isoformat() if report_latest else "0"
    version = (
        f"{count}-{latest_str}-{a_count}-{a_latest_str}-{a_unassigned_str}-{g_count}-{g_latest_str}-"
        f"{ga_count}-{ga_assigned_str}-{ga_unassigned_str}-{reko_str}-{report_str}-{inputs_str}"
    )
    return schemas.SyncVersion(version=version)


def _candidate_response(candidate: duplicates.DuplicateCandidate, home_city: str) -> schemas.DuplicateCandidate:
    incident = candidate.incident
    return schemas.DuplicateCandidate(
        id=incident.id,
        title=incident.title,
        type=incident.type,
        status=incident.status,
        location_address=incident.location_address,
        location_display=incident_display.location_display(incident.location_address, home_city),
        location_lat=incident.location_lat,
        location_lng=incident.location_lng,
        distance_m=candidate.distance_m,
        match=candidate.match,
        created_at=incident.created_at,
    )


async def duplicate_candidates_response(
    db: AsyncSession,
    event_id: uuid.UUID,
    *,
    lat: Decimal | None,
    lng: Decimal | None,
    address: str | None,
    exclude_id: uuid.UUID | None = None,
) -> schemas.DuplicateCandidatesResponse:
    """Shared by the board's and `/feld`'s candidate lookups."""
    candidates = await duplicates.find_duplicate_candidates(
        db,
        event_id,
        lat=lat,
        lng=lng,
        address=address,
        exclude_ids=(exclude_id,) if exclude_id else (),
    )
    home_city = await incident_display.get_home_city(db)
    return schemas.DuplicateCandidatesResponse(candidates=[_candidate_response(c, home_city) for c in candidates])


# MUST be declared before /{incident_id} for the same reason as /sync-version.
@router.get("/duplicate-candidates", response_model=schemas.DuplicateCandidatesResponse)
async def get_duplicate_candidates(
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentUser,
    event_id: uuid.UUID = Query(..., description="Ereignis the new report belongs to"),
    lat: Decimal | None = Query(None, ge=-90, le=90),
    lng: Decimal | None = Query(None, ge=-180, le=180),
    address: str | None = Query(None, max_length=500),
    exclude_id: uuid.UUID | None = Query(None, description="The card being checked, when it already exists"),
) -> schemas.DuplicateCandidatesResponse:
    """Open incidents of this Ereignis that are probably the same Schadenplatz.

    Within 50 m of the pin or at a normalised-equal address (street + house
    number); closed, deleted and merged cards and other Ereignisse never match.
    Asked by «Neuer Einsatz» and the pool's attach before a card is made, so
    the operator can answer «Zusammenführen» or «Trotzdem neu».
    """
    return await duplicate_candidates_response(db, event_id, lat=lat, lng=lng, address=address, exclude_id=exclude_id)


async def merge_and_broadcast(
    db: AsyncSession,
    background_tasks: BackgroundTasks,
    result: duplicates.MergeResult,
) -> schemas.MergeResponse:
    """Commit a merge and tell every board: the target changed, the report is gone."""
    report_id = result.report.id
    await db.flush()
    await db.refresh(result.target)
    target_response = await board_response(db, result.target)
    background_tasks.add_task(broadcast_incident_update, target_response.model_dump(mode="json"), "update")
    background_tasks.add_task(broadcast_incident_update, {"id": str(report_id)}, "delete")
    # Crew, vehicles and material may have moved with the card (owner decision
    # 10.10.2026): the resource panels and /feld lists re-read their assignments.
    background_tasks.add_task(
        broadcast_assignment_update,
        {"incident_id": str(result.target.id), "merged_incident_id": str(report_id)},
        "merge",
    )
    background_tasks.add_task(broadcast_reko_update, {"incident_id": str(result.target.id)}, "update")
    background_tasks.add_task(broadcast_kp_message_update, {"incident_id": str(result.target.id)}, "merged")
    await broadcast_repointed(db, result.repointed_ids)
    return schemas.MergeResponse(target=target_response, merged_incident_id=report_id)


@router.post(
    "/merge-report",
    response_model=schemas.MergeResponse,
    responses=refusals(
        {
            400: "The Auftrag does not exist or is of another Ereignis.",
            404: "The Einsatz to merge into does not exist in this Ereignis.",
            409: "The Ereignis is archived, or the Einsatz to merge into is closed or gone.",
        }
    ),
)
async def merge_new_report(
    payload: schemas.MergeReportRequest,
    request: Request,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.MergeResponse:
    """«Zusammenführen» from «Neuer Einsatz»: the report becomes a Nachtrag on `target_id`.

    No new card. The report is still written as its own row (soft-deleted,
    `merged_into_id` set) because it carries the Melder and the provenance, and
    because that row is what «Trennen» brings back. Audited on both rows and in
    the target's Verlauf.
    """
    sent = await already_sent(
        db,
        models.Incident,
        payload.incident.client_request_id,
        models.Incident.event_id == payload.incident.event_id,
    )
    if sent is not None:
        # «Trennen» may have come in between: the report is a card of its own then.
        merged_into = await db.get_one(models.Incident, sent.merged_into_id or payload.target_id)
        return schemas.MergeResponse(target=await board_response(db, merged_into), merged_incident_id=sent.id)

    target = await lock_incident(db, payload.target_id)
    if target is None or target.deleted_at is not None or target.event_id != payload.incident.event_id:
        raise CodedHTTPException(404, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND)
    try:
        report = await crud.create_incident(
            db=db,
            incident=payload.incident.model_copy(update={"group_id": None}),
            current_user=current_user,
            request=request,
        )
        result = await duplicates.merge_report(db, report=report, target=target, user=current_user, request=request)
    except duplicates.MergeRefusedError as e:
        await db.rollback()
        raise e.to_http() from None
    return await merge_and_broadcast(db, background_tasks, result)


@router.get("/{incident_id}", response_model=schemas.IncidentResponse, responses=refusals({404: NO_INCIDENT}))
async def get_incident(
    incident_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentUser,
) -> schemas.IncidentResponse:
    """Get incident by ID."""
    incident = await crud.get_incident(db, incident_id)
    if not incident:
        raise CodedHTTPException(404, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND)
    return await incident_display.incident_with_display(db, incident)


@router.post(
    "/",
    response_model=schemas.IncidentResponse,
    status_code=status.HTTP_201_CREATED,
    responses=refusals(
        {400: "The Auftrag does not exist or is of another Ereignis.", 404: NO_EVENT, 409: EVENT_ARCHIVED}
    ),
)
async def create_incident(
    incident: schemas.IncidentCreate,
    request: Request,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.IncidentResponse:
    """
    Create new incident (editor only).

    Verifies that the event exists before creating the incident.
    Triggers immediate sync (event-based) after creation.
    """
    # A first try deleted meanwhile is no answer: whoever sends it again wants the card.
    sent = await already_sent(
        db,
        models.Incident,
        incident.client_request_id,
        models.Incident.event_id == incident.event_id,
        models.Incident.deleted_at.is_(None),
    )
    if sent is not None:
        return await incident_display.incident_with_display(db, sent)

    # Verify event exists
    event = await events_crud.get_event_by_id(db, incident.event_id)
    if not event:
        raise CodedHTTPException(status.HTTP_404_NOT_FOUND, ErrorCode.EVENT_NOT_FOUND, ErrorMessages.EVENT_NOT_FOUND)

    new_incident = await crud.create_incident(
        db=db,
        incident=incident,
        current_user=current_user,
        request=request,
    )

    # Trigger immediate sync in background (event-based sync)

    # Convert SQLAlchemy model to Pydantic for response and WebSocket broadcast
    incident_response = await incident_display.incident_with_display(db, new_incident)

    # Broadcast WebSocket update
    background_tasks.add_task(broadcast_incident_update, incident_response.model_dump(mode="json"), "create")

    return incident_response


@router.patch(
    "/{incident_id}",
    response_model=schemas.IncidentUpdateResponse,
    responses=refusals(
        {
            400: "The Auftrag does not exist or is of another Ereignis.",
            404: NO_INCIDENT,
            409: "Somebody else changed the status (`incident_status_changed`) or this text (`text_conflict`) first, or the Ereignis is archived.",
            422: "Only one coordinate of the pair was sent.",
        }
    ),
)
async def update_incident(
    incident_id: uuid.UUID,
    incident_update: schemas.IncidentUpdate,
    request: Request,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.IncidentUpdateResponse:
    """
    Update incident (editor only).

    A text field listed in ``text_base`` is only written if nobody else saved it since the
    client saw it; otherwise 409 ``text_conflict`` (see ``_text_conflict``).
    """
    try:
        incident = await crud.update_incident(
            db=db,
            incident_id=incident_id,
            incident_update=incident_update,
            current_user=current_user,
            request=request,
        )
    except crud.StatusChangedError as e:
        raise _status_changed(e) from e
    except crud.TextConflictError as e:
        raise _text_conflict(e) from e

    if not incident:
        raise CodedHTTPException(404, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND)

    # Convert SQLAlchemy model to Pydantic for response and WebSocket broadcast
    incident_response = await incident_display.incident_with_display(db, incident)

    # Broadcast WebSocket update
    background_tasks.add_task(broadcast_incident_update, incident_response.model_dump(mode="json"), "update")
    if getattr(incident, "group_resources_released", False) and incident.group_id:
        background_tasks.add_task(
            broadcast_group_update,
            {"id": str(incident.group_id), "event_id": str(incident.event_id)},
            "update",
        )

    return _with_kept_elsewhere(incident_response, incident)


@router.post("/reorder", status_code=status.HTTP_204_NO_CONTENT)
async def reorder_incidents(
    reorder: schemas.IncidentReorder,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> None:
    """Persist the manual top-to-bottom card order for a status column (editor only).

    `ordered_ids` lists the column's cards in their new order; each card's
    position is set to its index. Broadcasts so other boards pick up the order.
    """
    updated = await crud.reorder_incidents(
        db=db,
        event_id=reorder.event_id,
        ordered_ids=reorder.ordered_ids,
    )

    if updated:
        background_tasks.add_task(
            broadcast_incident_update,
            {"event_id": str(reorder.event_id), "ordered_ids": [str(i) for i in reorder.ordered_ids]},
            "reorder",
        )


def _with_kept_elsewhere(
    response: schemas.IncidentResponse, incident: models.Incident
) -> schemas.IncidentUpdateResponse:
    """The card for the caller, with what a reopen left elsewhere (`_undo_completion_release`).
    The broadcast was built from ``response`` before this, so other boards get no list."""
    return schemas.IncidentUpdateResponse(
        **response.model_dump(), kept_elsewhere=getattr(incident, "kept_elsewhere", [])
    )


def _status_changed(error: crud.StatusChangedError) -> CodedHTTPException:
    """409 for a status move from a stale board – the facts the «Gerade geändert» dialog says.

    params: ``status`` (where the card is now), ``seconds_ago`` (since that move, by the
    server's clock), ``changed_by`` (absent for a move nobody signed, e.g. from /feld) and
    ``released`` (comma-separated names a «Trotzdem …» out of «Abgeschlossen» puts back).
    """
    params: dict[str, str | int | float] = {"status": error.status}
    if error.changed_at is not None:
        params["seconds_ago"] = max(0, int((datetime.now(UTC) - error.changed_at).total_seconds()))
    if error.changed_by:
        params["changed_by"] = error.changed_by
    if error.released:
        params["released"] = ", ".join(error.released)
    return CodedHTTPException(
        status_code=409,
        code=ErrorCode.INCIDENT_STATUS_CHANGED,
        detail=f"Status geändert: Der Einsatz steht inzwischen auf «{STATUS_LABELS.get(error.status, error.status)}».",
        params=params,
    )


def _text_conflict(error: crud.TextConflictError) -> CodedHTTPException:
    """409 for a text save over somebody else's newer text – what the field's conflict block says.

    params: ``field`` (the column), ``current`` (the stored text), ``changed_at`` (ISO time of
    the last audited change of that field) and ``changed_by`` – both absent when unknown.
    """
    params: dict[str, str | int | float] = {"field": error.field, "current": error.current}
    if error.changed_at is not None:
        params["changed_at"] = error.changed_at.isoformat()
    if error.changed_by:
        params["changed_by"] = error.changed_by
    return CodedHTTPException(
        status_code=409,
        code=ErrorCode.TEXT_CONFLICT,
        detail="Nicht gespeichert: Das Feld wurde inzwischen anderswo geändert.",
        params=params,
    )


@router.post(
    "/{incident_id}/status",
    response_model=schemas.IncidentUpdateResponse,
    responses=refusals({404: NO_INCIDENT, 409: "Somebody else changed the status first, or the Ereignis is archived."}),
)
async def update_status(
    incident_id: uuid.UUID,
    status_update: schemas.StatusTransitionCreate,
    request: Request,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.IncidentUpdateResponse:
    """
    Update incident status.

    Creates status_transitions record. Refused with 409 `incident_status_changed`
    when `from_status` is no longer the card's status – somebody else moved it
    first; `override_status` (the status that answer named) applies it anyway.
    """
    try:
        incident = await crud.update_incident_status(
            db=db,
            incident_id=incident_id,
            new_status=status_update.to_status.value,
            current_user=current_user,
            request=request,
            notes=status_update.notes,
            seen_status=status_update.from_status.value,
            override_status=status_update.override_status.value if status_update.override_status else None,
        )
    except crud.StatusChangedError as e:
        raise _status_changed(e) from e

    if not incident:
        raise CodedHTTPException(404, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND)

    # Convert SQLAlchemy model to Pydantic for response and WebSocket broadcast
    incident_response = await incident_display.incident_with_display(db, incident)

    # Broadcast WebSocket update for status change
    background_tasks.add_task(broadcast_incident_update, incident_response.model_dump(mode="json"), "update")
    if getattr(incident, "group_resources_released", False) and incident.group_id:
        background_tasks.add_task(
            broadcast_group_update,
            {"id": str(incident.group_id), "event_id": str(incident.event_id)},
            "update",
        )

    return _with_kept_elsewhere(incident_response, incident)


@router.get(
    "/{incident_id}/field-report", response_model=schemas.FieldReportState, responses=refusals({404: NO_INCIDENT})
)
async def get_field_report(
    incident_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentUser,
) -> schemas.FieldReportState:
    """The three field reports of one Schadenplatz, as `/feld` returns them."""
    incident = await crud.get_incident(db, incident_id)
    if not incident or incident.deleted_at is not None:
        raise CodedHTTPException(404, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND)
    return schemas.FieldReportState(**await feld_crud.field_report_state(db, incident))


@router.post(
    "/{incident_id}/field-report",
    response_model=schemas.FieldReportState,
    responses=refusals({404: NO_INCIDENT, 409: EVENT_ARCHIVED}),
)
async def set_field_report(
    incident_id: uuid.UUID,
    payload: schemas.FieldReportUpdate,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.FieldReportState:
    """The KP twin of the `/feld` field actions (decision 28).

    The normal case is a radio message: the crew has no signal, no phone or no
    hands and dictates. A field surface whose data can only arrive through that
    surface would make the KP a spectator to its own board — so *everything* a
    crew can tap here, an operator can enter, through the **same CRUD module**
    (`crud/feld.py`). Two thin routers, one implementation.

    Set or clear any of the three: a field present in the body with a value sets
    it, present as `null` clears it, absent leaves it alone. Without that
    distinction an operator correcting the pickup note would wipe the arrival.

    **Provenance is never faked.** This path leaves `field_complete_reported_by`
    and `pickup_requested_by` NULL — they are personnel FKs and no operator is
    the crew — and puts the user in the audit-log entry instead.
    """
    incident = await crud.get_incident(db, incident_id)
    if not incident or incident.deleted_at is not None:
        raise CodedHTTPException(404, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND)

    actor = feld_crud.FieldActor(user=current_user)
    provided = payload.model_fields_set

    if "arrived_at" in provided:
        await feld_crud.record_arrival(db, incident, actor=actor, at=payload.arrived_at, request=request)

    if "field_complete_reported_at" in provided:
        await feld_crud.record_field_complete(
            db, incident, actor=actor, at=payload.field_complete_reported_at, request=request
        )

    if "pickup_needed" in provided and payload.pickup_needed is not None:
        await feld_crud.record_pickup(
            db,
            incident,
            actor=actor,
            needed=payload.pickup_needed,
            note=payload.pickup_note,
            at=payload.pickup_requested_at,
            request=request,
        )
    elif "pickup_note" in provided and incident.pickup_needed:
        # Editing only the note of an open pickup. The waiting time is the
        # operationally decisive fact at 02:00, so `pickup_requested_at` stays.
        await feld_crud.record_pickup(db, incident, actor=actor, needed=True, note=payload.pickup_note, request=request)
    elif payload.pickup_requested_at is not None:
        # Only the time of the open Abholung (the detail's time field). It comes alone: a note
        # sent with it would be that board's copy, maybe older than another operator's edit.
        await feld_crud.correct_pickup_time(db, incident, actor=actor, at=payload.pickup_requested_at, request=request)

    return schemas.FieldReportState(**await feld_crud.field_report_state(db, incident))


@router.get(
    "/{incident_id}/field-messages", response_model=list[schemas.KpFieldMessage], responses=refusals({404: NO_INCIDENT})
)
async def list_field_messages(
    incident_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentUser,
) -> list[models.IncidentFieldMessage]:
    """The KP's messages to this Schadenplatz's squad, oldest first."""
    incident = await crud.get_incident(db, incident_id)
    if not incident or incident.deleted_at is not None:
        raise CodedHTTPException(404, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND)
    return await kp_messages_crud.messages_for_incident(db, incident_id)


@router.post(
    "/{incident_id}/field-messages",
    response_model=schemas.KpFieldMessage,
    status_code=201,
    responses=refusals({404: NO_INCIDENT, 422: "The message is empty."}),
)
async def send_field_message(
    incident_id: uuid.UUID,
    payload: schemas.KpFieldMessageCreate,
    request: Request,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> models.IncidentFieldMessage:
    """«Meldung an den Trupp» — the KP's half of the field message loop (sweep 27 §P3.2).

    Symmetric to the crew's Freitext-Meldung, and deliberately as small: one
    sentence, timestamped, with the sender's display name. The squad reads it on
    `/feld`, where it rides the polled assignments payload; the incident's
    Verlauf and the Meldungen thread read it back via `/timeline`.

    No notification — a bell that tells the KP what the KP just typed would be
    noise. The broadcast keeps other open boards in step.
    """
    if not payload.message.strip():
        raise CodedHTTPException(422, ErrorCode.FIELD_MESSAGE_EMPTY, "Leere Meldung")
    incident = await crud.get_incident(db, incident_id)
    if not incident or incident.deleted_at is not None:
        raise CodedHTTPException(404, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND)

    sent = await already_sent(
        db,
        models.IncidentFieldMessage,
        payload.client_request_id,
        models.IncidentFieldMessage.incident_id == incident.id,
        models.IncidentFieldMessage.message == payload.message.strip(),
    )
    if sent is not None:
        return sent

    row = await kp_messages_crud.create_kp_message(
        db,
        incident,
        user=current_user,
        message=payload.message,
        client_request_id=payload.client_request_id,
        request=request,
    )
    background_tasks.add_task(
        broadcast_kp_message_update,
        {
            "id": str(row.id),
            "incident_id": str(incident_id),
            "message": row.message,
            "author_name": row.author_name,
            "created_at": row.created_at.isoformat(),
        },
        "created",
    )
    return row


# Said when a field request moved on under the operator (another board was faster).
_REQUEST_MOVED_ON = "Diese Anforderung wurde inzwischen geändert – bitte neu laden."


@router.get(
    "/{incident_id}/field-requests",
    response_model=list[schemas.FieldRequestResponse],
    responses=refusals({404: NO_INCIDENT}),
)
async def list_field_requests(
    incident_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentUser,
) -> list[models.FieldRequest]:
    """Everything the field asked of this Schadenplatz, any state, oldest first (R13).

    The card carries only the open ones (``IncidentResponse.field_requests``);
    the detail reads this to show what was handled, by whom and when.
    """
    incident = await crud.get_incident(db, incident_id)
    if not incident or incident.deleted_at is not None:
        raise CodedHTTPException(404, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND)
    return (await feld_crud.requests_for_incidents(db, [incident_id])).get(incident_id, [])


@router.post(
    "/{incident_id}/field-requests",
    response_model=schemas.FieldRequestResponse,
    status_code=201,
    responses=refusals({404: NO_INCIDENT, 422: "The message is empty."}),
)
async def create_field_request(
    incident_id: uuid.UUID,
    payload: schemas.FeldMessageRequest,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> models.FieldRequest:
    """The board twin of the crew's Meldung (decision 28, R13) — taken over the radio.

    Same payload and the same CRUD as ``POST /feld/incidents/{id}/message``, so a
    request dictated by a crew without signal lands as the identical work item,
    with provenance «im KP erfasst». Abholung is not here: it has its own twin
    (``POST /incidents/{id}/field-report``).
    """
    incident = await crud.get_incident(db, incident_id)
    if not incident or incident.deleted_at is not None:
        raise CodedHTTPException(404, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND)
    created = await feld_crud.create_field_request(
        db,
        incident,
        actor=feld_crud.FieldActor(user=current_user),
        message=payload.message,
        kind=payload.kind,
        item=payload.item,
        quantity=payload.quantity,
        client_request_id=payload.client_request_id,
        request=request,
    )
    if created is None:  # the schema already refuses an empty request; belt and braces
        raise CodedHTTPException(422, ErrorCode.FIELD_MESSAGE_EMPTY, "Leere Meldung")
    return created[0]


@router.patch(
    "/{incident_id}/field-requests/{request_id}",
    response_model=schemas.FieldRequestResponse,
    responses=refusals(
        {
            404: "The Einsatz or the request does not exist.",
            409: "The request moved on meanwhile, a finished pickup does not open again, or the Ereignis is archived.",
        }
    ),
)
async def update_field_request(
    incident_id: uuid.UUID,
    request_id: uuid.UUID,
    payload: schemas.FieldRequestStatusUpdate,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> models.FieldRequest:
    """Work a field request: offen → in Arbeit → erledigt, or back to offen (R13).

    The one writer behind the card, the detail and the sidebar, so handling it
    in one place is handling it everywhere. «erledigt» stamps who/when and takes
    the bell entry with it; the crew reads it on `/feld` within one poll.

    The Abholung is special only in its plumbing: «erledigt» on it runs the same
    ``record_pickup(needed=False)`` as «Abholung disponiert» on the chip, so the
    flag the map, Restliste and PDF read and its work item stay one fact. It
    cannot be re-opened here — a new Abholung is a new request.

    Locks in the order of ``crud/locking``: Auftrag → incident → the request row
    (a leaf), so closing the Abholung never waits for the Auftrag while holding it.
    """
    incident = await crud.get_incident(db, incident_id)
    if not incident or incident.deleted_at is not None:
        raise CodedHTTPException(404, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND)
    await lock_incident_with_group(db, incident_id)
    row = await feld_crud.get_request(db, incident_id, request_id, lock=True)
    if row is None:
        raise CodedHTTPException(404, ErrorCode.FIELD_REQUEST_NOT_FOUND, "Anforderung nicht gefunden")
    if payload.expected_status is not None and row.status != payload.expected_status:
        raise CodedHTTPException(409, ErrorCode.FIELD_REQUEST_CHANGED, _REQUEST_MOVED_ON)

    if row.kind == "pickup" and payload.status == "done":
        if row.status == "done":
            await db.commit()  # nothing to do — release the row lock
            return row
        open_pickup = await feld_crud.open_pickup_request(db, incident_id)
        if incident.pickup_needed and open_pickup is not None and open_pickup.id == row.id:
            # THE open Abholung: close it through the flag, like the chip does.
            await feld_crud.record_pickup(
                db, incident, actor=feld_crud.FieldActor(user=current_user), needed=False, request=request
            )
        else:
            # A leftover row that is not the current Abholung: close just it.
            await feld_crud.set_request_status(db, incident, row, status="done", user=current_user, request=request)
            feld_crud._broadcast(db, incident)
    elif row.kind == "pickup" and row.status == "done":
        await db.commit()
        raise CodedHTTPException(
            409,
            ErrorCode.PICKUP_DONE,
            "Eine erledigte Abholung wird nicht wieder geöffnet – neu anfordern («Abholung nötig»).",
        )
    else:
        try:
            changed = await feld_crud.set_request_status(
                db, incident, row, status=payload.status, user=current_user, request=request
            )
        except feld_crud.RequestConflictError:
            await db.commit()
            raise CodedHTTPException(409, ErrorCode.FIELD_REQUEST_CHANGED, _REQUEST_MOVED_ON) from None
        if changed:
            feld_crud._broadcast(db, incident)
        else:
            await db.commit()
    await db.refresh(row)
    return row


@router.post(
    "/{incident_id}/reko-arrived", response_model=schemas.RekoArrivedState, responses=refusals({404: NO_INCIDENT})
)
async def set_reko_arrived(
    incident_id: uuid.UUID,
    payload: schemas.RekoArrivedUpdate,
    background_tasks: BackgroundTasks,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.RekoArrivedState:
    """ "Reko meldet: vor Ort" over the radio (plan 26 §5.2, decision 15).

    The KP twin of `POST /api/reko/{incident_id}/arrived`, which is a form-token
    route and therefore had nowhere to put a message that arrived by radio. It
    reuses `crud.mark_reko_arrived`'s body with the token lookup replaced and
    broadcasts the same two WebSocket events — **a board watching for a field
    message must not be able to tell the difference in anything except the
    provenance line.** The one deliberate difference: no `reko_arrived`
    notification. The message came over the KP's own radio and the operator is
    logging it — a bell/toast here would notify the KP of its own action (same
    rule as the KP-filed rapport). The field path (`POST /api/reko/…/arrived`)
    keeps notifying.

    Idempotent, correctable and clearable: absent `arrived_at` means "now" and
    leaves an existing arrival alone, an explicit one lands at the time the
    message was actually given (five minutes ago, over the radio), and `null`
    clears it, because a mis-heard call is corrected rather than amended.

    The arrival is displayed and written in exactly ONE place, the detail's
    Feldmeldungen row. Do not add a second control for it somewhere else.
    """
    incident = await crud.get_incident(db, incident_id)
    if not incident or incident.deleted_at is not None:
        raise CodedHTTPException(404, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND)

    clear = "arrived_at" in payload.model_fields_set and payload.arrived_at is None
    report = await reko_crud.set_reko_arrived_by_user(
        db, incident_id, user=current_user, at=payload.arrived_at, clear=clear
    )

    await log_action(
        db=db,
        action_type="reko_arrived_cleared" if clear else "reko_arrived",
        resource_type="incident",
        resource_id=incident_id,
        user=current_user,
        changes={"arrived_at": report.arrived_at.isoformat() if report and report.arrived_at else None},
        request=request,
    )

    arrived_at = report.arrived_at if report else None

    background_tasks.add_task(
        broadcast_incident_update,
        {"id": str(incident_id), "reko_arrived_at": arrived_at.isoformat() if arrived_at else None},
        "update",
    )
    background_tasks.add_task(
        broadcast_reko_update,
        {"incident_id": str(incident_id)},
        "arrived",
    )

    return schemas.RekoArrivedState(
        incident_id=incident_id,
        arrived_at=arrived_at,
        arrived_reported_by_user_id=report.arrived_reported_by_user_id if report else None,
    )


@router.get(
    "/{incident_id}/rapport", response_model=schemas.SchadenplatzRapport, responses=refusals({404: NO_INCIDENT})
)
async def get_incident_rapport(
    incident_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.SchadenplatzRapport:
    """The Schadenplatz-Rapport from the board — the same prefill as `/feld` (§4).

    KP parity is a hard requirement, not a convenience (decision 28): the normal
    case is a radio message, and an editor must be able to create a rapport for
    an incident that never had any field contact, fill every field, tick the
    checklist and submit it. **One CRUD module, two thin routers** — the board's
    detail section renders the same form component over this pair.

    Editor-gated rather than `CurrentUser`: the response carries the owner block,
    which is the first citizen PII in kp-rueck (§9).
    """
    incident = await crud.get_incident(db, incident_id)
    if not incident or incident.deleted_at is not None:
        raise CodedHTTPException(404, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND)
    actor = feld_crud.FieldActor(user=current_user)
    return schemas.SchadenplatzRapport(**await feld_crud.get_rapport(db, incident, actor=actor))


@router.put(
    "/{incident_id}/rapport", response_model=schemas.SchadenplatzRapport, responses=refusals({404: NO_INCIDENT})
)
async def save_incident_rapport(
    incident_id: uuid.UUID,
    payload: schemas.RapportUpdate,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.SchadenplatzRapport:
    """The KP twin of the `/feld` upsert, over the same CRUD (decision 28).

    **Provenance is never faked.** This path stamps `*_by_user_id`, leaves the
    personnel columns NULL, and every output prints "(Funkmeldung)". A mixed
    report — crew filed, KP amended — shows both lines, which is why the two
    pairs exist rather than one resolved author.
    """
    incident = await crud.get_incident(db, incident_id)
    if not incident or incident.deleted_at is not None:
        raise CodedHTTPException(404, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND)
    actor = feld_crud.FieldActor(user=current_user)
    return schemas.SchadenplatzRapport(
        **await feld_crud.save_rapport(db, incident, actor=actor, payload=payload, request=request)
    )


@router.post(
    "/{incident_id}/rapport/photos",
    response_model=schemas.RapportPhotosResponse,
    responses=refusals(
        {
            400: "The Rapport has its number of photos.",
            404: NO_INCIDENT,
            413: "The photo is larger than the station allows.",
        }
    ),
)
@limiter.limit(RateLimits.PHOTO_UPLOAD)
async def upload_rapport_photo(
    incident_id: uuid.UUID,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
    file: UploadFile = File(...),
    client_photo_id: Annotated[
        uuid.UUID | None, Form(description="The board's own id for this photo, for a repeat")
    ] = None,
) -> schemas.RapportPhotosResponse:
    """The KP twin of the `/feld` photo upload — the WhatsApp-photo case (§6.1).

    A crew with no signal sends the picture over whatever channel works and the
    operator attaches it here. Same CRUD, same storage, same files on disk;
    provenance stays honest — this stamps the user, not a personnel row.
    """
    incident = await crud.get_incident(db, incident_id)
    if not incident or incident.deleted_at is not None:
        raise CodedHTTPException(404, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND)
    actor = feld_crud.FieldActor(user=current_user)
    photos, filename = await feld_crud.add_photo(
        db, incident, actor=actor, file=file, client_photo_id=client_photo_id, request=request
    )
    return schemas.RapportPhotosResponse(incident_id=incident.id, photos=photos, filename=filename)


@router.delete(
    "/{incident_id}/rapport/photos/{filename}",
    response_model=schemas.RapportPhotosResponse,
    responses=refusals({404: "The Einsatz or the photo does not exist."}),
)
@limiter.limit(RateLimits.PHOTO_UPLOAD)
async def delete_rapport_photo(
    incident_id: uuid.UUID,
    filename: str,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.RapportPhotosResponse:
    """Detach a photo from the board side."""
    incident = await crud.get_incident(db, incident_id)
    if not incident or incident.deleted_at is not None:
        raise CodedHTTPException(404, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND)
    actor = feld_crud.FieldActor(user=current_user)
    photos = await feld_crud.remove_photo(db, incident, actor=actor, filename=filename, request=request)
    return schemas.RapportPhotosResponse(incident_id=incident.id, photos=photos)


@router.get(
    "/{incident_id}/rapport/material-return",
    response_model=schemas.MaterialReturnResponse,
    responses=refusals({404: NO_INCIDENT}),
)
async def get_rapport_material_return(
    incident_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
    include_draft: bool = Query(
        False,
        description="Also answer from a rapport that is still a draft. For the completion gate's prefill only.",
    ),
) -> schemas.MaterialReturnResponse:
    """ "Material zurück – freigeben" (decision 17): what the board may release.

    A read only. The releasing itself goes through the existing per-assignment
    release — a field form must not silently write assignments, and the decision
    stays with the operator.

    ``left_on_site`` is returned separately and is **not** in the release set;
    consumables are in neither (decision 26). ``left_on_site_named`` carries the
    "Weiteres Material" the crew left behind (§18.35) — names with no assignment
    under them, so there is nothing to release and the list says so rather than
    letting an operator read silence as "nothing is left there".

    Also the source of truth for the completion gate's prefill (§18): the same
    answers, plus who filed them, so "Material vor Ort oder ins Magazin?" arrives
    already answered instead of asking the crew's question a second time.

    **The two callers differ in exactly one flag (§18.23).** The release list in
    the incident detail is submitted-only (the default): its click releases
    assignments, and doing that off a half-typed checklist is how a pump gets
    freed while it is still running in a cellar. The completion gate passes
    ``include_draft=true``: it only prefills a dialog the operator confirms, and
    a crew that filled the checklist without pressing *Rapport abschliessen* on
    a phone in the rain is the normal case — throwing its answers away is the
    thing this parameter exists to stop. ``rapport_is_draft`` tells the caller
    which it got, so a draft is never quoted as a filed rapport.
    """
    incident = await crud.get_incident(db, incident_id)
    if not incident or incident.deleted_at is not None:
        raise CodedHTTPException(404, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND)
    returned, left = await feld_crud.material_return_units(db, incident, include_draft=include_draft)
    rapport_by, submitted_at, is_draft = await feld_crud.material_return_attribution(
        db, incident, include_draft=include_draft
    )
    return schemas.MaterialReturnResponse(
        returned=[schemas.MaterialReturnUnit(**unit) for unit in returned],
        left_on_site=[schemas.MaterialReturnUnit(**unit) for unit in left],
        left_on_site_named=await feld_crud.material_left_on_site_named(db, incident, include_draft=include_draft),
        rapport_by=rapport_by,
        rapport_submitted_at=submitted_at,
        rapport_is_draft=is_draft,
    )


@router.patch(
    "/{incident_id}/rapport/material-return",
    response_model=schemas.RapportMaterialDecisionsResponse,
    responses=refusals({404: NO_INCIDENT}),
)
async def apply_rapport_material_decisions(
    incident_id: uuid.UUID,
    payload: schemas.RapportMaterialDecisionsRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.RapportMaterialDecisionsResponse:
    """The completion gate's write-back: where the KP decided each unit stays.

    The GET above is the gate's prefill; this is the confirmed answer going the
    other way. «Vor Ort» sets ``left_on_site`` on the rapport's checklist row
    (or "Weiteres Material" entry, addressed by name), «Magazin» clears it — so
    the Restliste and the Abholliste reflect the KP's decision rather than only
    what the crew happened to tick.

    Deliberately a no-op (``applied: false``) when the incident has no rapport
    row at all: a Schadenplatz that was never dispatched has nothing to record,
    and the board's own release — which the gate performs separately — is the
    whole story there.
    """
    incident = await crud.get_incident(db, incident_id)
    if not incident or incident.deleted_at is not None:
        raise CodedHTTPException(404, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND)
    applied = await feld_crud.apply_material_decisions(db, incident, decisions=payload.decisions)
    return schemas.RapportMaterialDecisionsResponse(applied=applied)


@router.get(
    "/{incident_id}/participants",
    response_model=schemas.IncidentParticipantsResponse,
    responses=refusals({404: NO_INCIDENT}),
)
async def get_incident_participants(
    incident_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentUser,
) -> schemas.IncidentParticipantsResponse:
    """Everyone and everything that was on this incident — the "Beteiligt" roll-up.

    Completing an incident releases its crew, so the board's crew list goes
    empty and the record of who actually turned out only survives in the
    assignment rows (soft-released via ``unassigned_at``). This rolls those rows
    up to one entry per resource so the question "who was there" is answerable
    long after the incident closed.

    Distinct from ``/timeline``, which is the raw chronological event feed: this
    is the summary you would read into a report.
    """
    incident = await crud.get_incident(db, incident_id)
    if not incident:
        raise CodedHTTPException(404, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND)
    return schemas.IncidentParticipantsResponse(participants=await incident_history.participants(db, incident))


@router.get(
    "/{incident_id}/timeline", response_model=schemas.IncidentTimelineResponse, responses=refusals({404: NO_INCIDENT})
)
async def get_incident_timeline(
    incident_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentUser,
) -> schemas.IncidentTimelineResponse:
    """Get the merged event timeline for an incident.

    Combines status transitions, resource assignments (assign + unassign) and
    the field's Freitext-Meldungen into a single chronologically sorted list.
    It is the whole content of the "Verlauf" tab in the operation detail, and
    the source of the message thread shown next to the Feldmeldungen.
    """
    incident = await crud.get_incident(db, incident_id)
    if not incident:
        raise CodedHTTPException(404, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND)
    return schemas.IncidentTimelineResponse(events=await incident_history.timeline(db, incident))


@router.delete("/{incident_id}", status_code=status.HTTP_204_NO_CONTENT, responses=refusals({404: NO_INCIDENT}))
async def delete_incident(
    incident_id: uuid.UUID,
    request: Request,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> None:
    """Soft-delete an incident (every one, live or Übung); `POST /restore` is the undo."""
    success = await crud.delete_incident(
        db=db,
        incident_id=incident_id,
        current_user=current_user,
        request=request,
    )

    if not success:
        raise CodedHTTPException(404, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND)

    # Broadcast WebSocket update for deletion
    background_tasks.add_task(broadcast_incident_update, {"id": str(incident_id)}, "delete")


@router.post(
    "/{incident_id}/restore",
    response_model=schemas.IncidentResponse,
    responses=refusals(
        {
            404: NO_INCIDENT,
            409: "The Einsatz is there already, changed meanwhile or was merged, one of its resources is taken, or the Ereignis is archived.",
        }
    ),
)
async def restore_incident(
    incident_id: uuid.UUID,
    request: Request,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.IncidentResponse:
    """Restore a soft-deleted incident (editor only).

    Powers the "Rückgängig" undo affordance. Idempotency guard: restoring an
    incident that is not deleted returns 409, so a double-click on the undo
    toast is harmless. Unknown ID returns 404. Broadcasts an incident update so
    other boards re-show the card without a manual refresh.
    """
    try:
        incident = await crud.restore_incident(
            db=db,
            incident_id=incident_id,
            current_user=current_user,
            request=request,
        )
    except IntegrityError as e:
        await db.rollback()
        raise CodedHTTPException(
            409,
            ErrorCode.INCIDENT_RESTORE_CONFLICT,
            "Der Einsatz wurde inzwischen geändert. Wiederherstellung erneut versuchen.",
        ) from e

    if not incident:
        raise CodedHTTPException(404, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND)

    # Re-fetch with populated relationships (assigned_vehicles, reko flags, …) so
    # the response mirrors GET /{id} and the frontend can consume it directly.
    populated = await crud.get_incident(db, incident_id)
    incident_response = await incident_display.incident_with_display(db, populated or incident)

    # Broadcast WebSocket update (mirror the update path) so other clients
    # re-show the restored card.
    background_tasks.add_task(broadcast_incident_update, incident_response.model_dump(mode="json"), "update")

    return incident_response


@router.post(
    "/{incident_id}/merge",
    response_model=schemas.MergeResponse,
    responses=refusals(
        {
            400: "The two are one Einsatz, or of two Ereignisse.",
            404: NO_INCIDENT,
            409: "One of the two is closed, merged or gone, or their work cannot be joined.",
        }
    ),
)
async def merge_incident_into(
    incident_id: uuid.UUID,
    payload: schemas.MergeIntoRequest,
    request: Request,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.MergeResponse:
    """«Zusammenführen» on a card: fold this incident into `target_id`.

    The answer to «mögliches Duplikat von …». Any OPEN card (owner decision
    10.10.2026): its crew, vehicles, material, Reko, Rapport, messages, requests
    and flags move to `target_id` (services/merge_work.py); the board asks first
    when the card has work on it. Closed cards on either side: 409.
    Undo: POST /{incident_id}/unmerge.
    """
    report, target = await lock_pair(db, incident_id, payload.target_id)
    if report is None or report.deleted_at is not None or target is None or target.deleted_at is not None:
        raise CodedHTTPException(404, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND)
    try:
        result = await duplicates.merge_report(db, report=report, target=target, user=current_user, request=request)
    except duplicates.MergeRefusedError as e:
        await db.rollback()
        raise e.to_http() from None
    return await merge_and_broadcast(db, background_tasks, result)


@router.post(
    "/{incident_id}/unmerge",
    response_model=schemas.UnmergeResponse,
    responses=refusals(
        {404: NO_INCIDENT, 409: "The Einsatz is not merged, cannot be separated any more, or the Ereignis is archived."}
    ),
)
async def unmerge_incident(
    incident_id: uuid.UUID,
    request: Request,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.UnmergeResponse:
    """«Trennen» / «Rückgängig»: the merged report is its own card again.

    Its Nachtrag leaves the target's «Notizen» only if it still stands there
    verbatim; `note_removed` says which. 409 when it is not merged (a second
    click on the undo, or somebody else was faster).
    """
    report = await db.get(models.Incident, incident_id)
    if report is None:
        raise CodedHTTPException(404, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND)
    if report.merged_into_id is None:
        raise CodedHTTPException(409, ErrorCode.INCIDENT_NOT_MERGED, duplicates.NOT_MERGED)
    report, _target = await lock_pair(db, incident_id, report.merged_into_id)
    if report is None:
        raise CodedHTTPException(404, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND)
    try:
        result = await duplicates.unmerge_report(db, report, user=current_user, request=request)
    except duplicates.MergeRefusedError as e:
        await db.rollback()
        raise e.to_http() from None
    except IntegrityError:
        await db.rollback()
        raise CodedHTTPException(409, ErrorCode.UNMERGE_CONFLICT, ErrorMessages.CONFLICT) from None
    target_id = result.target.id if result.target else None
    note_removed = result.note_removed
    await db.flush()

    restored = await board_response(db, await crud.get_incident(db, incident_id) or report)
    target_response = None
    if target_id is not None:
        target_row = await crud.get_incident(db, target_id)
        if target_row is not None:
            target_response = await incident_display.incident_with_display(db, target_row)
    background_tasks.add_task(broadcast_incident_update, restored.model_dump(mode="json"), "create")
    background_tasks.add_task(
        broadcast_assignment_update, {"incident_id": str(incident_id), "unmerged_from": str(target_id)}, "unmerge"
    )
    background_tasks.add_task(broadcast_reko_update, {"incident_id": str(incident_id)}, "update")
    background_tasks.add_task(broadcast_kp_message_update, {"incident_id": str(incident_id)}, "unmerged")
    if target_response is not None:
        background_tasks.add_task(broadcast_incident_update, target_response.model_dump(mode="json"), "update")
    return schemas.UnmergeResponse(restored=restored, target=target_response, note_removed=note_removed)


@router.post(
    "/{incident_id}/not-duplicate", response_model=schemas.IncidentResponse, responses=refusals({404: NO_INCIDENT})
)
async def dismiss_duplicate(
    incident_id: uuid.UUID,
    request: Request,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.IncidentResponse:
    """«Kein Duplikat»: the card keeps standing on its own and stops asking.

    Locked like a merge: «Kein Duplikat» on one board and «Zusammenführen» on
    another must not both go through on the same card.
    """
    incident = await lock_incident(db, incident_id)
    if incident is None or incident.deleted_at is not None:
        raise CodedHTTPException(404, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND)
    await duplicates.dismiss_duplicate_flag(db, incident, user=current_user, request=request)
    await db.flush()
    response = await board_response(db, incident)
    background_tasks.add_task(broadcast_incident_update, response.model_dump(mode="json"), "update")
    return response


@router.post(
    "/{incident_id}/new-address",
    response_model=schemas.IncidentResponse,
    responses=refusals(
        {404: NO_INCIDENT, 409: "Another board answered differently, or the alarm named a third address since."}
    ),
)
async def answer_new_address(
    incident_id: uuid.UUID,
    reply: schemas.NewAddressAnswer,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.IncidentResponse:
    """«Neue Adresse»: take the address the alarm was corrected to (the map point goes with it), or keep the old one."""
    incident = await lock_incident(db, incident_id)
    if incident is None or incident.deleted_at is not None:
        raise CodedHTTPException(404, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND)
    await new_address.answer(db, incident, reply, user=current_user, request=request)
    return await board_response(db, incident)


@router.post(
    "/{incident_id}/kp-front/link",
    response_model=schemas.IncidentResponse,
    responses=refusals({404: NO_INCIDENT, 409: "Another board answered differently, or KP Front changed it since."}),
)
async def answer_kp_front_link(
    incident_id: uuid.UUID,
    reply: LinkAnswer,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.IncidentResponse:
    """One tap on the live link's block: connect or not, which Einsatz counts, release, the end in KP Front."""
    incident = await kp_front_link.answer(db, incident_id, reply, user=current_user, request=request)
    if incident is None:
        raise CodedHTTPException(404, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND)
    return await board_response(db, incident)


@router.get(
    "/{incident_id}/kp-front", response_model=kp_front_handoff.KpFrontPreview, responses=refusals({404: NO_INCIDENT})
)
async def kp_front_preview(
    incident_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    _user: CurrentEditor,
) -> kp_front_handoff.KpFrontPreview:
    """What «An KP Front übergeben» would send now – the confirm shows it, the send carries its
    fingerprint back. Answers also where the hand-over is off: the confirm still shows the list."""
    incident = await db.scalar(
        select(models.Incident).where(models.Incident.id == incident_id, models.Incident.deleted_at.is_(None))
    )
    if incident is None:
        raise CodedHTTPException(404, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND)
    return await kp_front_handoff.preview(db, incident)


@router.post(
    "/{incident_id}/kp-front",
    response_model=schemas.KpFrontHandoffResponse,
    responses=refusals(
        {
            400: "KP Front is not configured.",
            403: "Off in the demo, in an Übung, or on this deployment.",
            404: NO_INCIDENT,
            409: "The other system leads the Ereignis, or the Einsatz changed after the preview.",
            502: "KP Front does not answer or did not take the Einsatz.",
        }
    ),
)
async def hand_over_to_kp_front(
    incident_id: uuid.UUID,
    body: kp_front_handoff.KpFrontSend,
    request: Request,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.KpFrontHandoffResponse:
    """«An KP Front übergeben»: KP Front opens an Einsatz from this one (services/kp_front_handoff).

    Answers once KP Front has confirmed, with the card marked (`kp_front_handoff_at`). Again on
    a marked card: no send, the same card – unless its address moved since the last send, then it
    goes as a correction (`corrected`, mock pick 23 A). `created: false` confirms nothing of what
    was sent: the card says «gesendet, nicht bestätigt» (`kp_front_status`). 403 `kp_front_off` in the demo, an Übung or on a
    role that refuses it, 409 `kp_front_not_leading` where the other system leads the
    Ereignis, 409 `kp_front_changed` when the Einsatz no longer matches the confirmed preview
    (`body.fingerprint`). 502 marks nothing here: `kp_front_refused` / `kp_front_rejected` when KP
    Front said no; `kp_front_unreachable` when its answer did not come or could not be read –
    KP Front may have the Einsatz then, and a retry settles it without a second one.
    """
    handed = await kp_front_handoff.hand_over(db, incident_id, body.fingerprint, current_user, request)
    if handed is None:
        raise CodedHTTPException(404, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND)
    response = await board_response(db, handed.incident)
    background_tasks.add_task(broadcast_incident_update, response.model_dump(mode="json"), "update")
    return schemas.KpFrontHandoffResponse(incident=response, created=handed.created, corrected=handed.corrected)


@router.post(
    "/{incident_id}/kp-front/radio",
    response_model=schemas.IncidentResponse,
    responses=refusals({404: NO_INCIDENT, 409: "The Einsatz did not go to KP Front, or changed after the preview."}),
)
async def mark_kp_front_radio(
    incident_id: uuid.UUID,
    body: kp_front_handoff.KpFrontSend,
    request: Request,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.IncidentResponse:
    """«Per Funk abgeglichen»: the KP read a handed-over card out to KP Front (`kp_front_radio_at`,
    `kp_front_status` `radio`). A later change of the card makes it `changed` again. 409
    `kp_front_changed` when the card no longer matches the preview read out (`body.fingerprint`)."""
    return await _radio_answer(
        db,
        background_tasks,
        await kp_front_handoff.mark_radio(db, incident_id, body.fingerprint, current_user, request),
    )


@router.delete(
    "/{incident_id}/kp-front/radio", response_model=schemas.IncidentResponse, responses=refusals({404: NO_INCIDENT})
)
async def clear_kp_front_radio(
    incident_id: uuid.UUID,
    request: Request,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.IncidentResponse:
    """«Zurücknehmen» of «Per Funk abgeglichen»: the card says again how the last send stands."""
    return await _radio_answer(
        db, background_tasks, await kp_front_handoff.clear_radio(db, incident_id, current_user, request)
    )


async def _radio_answer(
    db: AsyncSession, background_tasks: BackgroundTasks, incident: models.Incident | None
) -> schemas.IncidentResponse:
    """The card for the desk that asked, and for every other board."""
    if incident is None:
        raise CodedHTTPException(404, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND)
    response = await board_response(db, incident)
    background_tasks.add_task(broadcast_incident_update, response.model_dump(mode="json"), "update")
    return response


@router.post(
    "/{incident_id}/transfer",
    response_model=schemas.TransferAssignmentsResponse,
    responses=refusals(
        {
            404: NO_INCIDENT,
            409: "There is nothing to transfer, the source is closed, a resource is held elsewhere or changed meanwhile, or the target cannot take it.",
        }
    ),
)
async def transfer_assignments(
    incident_id: uuid.UUID,
    transfer_request: schemas.TransferAssignmentsRequest,
    request: Request,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.TransferAssignmentsResponse:
    """
    Transfer all active assignments from this incident to another incident (editor only).

    This will:
    1. Move all personnel, vehicle, and material assignments
    2. Block if any resource is already assigned to target
    3. Log the transfer action
    4. Broadcast WebSocket updates

    Every refusal is a ``DomainError`` (404 for a missing Einsatz, 409 otherwise) the handler answers.
    """
    from ..crud import assignments as assignment_crud

    result = await assignment_crud.transfer_assignments(
        db=db,
        source_incident_id=incident_id,
        target_incident_id=transfer_request.target_incident_id,
        current_user=current_user,
        request=request,
        only_assignment_ids=transfer_request.assignment_ids,
        exclusive=transfer_request.exclusive,
    )

    # Get event_id for WebSocket broadcast
    incident_result = await db.execute(select(models.Incident).where(models.Incident.id == incident_id))
    incident = incident_result.scalar_one()
    event_id = incident.event_id

    # Broadcast WebSocket update
    from ..websocket_manager import broadcast_message

    background_tasks.add_task(
        broadcast_message,
        "assignments_transferred",
        {
            "source_incident_id": str(incident_id),
            "target_incident_id": str(transfer_request.target_incident_id),
            "assignment_ids": [str(aid) for aid in result["assignment_ids"]],
            "count": result["transferred_count"],
            "event_id": str(event_id),
        },
        room="operations",
    )

    return schemas.TransferAssignmentsResponse(
        transferred_count=result["transferred_count"],
        assignment_ids=result["assignment_ids"],
        message=f"{result['transferred_count']} Ressourcen übertragen",
    )
