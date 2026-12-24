"""Sperrungen on the Lagekarte (block 31 C, owner pick 04.12.2026).

A «Sperrung / Gefahr» is a point with a short text per Ereignis: «+ Sperrung» in the map's side
list, «Text ändern», «Entfernen». Rules: ``crud.closures``. Every change broadcasts
``closure_update`` with the Ereignis id; the maps refetch the list.
"""

import uuid
from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from .. import schemas
from ..auth.dependencies import CurrentEditor, CurrentUser
from ..crud import closures as crud
from ..database import get_db
from ..utils.answers import EVENT_ARCHIVED, NO_EVENT, refusals
from ..utils.errors import ErrorMessages
from ..websocket_manager import broadcast_closure_update

router = APIRouter(prefix="/closures", tags=["closures"])


@router.get("/", response_model=list[schemas.ClosureResponse])
async def list_closures(
    event_id: Annotated[uuid.UUID, Query()],
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentUser,
) -> list[schemas.ClosureResponse]:
    """The Ereignis's Sperrungen, oldest first."""
    return [schemas.ClosureResponse.model_validate(row) for row in await crud.list_for_event(db, event_id)]


@router.post(
    "/",
    response_model=schemas.ClosureResponse,
    status_code=status.HTTP_201_CREATED,
    responses=refusals({404: NO_EVENT, 409: EVENT_ARCHIVED}),
)
async def create_closure(
    body: schemas.ClosureCreate,
    request: Request,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.ClosureResponse:
    """«+ Sperrung» (editor only). 404: no such Ereignis. 409 ``event_archived``."""
    row = await crud.create(
        db,
        event_id=body.event_id,
        latitude=body.latitude,
        longitude=body.longitude,
        text=body.text,
        user=current_user,
        request=request,
    )
    if row is None:
        raise HTTPException(status_code=404, detail=ErrorMessages.NOT_FOUND)
    background_tasks.add_task(broadcast_closure_update, str(row.event_id))
    return schemas.ClosureResponse.model_validate(row)


@router.patch(
    "/{closure_id}",
    response_model=schemas.ClosureResponse,
    responses=refusals({404: "The Sperrung does not exist.", 409: EVENT_ARCHIVED}),
)
async def update_closure(
    closure_id: uuid.UUID,
    body: schemas.ClosureUpdate,
    request: Request,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.ClosureResponse:
    """«Text ändern» (editor only). 404 when it is gone."""
    row = await crud.update_text(db, closure_id, body.text, current_user, request)
    if row is None:
        raise HTTPException(status_code=404, detail=ErrorMessages.NOT_FOUND)
    background_tasks.add_task(broadcast_closure_update, str(row.event_id))
    return schemas.ClosureResponse.model_validate(row)


@router.delete(
    "/{closure_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    responses=refusals({404: "The Sperrung does not exist.", 409: EVENT_ARCHIVED}),
)
async def remove_closure(
    closure_id: uuid.UUID,
    request: Request,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> None:
    """«Entfernen» (editor only). 404 when it is gone already."""
    row = await crud.remove(db, closure_id, current_user, request)
    if row is None:
        raise HTTPException(status_code=404, detail=ErrorMessages.NOT_FOUND)
    background_tasks.add_task(broadcast_closure_update, str(row.event_id))
