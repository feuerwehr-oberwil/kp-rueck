"""Viewer API endpoints for read-only event access."""

import logging
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, Security
from sqlalchemy.ext.asyncio import AsyncSession

from .. import schemas
from ..auth.dependencies import CurrentEditor
from ..auth.schemes import link_token
from ..crud import assignments as assignments_crud
from ..crud import events as events_crud
from ..crud import groups as groups_crud
from ..crud import incidents as incidents_crud
from ..crud import materials as materials_crud
from ..crud import personnel as personnel_crud
from ..crud import reko as reko_crud
from ..crud import special_functions as special_functions_crud
from ..crud import vehicles as vehicles_crud
from ..database import get_db
from ..json_columns import reko_effort_figures
from ..services import incident_display, share_links
from ..services.gps_simulation import gps_simulation
from ..services.reaction_times import load_event_figures
from ..services.settings import GPS_STALE_AFTER_MINUTES, read
from ..traccar import traccar_client
from ..utils.answers import LINK_ENDED, NO_EVENT, refusals
from ..utils.errors import ErrorMessages
from .special_functions import _enrich_assignments

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/viewer", tags=["viewer"])


async def _viewer_vehicle_positions() -> list[schemas.ViewerVehiclePosition]:
    """Current GPS positions for the read-only display, best-effort.

    Returns [] instead of raising when Traccar is unconfigured or unreachable,
    so a shared display never fails to load because GPS is down.
    """
    if not traccar_client.is_configured and not gps_simulation.any_active():
        return []
    try:
        positions = await traccar_client.get_vehicle_positions()
        return [schemas.ViewerVehiclePosition.model_validate(p, from_attributes=True) for p in positions]
    except Exception as e:  # GPS is optional for the display
        logger.warning("Viewer GPS positions unavailable: %s", e)
        return []


@router.post("/generate-link", response_model=schemas.ShareLinkResponse, responses=refusals({404: NO_EVENT}))
async def generate_viewer_link(
    current_user: CurrentEditor,  # Editor only
    event_id: uuid.UUID = Query(..., description="Event ID for viewer access"),
    db: AsyncSession = Depends(get_db),
) -> schemas.ShareLinkResponse:
    """
    Generate viewer link (editor only).

    Returns shareable link for read-only access to an event's incidents.
    Anyone with this link can view the current state without logging in.

    The link opens the `/display` overview, which forwards the token to the
    display pages (board, map, status, Bereitschaft) — there is no `/viewer` page.
    """
    token = await share_links.issue(db, "viewer", event_id)
    if token is None:
        raise HTTPException(status_code=404, detail=ErrorMessages.EVENT_NOT_FOUND)
    return schemas.ShareLinkResponse.for_link(token, f"/display?token={token}")


@router.get(
    "/data",
    response_model=schemas.ViewerData,
    dependencies=[Security(link_token)],
    responses=refusals({401: LINK_ENDED, 404: NO_EVENT}),
)
async def get_viewer_data(
    token: str = Query(..., description="Access token from generated link"),
    db: AsyncSession = Depends(get_db),
) -> schemas.ViewerData:
    """
    Get read-only event data for viewer.

    No authentication required — the token in the URL is the only gate, so the
    payload is an ALLOWLIST, not the board's own response models. Every row is
    re-serialised through the narrow `schemas.Viewer*` shapes (`schemas/viewer.py`
    documents what each one drops and why): a shared link carries the situation —
    address, Meldung, status, who and what is on it — and never the Melder's name
    or phone number, the internal notes, or the operator/user ids behind them.
    """
    event_id = await share_links.event_of(db, "viewer", token)
    if not event_id:
        raise HTTPException(status_code=401, detail=ErrorMessages.LINK_INVALID)

    # Get event information
    event = await events_crud.get_event_by_id(db, event_id)
    if not event:
        raise HTTPException(status_code=404, detail=ErrorMessages.EVENT_NOT_FOUND)

    # Get all incidents for the event
    # A wall snapshot has no pagination UI: omitting the 501st card also silently
    # undercounts its Kennzahlen. The board reads the same way (`GET /api/incidents/board`).
    incidents = await incidents_crud.get_incidents(db, event_id=event_id, limit=None)
    groups = await groups_crud.list_groups_by_event(db, event_id)

    # Checked-in roster for this event (same scoping as the logged-in display),
    # plus materials/vehicles and live GPS. Assignments + special functions let
    # the client derive event-scoped availability (assigned vs. available) —
    # the raw Personnel.status field never reflects incident assignments.
    personnel = await personnel_crud.list_personnel_with_attendance(db, checked_in_only=True, event_id=event_id)
    materials = await materials_crud.get_all_materials(db)
    vehicles = await vehicles_crud.get_all_vehicles(db)
    vehicle_positions = await _viewer_vehicle_positions()
    assignments = await assignments_crud.get_assignments_by_event(db, event_id)
    special_functions = await _enrich_assignments(
        db, await special_functions_crud.get_event_special_functions(db, event_id)
    )

    # What the Reko reported, one bulk query for the whole event (the same one
    # the logged-in board uses) — never one per incident. Only submitted reports
    # come back with has_completed_reko; the drafts and the incidents without a
    # Reko are dropped here instead of shipping empty objects.
    reko_summaries = await reko_crud.get_reko_summaries_by_event(db, event_id)
    viewer_reko_summaries: dict[uuid.UUID, schemas.ViewerRekoSummary] = {}
    for incident_id, summary in reko_summaries.items():
        if not summary["has_completed_reko"]:
            continue
        personnel_count, estimated_duration_hours = reko_effort_figures(summary["effort_json"])
        viewer_reko_summaries[incident_id] = schemas.ViewerRekoSummary(
            is_relevant=summary["is_relevant"],
            dangers_json=summary["dangers_json"],
            summary_text=summary["summary_text"],
            personnel_count=personnel_count,
            estimated_duration_hours=estimated_duration_hours,
            photos_json=summary["photos_json"] or [],
        )

    # Each row goes through its `Viewer*` model here (from the ORM row), and the
    # envelope through `ViewerData` at the boundary – the allowlist twice over.
    return schemas.ViewerData(
        # Who archived is a user's name: not for a forwarded link (the strip says «archiviert» only).
        event=schemas.EventResponse.model_validate(event).model_copy(update={"archived_by": None}),
        incidents=[
            schemas.ViewerIncident.model_validate(i)
            for i in await incident_display.incidents_with_display(db, incidents)
        ],
        groups=[schemas.ViewerGroup.model_validate(group) for group in groups],
        personnel=[schemas.ViewerPersonnel.model_validate(p) for p in personnel],
        materials=[schemas.ViewerMaterial.model_validate(m) for m in materials],
        vehicles=[schemas.Vehicle.model_validate(v) for v in vehicles],
        vehicle_positions=vehicle_positions,
        assignments={
            incident_id: [
                schemas.ViewerAssignment.model_validate(a).model_copy(
                    update={"went_home": a.not_present is not None and a.not_present.checked_out_at is not None}
                )
                for a in assignment_list
            ]
            for incident_id, assignment_list in assignments.items()
        },
        special_functions=[schemas.ViewerSpecialFunction.model_validate(sf) for sf in special_functions],
        figures=schemas.EventFigures.model_validate(await load_event_figures(db, incidents)),
        reko_summaries=viewer_reko_summaries,
        gps_stale_minutes=await read(db, GPS_STALE_AFTER_MINUTES),
    )
