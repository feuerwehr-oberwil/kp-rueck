"""What a share link may show — the narrow shapes behind `/api/viewer/data`.

That endpoint has no session behind it: the token in the URL is the only gate,
and a URL gets forwarded, screenshotted and taped to a wall. So every model here
is an **allowlist**, built from what `frontend/lib/viewer-data.ts` actually
renders — not a response model with two fields deleted. The difference matters
in a year: a column added to `Incident` shows up on the board by itself, and
must NOT show up on a shared link by itself.

`ViewerRekoSummary` (`schemas/reko.py`) narrows the Reko result the same way and
for the same reason; these models extend that rule to the rest of the payload.

What is deliberately NOT here, per model:

* **Incident** — `contact` / `contact_phone` (a resident's name and phone
  number: the caller is not part of the situation, the address is) and
  `notes` («Notizen», the KP's own entries: not for sharing). Also the workflow fields
  the display never draws: the Schadenplatz-Rapport flags (whether the KP has
  filed its paperwork is the office's state, not the situation's), `pickup_note`
  (unbounded operator free text that only ever surfaces in a tooltip, and nobody
  hovers a wall display — the badge and its "seit HH:MM" read fine without it),
  the field/Reko provenance ids, `pickup_requested_by`, `source_ref` and
  `created_by` — personnel and user UUIDs that no wall needs and that identify
  people across events.

  `pickup_needed` / `pickup_requested_at` DO ride along: "this crew is finished
  and cannot get itself back" is a fact about the situation, not about a person
  — a boolean and a timestamp, naming nobody — and a crew standing at the kerb
  is the last thing a wall display may keep to itself.
* **Personnel** — `divera_linked` (whether the person has an account identity
  in another system), the raw `status` column and the check-in stamps. The display computes
  "assigned vs. available" from this event's assignments; the roster is already
  scoped to who is checked in here.
* **Material** — the free-text `description` and the raw `status` column (the
  display derives "assigned vs. available" from this event's assignments).
  `out_of_service` DOES ride along: readiness is a station-wide fact that no
  amount of assignment reconciliation can reconstruct, and a wall display that
  cannot tell «im Einsatz» from «defekt» paints a broken pump green.
* **Vehicle** — nothing. `schemas.Vehicle` carries no personal data, and its
  `radio_call_sign` is drawn next to the vehicle on a card; a call sign is
  painted on the truck and spoken on an open channel, so hiding it here would
  cost readability and buy nothing. The fleet and material lists likewise stay
  station-wide on purpose: "what is still in the depot" is the question the
  status display exists to answer.
* **Assignment / special function** — `assigned_by` (the operator's user id),
  `assigned_at`, `unassigned_at`. The display needs to know *that* a resource is
  on an incident, never who put it there or when. `is_leader` stays: the crew's
  names are already on the wire, and the flag adds no person — it only marks
  which of those shared names leads, which is what the board's own
  `sortCrewByLeader` is for. Its Auftrag sibling has always kept it.
* **Auftrag (group)** — `created_by` and the Funkdurchsage bookkeeping (a
  display draws the route, it never makes an announcement). Its assignment rows
  stay, narrowed the same way as an incident's: the shared board names the
  resources a route owns.
"""

from datetime import datetime
from decimal import Decimal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_serializer

from .events import EventFigures, EventResponse
from .groups import GroupProgress
from .incidents import AssignedVehicle, IncidentPriority, IncidentStatus, IncidentType
from .reko import ViewerRekoSummary
from .vehicles import Vehicle

__all__ = [
    "ViewerAssignment",
    "ViewerData",
    "ViewerGroup",
    "ViewerGroupAssignment",
    "ViewerIncident",
    "ViewerMaterial",
    "ViewerPersonnel",
    "ViewerSpecialFunction",
    "ViewerVehiclePosition",
]


class ViewerIncident(BaseModel):
    """One card on a shared board / map / status display.

    The situation — where, what, how urgent, how far along — and nothing about
    the person who reported it. See the module docstring for the full omission
    list; the two that the audit found rendered are `contact`/`contact_phone`
    (the Melder block) and the Notizen (the detail dialog).
    """

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    # Kept: the map view builds its domain object from this payload and the
    # token names this event anyway, so it reveals nothing the caller lacks.
    event_id: UUID
    # The Einsatz number the board and the radio use: a share-link search for «#14» finds it.
    number: int | None = None
    title: str
    type: IncidentType
    priority: IncidentPriority
    status: IncidentStatus
    location_address: str | None = None
    # Server-computed short label (home city stripped) — the display renders it
    # on first paint instead of reformatting once its settings load.
    location_display: str | None = None
    # «Neue Adresse», to read: the place may be another one. The raw text stays behind.
    new_address_display: str | None = None
    # The same address, and only its point on the map is another one.
    new_address_pin: bool = False
    location_lat: str | Decimal | None = None
    location_lng: str | Decimal | None = None
    # "Meldung" — what came in. The situation, and the reason the link exists.
    description: str | None = None
    # Drives the "Telefon" badge on the card.
    source: str = "operator"
    nachbarhilfe: bool = False
    nachbarhilfe_note: str | None = None
    am_warten: bool = False
    am_warten_note: str | None = None
    zu_fuss: bool = False
    # "Abholung nötig" — the crew is finished and cannot get back on its own.
    # Operational, and nobody's personal data: a flag and a timestamp. The
    # free-text `pickup_note` and the requesting operator stay behind.
    pickup_needed: bool = False
    pickup_requested_at: datetime | None = None
    # Auftrag membership + this stop's place in the route.
    group_id: UUID | None = None
    group_position: int = 0
    created_at: datetime
    updated_at: datetime
    completed_at: datetime | None = None
    status_changed_at: datetime | None = None
    # Names and call signs of the vehicles on the card — operational, and what
    # a wall display is read for.
    assigned_vehicles: list[AssignedVehicle] = []
    has_completed_reko: bool = False
    reko_arrived_at: datetime | None = None

    @field_serializer("location_lat", "location_lng")
    def serialize_decimal(self, value: str | Decimal | None) -> str | None:
        """Coordinates travel as strings, exactly as on the board's own payload."""
        if value is None:
            return None
        return str(value)


