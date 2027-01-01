"""Personnel + check-in schemas."""

import unicodedata
from datetime import datetime
from typing import Annotated
from uuid import UUID

from pydantic import (
    AwareDatetime,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

from .common import AvailabilityStatus, legacy_status
from .fields import STATES_NOT_NULL, OptionalText50, PersonName, SortOrder, reject_null

PersonnelStatus = Annotated[
    AvailabilityStatus,
    legacy_status(
        {
            "assigned": "available",
            "off_duty": "unavailable",
            "inactive": "unavailable",
        }
    ),
]


def _blank_to_none(value: object) -> object:
    return None if isinstance(value, str) and not value.strip() else value


# What tells two people of the same name apart (Jahrgang «1985», Personal-Nr. «412»):
# stripped, at most 20 characters, and a blank cell or field means "none" – stored as null,
# never as "". Name + Kennung is unique among the roster (`crud.personnel.find_name_clash`).
Kennung = Annotated[
    Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=20)] | None,
    BeforeValidator(_blank_to_none),
]


class PersonnelBase(BaseModel):
    """Base personnel schema."""

    name: PersonName
    kennung: Kennung = None
    role: OptionalText50 | None = None
    role_sort_order: SortOrder = 0
    status: PersonnelStatus  # 'available', 'unavailable'
    tags: list[str] | None = None


class PersonnelCreate(PersonnelBase):
    """Schema for creating personnel.

    ``guest_event_id`` makes the person a guest of that Ereignis instead of a roster member
    (the walk-in «Person hinzufügen»; `models.Personnel.guest_event_id`). Set once, here.
    """

    guest_event_id: UUID | None = None


class PersonnelUpdate(BaseModel):
    """Schema for updating personnel: same field rules as create, every field optional.

    `kennung`, `role` and `tags` may be cleared with null; the other columns cannot be empty.
    """

    model_config = STATES_NOT_NULL

    name: PersonName | None = None
    kennung: Kennung = None
    role: OptionalText50 | None = None
    role_sort_order: SortOrder | None = None
    status: PersonnelStatus | None = None
    tags: list[str] | None = None

    _not_null = field_validator("name", "role_sort_order", "status")(reject_null)


class Personnel(PersonnelBase):
    """Full personnel schema with database fields.

    NOTE on the three attendance fields: attendance is a fact about a person *at an
    Ereignis*, and it lives in `event_attendance`. There is no attendance column on the
    personnel row to fall back on any more, so these must be filled in explicitly by
    ``crud.personnel.to_personnel_schema`` from the attendance row of the event that was
    asked about. Without an event there is no answer, and the honest one is "not present".
    """

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    # Whether this person has a Divera identity in `personnel_external_identities`
    # (i.e. is addressable for outbound alarms). The provider-side id itself stays
    # server-side; the UI only needs the yes/no.
    divera_linked: bool = False
    checked_in: bool = False
    checked_in_at: datetime | None = None
    checked_out_at: datetime | None = None
    # The plan at the same Ereignis: «kommt um» / «geht um» (`EventAttendance.planned_*`).
    planned_from: datetime | None = None
    planned_until: datetime | None = None
    created_at: datetime
    updated_at: datetime


class AttendanceStint(BaseModel):
    """One ended stint at an Ereignis: an arrival and a departure (`EventAttendance.earlier_stints`)."""

    checked_in_at: datetime
    checked_out_at: datetime


# Check-in schemas
class PersonnelCheckInResponse(BaseModel):
    """Response with check-in status."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    name: str
    kennung: str | None = None
    role: str | None = None
    status: AvailabilityStatus
    tags: list[str] | None = None
    checked_in: bool
    checked_in_at: datetime | None = None
    checked_out_at: datetime | None = None
    planned_from: datetime | None = None
    planned_until: datetime | None = None
    # Stints before the current one, oldest first: somebody who went home and came back.
    earlier_stints: list[AttendanceStint] = []
    is_assigned: bool = False  # Whether assigned to any incident in this event
    # False when the request found its state already there and wrote nothing (a check-out of
    # somebody another operator already sent home): the board offers no undo for it.
    changed: bool = True


class AttendancePlan(BaseModel):
    """«kommt um» / «geht um» as a surface showed them, both stated (null for none)."""

    planned_from: AwareDatetime | None
    planned_until: AwareDatetime | None


class AttendancePlanUpdate(BaseModel):
    """«kommt um» / «geht um» for one person at one Ereignis (`crud.set_attendance_plan`).
    With both sent, `planned_until` is after `planned_from`.

    A PATCH: only the fields sent change, and an explicit null clears one. The client
    resolves the typed «22:00» to an instant (it knows the station's clock and which day is
    meant, `lib/planned-times.ts`), so the server stores what it is given – tz-aware only.
    """

    planned_from: AwareDatetime | None = None
    planned_until: AwareDatetime | None = None
    expected: AttendancePlan | None = Field(
        default=None,
        description="The Appell: the plan it showed. The write lands only while the plan is still that one (409).",
    )

    @model_validator(mode="after")
    def _from_before_until(self) -> "AttendancePlanUpdate":
        if self.planned_from and self.planned_until and self.planned_until <= self.planned_from:
            raise ValueError("planned_until must be after planned_from")
        return self


# Far above a real Ereignis (a handful of returns); it only bounds the stored list.
MAX_STINTS = 50


class AttendanceTimes(BaseModel):
    """One «von – bis» as the Appell corrects it; `checked_out_at` is null while the person is here."""

    checked_in_at: AwareDatetime
    checked_out_at: AwareDatetime | None = None


class AttendanceTimesUpdate(BaseModel):
    """The stints of one person at one Ereignis as the Appell writes them
    (`crud.correct_attendance_times`): every stint, oldest first, none for «war nie da».
    `expected` is what the Appell showed, so a stale one writes nothing."""

    expected: list[AttendanceTimes] = Field(max_length=MAX_STINTS)
    stints: list[AttendanceTimes] = Field(max_length=MAX_STINTS)


class AttendanceGuard(BaseModel):
    """The stints the Appell showed when the operator ticked a person. The check-in or check-out
    lands only while the record is still that one (409): a tick never acts on a row somebody
    else changed meanwhile."""

    expected: list[AttendanceTimes] = Field(max_length=MAX_STINTS)


# Far above a station's roster; it only bounds one request.
MAX_BULK_PEOPLE = 500


class AttendanceTimesOfPerson(AttendanceTimesUpdate):
    """One person's part of a write for several people (`AttendanceTimesBulk`)."""

    personnel_id: UUID


