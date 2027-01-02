"""Event + special-function + event-figures schemas."""

from datetime import datetime, timedelta
from enum import Enum
from typing import Annotated, Literal
from uuid import UUID

from pydantic import (
    AwareDatetime,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    StringConstraints,
    computed_field,
    field_validator,
)

from .alarms import storable
from .fields import STATES_NOT_NULL, StatedText255, reject_null

#: How long after its last activity an open Ereignis counts as running: it takes new alarms, and the
#: start screen offers it (`EventResponse.active_until`).
EVENT_ACTIVE_FOR = timedelta(hours=24)

#: The values of an Ereignis that somebody types for its Einsatztagebuch. They name people,
#: so only an editor or admin reads them (`EventResponse.for_reader`).
REPORT_FIELDS = ("einsatzleiter", "rueckmeldung_elz", "partner", "kurzbericht")


# Texts that people write: a character that no database stores (a zero byte, half an emoji from a
# paste) is dropped, by the rule of `storable_body.py`, and the rest is saved.
def _one_line(value: object) -> object:
    """A one-line value as it is stored: cleaned, every line break and run of white space one space."""
    return " ".join(storable(value).split()) if isinstance(value, str) else value


ReportName = Annotated[str, BeforeValidator(_one_line), StringConstraints(max_length=100)]
ReportLine = Annotated[str, BeforeValidator(_one_line), StringConstraints(max_length=255)]
ReportText = Annotated[str, BeforeValidator(storable), StringConstraints(strip_whitespace=True, max_length=2000)]


class EventBase(BaseModel):
    """Base schema for Event."""

    name: StatedText255
    training_flag: bool = False
    auto_attach_divera: bool = False


class TakeAlarms(BaseModel):
    """Alarms that a new Ereignis takes from one other Ereignis."""

    # Where they stood when they were offered: one that is somewhere else by now stays there.
    event_id: UUID
    alarm_ids: list[UUID] = Field(max_length=100)


class EventCreate(EventBase):
    """Schema for creating a new event."""

    # Alarms on other Ereignisse that come along (`GET /events/takeable-alarms`).
    take_alarms: list[TakeAlarms] = Field(default_factory=list, max_length=20)


class EventUpdate(BaseModel):
    """Schema for updating an event."""

    model_config = STATES_NOT_NULL

    name: StatedText255 | None = None
    training_flag: bool | None = None
    auto_attach_divera: bool | None = None
    archived_at: datetime | None = None
    # «Später» on the board's start panel, for every screen.
    start_panel_closed: bool | None = None
    # For the Einsatztagebuch (`REPORT_FIELDS`); null or "" empties a value.
    einsatzleiter: ReportName | None = None
    rueckmeldung_elz: ReportLine | None = None
    partner: ReportLine | None = None
    kurzbericht: ReportText | None = None
    # When the station's work ended, printed as «Einsatzende»; null takes it away. Not before
    # the Ereignis began (the route refuses it).
    einsatzende: AwareDatetime | None = None

    _not_null = field_validator("name", "training_flag", "auto_attach_divera", "start_panel_closed")(reject_null)

    @field_validator(*REPORT_FIELDS)
    @classmethod
    def _empty_is_null(cls, value: str | None) -> str | None:
        return value or None


