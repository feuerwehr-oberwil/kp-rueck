"""The Einsatztagebuch of an Ereignis as one PDF.

Pure, synchronous rendering: takes an :class:`EventReportData` (gathered by
``collect_event_report_data``) and returns the finished PDF as ``bytes``. No database
access, no I/O beyond an in-memory buffer, so it runs in a worker thread
(``asyncio.to_thread``).

The sheet, in this order:

* page 1: letterhead, the framed box of the Ereignis, its Kurzbericht, every Einsatz with
  its Meldung and its Notizen;
* Anwesenheit, Fahrzeuge, Material, Reaktionszeiten, Partnerorganisationen, Unterschriften;
* one compact block per Einsatz;
* the journal of the Ereignis.

The look is `report_paper` (a port of the KP Front Einsatzrapport). The words are
:data:`rapport_rows.LABELS` (German, Swiss spelling); the address line is ``address_display``.
What the Ereignis has no typed value for (`schemas.events.REPORT_FIELDS`) prints as a line
for the pen.
"""

import math
import re
import uuid
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from io import BytesIO
from xml.sax.saxutils import escape

from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.lib.utils import ImageReader
from reportlab.platypus import (
    BaseDocTemplate,
    Flowable,
    Frame,
    Image,
    KeepTogether,
    PageBreak,
    PageTemplate,
    Paragraph,
    Spacer,
    Table,
    TableStyle,
)

from ..models import Event, EventAttendance, Incident, IncidentGroupAssignment, SchadenplatzReport
from ..schemas.incidents import IncidentNote
from ..schemas.journal import JournalEntryOut
from . import report_paper as paper
from .address_display import format_location_for_display
from .audit_export_service import EventReportData
from .einsatz_resources import ResourceRow, leader_now, rows_ever
from .incident_leader import effective_leader_ids
from .incident_notes import TAKEN_OVER_LABEL, note_line
from .journal import merged_into as journal_merged_into
from .photo_storage import ExportPhoto
from .rapport_rows import (
    LABELS,
    LOCAL_TZ,
    POWER_LABELS,
    PRIORITY_LABELS,
    STATUS_LABELS,
    TYPE_LABELS,
    WorkWindow,
    _fmt_dt,
    _text,
    board_personnel_count,
    extra_material_rows,
    extra_personnel_lines,
    format_corrected_count,
    format_extra_material,
    format_material_unit,
    material_checklist_rows,
    personnel_present_names,
    rapport_by_incident,
    rapport_filing_lines,
    rapport_work_windows,
    reko_arrival_line,
    reko_filing_lines,
    vehicle_present_names,
)
from .reaction_times import Stage, fold_merged, stage_times

_CONTENT_W = paper.CONTENT_W

#: The label column of an Einsatz block.
_LABEL_W = 30 * mm

#: Letterhead bounds for the station logo.
_LOGO_MAX_W = 45 * mm
_LOGO_MAX_H = 18 * mm

#: Photo thumbnails of an Einsatz: three per row, height-capped. ReportLab embeds the
#: original bytes whatever box they are drawn into, so these numbers are layout only.
_PHOTO_PER_ROW = 3
_PHOTO_MAX_H = 55 * mm
_PHOTO_GAP = 4  # points of air between neighbouring thumbnails

#: A cell of the Einsatzübersicht holds at most this much text: a table row cannot break
#: across pages, and the whole text stands in the block of the Einsatz.
_OVERVIEW_TEXT_MAX = 320
#: Journal entries of one minute share a row up to this much text, for the same reason.
_JOINED_TEXT_MAX = 1500


def _p(text: str, style: ParagraphStyle) -> Paragraph:
    """Escape then wrap text in a Paragraph so long content flows/wraps safely."""
    return Paragraph(escape(str(text)), style)


# Web addresses and e-mails inside free text. Deliberately conservative: a
# false positive turns prose into a dead link, a miss just stays text.
_LINK_RE = re.compile(r"(https?://[^\s<>()]+|www\.[^\s<>()]+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+)")


def _tel_href(number: str) -> str:
    """``tel:`` target for a Swiss-formatted number: digits and ``+`` only."""
    return "tel:" + re.sub(r"[^\d+]", "", number)


def _link_markup(href: str, text: str) -> str:
    """One live link: underlined, ink-coloured."""
    return f'<a href="{escape(href, {chr(34): "&quot;"})}"><u>{escape(text)}</u></a>'


def _linkify(text: str) -> str:
    """Escaped Paragraph markup with URLs and e-mails as live PDF links.

    On paper nothing changes; in a viewer the reader can tap them. Phone numbers are not
    guessed out of prose: the structured ``contact_phone`` carries the ``tel:`` link.
    """
    parts: list[str] = []
    last = 0
    for match in _LINK_RE.finditer(text):
        parts.append(escape(text[last : match.start()]))
        token = match.group(0)
        if token.startswith(("http://", "https://")):
            href = token
        elif token.startswith("www."):
            href = f"https://{token}"
        else:
            href = f"mailto:{token}"
        parts.append(_link_markup(href, token))
        last = match.end()
    parts.append(escape(text[last:]))
    return "".join(parts)


def logo_flowable(logo: bytes | None) -> Image | None:
    """The station logo scaled into the letterhead box, or ``None``.

    Never raises: an unreadable image costs the report its logo, never its existence.
    """
    if not logo:
        return None
    try:
        iw, ih = ImageReader(BytesIO(logo)).getSize()
        if iw <= 0 or ih <= 0:
            return None
        scale = min(_LOGO_MAX_W / iw, _LOGO_MAX_H / ih, 1.0)
        img = Image(BytesIO(logo), width=iw * scale, height=ih * scale)
    except Exception:  # a logo never fails a report
        return None
    img.hAlign = "LEFT"
    return img


def photo_grid(
    photos: Sequence[ExportPhoto],
    per_row: int,
    cell_w: float,
    max_h: float,
    style: ParagraphStyle,
) -> list[Flowable]:
    """Thumbnail rows for one incident's photos, captioned "Reko"/"Rapport" + upload time.

    Shared by the Einsatztagebuch and the Lageblatt (which passes its own smaller
    sizes). Each row is a two-line table — images above, captions below — with
    ``splitByRow=0`` so a caption never strands on the next page (the whole row
    moves instead; a KeepTogether here would nest inside the callers' own
    KeepTogether, which mis-measures). Photos that came back without bytes
    (missing file, over the export cap) and photos ReportLab cannot read become
    small note lines after the grid instead of failing the document — the
    :func:`logo_flowable` rule. Returns ``[]`` for no photos.
    """
    cells: list[tuple[Image, Paragraph]] = []
    notes: list[str] = []
    for photo in photos:
        if photo.data is None:
            notes.append(photo.note or f"Foto fehlt: {photo.filename}")
            continue
        try:
            iw, ih = ImageReader(BytesIO(photo.data)).getSize()
            if iw <= 0 or ih <= 0:
                raise ValueError("empty image")
            scale = min((cell_w - _PHOTO_GAP) / iw, max_h / ih, 1.0)
            img = Image(BytesIO(photo.data), width=iw * scale, height=ih * scale)
        except Exception:  # a broken file never fails an export
            notes.append(f"Foto fehlt: {photo.filename}")
            continue
        img.hAlign = "LEFT"
        caption = photo.source if photo.taken_at is None else f"{photo.source} · {_fmt_dt(photo.taken_at)}"
        cells.append((img, Paragraph(escape(caption), style)))

    flow: list[Flowable] = []
    for start in range(0, len(cells), per_row):
        chunk = cells[start : start + per_row]
        pad = [""] * (per_row - len(chunk))
        table = Table(
            [[c[0] for c in chunk] + pad, [c[1] for c in chunk] + pad],
            colWidths=[cell_w] * per_row,
            hAlign="LEFT",
            splitByRow=0,
        )
        table.setStyle(
            TableStyle(
                [
                    ("VALIGN", (0, 0), (-1, 0), "BOTTOM"),
                    ("LEFTPADDING", (0, 0), (-1, -1), 0),
                    ("RIGHTPADDING", (0, 0), (-1, -1), _PHOTO_GAP),
                    ("TOPPADDING", (0, 0), (-1, 0), 2),
                    ("BOTTOMPADDING", (0, 0), (-1, 0), 1),
                    ("TOPPADDING", (0, 1), (-1, 1), 0),
                    ("BOTTOMPADDING", (0, 1), (-1, 1), 3),
                ]
            )
        )
        flow.append(table)
    flow.extend(Paragraph(escape(note), style) for note in notes)
    return flow