class AttendanceTimesBulk(BaseModel):
    """The stints of several people in one step, each guarded by its own `expected`
    (`crud.correct_attendance_times_of_many`): the Appell takes «Alle auschecken» back with it."""

    people: list[AttendanceTimesOfPerson] = Field(min_length=1, max_length=MAX_BULK_PEOPLE)


class AttendanceTimesBulkResult(BaseModel):
    """`written`: the people whose record was written, as it is now. `skipped`: the people left
    alone, because their record was not the expected one any more or the write is not allowed."""

    written: list[PersonnelCheckInResponse]
    skipped: list[UUID]


# ZWNJ and ZWJ are format characters too, but some scripts need them inside a name.
_JOINERS = frozenset({"\u200c", "\u200d"})


class CheckInGuest(BaseModel):
    """«‹Name› als Gast einchecken» at the door (`crud.check_in_guest`): the typed name only.

    Same rule as a roster name (`PersonName`: stripped, inner whitespace collapsed, 1–100
    characters), so a blank or a 5 kB name is a 422 before anything is written. Stricter than
    the editor's create, because nobody vouches for this text: no control characters (NUL
    breaks the insert) and no invisible format characters (a bidi override or a zero-width
    space makes a name on the board read as somebody else's).
    """

    name: PersonName

    @field_validator("name")
    @classmethod
    def _visible_characters_only(cls, value: str) -> str:
        if any(unicodedata.category(char) in {"Cc", "Cf", "Cs", "Co", "Cn"} and char not in _JOINERS for char in value):
            raise ValueError("Der Name enthält unsichtbare Zeichen.")
        if all(char in _JOINERS or char.isspace() for char in value):
            raise ValueError("Der Name ist leer.")
        return value


class PersonnelListItem(BaseModel):
    """Simplified personnel info for check-in list."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    name: str
    kennung: str | None = None
    role: str | None = None
    status: AvailabilityStatus = "available"
    tags: list[str] | None = None
    checked_in: bool
    # The board's roll-call distinguishes "never came" from "came and went", which needs
    # both stamps; the phone ignores them and stays two-state on purpose.
    checked_in_at: datetime | None = None
    checked_out_at: datetime | None = None
    # The Appell's time chips and the phone's «bis …» line.
    planned_from: datetime | None = None
    planned_until: datetime | None = None
    # The Appell's earlier «von – bis» times of somebody who went home and came back.
    earlier_stints: list[AttendanceStint] = []
    is_assigned: bool = False  # Whether assigned to any incident in this event


class CheckInListResponse(BaseModel):
    """Response for check-in list with event information."""

    personnel: list[PersonnelListItem]
    event_id: UUID
    event_name: str


class PersonnelActivity(BaseModel):
    """One checked-in person's time on duty (``GET /events/{id}/personnel-activity``, `api/stats.py`)."""

    personnel_id: UUID
    name: str
    role: str | None = None
    status: str  # "assigned" while on an incident or Auftrag, else the roster status
    active_duration_minutes: int  # Time on duty: since checked_in_at (arrival), not since the current assignment
    assignment_count: int  # Einsätze worked this Ereignis: distinct incidents + Aufträge, finished and current
    assigned_minutes: int = 0  # Time on an incident or Auftrag since check-in (overlaps once); the rest is Pause
    current_incident_title: str | None = None  # Where they are now (short address / Auftrag name), « · »-joined
    checked_in_at: datetime | None = None


class CheckInStats(BaseModel):
    """The roll-call header's numbers for one Ereignis."""

    #: Everybody the roll-call offers – the Mannschaft.
    total_available: int
    #: Present right now.
    checked_in: int
    #: Not present right now, whether they came and went or never came.
    checked_out: int
    #: Came and went. «Gegangen» is a statement, not an absence.
    left: int


class CheckInPoster(BaseModel):
    """The fixed check-in poster as Einstellungen show it. ``link`` is relative, as in `ShareLinkResponse`."""

    link: str
    created_at: datetime


class CheckInPosterChoice(BaseModel):
    """One of several open Ereignisse the person at the poster chooses from."""

    id: UUID
    name: str


class CheckInPosterState(BaseModel):
    """What a phone at the poster sees before anybody typed a name."""

    open: bool
    #: Only when more than one real Ereignis is open.
    choices: list[CheckInPosterChoice]


class CheckInPosterName(BaseModel):
    """The name somebody typed at the poster, and their choice where several Ereignisse are open."""

    name: PersonName
    event_id: UUID | None = None


class CheckInPosterDone(BaseModel):
    """Who is checked in, and where."""

    name: str
    event_name: str
