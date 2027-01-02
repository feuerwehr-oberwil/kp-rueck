"""Incident + status-transition + timeline schemas."""

import math
from datetime import datetime
from decimal import Decimal
from enum import Enum
from typing import Annotated, Any, Literal, Protocol
from uuid import UUID

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    StringConstraints,
    computed_field,
    field_serializer,
    field_validator,
    model_validator,
)

from .field_requests import FieldRequestResponse
from .fields import STATES_NOT_NULL, Latitude, Longitude, OptionalText50, StatedFreeText, StatedTitle, reject_null
from .kp_front_link import KpFrontLinkView

# The provenances an editor may claim from the board (plan 26 §6, sweep 27 §P5b.3).
# "operator" = typed in at the KP, "intake" = the operator took the call and
# says so, "feld" = a Trupp standing in front of the thing reported it — usually
# written by `/feld` itself, but the KP may also claim it for a radio message
# they typed in ("Vom Feld gemeldet"). Everything else that writes
# `Incident.source` — the Divera adapter, the generic alarm webhooks, the
# training generator — keeps its own write path and passes the slug as a keyword
# to `crud.create_incident`; those names are reserved
# (`schemas.alarms.RESERVED_ALARM_SOURCES`) and a board request naming one is a
# 422. A card claiming to come from a system that has never heard of it is a
# worse lie than the one this field exists to fix.
EditorIncidentSource = Literal["operator", "intake", "feld"]

#: How a handed-over card stands to KP Front (services/kp_front_handoff.handoff_status):
#: `same` – KP Front opened its Einsatz from this version. `changed` – the card moved on since the
#: last send. `unconfirmed` / `correction_unconfirmed` – sent, and KP Front answered without opening
#: anything: it does not say what became of it (owner, 22.12.2026: «Gesendet, nicht bestätigt»).
#: `unknown` – KP Front opened it, before the versions were stored: nothing to compare with.
#: `radio` – the KP read this version out to KP Front by radio («per Funk abgeglichen»).
KpFrontStatus = Literal["same", "changed", "unconfirmed", "correction_unconfirmed", "unknown", "radio"]

# Sources that are NOT a delivered alarm: somebody at the KP, at a Schadenplatz
# or in an import wrote this card. Every other slug belongs to a sending system
# (`schemas.alarms.RESERVED_ALARM_SOURCES` minus these, plus whatever slug an
# external sender declares).
_NON_ALARM_SOURCES = frozenset({"operator", "intake", "feld", "manual", "migrated", "training"})


class IncidentType(str, Enum):
    """Incident type enumeration."""

    BRANDBEKAEMPFUNG = "brandbekaempfung"
    ELEMENTAREREIGNIS = "elementarereignis"
    STRASSENRETTUNG = "strassenrettung"
    TECHNISCHE_HILFELEISTUNG = "technische_hilfeleistung"
    OELWEHR = "oelwehr"
    CHEMIEWEHR = "chemiewehr"
    STRAHLENWEHR = "strahlenwehr"
    EINSATZ_BAHNANLAGEN = "einsatz_bahnanlagen"
    BMA_UNECHTE_ALARME = "bma_unechte_alarme"
    DIENSTLEISTUNGEN = "dienstleistungen"
    DIVERSE_EINSAETZE = "diverse_einsaetze"
    GERETTETE_MENSCHEN = "gerettete_menschen"
    GERETTETE_TIERE = "gerettete_tiere"


class IncidentPriority(str, Enum):
    """Incident priority enumeration."""

    LOW = "low"
    MEDIUM = "medium"
    HIGH = "high"


class IncidentStatus(str, Enum):
    """Incident status enumeration."""

    INCOMING = "incoming"
    REKO = "reko"
    REKO_DONE = "reko_done"
    ENROUTE = "enroute"
    ACTIVE = "active"
    RETURNING = "returning"
    COMPLETE = "complete"


#: A card's title and its free-text columns (Meldung, Notizen). Tighter than the alarm intake
#: contract (255 / 5000): `incident_create_from_emergency` cuts an alarm's copy to these.
TITLE_MAX = 200
FREE_TEXT_MAX = 2000


