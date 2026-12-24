"""Notification API endpoints."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from .. import schemas
from ..auth.dependencies import CurrentEditor, CurrentUser
from ..database import get_db
from ..models import Notification
from ..services import notification_service
from ..utils.answers import refusals

router = APIRouter(prefix="/notifications", tags=["notifications"])


@router.get("/", response_model=list[schemas.NotificationResponse])
async def get_current_notifications(
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentUser,
    event_id: UUID = Query(..., description="Event ID to get notifications for"),
) -> list[Notification]:
    """
    The bell's rows of the Ereignis as stored: every active one, then the last dismissed ones.

    Reads only. The rules are evaluated on a clock (background/notification_watch.py), which
    sends `notification_update` when the list changed – a board reads again then.
    """
    return await notification_service.stored_notifications(db, event_id)


@router.post(
    "/{notification_id}/dismiss",
    status_code=status.HTTP_204_NO_CONTENT,
    responses=refusals({404: "The notification does not exist.", 409: "The notification changed meanwhile."}),
)
async def dismiss_notification(
    notification_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
    body: schemas.NotificationDismiss | None = None,
) -> None:
    """
    Mark notification as dismissed (Editor only).

    Dismissal is global – it hides the notification for everyone on the board and marks a
    Feld request as seen – so it is a write, not a viewer's personal preference. With the
    `version` the bell showed, a row whose version changed since is refused (409
    `notification_changed`); a rewrite that keeps the version (the hourly «5h → 6h») is not.
    """
    notification = await notification_service.dismiss_notification(
        db, notification_id, current_user.id, expected_version=body.version if body else None
    )

    if not notification:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Benachrichtigung nicht gefunden")


@router.get("/settings/", response_model=schemas.NotificationSettings)
async def get_notification_settings(
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentUser,
) -> schemas.NotificationSettings:
    """
    Get current notification threshold settings.

    Available to all authenticated users.
    """
    settings = await notification_service.get_notification_settings(db)
    return settings


@router.patch("/settings/", response_model=schemas.NotificationSettings)
async def update_notification_settings(
    settings_update: schemas.NotificationSettingsUpdate,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.NotificationSettings:
    """
    Update notification thresholds (Editor only).

    Only editors can modify notification settings.
    """
    # Get current settings
    current_settings = await notification_service.get_notification_settings(db)

    # Apply updates (only fields that are not None)
    update_data = settings_update.model_dump(exclude_unset=True)
    for field, value in update_data.items():
        setattr(current_settings, field, value)

    # Save updated settings
    updated_settings = await notification_service.save_notification_settings(db, current_settings, current_user.id)

    return updated_settings