def _fmt_duration(seconds: float | None) -> str:
    """Duration as a clock reading – ``00:08``, ``02:05``, ``102:00`` – so a column of them
    compares straight down."""
    if seconds is None or seconds < 0:
        return ""
    minutes = int(seconds // 60)
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


# Einsatzstunden rounding — the SAME rule as KP-Front's rapport (its
# lib/attendanceHours.ts, deliberately: one station, one Sold arithmetic):
# per person, UP to the next 30-minute block once 5 minutes past the previous
# one, then summed. Rounding the sum instead would give the same Einsatz a
# different answer depending on how many people came. The rule itself is not
# printed — it belongs in the Weisung; the raw figure beside the rounded one
# is what keeps the rounded one checkable.
_HOURS_STEP_MIN = 30
_HOURS_GRACE_MIN = 5


def _rounded_minutes(minutes: int) -> int:
    if minutes <= _HOURS_GRACE_MIN:
        return 0
    return _HOURS_STEP_MIN * math.ceil((minutes - _HOURS_GRACE_MIN) / _HOURS_STEP_MIN)


def counted_stints(record: EventAttendance, event_end: datetime | None) -> list[tuple[datetime, datetime | None]]:
    """A person's stints as the report counts them – the one rule for the end of an Ereignis.

    While the Ereignis runs (``event_end`` None) they are the record's own. Once it has ended,
    no stint runs past the Ereignisende: an open one ends at it, and a later departure is cut
    to it. The totals line and the table's rows both read this, so they cannot disagree.
    """
    if event_end is None:
        return record.stints()
    end = _as_utc(event_end)
    return [
        (arrived, max(_as_utc(arrived), min(_as_utc(left), end) if left is not None else end))
        for arrived, left in record.stints()
    ]


def _attendance_totals_line(data: EventReportData) -> str:
    """«19 Anwesende · Einsatzstunden 74:26 · gerundet 72:30» — or, on a RUNNING
    event, the headcount alone: an open attendance has no honest duration until
    the event's end supplies the missing checkout (KP-Front's print path draws
    the same line, and hours of an unfinished event are not billable anyway)."""
    present = len(data.attendance)
    if data.event.archived_at is None:
        return LABELS["attendance_present_only"].format(present=present)
    raw = 0
    rounded = 0
    for record in data.attendance:
        # Per person over all their stints, then rounded: somebody who left and came back is
        # one person with one total (kp-rueck-7), not two rounded halves. Seconds are summed
        # before the minutes are cut, so two stints of 3½ min make 6, not 5.
        seconds = sum(
            (_as_utc(left) - _as_utc(arrived)).total_seconds()
            for arrived, left in counted_stints(record, data.event.archived_at)
            if left is not None
        )
        minutes = int(seconds // 60)
        raw += minutes
        rounded += _rounded_minutes(minutes)
    return LABELS["attendance_totals"].format(
        present=present, raw=_fmt_duration(raw * 60), rounded=_fmt_duration(rounded * 60)
    )


# ---------------------------------------------------------------------------
# The journal of the Ereignis: its lines as German sentences.
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class JournalEntry:
    """One line of the journal: when, which Einsatz, what.

    No actor: who clicked which button is what the audit log is for, and it is exported
    next to this report.
    """

    timestamp: datetime
    incident_ref: str  # number and street of the Einsatz, or "" for a line of the Ereignis
    text: str  # German one-line description
    incident_id: uuid.UUID | None = None


def _as_utc(dt: datetime) -> datetime:
    """Normalize naive datetimes to UTC so mixed values sort/compare safely."""
    return dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt


def _truncate(text: str, limit: int = 80) -> str:
    text = (text or "").strip()
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def _row_incident_ref(row: JournalEntryOut, merged: dict[uuid.UUID, str], refs: Mapping[uuid.UUID, str]) -> str:
    """The journal's «Einsatz» column: number and street (`refs`), or "" – a line of the
    Ereignis belongs to no Einsatz and an empty cell says so. An Einsatz that `refs` does not
    know prints its title.

    An Einsatz that no longer stands on the board keeps its lines (the record is
    append-only) and says why it is gone: merged into another card, or deleted.
    """
    known = refs.get(row.incident_id) if row.incident_id is not None else None
    if not known and not row.incident_title:
        return ""
    ref = known or _truncate(row.incident_title or "", 45)
    if row.incident_id is not None and row.incident_id in merged:
        return LABELS["journal_ref_merged"].format(ref=ref, target=_truncate(merged[row.incident_id], 45))
    if row.incident_deleted:
        return LABELS["journal_ref_deleted"].format(ref=ref)
    return ref


# Field facts (`kind == "field"`, `data.type`) and who reported them.
_FIELD_LABELS: dict[str, str] = {
    "field_arrived": "Vor Ort gemeldet",
    "field_arrived_cleared": "Meldung «vor Ort» zurückgenommen",
    "field_complete": "Einsatz beendet gemeldet",
    "field_complete_cleared": "Meldung «beendet» zurückgenommen",
    "field_pickup_requested": "Abholung nötig",
    "field_pickup_cleared": "Abholung disponiert",
    "field_pickup_self": "Fährt selbst zurück",
    "vehicle_on_site": "Fahrzeug am Einsatzort",
    "vehicle_returned": "Fahrzeug zurück im Magazin",
    "vehicle_down": "Fahrzeug ausgefallen",
    "situation_escalated": "Lage verschärft",
    "material_collected": "Abgeholt",
    "material_collected_cleared": "«Abgeholt» zurückgenommen",
    "rapport_submitted": "Schadenplatz-Rapport erfasst",
    "reko_arrived": "Reko vor Ort",
    "reko_arrived_cleared": "Reko-Ankunft zurückgenommen",
    "field_request_in_progress": "Anforderung in Arbeit",
    "field_request_done": "Anforderung erledigt",
    "field_request_open": "Anforderung wieder offen",
}
_FIELD_SOURCES: dict[str, str] = {"kp": "im KP erfasst", "gps": "GPS", "training": "Übung"}

# Incident sources worth calling out in the "erstellt" journal line.
_SOURCE_LABELS: dict[str, str] = {
    "intake": LABELS["journal_source_intake"],
    "divera": LABELS["journal_source_divera"],
}


def journal_row_text(row: JournalEntryOut) -> str:
    """One journal row as the German sentence the Einsatztagebuch prints.

    The rows themselves carry structured facts (`services/journal.py`); this is where they
    become German. The app says the same in the reader's language (`lib/journal.ts`).
    """
    data = row.data or {}
    kind = row.kind
    if kind == "incident":
        action = data.get("action")
        if action == "deleted":
            return LABELS["journal_incident_deleted"]
        if action == "restored":
            return LABELS["journal_incident_restored"]
        if action == "kp_front_handoff" and "correction_to" in data:
            return LABELS["journal_incident_kp_front_correction"].format(
                old=_truncate(str(data.get("correction_from") or LABELS["none"]), 60),
                new=_truncate(str(data.get("correction_to") or LABELS["none"]), 60),
            )
        if action == "kp_front_handoff":
            kept = "_kept_earlier" if data.get("kept_earlier") else ""
            return LABELS[f"journal_incident_kp_front_handoff{kept}"]
        if action in ("kp_front_radio", "kp_front_radio_undone", "kp_front_linked", "kp_front_link_released"):
            return LABELS[f"journal_incident_{action}"]
        if action in ("new_address_taken", "new_address_refused"):
            return LABELS[f"journal_incident_{action}"].format(
                old=_truncate(str(data.get("address_from") or LABELS["none"]), 60),
                new=_truncate(str(data.get("address_to") or LABELS["none"]), 60),
            )
        if action in ("merge", "merged_into", "unmerge"):
            other = data.get("other_title") or LABELS["none"]
            return LABELS[f"journal_incident_{action}"].format(other=_truncate(str(other), 60))
        if action in ("moved_to", "moved_from"):
            return LABELS[f"journal_incident_{action}"].format(
                title=_truncate(str(data.get("title") or LABELS["none"]), 60),
                other=_truncate(str(data.get("other_event") or LABELS["none"]), 60),
            )
        if action in ("items_moved", "items_returned"):
            other = data.get("other_title") or LABELS["none"]
            moved = LABELS[f"journal_incident_{action}"].format(other=_truncate(str(other), 60))
            return f"{moved}: {row.text}" if row.text else moved
        title = row.incident_title or data.get("title") or LABELS["none"]
        text = LABELS["journal_incident_created"].format(title=_truncate(title, 60))
        source_label = _SOURCE_LABELS.get(data.get("source") or "")
        return f"{text} ({source_label})" if source_label else text
    if kind == "status":
        from_status = data.get("from_status") or ""
        to_status = data.get("to_status") or ""
        return LABELS["journal_status_change"].format(
            from_status=STATUS_LABELS.get(from_status, from_status),
            to_status=STATUS_LABELS.get(to_status, to_status),
        )
    if kind == "assignment":
        name = data.get("resource_name") or LABELS["none"]
        label = "journal_unassigned" if data.get("action") == "unassigned" else "journal_assigned"
        return LABELS[label].format(name=name)
    if kind == "reko":
        text = LABELS["journal_reko_received"]
        return f"{text}: {_truncate(row.text, 80)}" if row.text else text
    if kind == "alarm":
        count = data.get("recipients")
        if count:
            return LABELS["journal_divera_alarm"].format(count=count)
        return LABELS["journal_divera_alarm_plain"]
    if kind == "field":
        field_type = str(data.get("type") or "")
        field_label = _FIELD_LABELS.get(field_type)
        if field_type in ("field_request_moved", "field_request_returned"):
            other = data.get("other_title") or LABELS["none"]
            field_label = LABELS[f"journal_{field_type}"].format(other=_truncate(str(other), 60))
        if field_label is None:
            return row.text or ""  # a field fact of a type this build does not know
        line = f"{field_label}: {row.text}" if row.text else field_label
        source = _FIELD_SOURCES.get(str(data.get("source") or ""))
        return f"{line} ({source})" if source else line
    if kind == "message":
        label = "journal_message_to_field" if data.get("direction") == "to_field" else "journal_message_from_field"
        who = row.author_name or LABELS["journal_unknown_author"]
        return LABELS[label].format(name=who, text=row.text or "")
    # manual lines: the sentence as it was written; a Pendenz's tick says what it ticks
    if row.resolves_id is not None:
        return LABELS["journal_done"].format(text=row.text or "")
    return row.text or ""


def _manual_author(row: JournalEntryOut) -> str:
    """Who wrote a manual line, for the end of its printed sentence; "" when nobody is named."""
    if row.kind != "manual":
        return ""
    return row.author_name or (TAKEN_OVER_LABEL if (row.data or {}).get("origin") == "taken_over" else "")


# ---------------------------------------------------------------------------
# What every section reads: numbers, streets, clocks, who went where.
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class _Use:
    """One vehicle or material at one Einsatz: from when to when. `auftrag`: the Auftrag the
    row rides on, "" for a row of the Einsatz itself. `arrived`: the first GPS arrival of a
    vehicle within this stretch."""

    name: str
    von: datetime
    bis: datetime | None
    auftrag: str = ""
    arrived: datetime | None = None
    #: The radio call sign of a vehicle.
    call_sign: str = ""


def _place(incident: Incident, home_city: str) -> str:
    """How the paper names an Einsatz: its street, else its title."""
    return format_location_for_display(incident.location_address, home_city) or _text(incident.title) or LABELS["none"]


def _numbers(data: EventReportData) -> dict[uuid.UUID, int]:
    """The number of each Einsatz: the one on its card. Rows without a card number count
    1, 2, 3 in the order of the report; a deleted Einsatz without one has no number."""
    if all(inc.number for inc in data.incidents):
        known = [*data.incidents, *data.deleted_incidents, *(card for card, _ in data.merged_cards)]
        return {inc.id: inc.number for inc in known if inc.number}
    return {inc.id: index for index, inc in enumerate(data.incidents, 1)}


def _incident_refs(data: EventReportData, home_city: str = "") -> dict[uuid.UUID, str]:
    """«3 · Hauptstrasse 12» for every Einsatz the report knows: on the board, deleted, or
    merged into another card."""
    numbers = _numbers(data)
    known = [*data.incidents, *data.deleted_incidents, *(card for card, _ in data.merged_cards)]
    return {
        inc.id: f"{numbers[inc.id]} · {_place(inc, home_city)}" if inc.id in numbers else _place(inc, home_city)
        for inc in known
    }


def _spans_days(moments: Iterable[datetime | None]) -> bool:
    """Whether the moments fall on more than one local day."""
    return len({_as_utc(at).astimezone(LOCAL_TZ).date() for at in moments if at is not None}) > 1


@dataclass(frozen=True)
class _Sheet:
    """The facts of one report that several sections print, worked out once."""

    data: EventReportData
    st: paper.Styles
    home_city: str
    #: The Ereignis runs over more than one day: every time prints with its date.
    dated: bool
    numbers: dict[uuid.UUID, int]
    refs: dict[uuid.UUID, str]
    #: The Eingang of each Einsatz: its creation, or that of the earliest card merged into it –
    #: the one the Reaktionszeiten count from. Every section prints this one.
    eingang: dict[uuid.UUID, datetime]
    #: When each Einsatz first reached a stage (`reaction_times`), as a moment.
    reached: dict[uuid.UUID, dict[Stage, datetime]]
    seconds_to: dict[uuid.UUID, dict[Stage, float]]
    vehicles: dict[uuid.UUID, list[_Use]]
    materials: dict[uuid.UUID, list[_Use]]

    def clock(self, at: datetime | None) -> str:
        """«17:56», or «01.01. 17:56» when the Ereignis runs over more than one day; the date
        of a one-day Ereignis stands in the box of page 1."""
        if at is None:
            return ""
        return _as_utc(at).astimezone(LOCAL_TZ).strftime("%d.%m. %H:%M" if self.dated else "%H:%M")

    @property
    def clock_w(self) -> float:
        """The width of a table column that holds one clock."""
        return float((24 if self.dated else 15) * mm)

    def place(self, incident: Incident) -> str:
        return _place(incident, self.home_city)

    def eingang_of(self, incident: Incident) -> datetime:
        """The Eingang as printed; a deleted Einsatz has only its own creation."""
        return self.eingang.get(incident.id) or _as_utc(incident.created_at)

    def went_out(self, incident: Incident) -> bool:
        """«Ausgerückt»: the Einsatz reached «Disponiert» by the rule of the Reaktionszeiten (a
        later working status counts, closing it from «Eingegangen» does not). The count in the
        box and the block of the Einsatz both ask here."""
        return "dispatched" in self.reached.get(incident.id, {})

    def notes(self, incident: Incident) -> list[str]:
        """The Notizen of an Einsatz as lines, oldest first: its Kurzbericht. The text taken
        over from the old free-text field prints alone: its time is the Eingang, not when it
        was written."""
        notes: list[IncidentNote] = self.data.notes.get(incident.id, [])
        return [
            note.text if note.origin == "taken_over" and not note.corrected else note_line(note, with_date=self.dated)
            for note in reversed(notes)
        ]


def _gps_arrivals(data: EventReportData) -> dict[tuple[uuid.UUID, str], list[datetime]]:
    """Every «Fahrzeug am Einsatzort» per Einsatz and vehicle name, from the journal, oldest first."""
    arrivals: dict[tuple[uuid.UUID, str], list[datetime]] = {}
    for row in data.journal:
        if row.kind == "field" and row.incident_id is not None and (row.data or {}).get("type") == "vehicle_on_site":
            arrivals.setdefault((row.incident_id, _text(row.text)), []).append(_as_utc(row.occurred_at))
    return {key: sorted(times) for key, times in arrivals.items()}


def _arrival_within(times: Sequence[datetime], von: datetime, bis: datetime | None) -> datetime | None:
    """The first arrival from `von` to before `bis` (no `bis`: any from `von`). A stretch ends
    where the next begins, so an arrival on the border belongs to the later one alone."""
    start, end = _as_utc(von), _as_utc(bis) if bis else None
    return next((at for at in times if at >= start and (end is None or at < end)), None)


def _uses(
    data: EventReportData, incident: Incident, res_type: str, arrivals: Mapping[tuple[uuid.UUID, str], list[datetime]]
) -> list[_Use]:
    """Every vehicle (or material, or person) in the history of the Einsatz, its own and its
    Auftrag's: one line for each time there."""
    names: Mapping[uuid.UUID, str]
    if res_type == "personnel":
        names = {rid: data.person_name(person) for rid, person in data.personnel_map.items()}
    else:
        names = {
            rid: row.name for rid, row in (data.vehicle_map if res_type == "vehicle" else data.material_map).items()
        }
    own, route = data.rows_of(incident)
    out_at = min(
        (
            t.timestamp
            for t in data.transitions
            if t.incident_id == incident.id and t.to_status in ("enroute", "active")
        ),
        default=None,
    )
    uses: list[_Use] = []
    for row in rows_ever(incident, own, route, out_at):
        if row.resource_type != res_type or row.resource_id not in names:
            continue
        group = data.group_map.get(row.incident_group_id) if isinstance(row, IncidentGroupAssignment) else None
        name = names[row.resource_id]
        vehicle = data.vehicle_map.get(row.resource_id) if res_type == "vehicle" else None
        uses.append(
            _Use(
                name,
                row.assigned_at,
                row.unassigned_at,
                group.name if group else "",
                # The journal names the vehicle that arrived: a material of the same name has none.
                _arrival_within(arrivals.get((incident.id, name), ()), row.assigned_at, row.unassigned_at)
                if vehicle
                else None,
                _text(vehicle.radio_call_sign) if vehicle else "",
            )
        )
    return sorted(uses, key=lambda use: _as_utc(use.von))


def _sheet(data: EventReportData, home_city: str) -> _Sheet:
    event = data.event
    # A merged card's history counts from the first report of the place.
    folded, steps = fold_merged(data.incidents, data.transitions, data.merged_cards, data.merged_transitions)
    times = stage_times(folded, steps)
    begin = {inc.id: _as_utc(inc.created_at) for inc in folded if inc.created_at is not None}
    stages: tuple[Stage, ...] = ("reko", "dispatched", "on_scene", "closed")
    seconds_to = {
        inc.id: {stage: seconds for stage in stages if (seconds := times[inc.id].get(stage)) is not None}
        for inc in data.incidents
    }
    reached = {
        inc_id: {stage: begin[inc_id] + timedelta(seconds=seconds) for stage, seconds in by_stage.items()}
        for inc_id, by_stage in seconds_to.items()
        if inc_id in begin
    }
    arrivals = _gps_arrivals(data)
    moments: list[datetime | None] = [event.created_at, event.archived_at, event.einsatzende]
    moments += [at for inc in data.incidents for at in (inc.created_at, inc.completed_at)]
    moments += begin.values()
    moments += [row.occurred_at for row in data.journal]
    moments += [at for record in data.attendance for stint in record.stints() for at in stint]
    moments += [at for inc in data.deleted_incidents for at in (inc.created_at, inc.deleted_at)]
    moments += [step.timestamp for step in (*data.transitions, *data.merged_transitions)]
    moments += [
        at
        for inc in data.incidents
        for rows in data.rows_of(inc)
        for row in rows
        for at in (row.assigned_at, row.unassigned_at)
    ]
    return _Sheet(
        data=data,
        st=paper.styles(),
        home_city=home_city,
        dated=_spans_days(moments),
        numbers=_numbers(data),
        refs=_incident_refs(data, home_city),
        eingang=begin,
        reached=reached,
        seconds_to=seconds_to,
        vehicles={inc.id: _uses(data, inc, "vehicle", arrivals) for inc in data.incidents},
        materials={inc.id: _uses(data, inc, "material", arrivals) for inc in data.incidents},
    )


def build_journal_entries(data: EventReportData, home_city: str = "") -> list[JournalEntry]:
    """The journal of the Ereignis, oldest first.

    Single source: the same rows the board's journal drawer shows (`journal_entries`).
    A corrected manual line prints in its newest wording at its ORIGINAL time, and says
    that it was corrected and what it said before — the paper hides nothing either.
    """
    corrections: dict[uuid.UUID, list[JournalEntryOut]] = {}
    for row in data.journal:
        if row.corrects_id is not None:
            corrections.setdefault(row.corrects_id, []).append(row)

    merged = journal_merged_into(data.journal)
    refs = _incident_refs(data, home_city)
    entries: list[JournalEntry] = []
    for row in data.journal:
        if row.corrects_id is not None:
            continue
        text = journal_row_text(row)
        later = sorted(corrections.get(row.id, []), key=lambda r: _as_utc(r.created_at))
        if later:
            latest = later[-1]
            text = LABELS["journal_corrected"].format(
                text=latest.text or "",
                time=_as_utc(latest.created_at).astimezone(LOCAL_TZ).strftime("%H:%M"),
                original=_truncate(row.text or "", 80),
            )
        if row.due_at is not None:
            text = LABELS["journal_due"].format(
                text=text, time=_as_utc(row.due_at).astimezone(LOCAL_TZ).strftime("%H:%M")
            )
        author = _manual_author(row)
        if author:
            text = f"{text} ({author})"
        entries.append(JournalEntry(row.occurred_at, _row_incident_ref(row, merged, refs), text, row.incident_id))

    entries.sort(key=lambda e: _as_utc(e.timestamp))
    return entries


# ---------------------------------------------------------------------------
# The sections.
# ---------------------------------------------------------------------------


def _einsatzende(event: Event) -> datetime | None:
    """The one end the paper prints: the Einsatzende somebody typed, else when the Ereignis
    was archived, else none yet."""
    return event.einsatzende or event.archived_at


def _typed_or_lines(value: str | None, lines: int, sheet: _Sheet) -> list[Flowable]:
    """A value somebody typed on the Ereignis, or `lines` dotted lines for the pen."""
    text = _text(value)
    if not text:
        return [paper.write_lines(lines)]
    return [Paragraph(_linkify(part), sheet.st["body"]) for part in text.splitlines() if part.strip()]


def _s_letterhead(sheet: _Sheet, logo: bytes | None) -> list[Flowable]:
    """Logo, the name of the Ereignis, and under it what the paper is and when it was made."""
    event, st = sheet.data.event, sheet.st
    lines: list[Flowable] = []
    if event.training_flag:
        lines.append(_p(LABELS["training_badge"], st["exercise"]))
    lines.append(_p(event.name, st["title"]))
    made = f"{LABELS['report_title']} · {LABELS['generated_at']} {_fmt_dt(datetime.now(UTC))}"
    lines.append(_p(made, st["muted"]))
    return paper.letterhead(logo_flowable(logo), lines)


def _s_box(sheet: _Sheet) -> list[Flowable]:
    """The framed box of the Ereignis: what it was, from when to when, who led it. Every value
    wraps and the box grows: what somebody typed stands here in full."""
    data, event = sheet.data, sheet.data.event
    types = [TYPE_LABELS.get(inc.type, inc.type) for inc in data.incidents]
    # The most frequent kind first.
    kinds = sorted(set(types), key=lambda kind: (-types.count(kind), kind))
    out = sum(1 for inc in data.incidents if sheet.went_out(inc))
    count = LABELS["box_incidents_out"].format(total=len(data.incidents), out=out) if data.incidents else "0"
    fleet = sorted({use.name for uses in sheet.vehicles.values() for use in uses})
    ended = _einsatzende(event)
    # No end yet: a line for the pen, as the other empty values.
    end = _fmt_dt(ended) if ended else ""
    rows = [
        [
            paper.FormField(LABELS["box_kind"], ", ".join(kinds) or LABELS["none"], w=0.5, max_lines=paper.ALL_LINES),
            paper.FormField(LABELS["incidents_total"], count, w=0.5),
        ],
        [
            paper.FormField(LABELS["event_begin"], _fmt_dt(event.created_at), w=0.5),
            paper.FormField(LABELS["event_end"], end, w=0.5),
        ],
        [
            paper.FormField(
                LABELS["signature_incident_leader"], _text(event.einsatzleiter), w=0.5, max_lines=paper.ALL_LINES
            ),
            paper.FormField(
                LABELS["vehicles_used"], ", ".join(fleet) or LABELS["none"], w=0.5, max_lines=paper.ALL_LINES
            ),
        ],
        [paper.FormField(LABELS["box_elz"], _text(event.rueckmeldung_elz), max_lines=paper.ALL_LINES)],
    ]
    return [paper.FormRows(rows, boxed=True), Spacer(1, 2)]


def _clipped(lines: Sequence[str], limit: int = _OVERVIEW_TEXT_MAX) -> list[str]:
    """`lines` up to `limit` characters in all; what is cut ends in an ellipsis."""
    out: list[str] = []
    room = limit
    for line in lines:
        if room <= 0:
            out[-1] = out[-1].rstrip("…") + "…"
            break
        out.append(_truncate(line, room))
        room -= len(line)
    return out


def _s_overview(sheet: _Sheet) -> list[Flowable]:
    """Every Einsatz in one table, in the order of their Eingang: street, Meldung, its Notizen
    as Kurzbericht, times, vehicles. Long texts are cut here and stand in full in the block of
    the Einsatz. A deleted Einsatz is one grey row with its texts in full."""
    data, st = sheet.data, sheet.st
    flow = paper.head(LABELS["incident_list_title"], st, over_table=True)
    if not data.incidents and not data.deleted_incidents:
        return [*flow, _p(LABELS["no_incidents"], st["body"])]

    def cells(inc: Incident, deleted: bool) -> list[paper.Cell]:
        style = st["celldim"] if deleted else st["cell"]
        number = sheet.numbers.get(inc.id)
        where = escape(sheet.place(inc))
        notes = sheet.notes(inc)
        description = _text(inc.description)
        if deleted:
            # It has no block: this row is the only place for its title, Meldung and Notizen.
            title = _title_beside_place(sheet, inc)
            where += (f"<br/>{escape(title)}" if title else "") + f"<br/>{LABELS['overview_deleted']}"
        else:
            notes, description = _clipped(notes), _truncate(description, _OVERVIEW_TEXT_MAX)
        fleet = ", ".join(dict.fromkeys(use.name for use in sheet.vehicles.get(inc.id, [])))
        return [
            _p(str(number) if number else "", style),
            Paragraph(where, style),
            _p(description, style),
            [_p(line, style) for line in notes] or "",
            _p(sheet.clock(sheet.eingang_of(inc)), style),
            _p(sheet.clock(inc.deleted_at if deleted else inc.completed_at), style),
            _p(fleet or LABELS["none"], style),
        ]

    listed = sorted(
        [(inc, False) for inc in data.incidents] + [(inc, True) for inc in data.deleted_incidents],
        key=lambda pair: sheet.eingang_of(pair[0]),
    )
    header = [
        LABELS["col_nr"],
        LABELS["col_address"],
        LABELS["description"],
        LABELS["rapport_kurzbericht"],
        LABELS["col_created"],
        LABELS["col_completed"],
        LABELS["vehicles_used"],
    ]
    widths = [9 * mm, 33 * mm, 44 * mm, 0, sheet.clock_w, sheet.clock_w, 20 * mm]
    return [*flow, paper.grid_table(header, [cells(inc, deleted) for inc, deleted in listed], widths, st)]


def _roster_rows(sheet: _Sheet) -> list[paper.RosterRow]:
    """Who was here, from when to when, sorted by name, then two empty rows for people who
    did not check in.

    No stint runs past the end of the Ereignis (`counted_stints`): an end that is the
    Ereignis's own, not a checkout, prints in grey. While the Ereignis runs, an open end is a
    line for the pen.
    """
    data = sheet.data
    closed = data.event.archived_at
    people: list[paper.RosterRow] = []
    for record in data.attendance:
        person = data.personnel_map.get(record.personnel_id)
        stints = [
            paper.Stint(sheet.clock(arrived), sheet.clock(counted), derived=left is None or counted != _as_utc(left))
            for (arrived, left), (_, counted) in zip(record.stints(), counted_stints(record, closed), strict=True)
        ]
        name = data.person_name(person) if person else str(record.personnel_id)
        guest = person is not None and person.guest_event_id is not None
        people.append(paper.RosterRow(name, stints, LABELS["attendance_guest"] if guest else ""))
    people.sort(key=lambda row: row.name.casefold())
    return [*people, paper.RosterRow(), paper.RosterRow()]


def _s_roster(sheet: _Sheet) -> list[Flowable]:
    """Anwesenheit: the totals and the roster. Nothing at all when nobody checked in."""
    if not sheet.data.attendance:
        return []
    return [
        *paper.head(LABELS["attendance_title"], sheet.st),
        _p(_attendance_totals_line(sheet.data), sheet.st["cell"]),
        Spacer(1, 4),
        paper.roster_table(_roster_rows(sheet), sheet.st),
    ]


def _auftrag_ref(sheet: _Sheet, group_id: uuid.UUID) -> str:
    """«Auftrag «Nord» (Nr 3, 4)»: the route and the numbers of its stops."""
    group = sheet.data.group_map.get(group_id)
    stops = sorted(
        (inc.group_position or 0, sheet.numbers[inc.id]) for inc in sheet.data.incidents if inc.group_id == group_id
    )
    numbers = ", ".join(str(number) for _, number in stops) or LABELS["none"]
    return f"Auftrag «{group.name if group else '?'}» (Nr {numbers})"


def _s_resources(sheet: _Sheet, res_type: str) -> list[Flowable]:
    """One row per assignment of a vehicle (or a material): which Einsatz, from when to when.
    «Bis» is the release, «im Einsatz» while it is out, or «noch am Schadenplatz» when the
    Einsatz closed over an open assignment. A vehicle also prints how long; a material prints
    no amount. Nothing at all when none was ever assigned."""
    data, st = sheet.data, sheet.st
    names: Mapping[uuid.UUID, str] = {
        rid: row.name for rid, row in (data.vehicle_map if res_type == "vehicle" else data.material_map).items()
    }

    def until(unassigned_at: datetime | None, done: bool) -> str:
        if unassigned_at:
            return sheet.clock(unassigned_at)
        return LABELS["overview_left_on_site"] if done else LABELS["overview_still_active"]

    def is_done(incident: Incident) -> bool:
        return incident.status == "complete" or incident.completed_at is not None

    entries: list[tuple[str, datetime, list[str]]] = []

    def add(row: ResourceRow, where: str, done: bool) -> None:
        length = (_as_utc(row.unassigned_at) - _as_utc(row.assigned_at)).total_seconds() if row.unassigned_at else None
        cells = [names[row.resource_id], where, sheet.clock(row.assigned_at), until(row.unassigned_at, done)]
        if res_type == "vehicle":
            cells.append(_fmt_duration(length))
        entries.append((names[row.resource_id], _as_utc(row.assigned_at), cells))

    for a in data.assignments:
        inc = data.incident_map.get(a.incident_id)
        if a.resource_type == res_type and a.resource_id in names and inc is not None:
            add(a, sheet.refs.get(inc.id, sheet.place(inc)), is_done(inc))
    for ga in data.group_assignments:
        if ga.resource_type == res_type and ga.resource_id in names and ga.incident_group_id in data.group_map:
            stops = [inc for inc in data.incidents if inc.group_id == ga.incident_group_id]
            add(ga, _auftrag_ref(sheet, ga.incident_group_id), bool(stops) and all(is_done(s) for s in stops))
    if not entries:
        return []
    entries.sort(key=lambda entry: (entry[0], entry[1]))

    if res_type == "vehicle":
        title = LABELS["vehicles_used"]
        header = [LABELS["overview_col_vehicle"], LABELS["col_incident"], LABELS["col_from"], LABELS["col_to"]]
        header.append(LABELS["col_duration"])
        widths = [30 * mm, 0, sheet.clock_w, max(sheet.clock_w, 24 * mm), 16 * mm]
    else:
        title = LABELS["materials_used"]
        header = [LABELS["overview_col_material"], LABELS["col_incident"], LABELS["col_from"], LABELS["col_to"]]
        widths = [50 * mm, 0, sheet.clock_w, 38 * mm]
    return [
        *paper.head(title, st, over_table=True),
        paper.grid_table(header, [cells for *_, cells in entries], widths, st),
    ]


def _s_reaction(sheet: _Sheet) -> list[Flowable]:
    """Per Einsatz, the time from Eingang to each stage – the same numbers as the board's
    Kennzahlen (`services/reaction_times.py`)."""
    st = sheet.st
    stages: tuple[Stage, ...] = ("reko", "dispatched", "on_scene", "closed")
    rows: list[list[paper.Cell]] = [
        [
            str(sheet.numbers[inc.id]),
            sheet.place(inc),
            *[_fmt_duration(sheet.seconds_to[inc.id].get(stage)) for stage in stages],
        ]
        for inc in sheet.data.incidents
    ]
    header = [LABELS["col_nr"], LABELS["col_address"]]
    header += [LABELS["col_to_reko"], LABELS["col_to_disponiert"], LABELS["col_to_einsatz"], LABELS["col_to_abschluss"]]
    return [
        *paper.head(LABELS["reaction_title"], st, over_table=True),
        _p(LABELS["reaction_hint"], st["muted"]),
        Spacer(1, 4),
        paper.grid_table(header, rows, [9 * mm, 0, 24 * mm, 24 * mm, 24 * mm, 24 * mm], st),
    ]


def _s_sign(sheet: _Sheet, kommandant: str) -> list[Flowable]:
    """Ort, Datum and a line to sign for Einsatzleiter and Kommandant – the two roles and the
    order of the KP Front Einsatzrapport. A typed Einsatzleiter and the configured Kommandant
    are printed at their lines; the Einsatzleiter's line names the day of the Einsatzende."""
    event = sheet.data.event
    town = sheet.home_city.split(",")[0].strip()
    end = _einsatzende(event)
    ended = _as_utc(end).astimezone(LOCAL_TZ).strftime("%d.%m.%Y") if end else ""
    place_date = LABELS["signature_place_date"]
    rows = [
        [
            paper.FormField(place_date, f"{town}, {ended}" if town and ended else "", w=0.4),
            paper.FormField(LABELS["signature_incident_leader"], _text(event.einsatzleiter), w=0.6, rule=True),
        ],
        [
            paper.FormField(place_date, f"{town}," if town else "", w=0.4, rule=True),
            paper.FormField(LABELS["signature_commander"], _text(kommandant), w=0.6, rule=True),
        ],
    ]
    return [KeepTogether([*paper.head(LABELS["signatures_title"], sheet.st), paper.FormRows(rows, pitch=11.5 * mm)])]


# --------------------------------------------------------------------------- one Einsatz


def _label_value_row(label: str, value: Flowable | Sequence[Flowable], st: paper.Styles) -> Table:
    """One label/value line of an Einsatz block, the value starting at a fixed column.

    ``splitInRow`` lets a long value (a long Meldung, many Notizen) continue on the next
    page: a table row cannot break otherwise, and the text would overflow the page.
    """
    row = Table(
        [[Paragraph(escape(label), st["label"]), value]],
        colWidths=[_LABEL_W, _CONTENT_W - _LABEL_W],
        hAlign="LEFT",
        splitInRow=1,
    )
    row.setStyle(
        TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 0),
                ("RIGHTPADDING", (0, 0), (0, -1), 4),
                ("RIGHTPADDING", (1, 0), (1, -1), 0),
                ("TOPPADDING", (0, 0), (-1, -1), 0),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
            ]
        )
    )
    return row


