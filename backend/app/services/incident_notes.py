"""«Notizen» of an Einsatz: the manual lines of the Verlauf that are linked to it.

A Notiz has no table of its own. It is a `JournalEntry` with `kind="manual"` and an
`incident_id`, so it stands in the Verlauf of the Ereignis, in the Chronik of the Einsatz and
in the Einsatztagebuch, and it is corrected like every manual line (a new row, `corrects_id`).

Writers:

* the operator, through `POST /events/{id}/journal` with `incident_id` (`api/journal.py`);
* the doors that no operator types at, through `add_note` here: «Weitere Hinweise» of the
  alarm form (author «Alarmannahme»), «Neue Meldung» on /feld (the person's name) and a merged
  duplicate (author «Nachtrag»). `data.origin` says which door.

Readers take `notes_for_incidents`: newest first, each line in its newest wording. An
«Erledigt» row of a Pendenz is not a Notiz (it repeats the Pendenz). The Nachtrag of a merge
counts only while its report is merged into the card: «Trennen» takes it off the card, and
the row stays in the Verlauf.
"""

from __future__ import annotations

import uuid
from collections.abc import Iterable
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..models import Incident, JournalEntry
from ..schemas.incidents import IncidentNote, NoteOrigin

#: Authors of the lines that come through a door without a login.
ALARM_AUTHOR = "Alarmannahme"
MERGE_AUTHOR = "Nachtrag"
#: How print and text outputs name the text taken over from the old free-text field.
TAKEN_OVER_LABEL = "übernommen"

_ORIGINS: frozenset[str] = frozenset({"taken_over", "alarm", "field", "merge"})


async def add_note(
    db: AsyncSession,
    incident: Incident,
    text: str | None,
    *,
    author: str,
    origin: NoteOrigin,
    merged_report_id: uuid.UUID | None = None,
    occurred_at: datetime | None = None,
) -> JournalEntry | None:
    """Write one Notiz on `incident` from a door without an operator; None for an empty text.

    The same text from the same author and door is written once: a double tap, or a page
    that sends its whole form again, adds nothing. A merge is the exception – its Nachtrag
    is written again after «Trennen» and a new merge.
    """
    body = (text or "").strip()
    if not body:
        return None
    if merged_report_id is None:
        repeated = await db.scalar(
            select(JournalEntry.id)
            .where(
                JournalEntry.incident_id == incident.id,
                JournalEntry.kind == "manual",
                JournalEntry.text == body,
                JournalEntry.author_name == author[:100],
                JournalEntry.data["origin"].astext == origin,
            )
            .limit(1)
        )
        if repeated is not None:
            return None
    data: dict[str, str] = {"origin": origin}
    if merged_report_id is not None:
        data["merged_report_id"] = str(merged_report_id)
    entry = JournalEntry(
        event_id=incident.event_id,
        incident_id=incident.id,
        kind="manual",
        text=body,
        data=data,
        author_name=author[:100],
    )
    if occurred_at is not None:
        entry.occurred_at = occurred_at
    db.add(entry)
    await db.flush()
    return entry


async def has_merge_note(db: AsyncSession, target_id: uuid.UUID, report_id: uuid.UUID) -> bool:
    """Whether the merge of `report_id` into `target_id` wrote its Nachtrag as a Notiz."""
    found = await db.scalar(
        select(JournalEntry.id)
        .where(
            JournalEntry.incident_id == target_id,
            JournalEntry.kind == "manual",
            JournalEntry.data["merged_report_id"].astext == str(report_id),
        )
        .limit(1)
    )
    return found is not None


def _origin(entry: JournalEntry) -> NoteOrigin | None:
    value = (entry.data or {}).get("origin")
    return value if value in _ORIGINS else None


