"""The closed Einsätze for another system of the station, read by a machine.

A station's own console can offer them for its public website: a card typed at the KP
has no alarm that another system knows. `INCIDENT_EXPORT_TOKEN` switches it on. A row says what
happened where and when: no title, Melder, phone or notes. The address is as the KP typed it, so a
reader must not publish it as it is.
"""

import secrets
from datetime import UTC, datetime, timedelta
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Security
from pydantic import BaseModel, ConfigDict
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..auth.schemes import export_header
from ..config import settings
from ..database import get_db
from ..models import DiveraEmergency, Event, Incident
from ..utils.answers import refusals
from ..utils.error_codes import CodedHTTPException, ErrorCode

router = APIRouter(prefix="/stats", tags=["stats"])

#: How far back the list goes: longer than the official report of an Einsatz takes.
EXPORT_DAYS = 90


async def require_export_token(token: Annotated[str | None, Security(export_header)] = None) -> None:
    """The reader's token. Fails closed: no INCIDENT_EXPORT_TOKEN, no list."""
    expected = settings.incident_export_token
    # As bytes: compare_digest raises on a str with non-ASCII characters (a 500, not the 403).
    if not expected or not secrets.compare_digest((token or "").encode(), expected.encode()):
        raise CodedHTTPException(403, ErrorCode.INCIDENT_EXPORT_REFUSED, "Kein Zugriff auf den Einsatz-Export")


class ExportedIncident(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    type: str
    location_address: str | None
    #: `operator`, `intake` and `feld` are cards written here; any other source delivered an alarm.
    source: str
    #: The alarm's id in that source.
    source_ref: str | None
    #: The number the alarm carried, for a card that came from one.
    alarm_number: str | None
    created_at: datetime
    completed_at: datetime | None


@router.get(
    "/incidents",
    response_model=list[ExportedIncident],
    dependencies=[Depends(require_export_token)],
    responses=refusals({403: "The token is wrong or missing, or none is configured."}),
)
async def export_incidents(db: Annotated[AsyncSession, Depends(get_db)]) -> list[ExportedIncident]:
    """Closed Einsätze of the last 90 days, oldest first. Without Übungen, deleted and merged cards."""
    since = datetime.now(UTC) - timedelta(days=EXPORT_DAYS)
    # max: several alarms can point at one card.
    alarm_number = (
        select(func.max(DiveraEmergency.divera_number))
        .where(DiveraEmergency.created_incident_id == Incident.id)
        .scalar_subquery()
    )
    rows = await db.execute(
        select(
            Incident.id,
            Incident.type,
            Incident.location_address,
            Incident.source,
            Incident.source_ref,
            alarm_number.label("alarm_number"),
            Incident.created_at,
            Incident.completed_at,
        )
        .join(Event, Event.id == Incident.event_id)
        .where(
            Event.training_flag.is_(False),
            Incident.status == "complete",
            Incident.deleted_at.is_(None),
            Incident.created_at >= since,
        )
        .order_by(Incident.created_at, Incident.id)
    )
    return [ExportedIncident.model_validate(row) for row in rows]
