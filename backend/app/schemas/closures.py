"""Sperrungen on the Lagekarte (``/api/closures/``, block 31 C)."""

from datetime import datetime
from typing import Annotated
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

__all__ = ["ClosureCreate", "ClosureResponse", "ClosureUpdate"]

#: «Hauptstrasse gesperrt – Baum»: one short line, trimmed, never empty.
ClosureText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]


class ClosureCreate(BaseModel):
    event_id: UUID
    latitude: Annotated[float, Field(ge=-90, le=90)]
    longitude: Annotated[float, Field(ge=-180, le=180)]
    text: ClosureText


class ClosureUpdate(BaseModel):
    text: ClosureText


class ClosureResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    event_id: UUID
    latitude: float
    longitude: float
    text: str
    created_at: datetime