#: An Einsatzabschnitt label («Nord», «Dorf»): short free text, stripped; an empty one is none.
INCIDENT_ABSCHNITT_MAX = 40
IncidentAbschnitt = Annotated[
    str,
    StringConstraints(strip_whitespace=True, max_length=INCIDENT_ABSCHNITT_MAX),
    AfterValidator(lambda v: v or None),
]


def check_free_text(v: str | None) -> str | None:
    """A free-text column (Meldung, Notizen): at most FREE_TEXT_MAX characters, stripped."""
    if v and len(v) > FREE_TEXT_MAX:
        raise ValueError(f"Description must be {FREE_TEXT_MAX} characters or less")
    return v.strip() if v else v


def check_coordinate(v: str | Decimal | None, *, limit: int, name: str) -> str | Decimal | None:
    """A latitude (`limit` 90) or longitude (180): a finite number within ±limit, or None."""
    if v is None:
        return v
    try:
        number = float(str(v))
    except (ValueError, TypeError) as e:
        raise ValueError(f"Invalid {name.lower()} value") from e
    if not math.isfinite(number) or not -limit <= number <= limit:
        raise ValueError(f"{name} must be between -{limit} and {limit} degrees")
    return v


class LocationFields(BaseModel):
    """The coordinate checks every incident-shaped schema shares.

    Validators only (`check_fields=False`): each schema declares `location_lat` and
    `location_lng` itself, so its own field order – and the OpenAPI document – stay as they
    are. Inherit it rather than re-registering the validators by hand.
    """

    @field_validator("location_lat", check_fields=False)
    @classmethod
    def validate_latitude(cls, v: str | Decimal | None) -> str | Decimal | None:
        """Validate latitude is a finite number within ±90."""
        return check_coordinate(v, limit=90, name="Latitude")

    @field_validator("location_lng", check_fields=False)
    @classmethod
    def validate_longitude(cls, v: str | Decimal | None) -> str | Decimal | None:
        """Validate longitude is a finite number within ±180."""
        return check_coordinate(v, limit=180, name="Longitude")


class WholeLocation(Protocol):
    """A model with the two coordinates of an Einsatz (`LocationFields` checks them, each
    schema declares them)."""

    location_lat: str | Decimal | None
    location_lng: str | Decimal | None


def both_coordinates_or_none[Model: WholeLocation](model: Model) -> Model:
    """For a schema that makes a new Einsatz: a place is both coordinates or none, as the table
    asks (CHECK `valid_location`). Use: `_whole_location = model_validator(mode="after")(…)`.

    Not for a correction: that one may send one coordinate of an Einsatz that has both, and
    the merged row is checked where it is written (`crud/incidents.py`).
    """
    if (model.location_lat is None) != (model.location_lng is None):
        raise ValueError("Latitude and longitude go together: send both or none")
    return model


class IncidentFields(LocationFields):
    """`LocationFields` plus the title and the Meldung (`description`) checks.

    For the schemas that create or correct a whole incident; a schema that only takes
    coordinates (`FeldIncidentUpdate`) inherits `LocationFields` alone.
    """

    @field_validator("title", check_fields=False)
    @classmethod
    def validate_title(cls, v: str | None) -> str:
        """Validate incident title (an explicit null on an update is refused too)."""
        if not v or not v.strip():
            raise ValueError("Title cannot be empty")
        if len(v) > TITLE_MAX:
            raise ValueError(f"Title must be {TITLE_MAX} characters or less")
        return v.strip()

    @field_validator("description", check_fields=False)
    @classmethod
    def validate_description(cls, v: str | None) -> str | None:
        """Validate description length if provided."""
        return check_free_text(v)


