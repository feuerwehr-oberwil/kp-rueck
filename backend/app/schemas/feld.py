"""Schemas for the `/feld` field surface (plan 25).

`/feld` is the login-less page every crew in the field opens — not just the Reko
OF. Phase 0 was read-only: the person picker and "meine Einsatzstellen", each row
already carrying the Einsatzleiter, so a crew knows who is normally expected to
file before any form exists.

Phase 1 adds the four field actions — Angekommen, Einsatz beendet (+ the Abholung
follow-up), Abholung, Freitext-Meldung — and their KP twin. ``FieldReportUpdate``
and ``FieldReportState`` are shared by both doors on purpose: the shapes must not
drift, or a field the KP can set stops round-tripping through the field surface.
"""

from datetime import datetime
from decimal import Decimal
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

from ..json_columns import CostSnapshotEntry
from .field_requests import FieldRequestResponse
from .fields import Latitude, Longitude, OptionalText50, StatedFreeText, StatedTitle
from .incidents import (
    IncidentFields,
    IncidentNote,
    IncidentPriority,
    IncidentType,
    LocationFields,
    both_coordinates_or_none,
)
from .journal import JournalEntryOut

# 'none'      – no schadenplatz_reports row for this incident yet
# 'draft'     – a row exists but is_draft is still True
# 'submitted' – filed
RapportState = Literal["none", "draft", "submitted"]

# Why a Schadenplatz is in somebody's list. Mirrors the SOURCE_* constants in
# `crud/feld/visibility.py`, which is where the rule itself lives — this is only
# the shape the phone receives. Only "crew" can owe a Schadenplatz-Rapport.
FeldSourceKind = Literal["crew", "reko", "driver", "magazin"]


class FeldPersonnel(BaseModel):
    """One row of the `/feld` person picker.

    The list holds exactly the people with an assignment in this event, active or
    already released — not the roster. Someone with nothing to file would
    otherwise land on an empty page with no explanation.
    """

    personnel_id: UUID
    name: str
    kennung: str | None = None  # tells two people of the same name apart
    role: str | None = None
    # Incidents in this event the person is or was assigned to.
    incident_count: int = 0
    # Of those, the ones still actively assigned.
    open_count: int = 0
    # Of those, the ones without a submitted Schadenplatz-Rapport.
    missing_rapport_count: int = 0
    # Present at this Ereignis. The picker is the roster since decision 10, so
    # this is what tells "hier, aber noch ohne Auftrag" apart from "gar nicht da".
    checked_in: bool = False


class FeldPersonnelListResponse(BaseModel):
    """Response for the `/feld` person picker."""

    personnel: list[FeldPersonnel]
    event_id: UUID
    event_name: str


class FeldContextResponse(BaseModel):
    """The door's proof of place — readable with the LINK token, before the code.

    Someone who scanned a poster in the rain must be able to tell they reached
    the right brigade and the right Ereignis; the code gates the roster and the
    work, never the name of the drill. `station_name` is the Allgemein setting
    and may be empty on an unconfigured station.

    `code_length` is how many digits the door asks for: six, or four for a code made before
    the six-digit codes (`models.FELD_CODE_DIGITS`), so its posters and slips stay valid.
    """

    event_name: str
    training_flag: bool
    station_name: str
    code_length: int


class FeldUnlockRequest(BaseModel):
    """The digits from under the QR poster — or none at all from a phone that is logged in.

    ``code`` omitted (or null) asks to be let in on the caller's Rück session instead: a person
    who has a login on this station is not who the code keeps out. Without a valid session that
    is refused as ``code_required`` and counts as no attempt.
    """

    code: str | None = Field(default=None, min_length=1, max_length=8)
    # The phone's own random id (kept in its browser), so wrong codes count per phone as well as
    # per address. Not a credential: a phone that sends none, or a new one, is still counted by
    # its address.
    device: UUID | None = None


class FeldUnlockResponse(BaseModel):
    """The unlocked token, plus the picker it exists to let you read.

    Both in one response because the only thing the caller can do next is find
    their own name, and a second round trip on a phone in the rain buys nothing.
    """

    token: str
    personnel: list[FeldPersonnel]
    event_id: UUID
    event_name: str


class FeldClaimRequest(BaseModel):
    """ "Ich bin das" — the person this device belongs to from now on."""

    personnel_id: UUID


class FeldClaimResponse(BaseModel):
    """The bound token. The device stores this and stops using the link token."""

    token: str
    personnel_id: UUID


class FeldAccessState(BaseModel):
    """What the board shows next to the Ereignis: the code, and who is using it.

    ``device_count`` is live claims, not total ever — the number the KP can act
    on. Editor-only: the code is a credential, however short.
    """

    code: str
    device_count: int


class FeldVehicleLine(BaseModel):
    """One vehicle on the briefing: who drives it, whether it stays, whose it is.

    The driver is a property of the Ereignis, not of the Schadenplatz — but
    «TLF 1» on its own left a crew standing at an address unable to answer who
    is sitting in it, and the driver is exactly the person they need when the
    vehicle has to be moved. `driver` is None when the KP has not named one.

    The other two answer the question a crew actually asks about a vehicle on
    their slip — *kommt das mit?*:

    * ``stays`` is the board's driver-stay flag: False means the driver takes it
      back to the Magazin once the crew is dropped off, True that it is parked
      at the address for the duration.

      **None when nobody can answer.** A route-level vehicle's ``driver_stay``
      can be set in the dispatch gate since 19.11.2026, but a row nobody touched
      there is whatever ``mirror_to_auftrag`` copied or the DB default, and nothing tells
      the two apart. Sending `False` there would print «fährt zurück» on a phone
      as if somebody had decided it. An absent flag is not
      the same statement as "he is coming back" — the same rule the board's own
      `DriverStayGlyph` follows, where `undefined` draws nothing.
    * ``via_auftrag`` says the vehicle belongs to the **Auftrag**, so it is
      shared across every stop of the route and comes along to the next one.
      A vehicle booked on this Schadenplatz alone does not. `/feld` rendered
      both identically, which is why a route's TLF read as if it belonged to
      the one address the crew happened to be standing at.
    """

    name: str
    driver: str | None = None
    stays: bool | None = None
    via_auftrag: bool = False