def _field(label: str, value: str, st: paper.Styles) -> Table:
    """A single label/value line of an Einsatz block."""
    return _label_value_row(label, _p(value, st["cell"]), st)


def _maybe_field(label: str, value: str | None, st: paper.Styles) -> list[Flowable]:
    """The label/value line, or nothing when there is no value: what prints is what happened."""
    text = _text(value)
    return [_field(label, text, st)] if text else []


def _bullet_field(label: str, items: Sequence[str], st: paper.Styles) -> list[Flowable]:
    """A label with one bullet per item; nothing for an empty list."""
    if not items:
        return []
    bullets = [Paragraph(escape(str(item)), st["bullet"], bulletText="•") for item in items]
    return [_label_value_row(label, bullets, st)]


def _times_line(sheet: _Sheet, inc: Incident) -> str:
    """«Eingang 17:56 · Ausgerückt 18:02 · Vor Ort 18:10 · Ende 18:40 · Telefon».

    Ausgerückt is the first time the Einsatz went to «Disponiert»; one that never did says
    «kein Ausrücken». One that is not closed names its status. The priority closes the line.
    """
    reached = sheet.reached.get(inc.id, {})
    bits = [f"{LABELS['col_created']} {sheet.clock(sheet.eingang_of(inc))}"]
    if not sheet.went_out(inc):
        bits.append(LABELS["no_dispatch"])
    else:
        for label, stage in ((LABELS["dispatched"], "dispatched"), (LABELS["on_scene"], "on_scene")):
            if stage in reached:
                bits.append(f"{label} {sheet.clock(reached[stage])}")
    if inc.completed_at is not None:
        bits.append(f"{LABELS['col_completed']} {sheet.clock(inc.completed_at)}")
    else:
        bits.append(STATUS_LABELS.get(inc.status, inc.status))
    kinds = {other.type for other in sheet.data.incidents}
    if len(kinds) > 1:  # in a mixed Ereignis the box cannot say what this one was
        bits.append(TYPE_LABELS.get(inc.type, inc.type))
    source = _SOURCE_LABELS.get(inc.source or "")
    if source:
        bits.append(source)
    bits.append(f"{LABELS['priority']} {PRIORITY_LABELS.get(inc.priority, inc.priority)}")
    return " · ".join(bits)


