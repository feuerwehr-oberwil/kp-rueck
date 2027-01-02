"""Special function management API endpoints."""

import logging
import uuid
from collections.abc import Sequence

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import schemas
from ..auth.dependencies import CurrentEditor, CurrentUser
from ..crud import special_functions as crud
from ..database import after_commit, get_db
from ..models import EventSpecialFunction, Personnel, Vehicle
from ..utils.answers import refusals
from ..utils.errors import ErrorMessages
from ..websocket_manager import broadcast_checked_in, broadcast_special_function_update

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/events/{event_id}/special-functions", tags=["special-functions"])


async def _enrich_assignments(
    db: AsyncSession, assignments: Sequence[EventSpecialFunction]
) -> list[schemas.EventSpecialFunctionResponse]:
    """Build response objects, bulk-loading personnel and vehicle names.

    Avoids an N+1 query pattern: instead of two lookups per assignment, fetch all
    referenced personnel and vehicles in one query each and resolve names from a map.
    """
    personnel_ids = {a.personnel_id for a in assignments}
    vehicle_ids = {a.vehicle_id for a in assignments if a.vehicle_id}

    personnel_names: dict[uuid.UUID, str] = {}
    if personnel_ids:
        result = await db.execute(select(Personnel).where(Personnel.id.in_(personnel_ids)))
        personnel_names = {p.id: p.name for p in result.scalars().all()}

    vehicle_names: dict[uuid.UUID, str] = {}
    if vehicle_ids:
        result = await db.execute(select(Vehicle).where(Vehicle.id.in_(vehicle_ids)))
        vehicle_names = {v.id: v.name for v in result.scalars().all()}

    return [
        schemas.EventSpecialFunctionResponse(
            id=a.id,
            event_id=a.event_id,
            personnel_id=a.personnel_id,
            personnel_name=personnel_names.get(a.personnel_id, "Unknown"),
            # A plain str on both sides since the function types became a lookup
            # table — a station can add a Verkehrsdienst without a migration.
            function_type=a.function_type,
            vehicle_id=a.vehicle_id,
            vehicle_name=vehicle_names.get(a.vehicle_id) if a.vehicle_id else None,
            assigned_at=a.assigned_at,
            assigned_by=a.assigned_by,
        )
        for a in assignments
    ]


@router.get("/", response_model=list[schemas.EventSpecialFunctionResponse])
async def list_event_special_functions(
    event_id: uuid.UUID,
    current_user: CurrentUser,
    db: AsyncSession = Depends(get_db),
) -> list[schemas.EventSpecialFunctionResponse]:
    """List all special function assignments for an event (all users)."""
    assignments = await crud.get_event_special_functions(db, event_id)
    return await _enrich_assignments(db, assignments)


@router.get("/personnel/{personnel_id}", response_model=list[schemas.EventSpecialFunctionResponse])
async def list_personnel_special_functions(
    event_id: uuid.UUID,
    personnel_id: uuid.UUID,
    current_user: CurrentUser,
    db: AsyncSession = Depends(get_db),
) -> list[schemas.EventSpecialFunctionResponse]:
    """List all special functions for a specific person in an event (all users)."""
    assignments = await crud.get_personnel_special_functions(db, event_id, personnel_id)
    return await _enrich_assignments(db, assignments)


@router.post(
    "/",
    response_model=schemas.EventSpecialFunctionResponse,
    status_code=status.HTTP_201_CREATED,
    responses=refusals(
        {
            404: "The Ereignis, the person or the vehicle does not exist.",
            409: (
                "The vehicle has a driver, or the person no longer drives the vehicle they should leave."
                " With `check_in`: the person is marked unavailable, or the Ereignis is archived."
            ),
            422: "The function is unknown, a driver has no vehicle, or another function has one.",
        }
    ),
)
async def assign_special_function(
    event_id: uuid.UUID,
    assignment: schemas.EventSpecialFunctionCreate,
    request: Request,
    current_user: CurrentEditor,
    db: AsyncSession = Depends(get_db),
) -> schemas.EventSpecialFunctionResponse:
    """Assign a special function to personnel for an event (editor only)."""
    try:
        db_assignment = await crud.create_special_function(db, event_id, assignment, current_user, request)
    except crud.PersonnelNotInEventError as e:
        raise HTTPException(status_code=404, detail=ErrorMessages.PERSONNEL_NOT_FOUND) from e

    # Get personnel and vehicle names for response
    personnel_result = await db.execute(select(Personnel).where(Personnel.id == assignment.personnel_id))
    personnel = personnel_result.scalar_one_or_none()

    vehicle_name = None
    if assignment.vehicle_id:
        vehicle_result = await db.execute(select(Vehicle).where(Vehicle.id == assignment.vehicle_id))
        vehicle = vehicle_result.scalar_one_or_none()
        if vehicle:
            vehicle_name = vehicle.name

    response = schemas.EventSpecialFunctionResponse(
        id=db_assignment.id,
        event_id=db_assignment.event_id,
        personnel_id=db_assignment.personnel_id,
        personnel_name=personnel.name if personnel else "Unknown",
        # A plain str on both sides since the function types became a lookup table.
        function_type=db_assignment.function_type,
        vehicle_id=db_assignment.vehicle_id,
        vehicle_name=vehicle_name,
        assigned_at=db_assignment.assigned_at,
        assigned_by=db_assignment.assigned_by,
    )

    after_commit(
        db,
        broadcast_special_function_update,
        {"event_id": str(event_id), "function_type": assignment.function_type},
        action="assign",
    )
    if assignment.check_in:
        after_commit(db, broadcast_checked_in, assignment.personnel_id, event_id)

    return response


@router.delete(
    "/", status_code=status.HTTP_204_NO_CONTENT, responses=refusals({404: "The person does not have this function."})
)
async def unassign_special_function(
    event_id: uuid.UUID,
    assignment: schemas.EventSpecialFunctionDelete,
    request: Request,
    current_user: CurrentEditor,
    db: AsyncSession = Depends(get_db),
) -> None:
    """Remove a special function assignment (editor only)."""
    success = await crud.delete_special_function(
        db,
        event_id,
        assignment.personnel_id,
        assignment.function_type,
        assignment.vehicle_id,
        current_user,
        request,
    )
    if not success:
        raise HTTPException(status_code=404, detail=ErrorMessages.ASSIGNMENT_NOT_FOUND)

    after_commit(
        db,
        broadcast_special_function_update,
        {"event_id": str(event_id), "function_type": assignment.function_type},
        action="unassign",
    )