class FeldMaterialLine(BaseModel):
    """One line of the briefing's material list: a name and how many of it.

    Grouped per NAME and DEPOT rather than listed per assignment — two
    identical pumps from one shelf are one line with a count, while the
    per-unit rows (keyed on the assignment, with their two ticks) are the
    *rapport's* job and live in ``RapportMaterialRow``. Two lists, two
    questions: this one says what comes with you and **where to fetch it**
    (``location`` is the depot off the material catalogue), that one asks what
    you did with it.
    """

    name: str
    count: int = 1
    location: str | None = None


class FeldReko(BaseModel):
    """What the Reko found here — the only *submitted* report, flattened.

    A draft Reko is somebody still typing and is deliberately absent: the field
    briefing must not quote half a sentence back at the next crew as fact.
    ``dangers`` carries the keys of ``DangersAssessment`` that are true, so the
    phone renders the same badges the board does instead of a second wording.
    ``other_dangers`` is the danger the Reko wrote in its own words («Weitere Gefahren»).
    """

    summary: str | None = None
    notes: str | None = None
    dangers: list[str] = []
    other_dangers: str | None = None
    #: The report's verdict. ``False`` («Kein Einsatz nötig») feeds the rapport
    #: gate: an incident the Reko declared irrelevant and the KP closed without
    #: dispatching work owes nobody a Schadenplatz-Rapport.
    is_relevant: bool | None = None
    submitted_at: datetime | None = None
    submitted_by_name: str | None = None


class KpFieldMessage(BaseModel):
    """One «Meldung an den Trupp» — KP → field, the mirror of the Freitext-Meldung.

    ``author_name`` is the sender's display name, denormalised at write time:
    `/feld` is a login-less door and must not resolve users to render a name.
    """

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    incident_id: UUID
    message: str
    author_name: str
    created_at: datetime


class KpFieldMessageCreate(BaseModel):
    """The KP's payload: one sentence, same length cap as the field's own."""

    message: str = Field(min_length=1, max_length=500)
    # The client's own id for this message. A repeat with the same id answers with the first result.
    client_request_id: UUID | None = None


class FeldAssignment(BaseModel):
    """One Schadenplatz a person is (or was) assigned to in this event.

    Since §18.22 the row also carries the **briefing**: the Meldung, the Melder,
    what the board dispatched (crew, vehicles, material) and what the Reko
    found. It rides on this response rather than on a per-incident endpoint of
    its own for the same reason ``message_chips`` does — a crew on the edge of
    coverage taps a row and must get a screen, not a second round trip — and
    because the list row itself shows a condensed form of the same facts.

    Released assignments are included in ``crew`` / ``vehicles`` / ``materials``
    on purpose, exactly like the row itself survives its own release: completing
    an incident releases everything while the crew is still standing at the
    address filing, and a briefing that empties out underneath them at 02:00 is
    worse than one that names a vehicle which has already driven off.
    """

    incident_id: UUID
    incident_title: str
    incident_type: str
    incident_status: str
    # The incident's number within its Ereignis («14») and its priority: the phone
    # puts both before the address, like the board card, the map and the wall do,
    # so «die 14» over the radio is the same row on every surface (owner pick D3).
    # `number` is None only for a row the numbering trigger has not reached yet.
    number: int | None = None
    priority: IncidentPriority
    # The Meldung — what the dispatch said this is. The single most-asked
    # question of a crew standing in front of an address.
    description: str | None = None
    # The Melder: who to ring when nobody answers the door. Already reachable
    # through this door via the rapport prefill's `melder_*`, so it widens no
    # exposure (§9) — it just stops being a thing you have to open a form for.
    contact: str | None = None
    contact_phone: str | None = None
    # The KP's «Notizen» on this Einsatz, newest first – to read, not to write («Melder wartet
    # vor dem Haus»).
    notes: list[IncidentNote] = []
    crew: list[str] = []
    vehicles: list[FeldVehicleLine] = []
    materials: list[FeldMaterialLine] = []
    reko: FeldReko | None = None
    location_address: str | None = None
    # Server-computed short label (home city stripped). The crew's phone paints
    # the address before its settings have loaded, so formatting it client-side
    # showed the long form first and swapped it a beat later.
    location_display: str | None = None
    location_lat: str | None = None
    location_lng: str | None = None
    # False once the board released the person — they may still file (and often
    # only file then), so the row stays visible.
    is_active_assignment: bool = True
    # WHY this row is in the list (plan 26 §2.2): the person's own assignment
    # ("crew"), a Reko auftrag ("reko"), a vehicle they drive ("driver"), or
    # material still out and they hold the Magazin function ("magazin").
    #
    # The phone labels only the unusual ones — an own assignment needs no
    # explanation and gets none; the *absence* of a label is what says "meins".
    # `source_vehicle` is set for driver rows only, so the label can name the
    # vehicle that brought the row in rather than leaving it a mystery.
    source: FeldSourceKind = "crew"
    source_vehicle: str | None = None
    rapport_state: RapportState = "none"
    # The Schadenplatz was disponiert at least once (§18.27). False means the
    # rapport does not exist for this row: no form, no "Kein Rapport" chip, no
    # line in anybody's missing count. A crew that is standing at an address the
    # board never dispatched has nothing to file, and an empty form is noise.
    has_been_dispatched: bool = False
    # KP Front writes the Rapport of this Einsatz (services/kp_front_link_view): none is due here.
    rapport_in_front: bool = False
    arrived_at: datetime | None = None
    # True when the GPS automation stamped the arrival rather than the crew
    # (§18.24). `/feld` words the line accordingly instead of letting a crew
    # that never tapped "Angekommen" read the report as its own.
    arrived_by_automation: bool = False
    field_complete_reported_at: datetime | None = None
    # "Abholung nötig" — carried on the list row so a crew reopening /feld sees
    # its own open request, not just the response of the tap that made it.
    pickup_needed: bool = False
    pickup_note: str | None = None
    pickup_requested_at: datetime | None = None
    # Acks, derived from real KP actions — never a claim the KP has to click
    # (sweep 27 §P3.1). While the request is open: `pickup_seen` says the KP
    # dismissed the warning bell, `pickup_vehicle` names a vehicle the board
    # dispatched to this Schadenplatz AFTER the request — "Mowa disponiert" is
    # the answer a waiting crew is actually after. Once the KP clears the flag
    # (its own UI words that as «Abholung disponiert»), `pickup_resolved_at`
    # carries the moment, so the request does not just silently vanish from the
    # crew's phone.
    pickup_seen: bool = False
    pickup_vehicle: str | None = None
    pickup_resolved_at: datetime | None = None
    # «Meldungen vom KP» — what the board sent this squad (sweep 27 §P3.2).
    # Rides on the polled assignments payload like everything else the phone
    # reads; a second endpoint would be a second public surface to guard.
    kp_messages: list[KpFieldMessage] = []
    # What was asked from this Schadenplatz and where it stands (R13), oldest
    # first — every crew member at the address sees it, so nobody asks twice.
    # The Abholung is not in here: it has its own standing box on the phone.
    field_requests: list[FieldRequestResponse] = []
    # The Einsatzleiter of THIS incident (decision 22): briefed, never enforced.
    # Both stay None when nobody carries the role, which the UI must render as
    # "kein EL erfasst" rather than a blank line.
    leader_personnel_id: UUID | None = None
    leader_name: str | None = None
    # The Auftrag this Schadenplatz is a stop of, if any (plan 26 + plan 12).
    # A route-assigned crew holds no row on any stop, so without this their two
    # Schadenplätze read as two unrelated jobs — which is the opposite of what
    # an Auftrag is for. `group_position` is 0-based; the phone numbers the
    # stops from it so the crew drives them in the order the KP set.
    group_id: UUID | None = None
    group_name: str | None = None
    #: The Auftrag's stored colour (`IncidentGroup.color`), so the phone draws
    #: the Auftrag in its route colour rather than a generic blue (COL-04).
    group_color: str | None = None
    group_position: int | None = None