def _title_beside_place(sheet: _Sheet, inc: Incident) -> str:
    """The title of an Einsatz in full, or "" when it holds nothing but the address.

    Compared as word sequences (case folded, without punctuation). Nothing but the address:
    the title is the stored or the printed address, or its front part («Im Hof» of «Im Hof 3»),
    or it begins with the address or the printed street and every word after that stands in
    the address too («Im Garten 19, Basel»). A word of the address alone is a title: «Brand»
    at «Im Brand 5».
    """

    def words(text: str) -> list[str]:
        return re.findall(r"\w+", text.casefold())

    title = _text(inc.title)
    place = sheet.place(inc)
    said, stored, printed = words(title), words(_text(inc.location_address)), words(place)
    known = {*stored, *printed}
    if any(base[: len(said)] == said for base in (stored, printed)):
        return ""
    for base in (stored, printed, words(place.split(",")[0])):
        if base and said[: len(base)] == base and set(said[len(base) :]) <= known:
            return ""
    return title


def _use_line(sheet: _Sheet, use: _Use) -> str:
    """«TLF (Oberwil 1) 17:58–18:40 (am Ort 18:05)», «MTF ab 18:00» while it is out."""
    span = f"{sheet.clock(use.von)}–{sheet.clock(use.bis)}" if use.bis else f"ab {sheet.clock(use.von)}"
    line = f"{use.name} ({use.call_sign}) {span}" if use.call_sign else f"{use.name} {span}"
    if use.arrived:
        line += f" ({LABELS['gps_arrival']} {sheet.clock(use.arrived)})"
    return f"Auftrag «{use.auftrag}»: {line}" if use.auftrag else line