class ViewerPersonnel(BaseModel):
    """A checked-in person on the shared roster — name, role, sorting.

    Enough to draw the roster panel and to sort it the way the board does. The
    availability the display shows is derived from this event's assignments, so
    the raw `status` column is not carried; nor is any external account id.
    """

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    name: str
    kennung: str | None = None  # tells two people of the same name apart
    role: str | None = None
    role_sort_order: int = 0
    tags: list[str] | None = None


class ViewerMaterial(BaseModel):
    """A unit of equipment on the shared material panel."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    name: str
    type: str
    # The depot/vehicle it lives in — the display's grouping ("category").
    location: str
    location_sort_order: int = 0
    consumable: bool = False
    group_id: UUID | None = None
    # «Nicht einsatzbereit» — readiness, and the one availability fact the display
    # cannot derive from this event's assignments. Without it a defective pump drew
    # green on the wall, which is the single worst thing this panel can say. Not the
    # legacy `status` mirror (still omitted, see the module docstring): that column
    # is the same fact spelled the old way, and the display overwrites it per
    # Ereignis with the deployment state.
    out_of_service: bool = False


class ViewerAssignment(BaseModel):
    """One resource on one incident — the shape the display reconciles with.

    `driver_stay` rides along because the board draws the "Fahrer bleibt" marker
    from it, and `is_leader` because the display sorts the crew leader-first —
    it names nobody new, it only marks one of the names already on the wire.
    Who assigned it, and when, do not.
    """

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    resource_type: str  # 'personnel' | 'vehicle' | 'material'
    resource_id: UUID
    driver_stay: bool = False
    is_leader: bool = False
    # A person assigned here who checked out (`not_present` with a departure): the wall counts
    # «1 ausgecheckt · noch zugewiesen» apart from «nicht eingecheckt» – no name, no time.
    went_home: bool = False


class ViewerGroupAssignment(BaseModel):
    """A resource the route owns — the shared board names them under the Auftrag."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    resource_type: str  # 'personnel' | 'vehicle' | 'material'
    resource_id: UUID
    # The display skips released rows; the board's own list does the same.
    unassigned_at: datetime | None = None
    driver_stay: bool = False
    is_leader: bool = False


class ViewerGroup(BaseModel):
    """An Auftrag (route) as a display draws it: name, colour, stops, progress."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    event_id: UUID
    name: str
    color: str | None = None
    notes: str | None = None
    position: int = 0
    created_at: datetime
    updated_at: datetime
    stop_ids: list[UUID] = []
    progress: GroupProgress = Field(default_factory=GroupProgress)
    assignments: list[ViewerGroupAssignment] = []


class ViewerSpecialFunction(BaseModel):
    """A Reko / driver / Magazin role for the event, as the display reads it.

    The display resolves the person from the roster it already has, so the
    denormalised `personnel_name` is dropped; the vehicle name is kept because a
    driver's vehicle is drawn next to their name.
    """

    model_config = ConfigDict(from_attributes=True)

    personnel_id: UUID
    # `str`, not the enum — same reason as `EventSpecialFunctionResponse`: the
    # lookup table is the authority, and a station's own role must not 500 here.
    function_type: str
    vehicle_id: UUID | None = None
    vehicle_name: str | None = None


class ViewerVehiclePosition(BaseModel):
    """A vehicle's last GPS fix on a shared display."""

    device_id: int
    device_name: str
    unique_id: str
    status: str
    latitude: float
    longitude: float
    speed: float | None = None  # km/h
    course: float | None = None  # degrees
    last_update: datetime | None = None
    address: str | None = None


class ViewerData(BaseModel):
    """`GET /api/viewer/data`: everything a shared display reads, one allowlist envelope.

    Every row type is one of the narrow `Viewer*` shapes above; FastAPI filters the
    payload through this model, so a field the board has and the link must not carry
    cannot ride along by accident.
    """

    event: EventResponse
    incidents: list[ViewerIncident]
    groups: list[ViewerGroup]
    personnel: list[ViewerPersonnel]
    materials: list[ViewerMaterial]
    # Full rows on purpose: a vehicle carries no personal data, and its radio call sign
    # is drawn next to it on a card.
    vehicles: list[Vehicle]
    vehicle_positions: list[ViewerVehiclePosition]
    # incident_id → its active assignments
    assignments: dict[UUID, list[ViewerAssignment]]
    special_functions: list[ViewerSpecialFunction]
    # Kennzahlen for the status wall: counts and reaction times only.
    figures: EventFigures
    # incident_id → the submitted Reko result. Photo FILENAMES ride along; the same
    # token opens /api/photos for this event only.
    reko_summaries: dict[UUID, ViewerRekoSummary]
    # The Lagekarte's staleness threshold (minutes, `gps.stale_after_minutes`).
    gps_stale_minutes: float