class FeldMaterialItem(BaseModel):
    """One piece of material and where it is right now — the Magazin's own view.

    The Magazin person used to get a list of *Schadenplätze* their material was
    attached to, which answers the wrong question: they are looking after the
    material, not the incidents. One row per unit, and `at` is either the
    Schadenplatz it is standing on or nothing at all, which means the Magazin.
    """

    material_id: UUID | None = None
    name: str
    #: The three axes a station files its material by, and they are genuinely
    #: three (see the material settings): `type` is what a thing IS
    #: (Pumpe, Beleuchtung), `home_location` is the depot shelf it lives on, and
    #: `group` is the module it is packed with (Modul 1, Ölwehr). The Magazin
    #: reads all three to find one unit, so all three are columns.
    type: str | None = None
    home_location: str | None = None
    group: str | None = None
    #: The Schadenplatz it is on right now. None = it is in the Magazin.
    incident_id: UUID | None = None
    at: str | None = None
    #: Since when it has been out, so an Abholliste can be read in time order.
    since: datetime | None = None
    #: 'out' (assigned and open), 'left' (the crew's rapport says it stayed
    #: behind, with no assignment to cross-check) or 'in' (in the Magazin).
    state: Literal["out", "left", "in"] = "in"


class FeldMaterialResponse(BaseModel):
    """Every material in the station, with where it currently is."""

    materials: list[FeldMaterialItem] = []


class FeldPlanned(BaseModel):
    """A «Danach» of this person (owner pick 5C, 24.11.2026): where they go after their current
    work, unmistakably not active – read-only on /feld until the KP makes it Jetzt."""

    id: UUID
    incident_id: UUID | None = None
    incident_group_id: UUID | None = None
    #: The address (the board's display form) or the Auftrag's name.
    place: str
    #: The Meldung, so the crew knows what waits there.
    description: str | None = None
    #: 1 = next.
    position: int
    #: Free now: the KP can make it their Einsatz any moment.
    ready: bool


class FeldAssignmentsResponse(BaseModel):
    """Response for "meine Einsatzstellen"."""

    personnel_id: UUID
    personnel_name: str
    personnel_role: str | None = None
    # Present at this Ereignis (decision 10). The field surface carries the
    # individual half of the roll call; `/check-in` stays the door tablet.
    checked_in: bool = False
    # Their own plan at this Ereignis – «Ich komme um …» / «Ich bin da bis …»
    # (`EventAttendance.planned_*`, set through `PUT /feld/attendance/{id}/plan`).
    planned_from: datetime | None = None
    planned_until: datetime | None = None
    # The roles this person holds in this Ereignis (plan 26, decision 5). The
    # page shows a section per role; the roles themselves are data, the sections
    # are code. Names only — this grants nothing, every permission still goes
    # through the visibility union.
    functions: list[str] = []
    # The vehicles this person drives here, by name. `functions` says "driver",
    # which is not enough to tell somebody what they were given: a driver whose
    # vehicle has not been disponiert has an empty list of Schadenplätze, and the
    # page must be able to say "du fährst das TLF 1" instead of "melde dich beim
    # KP" to the one person who already has a job.
    driver_vehicles: list[str] = []
    event_id: UUID
    event_name: str
    # When the Ereignis was opened. The phone's header reads «Sturm Oberwil ·
    # Sa 14.11.» — two Ereignisse called «Unwetter» a month apart must not look
    # like the same night on a phone that was handed over from the last one.
    event_started_at: datetime
    assignments: list[FeldAssignment]
    # Their «Danach», in queue order (owner pick 5C). Only what the KP planned; nothing here can
    # be reported on until it is Jetzt.
    planned: list[FeldPlanned] = []
    # The station's Freitext-Meldung chips (decision 20). Carried on this
    # response rather than on an endpoint of their own: the detail view is one
    # tap away from this call, and a separate GET would be a second public
    # surface to guard for four strings.
    message_chips: list[str] = []
    # The same chips for a DRIVER row. A driver cannot report «Angekommen» or
    # «Einsatz beendet» (those are the crew's statements and the server refuses
    # them), so the crew's chips read wrong for the person sitting outside in the
    # vehicle. The page picks by the row's source, not by the person.
    driver_message_chips: list[str] = []
    # The station's material names for «Material nötig» (R13): distinct names of
    # the live inventory, so the crew picks «Tauchpumpe Gr.» instead of typing
    # it. Names only — no location, no status, nothing that is not already on a
    # dispatched crew's own briefing.
    request_materials: list[str] = []
    # What this person has REPORTED, which is not the same list as what they were
    # given to work on — see `own_reports`. Carried here rather than on its own
    # endpoint for the same reason as the chips: this response is already polled
    # every ten seconds, and a second public surface for three rows is a second
    # public surface to guard.
    reports: list["FeldOwnReport"] = []