def _incident_block(sheet: _Sheet, inc: Incident, photos: Sequence[ExportPhoto] = ()) -> list[Flowable]:
    """One Einsatz as a compact block: number and street, then times, Meldung, Kontaktperson,
    Kurzbericht (its Notizen) and vehicles. Crew, material, Reko, Schadenplatz-Rapport and
    photos follow where the Einsatz has them. Blocks follow each other; a long one continues
    on the next page."""
    data, st = sheet.data, sheet.st
    block: list[Flowable] = [
        # The heading travels with the first line under it.
        KeepTogether([_p(sheet.refs[inc.id], st["h3"]), _field(LABELS["block_times"], _times_line(sheet, inc), st)])
    ]
    block.extend(_maybe_field(LABELS["block_title"], _title_beside_place(sheet, inc), st))
    description = _text(inc.description)
    if description:
        block.append(_label_value_row(LABELS["description"], Paragraph(_linkify(description), st["cell"]), st))
    contact = [_linkify(_text(inc.contact))] if _text(inc.contact) else []
    if _text(inc.contact_phone):
        phone = _text(inc.contact_phone)
        contact.append(_link_markup(_tel_href(phone), phone))
    if contact:
        block.append(_label_value_row(LABELS["contact"], Paragraph(" · ".join(contact), st["cell"]), st))

    flags = []
    if inc.nachbarhilfe:
        flags.append(LABELS["nachbarhilfe"] + (f" ({inc.nachbarhilfe_note})" if inc.nachbarhilfe_note else ""))
    if inc.am_warten:
        flags.append(LABELS["am_warten"] + (f" ({inc.am_warten_note})" if inc.am_warten_note else ""))
    block.extend(_maybe_field(LABELS["flags"], ", ".join(flags), st))

    notes = [Paragraph(_linkify(line), st["cell"]) for line in sheet.notes(inc)]
    block.append(_label_value_row(LABELS["rapport_kurzbericht"], notes or _p(LABELS["none"], st["cell"]), st))

    fleet = [_use_line(sheet, use) for use in sheet.vehicles[inc.id]]
    if inc.zu_fuss:
        fleet.append(LABELS["zu_fuss"])
    block.extend(_maybe_field(LABELS["vehicles_used"], " · ".join(fleet), st))

    # The crew, Einsatzleiter first. Of a finished stop the leader on record: the Auftrag can
    # have another one since, and closing an Einsatz clears the flag on its assignments.
    own, route = data.rows_of(inc)
    on_record = inc.completed_at is not None and inc.leader_personnel_id is not None
    leader_ids = effective_leader_ids(inc, () if on_record else leader_now(own, route))
    leaders = {data.person_name(person) for rid in leader_ids if (person := data.personnel_map.get(rid))}
    crew = sorted(_uses(data, inc, "personnel", {}), key=lambda use: use.name not in leaders)
    block.extend(_maybe_field(LABELS["crew"], " · ".join(_use_line(sheet, use) for use in crew), st))
    block.extend(
        _maybe_field(LABELS["materials"], " · ".join(_use_line(sheet, use) for use in sheet.materials[inc.id]), st)
    )

    for reko in (r for r in data.reko_reports if r.incident_id == inc.id):
        parts = []
        # Who reported it and how it reached the board, then what was reported.
        arrival = reko_arrival_line(reko)
        if arrival:
            parts.append(arrival)
        parts.extend(reko_filing_lines(data, reko))
        if reko.is_relevant is not None:
            parts.append(f"{LABELS['reko_relevant']}: {LABELS['yes'] if reko.is_relevant else LABELS['no']}")
        if reko.power_supply:
            parts.append(f"{LABELS['reko_power']}: {POWER_LABELS.get(reko.power_supply, reko.power_supply)}")
        if reko.summary_text:
            parts.append(f"{LABELS['reko_summary']}: {reko.summary_text}")
        if reko.additional_notes:
            parts.append(f"{LABELS['reko_notes']}: {reko.additional_notes}")
        if reko.is_draft:
            parts.append(f"({LABELS['reko_draft']})")
        block.extend(_bullet_field(LABELS["reko"], parts, st))

    report = rapport_by_incident(data).get(inc.id)
    if report is not None:
        block.extend(_rapport_block(data, inc, report, st))
    # A card merged into this one whose crew had filed its own Rapport: printed here, under
    # its own heading and with its own work window, so neither record is lost.
    for merged_inc, merged_report in data.merged_rapports.get(inc.id, []):
        block.extend(
            _rapport_block(
                data,
                merged_inc,
                merged_report,
                st,
                heading=LABELS["rapport_merged"].format(number=merged_inc.number or "?"),
                # Its crew moved with the merge: the board's count is the surviving card's.
                board_incident=inc,
            )
        )

    # Reko and Rapport photos in one grid, each caption naming its source.
    grid = photo_grid(photos, _PHOTO_PER_ROW, _CONTENT_W / _PHOTO_PER_ROW, _PHOTO_MAX_H, st["muted"])
    if grid:
        first, *rest = grid
        block.append(KeepTogether([Spacer(1, 3), _p(LABELS["photos"], st["sub"]), first]))
        block.extend(rest)

    block.append(Spacer(1, 6))
    return block


