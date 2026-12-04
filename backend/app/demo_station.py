"""The public demo's station data: a visitor reads it and does not change it.

The roster, the vehicles, the material, the Standard-Aufträge and the settings – the logo and
the notification settings are settings too – are under no Ereignis. Every visitor's board shows
the same rows (`app/demo_scope.py`), so one visitor's change would be on everybody's board until
the reset.

`refuse_station_writes` is the dependency on the routers of these rows (`app/main.py`). In demo
mode it answers every write there with one coded 403. A new route is refused too, until
`_VISITOR_WRITES` names it. What a visitor still writes:

- the guests of their own Ereignis (`Personnel.guest_event_id`),
- «Nicht einsatzbereit» on a vehicle or a material: the board's own flag, and the only way back
  from the Übung's «Fahrzeug fällt aus» (`api/training_simulate.py`, not a route of these rows),
- the settings of the Übung's Automatik, which its controls write,
- the bell's dismissal: a notification is its Ereignis's row.

Outside the demo it does nothing.
"""

import uuid
from collections.abc import Awaitable, Callable
from typing import Annotated

from fastapi import Depends, Request, status
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from . import schemas
from .api import materials, notifications, personnel, vehicles
from .api import settings as settings_api
from .auth.dependencies import CurrentUser
from .config import settings
from .database import get_db
from .models import Personnel
from .services import settings as station_settings
from .utils.error_codes import CodedHTTPException, ErrorCode

#: Says whether this request is one of the writes a visitor keeps.
type VisitorWrite = Callable[[Request, AsyncSession], Awaitable[bool]]

#: The Übung's Automatik. Station settings, so every visitor's Automatik follows them.
_AUTOMATIK_KEYS = frozenset(
    setting.key
    for setting in (
        station_settings.TRAINING_AUTOGEN_INTERVAL_MIN,
        station_settings.TRAINING_AUTOGEN_MODE,
        station_settings.TRAINING_BOOST_MULTIPLICATOR,
        station_settings.TRAINING_BOOST_DURATION_MIN,
        station_settings.TRAINING_AUTOGEN_MAX_EMERGENCIES,
    )
)


async def _sent[Body: BaseModel](request: Request, schema: type[Body]) -> Body | None:
    """The request's JSON body as its route reads it, or None when the route will refuse it."""
    try:
        return schema.model_validate(await request.json())
    except ValueError:  # not JSON, or not this schema (pydantic's ValidationError is one)
        return None


async def _guest_to_be(request: Request, _db: AsyncSession) -> bool:
    """A new guest. The route answers 404 when the Ereignis is not the visitor's."""
    person = await _sent(request, schemas.PersonnelCreate)
    return person is not None and person.guest_event_id is not None


async def _own_guest(request: Request, db: AsyncSession) -> bool:
    """A guest the visitor can see: their scope hides the guests of every other visitor."""
    try:
        person_id = uuid.UUID(request.path_params["personnel_id"])
    except ValueError:
        return False
    guest_of = await db.scalar(select(Personnel.guest_event_id).where(Personnel.id == person_id))
    return guest_of is not None


def _readiness_only(schema: type[BaseModel]) -> VisitorWrite:
    """An update that sends «Nicht einsatzbereit» (`out_of_service`, or its mirror `status`) and
    nothing else: the route then writes no other column."""

    async def sends_readiness_only(request: Request, _db: AsyncSession) -> bool:
        update = await _sent(request, schema)
        return update is not None and update.model_fields_set <= {"out_of_service", "status"}

    return sends_readiness_only


async def _automatik_setting(request: Request, _db: AsyncSession) -> bool:
    return request.path_params["key"] in _AUTOMATIK_KEYS


async def _always(_request: Request, _db: AsyncSession) -> bool:
    return True


#: The writes a visitor keeps on the station's routers, by route function (module docstring).
_VISITOR_WRITES: dict[Callable[..., object], VisitorWrite] = {
    personnel.create_personnel: _guest_to_be,
    personnel.update_personnel: _own_guest,
    personnel.delete_personnel: _own_guest,
    vehicles.update_vehicle: _readiness_only(schemas.VehicleUpdate),
    materials.update_material: _readiness_only(schemas.MaterialUpdate),
    settings_api.update_setting: _automatik_setting,
    notifications.dismiss_notification: _always,
}


async def refuse_station_writes(
    request: Request,
    _visitor: CurrentUser,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> None:
    """Router dependency for the routes of the station's data: in demo mode, 403
    `demo_station_data` for a write that is not in `_VISITOR_WRITES`.

    It runs after the login (`CurrentUser`), so `_own_guest` reads through the visitor's scope.
    """
    if not settings.demo_mode or request.method in ("GET", "HEAD", "OPTIONS"):
        return
    kept = _VISITOR_WRITES.get(request.scope["endpoint"])
    if kept is None or not await kept(request, db):
        raise CodedHTTPException(
            status.HTTP_403_FORBIDDEN,
            ErrorCode.DEMO_STATION_DATA,
            "Im Demo-Modus nicht änderbar: Personal, Fahrzeuge, Material und Einstellungen teilen sich alle Besucher.",
        )