class IncidentBase(IncidentFields):
    """Base incident schema."""

    title: StatedTitle
    type: IncidentType
    priority: IncidentPriority
    location_address: str | None = None
    location_lat: Latitude | None = None
    location_lng: Longitude | None = None
    status: IncidentStatus = IncidentStatus.INCOMING
    description: StatedFreeText | None = None
    contact: str | None = None
    contact_phone: OptionalText50 | None = None
    nachbarhilfe: bool = False
    nachbarhilfe_note: str | None = None
    am_warten: bool = False
    am_warten_note: str | None = None
    zu_fuss: bool = False
    abschnitt: IncidentAbschnitt | None = None
    # Auftrag (incident group) membership. Lets the streamlined "add stop" create
    # an incident already attached to a route.
    group_id: UUID | None = None


class IncidentCreate(IncidentBase):
    """Schema for creating incident. The two coordinates go together: both or none."""

    event_id: UUID
    # "Telefonisch gemeldet" on the new-emergency modal. Off by default, because
    # typing a card on the board IS the operator case.
    source: EditorIncidentSource = "operator"
    # The client's own id for this report. A repeat with the same id answers with the first result.
    client_request_id: UUID | None = None

    _whole_location = model_validator(mode="after")(both_coordinates_or_none)


class PublicIncidentCreate(IncidentFields):
    """Lean schema for alarms created via the public token-gated intake form.

    The two coordinates go together: both or none.

    Intentionally narrow: a phone operator / walk-in only provides the essentials.
    The event comes from the token, status is forced to ``incoming`` and the
    operator-only flags (nachbarhilfe, am_warten, zu_fuss, the Auftrag, …) are set
    later by an editor on the board. Validators mirror ``IncidentBase``.

    The two free-text columns are NOT interchangeable, and the form's two text
    fields land in them the way the board reads them: ``description`` is what the
    board labels «Meldung» — what the caller said the thing IS — and
    ``internal_notes`` is «Weitere Hinweise», the extra hints that came with the call: it
    becomes the first Notiz of the Einsatz (``services/incident_notes.py``).
    Before this, the form's Meldung went into ``title``, which the board only ever
    shows as a fallback for a missing address, so the one sentence the caller
    actually gave was invisible on a card that had an address.
    """

    title: StatedTitle
    type: IncidentType
    priority: IncidentPriority
    location_address: str | None = None
    location_lat: Latitude | None = None
    location_lng: Longitude | None = None
    description: StatedFreeText | None = None  # «Meldung» — what was reported
    contact: str | None = None  # "Melder / Anrufer"
    contact_phone: OptionalText50 | None = None  # Direct phone number
    internal_notes: StatedFreeText | None = None  # «Weitere Hinweise» — the first Notiz

    # Same rule for the notes: free text through a login-less door needs the same
    # 2000-character cap, and the same strip, as the Meldung next to it.
    _validate_notes = field_validator("internal_notes")(check_free_text)
    _whole_location = model_validator(mode="after")(both_coordinates_or_none)


# The free-text columns a board edits by typing – the ones `IncidentUpdate.text_base` guards.
IncidentTextField = Literal["description", "contact", "contact_phone", "nachbarhilfe_note", "am_warten_note"]