async def merge_note_texts(db: AsyncSession, incident_id: uuid.UUID) -> dict[str, list[str]]:
    """The Nachträge that merges wrote on this Einsatz, per merged report id, oldest first, each
    in its newest wording. For the Chronik's merge lines; a merge from before Notizen were
    entries has none."""
    rows = (
        await db.scalars(
            select(JournalEntry)
            .where(JournalEntry.incident_id == incident_id, JournalEntry.kind == "manual")
            .order_by(JournalEntry.seq)
        )
    ).all()
    wording = {row.corrects_id: row.text for row in rows if row.corrects_id is not None}
    out: dict[str, list[str]] = {}
    for row in rows:
        report_id = (row.data or {}).get("merged_report_id")
        if report_id and row.corrects_id is None:
            out.setdefault(str(report_id), []).append(wording.get(row.id, row.text) or "")
    return out


async def notes_for_incidents(
    db: AsyncSession, incident_ids: Iterable[uuid.UUID]
) -> dict[uuid.UUID, list[IncidentNote]]:
    """The Notizen per Einsatz, newest first – one read for a whole board."""
    ids = list(incident_ids)
    if not ids:
        return {}
    rows = (
        await db.scalars(
            select(JournalEntry)
            .where(
                JournalEntry.incident_id.in_(ids),
                JournalEntry.kind == "manual",
                JournalEntry.resolves_id.is_(None),
            )
            .order_by(JournalEntry.seq)
        )
    ).all()
    if not rows:
        return {}

    # The newest correction per original line (`seq` order: the last one wins).
    wording: dict[uuid.UUID, JournalEntry] = {row.corrects_id: row for row in rows if row.corrects_id is not None}
    originals = [row for row in rows if row.corrects_id is None]

    # A merge's Nachtrag: only the newest per report, and only while that report is merged here.
    nachtrag: dict[tuple[uuid.UUID, str], JournalEntry] = {}
    for row in originals:
        report_id = (row.data or {}).get("merged_report_id")
        if report_id and row.incident_id is not None:
            nachtrag[(row.incident_id, str(report_id))] = row
    merged_now: set[tuple[uuid.UUID, str]] = set()
    if nachtrag:
        merged = await db.execute(
            select(Incident.merged_into_id, Incident.id).where(
                Incident.merged_into_id.in_(ids), Incident.deleted_at.is_not(None)
            )
        )
        merged_now = {(target_id, str(report_id)) for target_id, report_id in merged.all()}

    out: dict[uuid.UUID, list[IncidentNote]] = {}
    for row in originals:
        if row.incident_id is None:
            continue
        report_id = (row.data or {}).get("merged_report_id")
        if report_id:
            key = (row.incident_id, str(report_id))
            if key not in merged_now or nachtrag[key] is not row:
                continue
        newest = wording.get(row.id)
        out.setdefault(row.incident_id, []).append(
            IncidentNote(
                id=row.id,
                text=(newest.text if newest is not None else row.text) or "",
                at=row.occurred_at,
                author=row.author_name,
                corrected=newest is not None,
                origin=_origin(row),
            )
        )
    for notes in out.values():
        notes.reverse()
        notes.sort(key=lambda note: note.at, reverse=True)
    return out


async def notes_of(db: AsyncSession, incident_id: uuid.UUID) -> list[IncidentNote]:
    """The Notizen of one Einsatz, newest first."""
    return (await notes_for_incidents(db, [incident_id])).get(incident_id, [])


def note_line(note: IncidentNote, *, with_date: bool = False) -> str:
    """One Notiz as a German line for paper and for message texts: «14:32 Text (Autor)»."""
    # Here, not at the top: `rapport_rows` reads the report data, which reads this module.
    from .rapport_rows import LOCAL_TZ

    local = note.at.astimezone(LOCAL_TZ)
    stamp = local.strftime("%d.%m. %H:%M" if with_date else "%H:%M")
    who = note.author or (TAKEN_OVER_LABEL if note.origin == "taken_over" else "")
    marks = ", ".join(part for part in (who, "korrigiert" if note.corrected else "") if part)
    return f"{stamp} {note.text}" + (f" ({marks})" if marks else "")


def notes_text(notes: list[IncidentNote], *, with_date: bool = False) -> str:
    """All Notizen of one Einsatz, one per line, newest first; "" for none."""
    return "\n".join(note_line(note, with_date=with_date) for note in notes)
