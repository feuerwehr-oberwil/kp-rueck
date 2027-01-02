"""The «Notizen» of an Einsatz as a test reads them (`app/services/incident_notes.py`)."""

import uuid

from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Incident, JournalEntry
from app.services.incident_notes import notes_of


async def note_lines(db: AsyncSession, incident_id: uuid.UUID) -> list[tuple[str, str | None, str | None]]:
    """(text, author, origin) per Notiz, oldest first."""
    return [(note.text, note.author, note.origin) for note in reversed(await notes_of(db, incident_id))]


async def operator_note(db: AsyncSession, incident: Incident, text: str, author: str = "Keller Max") -> JournalEntry:
    """A Notiz as an operator writes it from the card."""
    entry = JournalEntry(
        event_id=incident.event_id, incident_id=incident.id, kind="manual", text=text, author_name=author
    )
    db.add(entry)
    await db.flush()
    return entry