# ============================================
# Field reports — shared by BOTH doors
# ============================================


class FieldReportState(BaseModel):
    """The three field reports of one Schadenplatz.

    Returned identically by `/api/feld/...` and by the editor twin, because they
    are one CRUD module underneath. ``*_by`` is a personnel id and is populated
    **only** for a field write — a KP write leaves it NULL and puts the user in
    the audit log (decision 28). That asymmetry is the provenance rule; do not
    "fix" it by filling in the operator.
    """

    incident_id: UUID
    arrived_at: datetime | None = None
    arrived_by_personnel_id: UUID | None = None
    # True when the GPS automation stamped it: an assigned vehicle was confirmed
    # at the address and the automation advanced the incident (§18.24). Its own
    # provenance, never folded into either of the other two — a machine's
    # inference must not be worded as a person's report.
    arrived_by_automation: bool = False
    # True when the arrival was entered in the KP: a time, no personnel id, and
    # not the automation. The UI needs to tell "im KP erfasst" from "nobody has
    # reported it" and from "die Automatik hat es gesehen".
    arrived_in_kp: bool = False
    field_complete_reported_at: datetime | None = None
    field_complete_reported_by: UUID | None = None
    pickup_needed: bool = False
    pickup_note: str | None = None
    pickup_requested_at: datetime | None = None
    pickup_requested_by: UUID | None = None


class FieldReportUpdate(BaseModel):
    """The KP twin's payload: set **or clear** any of the three (decision 28).

    Every field is optional and the handler acts only on the ones actually
    present (``model_fields_set``), so ``null`` means "clear this" and absence
    means "leave it alone". Without that distinction an operator correcting the
    pickup note would silently wipe the arrival time.
    """

    arrived_at: datetime | None = None
    field_complete_reported_at: datetime | None = None
    pickup_needed: bool | None = None
    pickup_note: str | None = Field(default=None, max_length=500)
    pickup_requested_at: datetime | None = None


class FeldPickupRequest(BaseModel):
    """The Abholung answer from `/feld`.

    ``needed=False`` is the crew tapping *abgeholt*, and it is also the
    *"Wir fahren selbst"* half of the follow-up that "Einsatz beendet" asks
    (decision 24).
    """

    needed: bool
    note: str | None = Field(default=None, max_length=500)


FieldRequestKind = Literal["message", "material", "personnel"]


class FeldMessageRequest(BaseModel):
    """A Meldung an den KP — a chip, a typed sentence, or a structured request (R13).

    ``kind`` defaults to ``message``, which is the payload every existing phone
    sends: one sentence. «Material nötig» / «Verstärkung nötig» arrive as
    ``material`` / ``personnel`` with ``item`` × ``quantity`` so the KP reads
    «Tauchpumpe ×2» instead of prose; ``message`` is then the optional note.
    Shared by both doors — the board's twin
    (``POST /api/incidents/{id}/field-requests``) takes the same shape.

    ``message`` needs a sentence, ``material`` an item or a sentence, ``personnel`` a
    quantity, an item or a sentence.
    """

    kind: FieldRequestKind = "message"
    message: str = Field(default="", max_length=500)
    item: str | None = Field(default=None, max_length=120)
    quantity: int | None = Field(default=None, ge=1, le=99)
    # The phone's own id for this request; «Nochmals senden» repeats it and the
    # server treats the repeat as a no-op. Optional — older phones omit it.
    client_request_id: UUID | None = None

    @model_validator(mode="after")
    def _something_to_say(self) -> "FeldMessageRequest":
        """A request must say *something*: a sentence, a material, or a count."""
        self.message = self.message.strip()
        self.item = (self.item or "").strip() or None
        if self.kind == "message" and not self.message:
            raise ValueError("Leere Meldung")
        if self.kind == "material" and not (self.item or self.message):
            raise ValueError("Welches Material?")
        if self.kind == "personnel" and not (self.quantity or self.item or self.message):
            raise ValueError("Wie viele Personen?")
        return self


# ============================================
# The Schadenplatz-Rapport itself — shared by BOTH doors
# ============================================
#
# One set of shapes, two mounts (decision 28 / §6.1). The board's detail section
# renders the same form over the same schemas with a different transport and a
# different identity; a second shape here is how the KP path silently loses a
# field six months later.


class RapportMaterialRow(BaseModel):
    """One material unit on the checklist (decision 14).

    Keyed on the **assignment**, not the material: the same pump assigned twice
    is two units on the slip, and the assignment id is also what the board's
    "Material zurück – freigeben" list releases against.

    ``used`` is a plain bool defaulting to **true** (§18.32). It used to be
    nullable, with `null` meaning "die Crew hat nicht geantwortet"; a three-state
    control is too fiddly for a thumb on a phone, and the unit was sent to this
    Schadenplatz in the first place — "gebraucht" is the common case and the crew
    only unticks the exceptions, exactly like the vehicle list. ``left_on_site``
    is likewise a plain bool: not ticking it means the unit came back.
    """

    assignment_id: UUID
    # None for a unit that was removed from the station while the crew filled the list.
    material_id: UUID | None
    name: str
    # The depot the unit lives in, so a crew with fourteen units reads them in
    # the order it knows. None for a unit whose material row has gone.
    location: str | None = None
    # A consumable that was used is gone: it renders `gebraucht` only, never
    # "vor Ort verblieben", and never appears in the return list (decision 26).
    consumable: bool = False
    used: bool = True
    left_on_site: bool = False
    # False once the board no longer has this unit assigned. The row survives
    # only because the crew contradicted the board's own answer — it unticked
    # "gebraucht" or ticked "vor Ort verblieben". Deleting such a row would lose
    # exactly what the checklist exists to capture.
    on_board: bool = True