def _format_work_window(window: WorkWindow) -> str:
    """``17:45 bis 20:18``, or a one-sided ``ab``/``bis`` when only one end is known."""
    start, end = _fmt_dt(window.started_at), _fmt_dt(window.ended_at)
    if start and end:
        return LABELS["period_range"].format(start=start, end=end)
    if start:
        return LABELS["rapport_work_from"].format(at=start)
    if end:
        return LABELS["rapport_work_to"].format(at=end)
    return ""


def _rapport_block(
    data: EventReportData,
    inc: Incident,
    report: SchadenplatzReport,
    st: paper.Styles,
    heading: str | None = None,
    board_incident: Incident | None = None,
) -> list[Flowable]:
    """The Schadenplatz-Rapport of one Einsatz, under a bold sub-heading of its own: it is
    the crew's record inside the KP's, and the page says so."""
    head: list[Flowable] = [Spacer(1, 3), _p(heading or LABELS["rapport"], st["sub"])]
    if report.is_draft:
        head.append(_p(LABELS["rapport_draft"], st["muted"]))

    # Beginn/Ende Tätigkeit is derived (see `rapport_work_windows`), not stored:
    # the crew never typed it, the board recorded it.
    window = rapport_work_windows(data).get(inc.id, WorkWindow(None, None))
    head.extend(_maybe_field(LABELS["rapport_work"], _format_work_window(window), st))

    # Names where the crew gave names, the bare count where the rapport has none. The board's
    # own number stays alongside whenever the two disagree: the board was behind reality.
    crew_names = personnel_present_names(report) + extra_personnel_lines(report)
    head.extend(
        _maybe_field(
            LABELS["rapport_personnel_count"],
            format_corrected_count(
                report.personnel_count,
                report.personnel_count_corrected,
                board_personnel_count(data, board_incident or inc),
            ),
            st,
        )
    )
    if crew_names:
        head.extend(_bullet_field(LABELS["rapport_personnel_names"], crew_names, st))
    # The sub-heading never ends a page alone.
    flow: list[Flowable] = [KeepTogether(head)]
    # The vehicles are a list the crew ticked, not a number it corrected.
    flow.extend(_maybe_field(LABELS["rapport_vehicles"], ", ".join(vehicle_present_names(report)), st))

    # Material: one bullet per unit, `gebraucht` as ja/nein, and no «vor Ort verblieben» on a
    # consumable.
    flow.extend(
        _bullet_field(
            LABELS["rapport_material"], [format_material_unit(row) for row in material_checklist_rows(report)], st
        )
    )
    # Weiteres Material: one bullet per entry, each with its own «vor Ort verblieben», so a
    # reader can tell which of the borrowed things still stands in the cellar.
    flow.extend(
        _bullet_field(
            LABELS["rapport_extra_material"], [format_extra_material(row) for row in extra_material_rows(report)], st
        )
    )

    if report.kurzbericht:
        flow.append(_field(LABELS["rapport_kurzbericht"], report.kurzbericht, st))
    if report.handed_over_to:
        flow.append(_field(LABELS["rapport_handed_over"], report.handed_over_to, st))

    # Name and phone on their own lines: the phone is a field so that a reader can dial it.
    if report.owner_name:
        flow.append(_field(LABELS["rapport_owner"], report.owner_name, st))
    if report.owner_phone:
        phone = _text(report.owner_phone)
        link = Paragraph(_link_markup(_tel_href(phone), phone), st["cell"])
        flow.append(_label_value_row(LABELS["rapport_owner_phone"], link, st))

    # The Abholung belongs to the card the crew is on now; a kept Rapport of a merged
    # card does not repeat it (its pickup moved with the merge).
    if board_incident is None and inc.pickup_needed:
        note = f" ({inc.pickup_note})" if inc.pickup_note else ""
        flow.append(_field(LABELS["rapport_pickup"], f"{_fmt_dt(inc.pickup_requested_at)}{note}", st))

    for line in rapport_filing_lines(data, report):
        flow.append(_p(line, st["muted"]))
    return flow


