"""What the board reads and answers on the live link to KP Front (services/kp_front_link.py)."""

import uuid
from datetime import datetime
from typing import Literal

from pydantic import AwareDatetime, BaseModel, Field


class FrontPerson(BaseModel):
    name: str
    leads: bool = False


class FrontElsewhere(BaseModel):
    """Somebody who is present in KP Front and assigned somewhere else here."""

    personnel_id: uuid.UUID
    name: str
    since: datetime | None = None
    holder_id: uuid.UUID
    holder: str


class FrontContact(BaseModel):
    name: str = ""
    phone: str = ""


class FrontPhoto(BaseModel):
    """A photo from KP Front, read like any other at `/api/photos/{incident_id}/{filename}`."""

    incident_id: uuid.UUID
    filename: str


class KpFrontLinkView(BaseModel):
    """What the card shows of its link to KP Front."""

    #: KP Front's id of the Einsatz: every answer names it.
    front_id: uuid.UUID
    #: same: «Gleicher Einsatz?». which: two of KP Front on one card. released: «Verbindung gelöst».
    status: Literal["linked", "same", "which", "released"]
    #: The title and address KP Front gave it, for the two questions.
    title: str | None = None
    address: str | None = None
    started_at: datetime | None = None
    #: When KP Front was heard last, and whether that is too long ago.
    as_of: datetime | None = None
    silent: bool = False
    leader_name: str | None = None
    on_site_since: datetime | None = None
    summary: str | None = None
    #: KP Front writes the Rapport: none is needed here.
    rapport_in_front: bool = False
    #: How many details are missing there; None when it has not counted them.
    rapport_open: int | None = None
    rapport_done: bool = False
    #: KP Front is away for long: «Eigenen Rapport schreiben».
    offer_own_rapport: bool = False
    closed_at: datetime | None = None
    #: KP Front closed it, and nobody answered that here yet.
    ask_end: bool = False
    present: list[FrontPerson] = Field(default_factory=list)
    elsewhere: list[FrontElsewhere] = Field(default_factory=list)
    photos: list[FrontPhoto] = Field(default_factory=list)
    #: The card's contact is the one from KP Front, since then.
    contact_from_front_at: datetime | None = None
    #: Changed in both apps: KP Front's value, while the card shows its own.
    contact_question: FrontContact | None = None
    #: The address of KP Front, after one of the two decided to keep its own.
    address_differs: str | None = None


class LinkAnswer(BaseModel):
    """One tap on the card."""

    front_id: uuid.UUID
    action: Literal[
        "connect", "decline", "count", "release", "reconnect", "keep_open", "own_rapport", "contact", "person"
    ]
    #: keep_open: the end that was answered.
    closed_at: AwareDatetime | None = None
    #: contact, person: KP Front's side counts («Übernehmen», «Hierher umteilen»), or ours stays.
    take: bool = False
    #: contact: the value that was answered.
    contact: FrontContact | None = None
    #: person: who, and where they were shown.
    personnel_id: uuid.UUID | None = None
    holder_id: uuid.UUID | None = None
