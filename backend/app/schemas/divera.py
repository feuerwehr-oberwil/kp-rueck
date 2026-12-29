"""Divera 24/7 integration — emergency pool + personnel sync."""

from datetime import datetime
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_serializer, field_validator, model_validator

from .alarms import AlarmPayload
from .incidents import IncidentResponse


class DiveraWebhookPayload(AlarmPayload):
    """Divera 24/7 webhook payload structure (actual format from Divera PRO)."""

    # The pool's column limits (`divera_id` INTEGER).
    id: int = Field(ge=0, le=2_147_483_647)
    # The pool's column limits (`DiveraEmergency`): longer used to reach the database and
    # answer 500 – it is the sender's input to fix, so 422 (hunt 2026-11-24).
    number: str | None = Field(default=None, max_length=50)  # Incident number like "E-123"
    # No minimum: Divera may send an empty title, and the poller fills a missing one with "".
    title: str = Field(max_length=255)
    text: str | None = None
    address: str | None = None
    # priority is inferred from title/text content, not from Divera payload
    cluster: list[str] | None = None
    group: list[str] | None = None
    vehicle: list[str] | None = None
    ts_create: int | None = None
    ts_update: int | None = None


class DiveraEmergencyResponse(BaseModel):
    """Pool alarm response schema (Divera or generic-webhook alarms)."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    # Provider-neutral provenance; divera_id only exists on Divera alarms.
    source: str = "divera"
    source_id: str | None = None
    divera_id: int | None = None
    divera_number: str | None = None
    title: str
    text: str | None = None
    address: str | None = None
    latitude: str | Decimal | None = None
    longitude: str | Decimal | None = None
    received_at: datetime
    attached_to_event_id: UUID | None = None
    attached_at: datetime | None = None
    created_incident_id: UUID | None = None
    is_archived: bool
    # Simulated alarm from the Übungssteuerung (never a real Divera alarm)
    is_training: bool = False

    @field_serializer("latitude", "longitude")
    def serialize_decimal(self, value: Decimal | None) -> str | None:
        """Convert Decimal to string for JSON serialization."""
        if value is None:
            return None
        return str(value)


class DiveraEmergencyListResponse(BaseModel):
    """Response for Divera emergency list."""

    emergencies: list[DiveraEmergencyResponse]
    total: int
    unattached_count: int


class AttachEmergencyRequest(BaseModel):
    """Request to attach a Divera emergency to an Event.

    ``merge_into_incident_id``: the operator answered «Zusammenführen» to the
    duplicate hint — the alarm becomes a Nachtrag on that open card instead of
    a card of its own (services/duplicates.py; undoable with «Trennen»).
    """

    event_id: UUID
    merge_into_incident_id: UUID | None = None


class DetachEmergencyRequest(BaseModel):
    """«Rückgängig» of an attach: the card the attach made goes away again and the alarm
    is back in the Alarmeingang. ``incident_id`` is that card – the undo only runs while
    the alarm is still linked to it and nobody has worked on it."""

    incident_id: UUID


class BulkAttachEmergenciesRequest(BaseModel):
    """Request to attach multiple Divera emergencies to an Event."""

    event_id: UUID
    emergency_ids: Annotated[list[UUID], Field(json_schema_extra={"minItems": 1, "maxItems": 100})]

    @field_validator("emergency_ids")
    @classmethod
    def validate_emergency_ids(cls, v: list[UUID]) -> list[UUID]:
        """Validate emergency IDs list."""
        if not v or len(v) == 0:
            raise ValueError("Must provide at least one emergency ID")
        if len(v) > 100:
            raise ValueError("Cannot attach more than 100 emergencies at once")
        return v


class BulkAttachEmergenciesResponse(BaseModel):
    """Result of a bulk attach: incidents created plus any per-emergency errors.

    Exposing ``errors`` lets the client report partial failures instead of
    silently treating a partial success as a full one.
    """

    created: list[IncidentResponse]
    errors: list[str] = []


# Personnel sync
class DiveraMemberPreview(BaseModel):
    """Preview of a single Divera member."""

    divera_id: int
    name: str


class DiveraSyncPreviewItem(BaseModel):
    """A single item in the sync preview."""

    member: DiveraMemberPreview
    status: Literal["new", "renamed", "unchanged", "not_in_divera"]
    existing_id: UUID | None = None
    # For "renamed": the name that the person has now. ``member.name`` is the name in Divera,
    # which the sync gives them.
    existing_name: str | None = None
    # For "unchanged" matches: whether the local person already has the Divera id
    # stored (i.e. is addressable for outbound alarms). Backfilled on sync if False.
    divera_linked: bool = False


class DiveraSyncPreview(BaseModel):
    """Full sync preview with categorized items."""

    new: list[DiveraSyncPreviewItem]
    renamed: list[DiveraSyncPreviewItem]
    unchanged: list[DiveraSyncPreviewItem]
    not_in_divera: list[DiveraSyncPreviewItem]


class DiveraSyncExecute(BaseModel):
    """Request to execute Divera sync."""

    remove_stale: bool = False


class DiveraSyncResult(BaseModel):
    """Result of sync execution."""

    created: int
    renamed: int = 0  # people who took the name that their Divera member has now
    deleted: int
    unchanged: int
    linked: int = 0  # existing people backfilled with their Divera id
    # Not in Divera any more but kept: still on an open Einsatz or Auftrag (remove_stale only).
    kept_assigned: int = 0


# Outbound alarm (ausalarmierung)
AlarmMode = Literal["off", "shadow", "live"]


class AlarmTarget(BaseModel):
    """Who alarms the people of an Einsatz now, for the send window."""

    provider: str | None = None  # None = nobody does
    display_name: str | None = None
    # Only «live» rings phones; None = not known
    mode: AlarmMode | None = None
    # Our people who can be named to the provider
    linked_personnel_ids: list[UUID] = []


class DiveraAlarmRequest(BaseModel):
    """Request to send an outbound Divera alarm for an incident.

    Recipients are the incident's assigned personnel that the operator selected
    in the confirmation sheet. The backend resolves each to its Divera id and
    skips anyone not linked to Divera.
    """

    personnel_ids: Annotated[list[UUID], Field(json_schema_extra={"minItems": 1, "maxItems": 200})]
    # What the page showed (`GET /alarm-target`). When it is no longer so, nothing is sent (409).
    expected_provider: str | None = None
    expected_mode: AlarmMode | None = None
    # The operator knows that an alarm of this Einsatz went out through KP Alarm, or perhaps did, and sends
    # it through Divera all the same (else 409 `alerting_rang` or `alerting_unanswered`).
    despite_earlier: bool = False
    title: str | None = None  # falls back to the divera.alarm_title_template setting
    text: str | None = None  # falls back to the divera.alarm_text_template setting
    priority: bool = False
    send_push: bool = True
    send_sms: bool = False
    send_call: bool = False
    send_mail: bool = False

    @field_validator("personnel_ids")
    @classmethod
    def validate_personnel_ids(cls, v: list[UUID]) -> list[UUID]:
        """At least one recipient, capped to a sane upper bound."""
        if not v:
            raise ValueError("Must select at least one recipient")
        if len(v) > 200:
            raise ValueError("Cannot alarm more than 200 people at once")
        return v


class DiveraTestAlarmRequest(BaseModel):
    """Request to send a setup test alarm to a single Divera member.

    Targets a Divera user directly (by user_cluster_relation id), so the test
    works even before any local personnel are linked.
    """

    divera_user_id: int
    name: str | None = None


class DiveraAlarmRecipient(BaseModel):
    """One resolved recipient in the alarm result."""

    personnel_id: UUID | None = None  # None for the settings test alarm (no local person)
    name: str
    divera_user_id: int | None = None
    reason: str | None = None  # why skipped, if skipped (e.g. "not linked to Divera")


class DiveraAlarmResponse(BaseModel):
    """Result of an outbound alarm send."""

    success: bool
    foreign_id: str
    divera_alarm_id: int | None = None
    sent: list[DiveraAlarmRecipient] = []
    skipped: list[DiveraAlarmRecipient] = []
    count_recipients: int | None = None
    # From KP Alarm only (`provider` kp-alarm): whether phones ring, how many, how many of `sent`
    # no phone reached, and whether this order had gone out before.
    provider: str | None = None
    mode: AlarmMode | None = None
    phones: int | None = None
    without_phone: int = 0
    repeated: bool = False
    error: str | None = None
    # True when this was a training run: the flow ran end-to-end but nothing was
    # actually sent to Divera (no external request). Lets the UI show a clearly
    # different "simulated" confirmation instead of a real-send success.
    simulated: bool = False


# Mitteilungen (Divera "news") — informational, NOT an alarm
class DiveraGroupPreview(BaseModel):
    """One Divera group (Gruppe) a Mitteilung can be addressed at."""

    divera_id: int
    name: str


class DiveraMessageRequest(BaseModel):
    """Request to post a Divera Mitteilung (e.g. the KP's standby message).

    ``target`` is required and has no default: "everyone" is a decision an
    operator makes on purpose, in the confirmation sheet, not something a
    forgotten field does for them. ``groups`` needs at least one in ``group_ids``.
    """

    text: Annotated[str, Field(json_schema_extra={"minLength": 1, "pattern": r"\S"})]
    title: str | None = None
    target: Literal["groups", "all"]
    group_ids: list[int] = []
    # Only used to recognise a training event, which simulates instead of sending.
    event_id: UUID | None = None

    @field_validator("text")
    @classmethod
    def validate_text(cls, v: str) -> str:
        """A Mitteilung with no body is a push that says nothing."""
        if not v.strip():
            raise ValueError("Message text must not be empty")
        return v

    @model_validator(mode="after")
    def validate_recipients(self) -> "DiveraMessageRequest":
        """Addressing groups means naming at least one."""
        if self.target == "groups" and not self.group_ids:
            raise ValueError("Must select at least one group")
        return self


class DiveraMessageResponse(BaseModel):
    """Result of a Mitteilung send."""

    success: bool
    foreign_id: str
    divera_message_id: int | None = None
    target: Literal["groups", "all"]
    #: Group names actually addressed — echoed back so the toast can say who got it.
    group_names: list[str] = []
    # Same meaning as on the alarm response: the training flow ran, nothing left
    # the building.
    simulated: bool = False


# ---------------------------------------------------------------------------
# Rückmeldungen (services/divera_responses.py)
# ---------------------------------------------------------------------------

DiveraResponseKind = Literal["coming", "not_coming"]


class DiveraResponseKindCounts(BaseModel):
    """Answers per kind, unmapped members included. One person counts once (newest alarm)."""

    coming: int = 0
    not_coming: int = 0


class DiveraResponsePerson(BaseModel):
    """A roster person's yes/no. Never a check-in: presence stays an explicit tap.

    Deliberately nothing else (owner decision): no answer time, no estimate, no status name,
    no note, no Divera id.
    """

    personnel_id: UUID
    name: str
    role: str | None = None
    tags: list[str] = []
    kind: DiveraResponseKind
    # Has ANY attendance record on this Ereignis (checked in, or in and out again): never
    # «anrückend» any more, whatever Divera says.
    attended: bool = False


class DiveraResponsesSummary(BaseModel):
    """Who answered «kommt» / «kommt nicht» on the Divera alarm(s) of one incident or Ereignis.

    `available: false` with a `reason` means the block is simply absent: Divera is not
    configured here (`not_configured`), nothing on this incident/Ereignis came from Divera
    (`not_linked`), or no alarm of the last 6 h carries stored answers (`no_data` – also what
    a unit key whose `/alarms` has no answer field gives). The access key is never part of
    this answer, nor is any Divera id.
    """

    available: bool
    reason: Literal["not_configured", "not_linked", "no_data"] | None = None
    alarm_count: int = 0
    counts: DiveraResponseKindCounts = DiveraResponseKindCounts()
    people: list[DiveraResponsePerson] = []
    # Answers from Divera members no roster person is linked to (count only, in `counts` too).
    unmapped: int = 0
    updated_at: datetime | None = None
    # KP Alarm answers for the alarms it rings, in the place of Divera.
    source: Literal["divera", "kp-alarm"] = "divera"
    # Alarmed people without an answer; Divera does not say it.
    open: int | None = None
    # KP Alarm is connected and did not answer: what is shown can lack its answers.
    unreachable: bool = False
    # True = the answers can change without a `divera_responses_update`: read again.
    poll: bool = False


class DiveraPollingStatus(BaseModel):
    """The polling fallback, for the Verbindung indicator."""

    #: True when an access key is set (alarms and inbound polling can work).
    configured: bool
    #: True while the polling task runs (it runs from boot whenever it is configured).
    polling: bool
    #: ISO timestamp of the last successful poll, if any.
    last_poll: str | None
    poll_count: int
    error_count: int
    #: Failed polls since the last successful one (a refused key counts); 0 while healthy.
    consecutive_failures: int
    #: True once the loop was started (it may have stopped since; see `polling`).
    started: bool
    #: True when no poll succeeded for three regular gaps (pause plus request timeout), on the
    #: server clock. False while the loop is not running.
    stale: bool


class DiveraWebhookDuplicate(BaseModel):
    """A redelivery of an alarm already in the pool: acknowledged, nothing stored."""

    status: Literal["ok"]
    message: str


class DiveraWebhookStored(BaseModel):
    status: Literal["ok"]
    message: str
    emergency_id: UUID
    #: The incident the alarm became on an auto-attach Ereignis, else None.
    auto_attached_incident_id: UUID | None


#: What Divera gets back. A duplicate ack carries no ids, so the two forms cannot be confused.
DiveraWebhookAck = DiveraWebhookStored | DiveraWebhookDuplicate