class IncidentUpdate(IncidentFields):
    """Schema for updating incident: the create rules (`IncidentFields`), every field optional.

    The free-text fields, the coordinates, `group_id` and the two move fields may be sent
    as null; the other columns cannot be emptied.
    """

    model_config = STATES_NOT_NULL

    title: StatedTitle | None = None
    type: IncidentType | None = None
    priority: IncidentPriority | None = None
    location_address: str | None = None
    location_lat: Latitude | None = None
    location_lng: Longitude | None = None
    status: IncidentStatus | None = None
    # With `status`: the status the board showed when the operator moved the card. A
    # mismatch with the real status is refused (409 `incident_status_changed`) unless
    # `override_status` names that real status – see `StatusTransitionCreate`. Absent =
    # not checked (older clients, scripts).
    from_status: IncidentStatus | None = None
    override_status: IncidentStatus | None = None
    description: StatedFreeText | None = None
    contact: str | None = None
    contact_phone: OptionalText50 | None = None
    nachbarhilfe: bool | None = None
    nachbarhilfe_note: str | None = None
    am_warten: bool | None = None
    am_warten_note: str | None = None
    zu_fuss: bool | None = None
    # The Einsatzabschnitt label; null or "" takes it away. Set as a whole (picked or
    # confirmed), never typed live, so it carries no `text_base`: the last write wins.
    abschnitt: IncidentAbschnitt | None = None
    # Attach/detach from an Auftrag (incident group) via a normal PATCH.
    group_id: UUID | None = None
    # Correctable after the fact (decision 8): the realistic sequence is "type it
    # in, then realise it was a phone call", so create-only would miss the common
    # case. Both directions, and only ever between these two values.
    source: EditorIncidentSource = "operator"
    # Per free-text field in this body: the text the client last saw the server hold. If
    # somebody else saved that field since, the update is refused with 409 `text_conflict`
    # instead of silently overwriting their text. Absent = not checked (scripts, intake).
    text_base: dict[IncidentTextField, str] | None = None

    # `validate_title` runs first, so a null title keeps its own sentence.
    _not_null = field_validator("title", "type", "priority", "status", "nachbarhilfe", "am_warten", "zu_fuss")(
        reject_null
    )


NoteOrigin = Literal["taken_over", "alarm", "field", "merge"]


class IncidentNote(BaseModel):
    """One Notiz of an Einsatz: a manual line of the Verlauf that is linked to it, in its
    newest wording (`services/incident_notes.py`)."""

    #: The Verlauf line (`JournalEntryOut.id`); a correction goes against this id.
    id: UUID
    text: str
    at: datetime
    #: Who wrote it, as a name: the operator, «Alarmannahme», the person in the field,
    #: «Nachtrag». None for the text taken over from the old free-text field.
    author: str | None = None
    corrected: bool = False
    #: Where a line that no operator typed came from; None for an operator's own line.
    origin: NoteOrigin | None = None


class IncidentReorder(BaseModel):
    """Persist the manual top-to-bottom card order for one status column."""

    event_id: UUID
    ordered_ids: list[UUID]


class AssignedVehicle(BaseModel):
    """Vehicle with assignment information."""

    model_config = ConfigDict(from_attributes=True)

    assignment_id: UUID
    vehicle_id: UUID
    name: str
    type: str
    assigned_at: datetime
    driver_stay: bool = False


class KeptElsewhere(BaseModel):
    """A resource a reopen left where it is: released by the completion, Jetzt elsewhere since.
    ``holder_*``: the Einsatz (``incident``) or Auftrag (``group``) of this Ereignis that has it;
    None when what holds it is outside this Ereignis."""

    resource_type: Literal["personnel", "vehicle", "material"]
    resource_id: UUID
    name: str
    holder_kind: Literal["incident", "group"] | None = None
    holder_id: UUID | None = None
    holder_label: str | None = None