class RapportMaterialUpdate(BaseModel):
    """The two ticks, as the form sends them back."""

    assignment_id: UUID
    used: bool = True
    left_on_site: bool = False


class RapportExtraMaterialRow(BaseModel):
    """One entry of "Weiteres gebrauchtes Material" (§18.35).

    A **name and one tick**, and the asymmetry with the checklist above is the
    point:

    * there is no ``used`` here, because listing something on this line already
      means it was used — a second tick would only ever be ticked;
    * there is no id here, and there must not be one (decision 18). The
      catalogue is offered as a multi-select so nobody spells "Tauchpumpe TP-4"
      from memory, but picking a name is not picking a unit and `/feld` never
      writes an assignment. Anything typed by hand is equally valid.

    ``left_on_site`` is the one thing nothing else in the system knows: an
    improvised pump left in a cellar is a device standing at an address. It
    therefore reaches the Restliste and the Abholliste — but never "Material
    zurück – freigeben", which releases *assignments*, and a name has none.
    """

    name: str
    left_on_site: bool = False


class RapportExtraMaterialUpdate(BaseModel):
    """One entry, as the form sends it back. Same shape, names only."""

    name: str = Field(min_length=1, max_length=200)
    left_on_site: bool = False


class RapportVehicleRow(BaseModel):
    """One vehicle on the list — the crew confirms *which*, not how many.

    **Only what the board disponiert here.** The whole fleet used to get a row
    (§18.33), which turned the rapport into a fleet inventory: eleven questions
    nobody had a reason to ask, and the one vehicle that rolled as easy to
    overlook as the eleven that did not. The correction §18.33 was right about —
    a vehicle that came along unannounced — is still possible, through the
    section's search and its folded fleet, and produces a row with
    ``on_board=False``. Exactly the shape the material list has always had.

    Keyed on the **vehicle**, not on an assignment: an added vehicle has none.

    ``present`` has no third state: the list carries the board's own answer
    already, so "keine Angabe" would only mean "did not correct it".
    """

    vehicle_id: UUID
    name: str
    present: bool = True
    # True when the board has (or had) this vehicle assigned to the incident.
    # False for a vehicle the crew added by hand, and for a ticked one that has
    # since lost its assignment — the row survives because the crew ticked it.
    on_board: bool = True


class RapportVehicleUpdate(BaseModel):
    """The one tick, as the form sends it back."""

    vehicle_id: UUID
    present: bool = True


class RapportPersonnelRow(BaseModel):
    """One name on the crew list — the crew confirms *who*, not how many.

    **Only who the board aufgeboten here**, arriving ticked. The list used to be
    the whole Appell as well, and on a storm night that is half the brigade in a
    rapport about one cellar: being checked in says somebody turned out tonight,
    not that they stood at this address. Everybody else on the roster is reachable
    through the section's search and its folded Appell and, once added, gets a row
    with ``on_board=False``.

    Keyed on the **person**, not on an assignment: an added person has none.
    """

    personnel_id: UUID
    name: str
    present: bool = True
    # True when the board has (or had) this person assigned to the incident (or
    # to its Auftrag). False for somebody the crew added by hand.
    on_board: bool = True


class RapportPersonnelUpdate(BaseModel):
    """The one tick, as the form sends it back.

    ``name`` travels so a person who has meanwhile left the roll-call can still be
    recorded as present — the row would otherwise have nothing to be called.
    """

    personnel_id: UUID
    present: bool = True
    name: str | None = Field(default=None, max_length=100)


class RapportExtraPersonnelRow(BaseModel):
    """Somebody on no roster of this station: a neighbouring brigade, the Werkhof.

    **Names, never ids** — the same rule the extra material follows (decision 18).
    `/feld` writes no attendance and no personnel row; it records who was standing
    there. The note is free text rather than an "Einheit" column because it also
    has to carry "kam um 21:00" or "nur Verkehrsdienst".
    """

    name: str
    note: str = ""


class RapportExtraPersonnelUpdate(BaseModel):
    name: str = Field(max_length=100)
    note: str = Field(default="", max_length=200)


class ConcurrentEditor(BaseModel):
    """ "Frey Marc bearbeitet diesen Rapport gerade" (§3).

    Visibility, **not a lock**: a real lock in the field is worse than the
    problem it solves. Present only when the last save was somebody else inside
    the last five minutes.
    """

    name: str
    at: datetime
    # True when it was an editor working from the board rather than a crew.
    in_kp: bool = False


class RapportPersonnelCandidate(BaseModel):
    """Somebody the crew can ADD to the rapport, as opposed to confirm.

    Everybody on the roster the board did not send here. ``checked_in`` marks the
    Appell so the search can offer those first — they are the people who
    plausibly stood at the address. The rest of the roster is offered behind
    them, because the Appell is not always kept and a name that cannot be found
    gets typed as free text, after which it belongs to no person at all.

    It carries an id, and that is not a widening of decision 18: the crew list
    has always been keyed on the person, and adding a row still writes no
    assignment and no attendance.
    """

    personnel_id: UUID
    name: str
    kennung: str | None = None  # tells two people of the same name apart
    # Grad and tags, so the add-picker finds «Gfr» or «Atemschutz» like every person picker.
    role: str | None = None
    tags: list[str] = []
    checked_in: bool = False


class RapportVehicleCandidate(BaseModel):
    """A vehicle the crew can add: the rest of the fleet, behind one fold."""

    vehicle_id: UUID
    name: str


