"""Server-side display labels for incident locations.

The frontend used to strip the home city from addresses client-side, but the
home_city setting loads asynchronously there — first paint showed the full
address, a later render the short one. Computing the label here means clients
render the final string immediately.
"""

from collections.abc import Iterable
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from .. import schemas
from .address_display import format_location_for_display, same_place
from .incident_notes import notes_for_incidents
from .settings import HOME_CITY, read


async def get_home_city(db: AsyncSession) -> str:
    return await read(db, HOME_CITY)


def location_display(address: str | None, home_city: str) -> str | None:
    """The label for one address — None when there is no address at all.

    The single formatting path. Payloads that are not an IncidentResponse
    (`/feld`, the Reko dashboard, vehicle status) fill their own field from
    here rather than growing a second copy of the rule; read the home city ONCE
    per request and pass it in.
    """
    return format_location_for_display(address, home_city) if address else None


def with_location_display(incident: Any, home_city: str) -> schemas.IncidentResponse:
    """Validate to IncidentResponse and fill the location_display label."""
    response = (
        incident
        if isinstance(incident, schemas.IncidentResponse)
        else schemas.IncidentResponse.model_validate(incident)
    )
    response.location_display = location_display(response.location_address, home_city)
    # A card that stands at the offered address already asks nothing.
    if not response.new_address_pin and same_place(response.new_address, response.location_address, home_city):
        response.new_address = None
    # A label that is empty («Oberwil» in Oberwil) or the card's own («Buchs, SG» to «Buchs, ZH»)
    # would not say what is new: then the band has the whole address.
    label = location_display(response.new_address, home_city)
    response.new_address_display = label if label and label != response.location_display else response.new_address
    return response


async def incident_with_display(db: AsyncSession, incident: Any) -> schemas.IncidentResponse:
    return (await incidents_with_display(db, [incident]))[0]


async def incidents_with_display(db: AsyncSession, incidents: Iterable[Any]) -> list[schemas.IncidentResponse]:
    """The cards as the board reads them: the location label and the Notizen filled in."""
    home_city = await get_home_city(db)
    responses = [with_location_display(incident, home_city) for incident in incidents]
    notes = await notes_for_incidents(db, [response.id for response in responses])
    for response in responses:
        response.notes = notes.get(response.id, [])
    return responses
