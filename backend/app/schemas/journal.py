"""Einsatztagebuch (journal) schemas — see models.JournalEntry and services/journal.py."""

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, Field

__all__ = [
    "JournalCategory",
    "JournalCorrectionCreate",
    "JournalDoneCreate",
    "JournalEntryCreate",
    "JournalEntryOut",
    "JournalKind",
    "JournalPage",
]

# CHECK `valid_journal_kind`.
JournalKind = Literal["manual", "status", "incident", "assignment", "message", "field", "reko", "alarm"]
# The filter chip a kind belongs to (`services/journal.KIND_CATEGORY`).
JournalCategory = Literal["manual", "field", "status", "resources"]


class JournalEntryOut(BaseModel):
    """One row as the app reads it. Corrections are rows too (`corrects_id` set); the
    client folds them into the row they correct."""

    id: UUID
    seq: int
    event_id: UUID
    incident_id: UUID | None
    #: The Einsatz's title now — or as it was, for an Einsatz that has since been deleted.
    incident_title: str | None = None
    #: The Einsatz has been deleted since (or purged) — its lines stay, marked.
    incident_deleted: bool = False
    kind: JournalKind
    #: Filter group
    category: JournalCategory
    text: str | None
    data: dict[str, Any] | None
    occurred_at: datetime
    created_at: datetime
    author_name: str | None
    corrects_id: UUID | None
    #: A Pendenz: by when it must be done. Only on an original manual line.
    due_at: datetime | None = None
    #: An «Erledigt» row: the Pendenz it ticks off.
    resolves_id: UUID | None = None


class JournalPage(BaseModel):
    """Rows with seq > since_seq, oldest seq first. `latest_seq` is the next cursor."""

    entries: list[JournalEntryOut]
    latest_seq: int


class JournalEntryCreate(BaseModel):
    """A manual line. `client_id` makes a retried POST harmless. `due_at` makes it a Pendenz."""

    client_id: str = Field(min_length=1, max_length=64)
    text: str = Field(min_length=1, max_length=2000)
    incident_id: UUID | None = None
    due_at: datetime | None = None


class JournalCorrectionCreate(BaseModel):
    """The new wording of a manual line. The original stays."""

    client_id: str = Field(min_length=1, max_length=64)
    text: str = Field(min_length=1, max_length=2000)


class JournalDoneCreate(BaseModel):
    """Tick a Pendenz off. The server writes the «Erledigt» row with the Pendenz's wording."""

    client_id: str = Field(min_length=1, max_length=64)