class RapportPrefill(BaseModel):
    """What the board knows, computed on every GET and never written (§4).

    These are defaults and orientation, never authoritative once the crew has
    touched the form. The board's head count stays on the response after a
    correction as well — that is what lets the form (and the export) say
    "vom Board: 6" next to a corrected 8.
    """

    location_address: str | None = None
    # The incident's own reference as the exports use it.
    incident_ref: str
    # Read-only, and resolved through `services.incident_leader` rather than the
    # raw `is_leader` flag: a completed incident has no active leader row left,
    # and that is exactly the state a crew files its rapport in.
    leader_personnel_id: UUID | None = None
    leader_name: str | None = None
    # "Melder übernehmen" (§4): one tap PREFILLS the two owner inputs with these.
    # Copies, never equates — Melder ≠ Eigentümer stays correctable. Since §18.31
    # the target is Name + Telefon, so the phone travels too; the street and the
    # city stayed behind, because neither has an input to land in any more.
    melder_name: str | None = None
    melder_phone: str | None = None
    board_personnel_count: int = 0
    # Names from the material catalogue for the "Weiteres Material" autosuggest.
    # A naming aid, nothing else: it deliberately carries NO ids, precisely so no
    # client can turn it into a picker. `/feld` must never write an assignment —
    # that is a different authorization and a different conflict problem — and a
    # suggestion that cannot be resolved to a unit cannot become one by accident.
    material_name_suggestions: list[str] = []
    # What the Personal and Fahrzeuge sections can ADD. The rows above them are
    # what the board sent here; these are everything else the crew can reach
    # without falling back to free text. Anybody who already has a row is left
    # out, so the same name is never offered twice.
    personnel_candidates: list[RapportPersonnelCandidate] = []
    vehicle_candidates: list[RapportVehicleCandidate] = []
    # Who drives each vehicle in this Ereignis, {vehicle_id: name} — the driver
    # beside the vehicle's name on its chip. Orientation only: the rapport stores
    # which vehicles were there, never who drove them.
    vehicle_drivers: dict[UUID, str] = {}


class SchadenplatzRapport(BaseModel):
    """The Schadenplatz-Rapport as both doors return it."""

    model_config = ConfigDict(from_attributes=True)

    incident_id: UUID
    # False when nothing has been filed yet: the GET computed a prefill and
    # deliberately did NOT write a row.
    exists: bool = False
    is_draft: bool = True
    submitted_at: datetime | None = None

    # No Beginn/Ende Tätigkeit: the crew never told the board anything it did not
    # already know, so the window is derived at output time instead of typed in
    # the field. See the model.
    materials: list[RapportMaterialRow] = []
    # What the board disponiert here, ticked. The crew unticks what did not roll
    # and adds what came along unannounced through `prefill.vehicle_candidates`.
    vehicles: list[RapportVehicleRow] = []
    personnel: list[RapportPersonnelRow] = []
    extra_personnel: list[RapportExtraPersonnelRow] = []
    # Filenames, not URLs. Read back through the shared
    # `GET /api/photos/{incident_id}/{filename}` — the same endpoint the Reko
    # form uses, because the bytes on disk are not per-door. Both mounts render
    # them: the crew photographs the cellar, the KP attaches what arrived by
    # WhatsApp (§6.1).
    photos: list[str] = []
    # Material that was never on the board, one entry per item (§18.35). A list
    # rather than the old comma-separated note, because *vor Ort verblieben* is a
    # question per item and a string can only answer it once.
    extra_materials: list[RapportExtraMaterialRow] = []

    kurzbericht: str | None = None
    handed_over_to: str | None = None

    # Name + Telefon (§18.31), the same pair the incident carries for the Melder.
    owner_name: str | None = None
    owner_phone: str | None = None

    personnel_count: int | None = None
    personnel_count_corrected: bool = False
    # Frozen at submit; null while the report is a draft.
    cost_snapshot_json: list[CostSnapshotEntry] | None = None

    arrived_at: datetime | None = None

    # "Erfasst von Muster Hans (Feld), 14:32" versus "Erfasst im KP durch
    # B. Eichenberger (Funkmeldung), 14:32". A mixed report shows both lines,
    # which is why all four names travel rather than one resolved string.
    created_by_name: str | None = None
    created_in_kp: bool = False
    updated_by_name: str | None = None
    updated_in_kp: bool = False
    updated_at: datetime | None = None

    concurrent_editor: ConcurrentEditor | None = None
    prefill: RapportPrefill


class RapportUpdate(BaseModel):
    """The upsert payload. ``is_draft=False`` is the submit.

    Every field is optional and only the ones actually present are written
    (``model_fields_set``), for the same reason the field-report twin works that
    way: an autosave that carries half the form must not blank the other half.
    """

    # True = autosave, False = "Rapport abschliessen": stamps `submitted_at`,
    # freezes `cost_snapshot_json` and emits `rapport_submitted`.
    is_draft: bool = True

    materials: list[RapportMaterialUpdate] | None = None
    vehicles: list[RapportVehicleUpdate] | None = None
    personnel: list[RapportPersonnelUpdate] | None = None
    # The whole list every time it is present at all — there is no id to patch
    # against, so a partial write has nothing to key on. Capped so a stuck client
    # cannot grow the row without bound.
    extra_materials: list[RapportExtraMaterialUpdate] | None = Field(default=None, max_length=50)
    extra_personnel: list[RapportExtraPersonnelUpdate] | None = Field(default=None, max_length=50)

    kurzbericht: str | None = Field(default=None, max_length=5000)
    handed_over_to: str | None = Field(default=None, max_length=200)

    owner_name: str | None = Field(default=None, max_length=200)
    owner_phone: str | None = Field(default=None, max_length=50)

    # Derived from `personnel` + `extra_personnel` whenever either is present.
    # Still accepted on its own for a client that speaks the pre-checklist shape
    # (a phone replaying a queued payload, the training seeder).
    personnel_count: int | None = Field(default=None, ge=0, le=999)


