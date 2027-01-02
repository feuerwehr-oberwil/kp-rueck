"""Personnel management API endpoints."""

import uuid

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request, status
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from .. import schemas
from ..auth.dependencies import CurrentEditor, CurrentUser
from ..crud import external_identities as identities_crud
from ..crud import personnel as crud
from ..crud import personnel_checkin as checkin_crud
from ..database import get_db
from ..models import Event, EventAttendance, Personnel
from ..utils.answers import NO_EVENT, refusals
from ..utils.error_codes import CodedHTTPException, ErrorCode
from ..utils.errors import ErrorMessages
from ..websocket_manager import broadcast_personnel_update

router = APIRouter(prefix="/personnel", tags=["personnel"])


@router.get("/", response_model=list[schemas.Personnel])
async def list_personnel(
    current_user: CurrentUser,
    db: AsyncSession = Depends(get_db),
    checked_in_only: bool = False,
    event_id: uuid.UUID | None = None,
) -> list[schemas.Personnel]:
    """
    List all personnel.

    Pass `event_id` to have `checked_in`/`checked_in_at`/`checked_out_at` describe that
    Ereignis; without it they are empty, because attendance has no meaning outside one.
    Add `checked_in_only=true` to get only the people who are currently present.
    """
    return await crud.list_personnel_with_attendance(db, checked_in_only=checked_in_only, event_id=event_id)


@router.get(
    "/{personnel_id}", response_model=schemas.Personnel, responses=refusals({404: "The person does not exist."})
)
async def get_personnel(
    personnel_id: uuid.UUID,
    current_user: CurrentUser,
    db: AsyncSession = Depends(get_db),
) -> schemas.Personnel:
    """Get single personnel by ID (roster data; no Ereignis, so no attendance)."""
    personnel = await crud.get_personnel(db, personnel_id)
    if not personnel:
        raise HTTPException(status_code=404, detail=ErrorMessages.PERSONNEL_NOT_FOUND)
    linked = bool(await identities_crud.get_identity_map(db, "divera", [personnel_id]))
    return crud.to_personnel_schema(personnel, None, divera_linked=linked)


@router.post(
    "/",
    response_model=schemas.Personnel,
    status_code=status.HTTP_201_CREATED,
    responses=refusals({404: NO_EVENT, 409: "The name is taken."}),
)
async def create_personnel(
    personnel: schemas.PersonnelCreate,
    request: Request,
    background_tasks: BackgroundTasks,
    current_user: CurrentEditor,
    check_in: bool = Query(False, description="The Appell's guest: also check the person in at `guest_event_id`, now."),
    db: AsyncSession = Depends(get_db),
) -> schemas.Personnel:
    """Create new personnel (editor only) – 409 when name + Kennung is already on the roster.

    With `guest_event_id` the person is a guest of that Ereignis: listed there only, never in
    the roster (the walk-in «Person hinzufügen»). 404 when that Ereignis does not exist.
    `check_in` checks the guest in at that Ereignis in the same transaction, at the clock, and
    the answer carries the attendance: one step, so no guest is left added but absent. 409 when
    that Ereignis is archived – nobody is created then.
    """
    if personnel.guest_event_id is not None and await db.get(Event, personnel.guest_event_id) is None:
        raise HTTPException(status_code=404, detail=ErrorMessages.EVENT_NOT_FOUND)
    if check_in and personnel.guest_event_id is None:
        raise CodedHTTPException(
            422,
            ErrorCode.GUEST_CHECK_IN_NEEDS_EVENT,
            "Einchecken beim Erfassen geht nur für einen Gast eines Ereignisses.",
        )
    try:
        new_personnel = await crud.create_personnel(db, personnel, current_user, request)
    except crud.PersonnelNameTakenError as exc:
        raise HTTPException(status_code=409, detail=exc.detail) from None

    attendance = None
    if check_in and personnel.guest_event_id is not None:
        await checkin_crud.check_in_personnel(db, personnel.guest_event_id, new_personnel.id, current_user, request)
        attendance = await db.scalar(
            select(EventAttendance).where(
                EventAttendance.event_id == personnel.guest_event_id, EventAttendance.personnel_id == new_personnel.id
            )
        )

    # No identity lookup: only the Divera sync links people, never this route. The push names
    # the tab that wrote, so that tab reads nothing again for its own guest.
    personnel_response = crud.to_personnel_schema(new_personnel, attendance)
    pushed = personnel_response.model_dump(mode="json") | {
        "origin": request.headers.get("x-kp-origin", "")[:64] or None
    }
    background_tasks.add_task(broadcast_personnel_update, pushed, "create")

    return personnel_response


