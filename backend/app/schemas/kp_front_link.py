"""What the board reads and answers on the live link to KP Front (services/kp_front_link.py)."""

import uuid
from datetime import datetime
from typing import Literal

from pydantic import AwareDatetime, BaseModel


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
    #: The card is closed, and the Einsatz runs in KP Front: still, or opened again.
    open_there: bool = False


class LinkAnswer(BaseModel):
    """One tap on the card."""

    front_id: uuid.UUID
    action: Literal["connect", "decline", "count", "release", "reconnect", "keep_open", "close", "own_rapport"]
    #: keep_open, close: the end that was answered.
    closed_at: AwareDatetime | None = None