class RestlisteIncident(BaseModel):
    """One Schadenplatz on the Restliste, in the shape both lists need."""

    incident_id: UUID
    title: str
    # The Einsatz number and the home-town-stripped address the board names it by
    # («12 · Hauptstrasse 8»); `location_address` is the full one, for paper.
    number: int | None = None
    location_address: str | None = None
    location_display: str | None = None
    status: str
    # Only on the "ohne Rapport" list: 'none' and 'draft' read very differently
    # at 02:00 — nobody touched it, versus somebody started and walked away.
    rapport_state: RapportState | None = None
    # Only on the pickup list.
    pickup_note: str | None = None
    since: datetime | None = None


class RestlisteUnit(BaseModel):
    """One material unit still standing at an address — an Abholliste line.

    Address · unit · since when, which is exactly the sheet somebody takes along
    the next morning (decision 25). Material left on site is a **different day's**
    job and stays separate from the Trupp-Abholung flag.

    Two kinds of line, one list (§18.35). Most rows are a **tracked unit**: an
    open material assignment, with the ids the board can act on. The rest are
    entries from "Weiteres gebrauchtes Material" — improvised or borrowed things
    the board never had, carrying a name and nothing else. Both are a device
    standing at an address, so both belong on the sheet somebody drives out with;
    only the first can be released, which is what ``tracked`` says.
    """

    incident_id: UUID
    incident_title: str
    # As on `RestlisteIncident`: what the screen names the Schadenplatz by.
    number: int | None = None
    location_address: str | None = None
    location_display: str | None = None
    # None on an untracked entry: there is no assignment and no catalogue unit
    # behind a name (decision 18).
    assignment_id: UUID | None = None
    material_id: UUID | None = None
    name: str
    # The depot the unit belongs to, so it goes back where it came from. Unknown
    # for an untracked entry — it may not belong to this station at all.
    location: str | None = None
    since: datetime | None = None
    # False for a "Weiteres Material" entry. It is on the Abholliste like every
    # other line and it is deliberately NOT in "Material zurück – freigeben":
    # there is no assignment to free.
    tracked: bool = True


class EventRestliste(BaseModel):
    """The three open counts of one Ereignis (§6, V-8).

    All three are lists rather than numbers, because the count is only the way
    in: nobody clicks twenty-three cards individually, so each one has to be
    clickable through to the incidents behind it.
    """

    event_id: UUID
    # The denominator of "4 von 23 Schadenplätzen ohne Rapport" — the
    # Schadenplätze a rapport is *owed* for, not every card in the Ereignis. One
    # that was never disponiert is on neither side of the "von" (§18.27).
    incident_total: int = 0
    missing_rapport: list[RestlisteIncident] = []
    material_on_site: list[RestlisteUnit] = []
    open_pickups: list[RestlisteIncident] = []
    # For the archive dialog (field test 07.09.): every incident that has not
    # reached «Abschluss», and how many people are still checked in — the two
    # open items the three lists above do not carry.
    open_incidents: list[RestlisteIncident] = []
    attendees_present: int = 0
    # Also for the archive dialog: Pendenzen nobody has ticked off – an archived Ereignis
    # never rings for them (Fable hunt 11.12.2026, kp-rueck-2).
    open_pendenzen: list[JournalEntryOut] = []
    # A fingerprint of the facts above (not of titles or texts). The archive sends back the one
    # it was shown; a different one now means «Seit der Prüfung geändert» (kp-rueck-13).
    revision: str = ""


class RapportPhotosResponse(BaseModel):
    """What both photo doors answer: the rapport's photo list after the write.

    The whole list rather than just the one filename, so a client that lost a
    response (a phone at the edge of coverage retrying an upload) re-syncs from
    the next answer instead of accumulating a duplicate.
    """

    incident_id: UUID
    photos: list[str] = []
    # The file of this upload (stored now, or by the same photo sent before); None on a delete.
    filename: str | None = None


class MaterialReturnUnit(BaseModel):
    """One row of "Material zurück – freigeben" (decision 17).

    The board is *offered* the units the crew did not mark as left on site and
    clicks; `/feld` never writes an assignment itself. Units marked *vor Ort
    verblieben* come back in ``left_on_site`` and are NOT in the release set;
    consumables are in neither list — a consumable that was used is gone.
    """

    assignment_id: UUID
    material_id: UUID | None  # as on `RapportMaterialRow`
    name: str
    location: str | None = None
    used: bool | None = None
    # Did the crew actually say something about this unit? An unanswered row
    # lands in ``returned`` because *not marked as left on site* is its default,
    # which is right for the release list and wrong for the completion gate: the
    # gate prefills from the rapport and still has to ask about the rest.
    answered: bool = False


class MaterialReturnResponse(BaseModel):
    """Everything the board needs to stop asking the crew's question twice.

    The two lists are the release view (decision 17). The attribution is what the
    completion gate puts over the answers it prefilled — "aus dem Rapport von
    Muster Hans" — so the operator confirms somebody's word instead of a dialog
    that decided by itself.
    """

    returned: list[MaterialReturnUnit] = []
    # Listed separately and deliberately NOT in the release set (decision 15).
    left_on_site: list[MaterialReturnUnit] = []
    # Names from "Weiteres gebrauchtes Material" the crew marked *vor Ort
    # verblieben* (§18.35). They travel so the release list can SHOW them and say
    # why they have no button: these are names, not units the board dispatched,
    # so there is no assignment to free — while the Abholliste still sends
    # somebody to fetch them. An operator who is told nothing here would either
    # believe the address is clear or wonder where the pump went.
    left_on_site_named: list[str] = []
    # None when there is no rapport to answer from; then there is nothing to
    # prefill and the gate asks from scratch, exactly as it always did.
    rapport_by: str | None = None
    rapport_submitted_at: datetime | None = None
    # True when these answers come from a rapport the crew has NOT filed
    # (§18.23). Only ever true for a caller that asked for drafts, and the
    # caller has to say so — "Aus dem Rapport-Entwurf von X" — because an
    # operator weighing a half-finished answer must know it is half-finished.
    rapport_is_draft: bool = False