def _s_blocks(sheet: _Sheet, photos: Mapping[uuid.UUID, Sequence[ExportPhoto]]) -> list[Flowable]:
    """The part per Einsatz: one block each, in the order of the Einsatzübersicht."""
    flow: list[Flowable] = []
    for index, inc in enumerate(sheet.data.incidents):
        block = _incident_block(sheet, inc, photos.get(inc.id, ()))
        if index == 0:
            # The section heading stays with the first block's heading.
            block = [KeepTogether([*paper.head(LABELS["details_title"], sheet.st), block[0]]), *block[1:]]
        flow.extend(block)
    return flow


def _journal_rows(sheet: _Sheet) -> list[tuple[str, str, list[str]]]:
    """The rows of the journal table: time, Einsatz, its entries. Entries of one Einsatz in
    the same minute share a row, up to `_JOINED_TEXT_MAX` characters."""
    rows: list[tuple[str, str, list[str]]] = []
    last: tuple[datetime, uuid.UUID | None, str] | None = None
    room = 0
    for entry in build_journal_entries(sheet.data, sheet.home_city):
        # The minute in UTC: at the autumn clock change two hours print the same local time.
        minute = _as_utc(entry.timestamp).replace(second=0, microsecond=0)
        key = (minute, entry.incident_id, entry.incident_ref)
        if key == last and room >= len(entry.text):
            rows[-1][2].append(entry.text)
            room -= len(entry.text)
            continue
        rows.append((sheet.clock(entry.timestamp), entry.incident_ref, [entry.text]))
        last, room = key, _JOINED_TEXT_MAX - len(entry.text)
    return rows