@router.put(
    "/{personnel_id}",
    response_model=schemas.Personnel,
    responses=refusals({404: "The person does not exist.", 409: "The name is taken."}),
)
async def update_personnel(
    personnel_id: uuid.UUID,
    personnel: schemas.PersonnelUpdate,
    request: Request,
    background_tasks: BackgroundTasks,
    current_user: CurrentEditor,
    db: AsyncSession = Depends(get_db),
) -> schemas.Personnel:
    """Update personnel (editor only) – 409 when the new name + Kennung is already on the roster."""
    try:
        updated = await crud.update_personnel(db, personnel_id, personnel, current_user, request)
    except crud.PersonnelNameTakenError as exc:
        raise HTTPException(status_code=409, detail=exc.detail) from None
    if not updated:
        raise HTTPException(status_code=404, detail=ErrorMessages.PERSONNEL_NOT_FOUND)

    # Convert to Pydantic and broadcast WebSocket update. Editing name/role/tags says
    # nothing about attendance, and this route names no Ereignis to report it for.
    linked = bool(await identities_crud.get_identity_map(db, "divera", [personnel_id]))
    personnel_response = crud.to_personnel_schema(updated, None, divera_linked=linked)
    background_tasks.add_task(broadcast_personnel_update, personnel_response.model_dump(mode="json"), "update")

    return personnel_response


@router.delete(
    "/{personnel_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    responses=refusals({404: "The person does not exist.", 409: "The person is assigned."}),
)
async def delete_personnel(
    personnel_id: uuid.UUID,
    request: Request,
    background_tasks: BackgroundTasks,
    current_user: CurrentEditor,
    db: AsyncSession = Depends(get_db),
) -> None:
    """Delete personnel for good (editor only) – 409 while the person is assigned."""
    guest_event_id = await db.scalar(select(Personnel.guest_event_id).where(Personnel.id == personnel_id))
    outcome = await crud.delete_personnel(db, personnel_id, current_user, request)
    if outcome == "not_found":
        raise HTTPException(status_code=404, detail=ErrorMessages.PERSONNEL_NOT_FOUND)
    if outcome == "in_use":
        raise HTTPException(
            status_code=409,
            detail="Die Person ist einem Einsatz oder Auftrag zugewiesen und kann nicht gelöscht werden "
            "– zuerst die Zuweisung aufheben.",
        )

    # A guest's push names its Ereignis: the row is gone when the push goes out, and the public
    # demo sends a guest's push to that Ereignis's visitor only (app/demo_scope.py).
    deleted: dict[str, str] = {"id": str(personnel_id)}
    if guest_event_id is not None:
        deleted["guest_event_id"] = str(guest_event_id)
    background_tasks.add_task(broadcast_personnel_update, deleted, "delete")


@router.post("/categories/sort-order", response_model=schemas.CategorySortOrderResult, status_code=status.HTTP_200_OK)
async def update_role_sort_orders(
    sort_update: schemas.BulkCategorySortOrderUpdate,
    background_tasks: BackgroundTasks,
    current_user: CurrentEditor,
    db: AsyncSession = Depends(get_db),
) -> schemas.CategorySortOrderResult:
    """
    Update sort orders for personnel role categories (editor only).

    This endpoint allows reordering how personnel are grouped by role.
    All personnel with the same role will get the same sort_order value.
    """
    # Update sort order for each role category
    for category_update in sort_update.categories:
        await db.execute(
            update(Personnel)
            .where(Personnel.role == category_update.category)
            .values(role_sort_order=category_update.sort_order)
        )

    background_tasks.add_task(
        broadcast_personnel_update, {"categories": [entry.category for entry in sort_update.categories]}, "update"
    )
    return schemas.CategorySortOrderResult(updated_categories=len(sort_update.categories))
