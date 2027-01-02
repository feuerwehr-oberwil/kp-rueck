"""Auftrag (incident group) schemas — an ordered multi-stop route over incidents."""

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from .common import ResourceType
from .fields import STATES_NOT_NULL, StatedFreeText, StatedText20, StatedTitle, reject_null


class GroupProgress(BaseModel):
    """Derived checklist roll-up of an Auftrag's member stops.

    `done` counts stops in ``returning`` / ``complete``.
    """

    total: int = 0
    done: int = 0


class IncidentGroupBase(BaseModel):
    """Base Auftrag schema."""

    name: StatedTitle
    color: StatedText20 | None = None
    notes: StatedFreeText | None = None

    @field_validator("name")
    @classmethod
    def validate_name(cls, v: str) -> str:
        """Validate Auftrag name."""
        if not v or not v.strip():
            raise ValueError("Name cannot be empty")
        if len(v) > 200:
            raise ValueError("Name must be 200 characters or less")
        return v.strip()

    @field_validator("notes")
    @classmethod
    def validate_notes(cls, v: str | None) -> str | None:
        """Validate notes length if provided."""
        if v and len(v) > 2000:
            raise ValueError("Notes must be 2000 characters or less")
        return v.strip() if v else v


class IncidentGroupCreate(IncidentGroupBase):
    """Schema for creating an Auftrag."""

    event_id: UUID


class IncidentGroupUpdate(BaseModel):
    """Schema for updating an Auftrag (partial PATCH)."""

    model_config = STATES_NOT_NULL

    name: StatedTitle | None = None
    color: StatedText20 | None = None
    notes: StatedFreeText | None = None

    @field_validator("name")
    @classmethod
    def validate_name(cls, v: str | None) -> str | None:
        """Validate Auftrag name when provided."""
        if v is None:
            return v
        if not v.strip():
            raise ValueError("Name cannot be empty")
        if len(v) > 200:
            raise ValueError("Name must be 200 characters or less")
        return v.strip()

    @field_validator("notes")
    @classmethod
    def validate_notes(cls, v: str | None) -> str | None:
        """Validate notes length if provided."""
        if v and len(v) > 2000:
            raise ValueError("Notes must be 2000 characters or less")
        return v.strip() if v else v

    _not_null = field_validator("name")(reject_null)


class GroupAssignmentCreate(BaseModel):
    """Assign a resource directly to an Auftrag (shared across all its stops).

    Mirrors ``AssignmentCreate``. A resource can be assigned to an Auftrag even
    when it has zero stops.
    """

    resource_type: ResourceType
    resource_id: UUID
    check_in: bool = Field(
        default=False,
        description=(
            "A person only: check them in at the Ereignis with the assignment, in one step"
            " (now, by this operator). A refusal of either leaves neither."
        ),
    )


class GroupAssignmentResponse(BaseModel):
    """Auftrag-level assignment response (mirrors ``AssignmentResponse``)."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    incident_group_id: UUID
    resource_type: ResourceType
    resource_id: UUID
    assigned_at: datetime
    unassigned_at: datetime | None = None
    assigned_by: UUID | None = None
    driver_stay: bool = False
    is_leader: bool = False


class GroupAssignmentUpdate(BaseModel):
    """Schema for updating a route-level assignment (mirrors ``AssignmentUpdate``)."""

    # Vehicles only: the driver stays at the Schadenplatz («bleibt vor Ort») or
    # takes the vehicle back («kehrt zurück») – set in the dispatch gate.
    driver_stay: bool | None = None
    # Promote this person to Einsatzleiter for the whole route. Setting it
    # demotes whoever held the role.
    is_leader: bool | None = None


class IncidentGroupResponse(IncidentGroupBase):
    """Full Auftrag schema with database fields plus derived read fields."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    event_id: UUID
    position: int = 0
    created_at: datetime
    updated_at: datetime
    created_by: UUID | None = None
    # Derived read fields (member incident ids in group_position order + roll-up)
    stop_ids: list[UUID] = []
    progress: GroupProgress = Field(default_factory=GroupProgress)
    # Route-level resource assignments (active only), shared across all stops.
    assignments: list[GroupAssignmentResponse] = []
    # What was last read out over the radio for this Auftrag (see IncidentGroup).
    last_announced_at: datetime | None = None
    last_announced_fingerprint: str | None = None
    last_announced_stop_id: UUID | None = None
    last_announced_full: bool = False


class IncidentGroupReorder(BaseModel):
    """Reorder the Aufträge within an event (mirror IncidentReorder)."""

    event_id: UUID
    ordered_ids: list[UUID]


class GroupStopsReorder(BaseModel):
    """Reorder the stops within a single Auftrag.

    ``expected_ids`` makes the write conditional: when given, the server applies
    ``ordered_ids`` only if the Auftrag's current stop order is exactly this list,
    checked under the Auftrag's row lock in the same transaction, and answers 409
    otherwise. The «Rückgängig» after a route optimisation sends the order the
    optimisation produced, so an undo can never overwrite a newer disposition or
    re-insert a stop another device removed meanwhile. Omitted = unconditional
    (a manual drag is the operator's own fresh decision).
    """

    ordered_ids: list[UUID]
    expected_ids: list[UUID] | None = Field(
        default=None,
        description="Apply only if the current stop order equals this list; else 409.",
    )


class AddStopsRequest(BaseModel):
    """Attach existing incidents to an Auftrag as stops (appended to the end).

    ``via_vehicle_id``: the vehicle that drives this Auftrag and was put on these lone
    Einsätze («In Auftrag aufnehmen», #23). Makes the add conditional – 409 unless every
    Einsatz is still live, open and in no Auftrag and the vehicle still on this one.

    ``only_unassigned``: the undo of a released stop – 409 when a stop is gone or another
    Auftrag took it meanwhile, instead of pulling it out of that Auftrag.
    """

    incident_ids: list[UUID]
    via_vehicle_id: UUID | None = None
    only_unassigned: bool = False


class TransferToAuftragRequest(BaseModel):
    """«Übertragen» an Einsatz onto this Auftrag: it becomes the last stop, its resources move up."""

    incident_id: UUID


class TransferToAuftragResponse(BaseModel):
    """What the transfer wrote – the ids its «Rückgängig» sends back."""

    group_assignment_ids: list[UUID]
    released_assignment_ids: list[UUID]


class TransferToAuftragUndoRequest(BaseModel):
    """«Rückgängig» of a transfer onto an Auftrag: the ids that transfer answered with.

    Refused (409) unless the Einsatz is still a stop of this Auftrag and every row is unchanged.
    """

    incident_id: UUID
    group_assignment_ids: list[UUID]
    released_assignment_ids: list[UUID]


class GroupAnnouncementRequest(BaseModel):
    """Record that a Funkdurchsage was made for an Auftrag.

    ``fingerprint`` is an opaque digest of the route's crew/vehicles/material as
    the client saw them when it built the announcement — the server stores it and
    never interprets it. The next stop compares its own digest against this one:
    equal means the short «weiter mit Stop N» form, different means the route
    gained resources and the full announcement is due again.
    """

    fingerprint: StatedFreeText
    stop_id: UUID | None = None
    full: bool = False

    @field_validator("fingerprint")
    @classmethod
    def validate_fingerprint(cls, v: str) -> str:
        """Keep the digest bounded — it is a digest, not a payload.

        A rejected fingerprint only costs one extra full announcement, which is
        the harmless direction, so a hard cap is safe here.
        """
        if len(v) > 2000:
            raise ValueError("Fingerprint must be 2000 characters or less")
        return v