def _s_journal(sheet: _Sheet) -> list[Flowable]:
    """The journal of the Ereignis: time, Einsatz (number and street), entry."""
    st = sheet.st
    header = [LABELS["col_time"], LABELS["col_incident"], LABELS["col_entry"]]
    rows: list[list[paper.Cell]] = [
        [time, ref, [_p(text, st["cell"]) for text in texts]] for time, ref, texts in _journal_rows(sheet)
    ]
    return [
        *paper.head(LABELS["journal_title"], st, over_table=True),
        paper.grid_table(header, rows, [sheet.clock_w, 50 * mm, 0], st),
    ]


def build_event_report_pdf(
    data: EventReportData,
    generated_by: str,
    home_city: str = "",
    logo: bytes | None = None,
    photos: Mapping[uuid.UUID, Sequence[ExportPhoto]] | None = None,
    station_name: str = "",
    kommandant: str = "",
) -> bytes:
    """Render the Einsatztagebuch of an Ereignis.

    Args:
        data: Fully-loaded event data from ``collect_event_report_data``.
        generated_by: Username of the exporting user — the PDF's author metadata.
        home_city: Configured home city; locations equal to it are hidden, and its town is
            pre-printed at «Ort, Datum».
        logo: Station logo as PNG/JPEG bytes (``services.branding.get_report_logo``).
            ``None`` – or anything unreadable – renders no logo.
        photos: Pre-loaded Reko/Rapport photos per incident id (the caller reads the
            files — this builder stays free of I/O). ``None`` renders no photo blocks.
        station_name: The organization (``firestation_name`` setting), first in the footer
            of every page: a black-and-white copy loses the logo before it loses 8 pt text.
        kommandant: Configured Kommandant name, pre-printed on the signature line.

    Returns:
        The finished PDF document as ``bytes`` (starts with ``%PDF``).
    """
    event = data.event
    sheet = _sheet(data, home_city)
    st = sheet.st

    story: list[Flowable] = [
        *_s_letterhead(sheet, logo),
        *_s_box(sheet),
        *paper.head(LABELS["event_summary_title"], st),
        *_typed_or_lines(event.kurzbericht, 2, sheet),
        *_s_overview(sheet),
        *_s_roster(sheet),
    ]
    if data.incidents:
        story += [*_s_resources(sheet, "vehicle"), *_s_resources(sheet, "material"), *_s_reaction(sheet)]
    story += [*paper.head(LABELS["partners_title"], st), *_typed_or_lines(event.partner, 1, sheet)]
    story += _s_sign(sheet, kommandant)
    # What follows the signatures is attached to the signed part, each on a sheet of its own.
    if data.incidents:
        story += [PageBreak(), *_s_blocks(sheet, photos or {})]
    if data.journal:
        story += [PageBreak(), *_s_journal(sheet)]

    # The footer names the station, the Ereignis and its begin: a loose page says which
    # operation it belongs to.
    footer = " · ".join(part for part in (_text(station_name), event.name, _fmt_dt(event.created_at)) if part)
    buffer = BytesIO()
    doc = BaseDocTemplate(
        buffer,
        pagesize=A4,
        leftMargin=paper.MARGIN,
        rightMargin=paper.MARGIN,
        topMargin=paper.MARGIN,
        bottomMargin=paper.MARGIN,
        title=f"{LABELS['report_title']}: {event.name}",
        author=generated_by or "",
    )
    frame = Frame(
        paper.MARGIN,
        paper.MARGIN,
        _CONTENT_W,
        A4[1] - 2 * paper.MARGIN,
        id="sheet",
        leftPadding=0,
        rightPadding=0,
        topPadding=0,
        bottomPadding=0,
    )
    doc.addPageTemplates([PageTemplate(id="sheet", frames=[frame], pagesize=A4)])
    doc.build(story, canvasmaker=paper.numbered_canvas(footer))
    return buffer.getvalue()