class IncidentResponse(IncidentBase):
    """Full incident schema with database fields."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    event_id: UUID
    # The incident's number within its Ereignis («14»), assigned by the database.
    number: int | None = None
    position: int = 0
    # Auftrag (incident group) membership + order of this stop within it.
    group_id: UUID | None = None
    group_position: int = 0
    source: str = "operator"
    # The alarm's id in the delivering system (pool source_id), when the
    # incident was created from a pool alarm.
    source_ref: str | None = None
    created_at: datetime
    updated_at: datetime
    created_by: UUID | None = None
    completed_at: datetime | None = None
    status_changed_at: datetime | None = None
    assigned_vehicles: list[AssignedVehicle] = []
    has_completed_reko: bool = False
    reko_arrived_at: datetime | None = None
    # True when an operator logged "Reko meldet: vor Ort" from a radio message
    # rather than the crew tapping it on `/reko`. The Feldmeldungen row is the one
    # place the arrival is shown (plan 26, decision 15) and it names its channel.
    reko_arrived_by_kp: bool = False
    # Field crew reported the incident finished; operator decides to close it.
    field_complete_reported_at: datetime | None = None
    # NULL when the KP took the message over the radio — provenance is never
    # faked (decision 28), so "im KP erfasst" is the absence of a personnel id,
    # not a guessed one.
    field_complete_reported_by: UUID | None = None
    # "Angekommen" from /feld (batched off schadenplatz_reports).
    field_arrived_at: datetime | None = None
    field_arrived_by: UUID | None = None
    # True when the GPS automation stamped the arrival (§18.24): an assigned
    # vehicle was confirmed at the address and the automation advanced the
    # incident. Its own provenance — never a person, never "im KP erfasst".
    field_arrived_by_automation: bool = False
    # A *submitted* Schadenplatz-Rapport exists. Same query as the arrival, so
    # it is free here; the "kein Rapport" card marker that reads it lands with
    # the form in phase 2.
    has_schadenplatz_rapport: bool = False
    # A *draft* one exists — somebody started and walked away. Mutually
    # exclusive with the flag above: a report row is either filed or it is not,
    # so exactly one of the two can be true. Do NOT "fix" one to imply the
    # other; the detail's Rapport tab needs to tell "erfasst" from "Entwurf",
    # and at 02:00 those two read very differently.
    has_schadenplatz_rapport_draft: bool = False
    # The incident has been disponiert at least once — `enroute` or anything
    # past it, ever, not right now (see `services.incident_dispatch`). Every
    # rapport surface hangs off this: a Schadenplatz nobody was ever sent to has
    # nothing to report on, and an empty rapport on it is noise on the card, in
    # the detail and on the Restliste alike.
    has_been_dispatched: bool = False
    # "Abholung nötig" (decision 24): the crew is finished and cannot get back on
    # its own. NOT a status, and deliberately NOT cleared when the card moves to
    # `complete` — that transition releases the personnel while they are still
    # standing at the address, which is exactly when this must survive.
    pickup_needed: bool = False
    pickup_note: str | None = None
    pickup_requested_at: datetime | None = None
    pickup_requested_by: UUID | None = None
    # When KP Front confirmed it has this Einsatz («an KP Front hh:mm», services/kp_front_handoff).
    kp_front_handoff_at: datetime | None = None
    # How the card stands to KP Front (`KpFrontStatus`): the chip is grey only for `same`,
    # `unknown` and `radio`; None before a hand-over.
    kp_front_status: KpFrontStatus | None = None
    # When the KP last aligned the card with KP Front by radio. It counts only while the status is
    # `radio`: a card changed since, sent again or taken back keeps the time.
    kp_front_radio_at: datetime | None = None
    # The live link (services/kp_front_link): what KP Front says about this Einsatz, and the question
    # whether another Einsatz of KP Front is this one. Both None while the link is off.
    kp_front_link: KpFrontLinkView | None = None
    kp_front_question: KpFrontLinkView | None = None
    # The field's requests that are still to be worked (R13): open and «in
    # Arbeit», oldest first. Done ones live in the detail's list
    # (`GET /incidents/{id}/field-requests`) — the card shows only what is owed.
    field_requests: list[FieldRequestResponse] = []
    # The effective Einsatzleiter's name (services.incident_leader): the active
    # `is_leader` assignment when one exists, the leader of record
    # (`Incident.leader_personnel_id`) otherwise. Carried on the list response
    # because a CLOSED incident has no assignments left — the board can only
    # name who led it (the person the KP phones about the rapport) from here.
    leader_name: str | None = None
    # The same person's id: the board marks the leader by id (two people can share a name).
    effective_leader_id: UUID | None = None
    # Server-computed short label for location_address (home city stripped) so
    # clients can render the final string on first paint — no reformat flash
    # once the home_city setting loads client-side. "" when the address is only
    # the home city; None when there is no address (or on older backends).
    location_display: str | None = None
    # An automatic door (webhook, poller, /alarm, bulk attach) created this card
    # next to an open one of the same Ereignis — the card says «mögliches
    # Duplikat» and offers the merge. Never merged without a human.
    possible_duplicate_of_id: UUID | None = None
    # The alarm came again with this address and nobody answered yet: «Neue Adresse» on the card
    # (`POST /incidents/{id}/new-address`). `new_address_display` is its label, like `location_display`.
    new_address: str | None = None
    new_address_display: str | None = None
    # «Notizen», newest first (`services/incident_notes.py`). Filled by `incident_display`.
    notes: list[IncidentNote] = []
    # `new_address` is the card's own address, and only the map point is another one.
    new_address_pin: bool = False
    # Names an address of KP Front with its position, for the answer.
    new_address_rev: str | None = None

    # Only interesting inside a training Ereignis, where it is the one thing
    # about a single incident that deviates from the drill it sits in: its
    # Ausalarmierung is simulated and its overdue thresholds are 50% longer, but
    # the thing at the address is real. The surfaces decide when to say so; the
    # rule itself lives here, next to the write paths it reads.
    #
    # Derived rather than stored, because both halves are already columns:
    #
    # * `source` names the sender. Everything in `_NON_ALARM_SOURCES` was typed
    #   by a human at the KP, at a Schadenplatz, or by an import — never an
    #   alarm. Anything else is a delivering system.
    # * `source_ref` is the alarm's id in that system. The simulated drill
    #   alarms in `services.training` are minted locally into the pool with no
    #   `source_id` at all, while the Divera adapter always carries one
    #   (`crud.divera.create_divera_emergency`). So within "divera" — the only
    #   slug that has a simulated variant — the id IS the mark of a real
    #   delivery.
    #
    # The `source != "divera"` half is deliberate and not redundant: a
    # generic-webhook sender may legitimately omit `source_id`, and reading
    # `source_ref is not None` alone would then call a real alarm a drill. That
    # is the dangerous direction of this flag, so it is not left open.
    @computed_field  # type: ignore[prop-decorator]
    @property
    def from_real_alarm(self) -> bool:
        """This incident came from a genuine dispatch alarm, not a simulated drill one."""
        if self.source in _NON_ALARM_SOURCES:
            return False
        return self.source != "divera" or self.source_ref is not None

    @field_validator(
        "pickup_needed",
        "has_schadenplatz_rapport",
        "has_schadenplatz_rapport_draft",
        "has_been_dispatched",
        mode="before",
    )
    @classmethod
    def _false_when_unset(cls, value: object) -> object:
        """None means "not set yet", not "invalid".

        ``Incident.pickup_needed`` carries a Python-side default that SQLAlchemy
        only applies on flush, so an incident validated straight after
        construction — which is what the training generator and every
        create-then-broadcast path does — still has ``None`` on the attribute.
        The two ``has_schadenplatz_rapport*`` flags and ``has_been_dispatched``
        are transients the board query attaches, so they are simply absent
        anywhere else. All of them mean "no", and a 500 on a freshly built card
        is the wrong way to say it.
        """
        return False if value is None else value

    @field_serializer("location_lat", "location_lng")
    def serialize_decimal(self, value: str | Decimal | None) -> str | None:
        """Convert Decimal to string for JSON serialization."""
        if value is None:
            return None
        return str(value)


class NewAddressAnswer(BaseModel):
    """«Ändern» (`take`) or × on the band «Neue Adresse». `address` is the `new_address` the board
    showed, and `rev` its `new_address_rev`: an answer to another one is refused (409 `new_address_changed`)."""

    address: str
    rev: str | None = None
    take: bool


class IncidentUpdateResponse(IncidentResponse):
    """The answer to a status change or an edit: the card, plus what a reopen out of
    «Abgeschlossen» left elsewhere (empty otherwise). Only the caller gets the list –
    the WebSocket broadcast carries the plain card."""

    kept_elsewhere: list[KeptElsewhere] = []


# Status transitions
class StatusTransitionCreate(BaseModel):
    """Body of POST /incidents/{id}/status.

    `from_status` is the status the client SAW. When the card has moved since
    (somebody else's move landed first), the server refuses with 409
    `incident_status_changed` and changes nothing. Sending the move again with
    `override_status` = the status that answer named applies it anyway; the
    transition then keeps `from_status` as its `seen_status` («war schon …»).
    """

    from_status: IncidentStatus
    to_status: IncidentStatus
    notes: str | None = None
    override_status: IncidentStatus | None = None


# Timeline

#: A Reko field's value in the Chronik: a yes/no, a number, a text, or a list
#: (ticked Gefahren keys, vehicles, equipment, photo filenames).
RekoChangeValue = bool | int | float | str | list[str] | None


class KpFrontHandoffResponse(BaseModel):
    """«An KP Front übergeben» answered: the marked card, and whether KP Front opened it now.

    `created` false: KP Front had this Einsatz already (an earlier send whose answer was lost)
    and keeps that version – the board says so. None: the card was marked before, nothing sent.
    """

    incident: IncidentResponse
    created: bool | None
    # The send was a correction of the address (mock pick 23 A). KP Front offers it to its crew
    # while the Einsatz is open there, and does not say whether it did: not confirmed.
    corrected: bool = False


class IncidentTimelineEvent(BaseModel):
    """A single event on the incident timeline.

    Flat shape with optional fields differentiated by `event_type`:
    - status_change → from_status, to_status, notes (+ seen_status, stale_seconds
                      on a stale move the operator confirmed)
    - assignment    → assignment_action ('assigned' | 'unassigned'),
                      resource_type, resource_name
    - field_message → message, source ('feld' | 'kp' — a crew's sentence, or an
                      operator typing what came over the radio)
    - kp_message    → message, actor_name (the KP's own «Meldung an den Trupp»,
                      going the OTHER way — sweep 27 §P3.2)
    - journal       → journal_kind ('field' | 'reko' | 'manual' for a Notiz), journal_data (the journal row's
                      `data`: `type` + `source` for a field fact, `relevant` for a
                      Reko report), message (its text), actor_name (who reported it).
                      A fact a notification announced (`services/journal`).
    - reko_change   → reko_field, old_value, new_value, source ('feld' | 'kp'),
                      actor_name: one saved change of the Reko report
                      (`services/reko_history.py`)
    """

    # 'status_change' | 'assignment' | 'field_message' | 'kp_message' | 'merge' | 'unmerge'
    # | 'journal' | 'reko_change'
    event_type: str
    timestamp: datetime
    actor_name: str | None = None

    # status_change fields
    from_status: str | None = None
    to_status: str | None = None
    notes: str | None = None
    # Set on a move the operator confirmed after 409 «Status geändert»: the status their
    # board showed (`from_status` is the real one), and how many seconds the card had
    # already stood on `from_status` when the move landed.
    seen_status: str | None = None
    stale_seconds: int | None = None

    # assignment fields
    assignment_action: str | None = None
    resource_type: str | None = None
    resource_name: str | None = None

    # field_message fields — the crew's own words, verbatim. `source` says which
    # door they came through: the field surface, or an operator typing what came
    # over the radio.
    message: str | None = None
    source: str | None = None

    # merge / unmerge fields — the report that was folded into this card (its
    # Nachtrag is `message`), and whether it is still merged: only a merge that
    # still stands offers «Trennen».
    merged_incident_id: UUID | None = None
    merge_active: bool | None = None

    # journal fields — the same shape the journal drawer renders (`JournalText`)
    journal_kind: str | None = None
    journal_data: dict[str, Any] | None = None

    # reko_change fields — the field's key (`reko_history.TRACKED_FIELDS`) and its raw
    # values before and after; the client words them.
    reko_field: str | None = None
    old_value: RekoChangeValue = None
    new_value: RekoChangeValue = None


class DuplicateCandidate(BaseModel):
    """An open incident that is probably the same Schadenplatz (services/duplicates.py)."""

    id: UUID
    title: str
    type: str
    status: str
    location_address: str | None = None
    location_display: str | None = None
    location_lat: Decimal | None = None
    location_lng: Decimal | None = None
    #: Metres between the two pins; None when one of them has no coordinates
    #: (an address-only match).
    distance_m: int | None = None
    #: Why it matched: «distance» (within 50 m), «address» (normalised-equal
    #: street + number), or «both».
    match: Literal["distance", "address", "both"]
    created_at: datetime

    @field_serializer("location_lat", "location_lng")
    def _coordinate(self, value: Decimal | None) -> str | None:
        return None if value is None else str(value)


class DuplicateCandidatesResponse(BaseModel):
    candidates: list[DuplicateCandidate]


class MergeReportRequest(BaseModel):
    """«Zusammenführen» before a card exists: this report goes into `target_id` as a Nachtrag."""

    target_id: UUID
    incident: IncidentCreate


class MergeIntoRequest(BaseModel):
    """«Zusammenführen» on a card that already exists (the flagged duplicate)."""

    target_id: UUID


class MergeResponse(BaseModel):
    """The card the report went into, and the (now hidden) report row — the undo's handle."""

    target: IncidentResponse
    merged_incident_id: UUID


class UnmergeResponse(BaseModel):
    """«Trennen»: the report is its own card again.

    ``note_removed`` is False when the Nachtrag had been edited since the merge
    and therefore stays in the target's «Notizen» as the operator left it.
    """

    restored: IncidentResponse
    target: IncidentResponse | None = None
    note_removed: bool


class IncidentTimelineResponse(BaseModel):
    """Timeline events for an incident, sorted oldest → newest."""

    events: list[IncidentTimelineEvent]


class IncidentParticipant(BaseModel):
    """One resource that was on an incident at some point — the "Beteiligt" roll-up.

    Completing an incident releases its crew, so the board's own crew list
    answers "who is on this now" and, for a closed incident, nobody. The
    question that gets asked weeks later is "who was there" — which the
    assignment rows have always been able to answer (they are soft-released via
    ``unassigned_at``, never deleted), just never been asked.

    One row per resource, not per assignment: a person taken off and put back on
    appears once, with ``first_assigned_at`` / ``last_released_at`` spanning
    their involvement and ``stints`` counting how many separate times.
    """

    resource_type: str  # 'personnel' | 'vehicle' | 'material'
    resource_id: UUID
    # None when the underlying resource has since been deleted from the roster —
    # the assignment row survives, so the participation is still reported.
    name: str | None = None
    first_assigned_at: datetime
    # None while the resource is still assigned.
    last_released_at: datetime | None = None
    stints: int = 1
    # Personnel only: this person held the Reko function for the event, so they
    # were here on reconnaissance rather than as crew. Worth distinguishing —
    # "who was there" and "who went to look" are different answers.
    is_reko: bool = False
    # Personnel only: led the incident (or its Auftrag) while assigned.
    is_leader: bool = False


class IncidentParticipantsResponse(BaseModel):
    """Everyone and everything that was on an incident, longest-serving first."""

    participants: list[IncidentParticipant]


class SyncVersion(BaseModel):
    """`GET /api/incidents/sync-version`: a fingerprint of the board; a change means «reload»."""

    version: str


class IntakeEventContext(BaseModel):
    """The Ereignis the public intake form names in its header."""

    id: UUID
    name: str
    training_flag: bool


class IntakeContext(BaseModel):
    """`GET /api/intake/context`: just enough to say «Alarm erfassen – {name}»."""

    event: IntakeEventContext


class IntakeAlarmCreated(BaseModel):
    """`POST /api/intake/alarm`: the new card and the receipt that lets THIS caller read it back.

    ``receipt_token`` is handed out once, at the only moment the server can be sure who
    reported it – there is no login to ask later.
    """

    id: UUID
    receipt_token: str


class IntakeReceiptState(BaseModel):
    """What the receipt may know: the status, whether it may still be fixed, the vehicles on it.

    Deliberately no content: the reporter's words are on their own screen already, and
    echoing the columns back would echo whatever an operator has since typed into them.
    """

    id: UUID
    status: IncidentStatus
    # The server's own answer (`report_is_editable` and the window), so the page never
    # has to know the status vocabulary.
    editable: bool
    vehicles: list[str]