class EventResponse(EventBase):
    """Schema for event responses."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    created_at: datetime
    updated_at: datetime
    archived_at: datetime | None = None
    # Who archived it (`Event.archived_by`). Left out of a shared viewer link (api/viewer.py).
    archived_by: str | None = None
    last_activity_at: datetime
    auto_attach_divera: bool
    incident_count: int = 0
    # Real alarms whose card stands on this board: more than none = a call, not a planned Ereignis.
    alarm_count: int = 0
    opened_by_alarm: bool = False
    start_panel_closed: bool = False
    # For the Einsatztagebuch (`REPORT_FIELDS`). Empty for a reader who is not staff.
    einsatzleiter: str | None = None
    rueckmeldung_elz: str | None = None
    partner: str | None = None
    kurzbericht: str | None = None
    # Typed for the Einsatztagebuch too; a time, so every reader gets it.
    einsatzende: datetime | None = None

    def for_reader(self, *, staff: bool) -> "EventResponse":
        """The Ereignis as a reader gets it: names of people (who archived it, the values
        typed for the Einsatztagebuch) only for an editor or admin, not for a viewer login
        or a share link."""
        if staff:
            return self
        return self.model_copy(update=dict.fromkeys(("archived_by", *REPORT_FIELDS)))

    @computed_field  # type: ignore[prop-decorator]
    @property
    def active_until(self) -> datetime:
        """Until when it takes new alarms and the start screen offers it, without new activity."""
        return self.last_activity_at + EVENT_ACTIVE_FOR


class TakeableAlarm(BaseModel):
    """A fresh alarm whose card nobody has worked on."""

    alarm_id: UUID
    title: str
    address: str | None = None


class TakeableAlarms(BaseModel):
    """The alarms a new Ereignis may take from one other Ereignis, oldest first."""

    event_id: UUID
    event_name: str
    alarms: list[TakeableAlarm]


class EventListResponse(BaseModel):
    """Schema for event list responses."""

    events: list[EventResponse]
    total: int


# Special functions
class FunctionType(str, Enum):
    """The roles this release knows by name — documentation, not validation.

    Kept as an enum for the ones the code actually *behaves* differently for and
    for a readable OpenAPI. It is not the authority: since plan 26 (decision 5)
    the values live in ``special_function_types`` so a station can add its own
    without a migration, and ``crud.special_functions`` validates against that
    table.

    Which is why nothing **types a field with it any more.** It used to sit on
    the response schema, so a role the enum had never heard of was accepted on
    the way in and then 500'd on the way out — the create schema said ``str``
    and the response said enum, and the docstring promised the behaviour the
    response denied. `kommandoposten` is the role that found it.
    """

    DRIVER = "driver"
    REKO = "reko"
    MAGAZIN = "magazin"
    TELEFONDIENST = "telefondienst"
    KOMMANDOPOSTEN = "kommandoposten"


class EventSpecialFunctionCreate(BaseModel):
    """Schema for assigning a special function to personnel."""

    personnel_id: UUID
    # `str`, not the enum: the lookup table is the authority (decision 5).
    function_type: str
    vehicle_id: UUID | None = None  # Required for driver assignments
    # A driver change is one request, so a refusal leaves both vehicles as they were. Read for a
    # driver only.
    replaces_personnel_id: UUID | None = None  # The driver of `vehicle_id` whom this person replaces
    from_vehicle_id: UUID | None = None  # The vehicle this person stops driving
    check_in: bool = Field(
        default=False,
        description="Check the person in at the Ereignis with the function, in one step (now, by this operator).",
    )


class EventSpecialFunctionDelete(BaseModel):
    """Schema for removing a special function assignment."""

    personnel_id: UUID
    # Same station-defined keys as creation and response schemas.
    function_type: str
    vehicle_id: UUID | None = None  # Required for driver unassignments


class EventSpecialFunctionResponse(BaseModel):
    """Special function assignment response."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    event_id: UUID
    personnel_id: UUID
    personnel_name: str
    # `str`, not the enum — the lookup table is the authority. See `FunctionType`.
    function_type: str
    vehicle_id: UUID | None = None
    vehicle_name: str | None = None
    assigned_at: datetime
    assigned_by: UUID | None = None


# Kennzahlen (services/reaction_times.py — shared with the PDF's Reaktionszeiten)
class StageFigures(BaseModel):
    """Median and nearest-rank P90 of one stage time, over ``count`` incidents."""

    model_config = ConfigDict(from_attributes=True)

    count: int
    median_seconds: float | None = None
    p90_seconds: float | None = None


class PriorityFigures(BaseModel):
    """Counts and reaction times for one priority (or ``all``)."""

    model_config = ConfigDict(from_attributes=True)

    priority: Literal["all", "high", "medium", "low"]
    total: int
    waiting: int
    in_progress: int
    done: int
    dispatched: StageFigures
    on_scene: StageFigures
    closed: StageFigures


class OldestWaitingFigure(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    incident_id: UUID
    title: str
    created_at: datetime


class EventFigures(BaseModel):
    """The Kennzahlen of one Ereignis: Lage counts, Reaktionszeiten per priority,
    the oldest «hoch» Meldung still waiting for a crew.

    ``waiting`` = not yet dispatched (Eingegangen, Reko, Reko abgeschlossen),
    ``in_progress`` = Disponiert, Im Einsatz, Rückfahrt, ``done`` = Abgeschlossen.
    """

    model_config = ConfigDict(from_attributes=True)

    total: int
    waiting: int
    in_progress: int
    done: int
    overall: PriorityFigures
    by_priority: list[PriorityFigures]
    oldest_waiting_high: OldestWaitingFigure | None = None