class RapportMaterialDecision(BaseModel):
    """One unit's confirmed whereabouts, decided by the KP in the completion gate.

    ``material_id`` addresses the roster units on the rapport's checklist;
    ``name`` (without an id) addresses a "Weiteres gebrauchtes Material" entry,
    which never had one. ``left_on_site`` True is «Vor Ort», False is «Magazin».
    """

    material_id: UUID | None = None
    name: str | None = None
    left_on_site: bool


class RapportMaterialDecisionsRequest(BaseModel):
    """The completion gate's write-back: the KP confirmed where each unit stays."""

    decisions: list[RapportMaterialDecision] = []


class RapportMaterialDecisionsResponse(BaseModel):
    """``applied`` is False when the incident has no rapport row to write to —
    a Schadenplatz that was never dispatched has nothing to record, and the
    gate's decision is complete without it (the board release already happened)."""

    applied: bool = False


class FeldIncidentCreate(IncidentFields):
    """«Neue Meldung» — a Schadenplatz reported by somebody standing in front of it.

    Deliberately narrower than the board's create and slightly wider than the
    phone-desk one: no Melder fields, because the reporter *is* the Melder and
    the audit row already carries their name.

    ``take_over`` is decision 3 and 14 together — "wir übernehmen das gleich".
    What it does depends on what the crew is already working; the endpoint
    answers with which of the three it was.

    The two coordinates go together: both or none.
    """

    title: StatedTitle
    type: IncidentType
    priority: IncidentPriority
    location_address: str | None = None
    location_lat: Latitude | None = None
    location_lng: Longitude | None = None
    description: StatedFreeText | None = None
    # What the caller added beyond the Meldung itself. Lands in the incident's
    # `internal_notes`, i.e. the board's «Notizen» — the same split `/alarm`
    # makes. Putting it in `description` would overwrite the Meldung, which is
    # what the board prints on the card and reads out on the radio.
    internal_notes: str | None = None
    take_over: bool = False
    # The Telefondienst variant (plan 26, decision 6): the phone desk is a ROLE,
    # not a page. Somebody holding it is writing down a call, so the report gets
    # the Melder it was taken from and `source='intake'` — the board draws that
    # differently from a firefighter standing in front of the thing. Ignored,
    # and the source stays 'feld', for anybody without the role.
    as_phone_call: bool = False
    contact: str | None = None
    contact_phone: OptionalText50 | None = None  # the column is 50 wide
    # The reporter answered «Zusammenführen» to «Möglicherweise dasselbe wie …»:
    # the Meldung becomes a Nachtrag on that open card instead of a new one, and
    # `take_over` is ignored (services/duplicates.py; the KP can «Trennen»).
    merge_into_incident_id: UUID | None = None
    # The client's own id for this report. A repeat with the same id answers with the first result.
    client_request_id: UUID | None = None

    _whole_location = model_validator(mode="after")(both_coordinates_or_none)


class FeldIncidentUpdate(LocationFields):
    """A correction to a Meldung that has not been disponiert yet.

    Every field optional and `None` means "unchanged", not "clear it": the phone
    sends the form back and a Meldung whose description was fixed must not lose
    its address to an omitted key. Clearing a text field is done with `""`. The two
    coordinates are the exception: an explicit null clears them, an omitted key keeps them.

    No ``take_over`` — taking a Schadenplatz on happens once, at the moment of
    reporting, and re-running that logic on an edit would silently rebuild an
    Auftrag around a crew that has moved on since.
    """

    title: str | None = None
    type: IncidentType | None = None
    priority: IncidentPriority | None = None
    location_address: str | None = None
    location_lat: Latitude | None = None
    location_lng: Longitude | None = None
    description: str | None = None
    internal_notes: str | None = None
    contact: str | None = None
    contact_phone: OptionalText50 | None = None  # the column is 50 wide


class FeldOwnReport(BaseModel):
    """One Meldung this person sent in, for their own «Von mir gemeldet» list.

    Carries what the reporter needs to recognise it (address, time, what they
    wrote), what the board did with it (`status`, the vehicles on it), and
    whether they may still correct it — `editable` is decided server-side by
    `report_is_editable`, so the phone never has to know the status vocabulary.
    """

    incident_id: UUID
    title: str
    type: str
    priority: str
    description: str | None = None
    # Carried so a correction prefills what the reporter actually typed.
    internal_notes: str | None = None
    location_address: str | None = None
    location_display: str | None = None
    location_lat: Decimal | None = None
    location_lng: Decimal | None = None
    contact: str | None = None
    contact_phone: str | None = None
    status: str
    created_at: datetime
    editable: bool
    #: The vehicles the KP put on it — "das TLF 2 fährt hin", the one thing a
    #: reporter wants back from the board.
    vehicles: list[str] = []
    #: The KP merged this Meldung into an open card (a second report of the same
    #: Schadenplatz): that card, and its short address for «zusammengeführt in …».
    merged_into_id: UUID | None = None
    merged_into_label: str | None = None


class FeldDuplicateCandidate(BaseModel):
    """«Möglicherweise dasselbe wie …» as `/feld` gets it — the minimum to answer it.

    No coordinates, no status, no Einsatzart, no full address: a login-less door
    gets the short label of the card at the spot, how far, how old, and the id
    to merge into. Nothing that would let the lookup map the board.
    """

    id: UUID
    title: str
    location_display: str | None = None
    distance_m: int | None = None
    match: Literal["distance", "address", "both"]
    created_at: datetime


class FeldDuplicateCandidatesResponse(BaseModel):
    candidates: list[FeldDuplicateCandidate]


class FeldIncidentCreated(BaseModel):
    """What the phone gets back: the new Schadenplatz, and what became of it.

    ``takeover`` says which of the three shapes happened, so the confirmation can
    be specific — "als Stop 3 im Auftrag" reads very differently from "gemeldet".
    """

    incident_id: UUID
    takeover: Literal["none", "stop", "auftrag", "solo"]
    # Set when the Meldung was merged into an open card: that card's id. The
    # phone says «zum bestehenden Einsatz hinzugefügt» instead of «gemeldet».
    merged_into: UUID | None = None
