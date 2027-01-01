"""The devices marked as «Stations-PC» (admin only). What a mark does: `auth/station_devices.py`."""

import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, Response, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import schemas
from ..auth import station_devices
from ..auth.dependencies import CurrentAdmin
from ..config import settings
from ..database import get_db
from ..models import StationDevice, User
from ..services.audit import log_action
from ..utils.answers import DEMO_OFF, refusals
from ..websocket_manager import ws_manager
from .auth import set_station_cookie

router = APIRouter(prefix="/auth/station-devices", tags=["authentication"])


def _as_response(device: StationDevice, user: User, this_device: uuid.UUID | None) -> schemas.StationDeviceResponse:
    """`signed_in_until` only while the login still opens something: a new password or a
    deactivated account ends it without touching the device's row."""
    live = (
        device.session_expires_at is not None
        and device.session_expires_at > datetime.now(UTC)
        and device.session_user_version == user.session_version
        and user.is_active
    )
    return schemas.StationDeviceResponse(
        id=device.id,
        label=device.label,
        user_id=user.id,
        user_name=user.display_name or user.username,
        marked_by=device.marked_by,
        created_at=device.created_at,
        last_used_at=device.last_used_at,
        signed_in_until=device.session_expires_at if live else None,
        is_this_device=device.id == this_device,
    )


@router.get("", response_model=list[schemas.StationDeviceResponse])
async def list_station_devices(
    request: Request, current_user: CurrentAdmin, db: AsyncSession = Depends(get_db)
) -> list[schemas.StationDeviceResponse]:
    """The marked devices, newest first."""
    here = await station_devices.find(db, request.cookies.get(station_devices.COOKIE), lock=False)
    rows = await db.execute(
        select(StationDevice, User)
        .join(User, User.id == StationDevice.user_id)
        .order_by(StationDevice.created_at.desc(), StationDevice.id)
    )
    return [_as_response(device, user, here.id if here else None) for device, user in rows.tuples()]


@router.post(
    "",
    response_model=schemas.StationDeviceResponse,
    status_code=status.HTTP_201_CREATED,
    responses=refusals({403: DEMO_OFF, 409: "The account is an administrator's, or it cannot sign in."}),
)
async def mark_station_device(
    body: schemas.StationDeviceCreate,
    request: Request,
    response: Response,
    current_user: CurrentAdmin,
    db: AsyncSession = Depends(get_db),
) -> schemas.StationDeviceResponse:
    """Mark the browser that sends this request for one account. The account signs in on it next."""
    if settings.demo_mode:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="Stations-PCs sind im Demo-Modus nicht verfügbar"
        )
    device, secret = await station_devices.mark(
        db,
        user_id=body.user_id,
        label=body.label,
        marked_by=current_user.display_name or current_user.username,
        replaces=request.cookies.get(station_devices.COOKIE),
    )
    user = await db.get_one(User, device.user_id)
    await log_action(
        db=db,
        action_type="create",
        resource_type="station_device",
        resource_id=device.id,
        user=current_user,
        changes={"label": device.label, "username": user.username},
        request=request,
    )
    set_station_cookie(response, secret)
    return _as_response(device, user, device.id)


@router.delete(
    "/{device_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    responses=refusals({404: "The device is not marked."}),
)
async def end_station_device(
    device_id: uuid.UUID,
    request: Request,
    current_user: CurrentAdmin,
    background_tasks: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
) -> None:
    """Take the mark away. The device is signed out with the commit, before this answers; its open
    board loses its socket right after, which sends it to the login."""
    device = await db.scalar(select(StationDevice).where(StationDevice.id == device_id).with_for_update())
    if device is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Dieses Gerät ist kein Stations-PC mehr")
    label = device.label
    await station_devices.end(db, device)
    await log_action(
        db=db,
        action_type="delete",
        resource_type="station_device",
        resource_id=device_id,
        user=current_user,
        changes={"label": label},
        request=request,
    )
    background_tasks.add_task(ws_manager.revalidate_sessions, fresh=True)
