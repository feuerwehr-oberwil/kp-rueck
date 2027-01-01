"""Generic (provider-neutral) alarm intake schemas.

Any dispatch system — Alamos, eAlarm, a cantonal Leitstelle, a shell script —
can deliver alarms into the intake pool via ``POST /api/alarms``. Divera keeps
its own adapter endpoint (``POST /api/divera/webhook``); both paths land in the
same pool and share the same auto-attach and inference logic.
"""

import logging
import re
from datetime import datetime
from typing import Any, Literal, Self
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    ValidationError,
    ValidatorFunctionWrapHandler,
    field_validator,
    model_validator,
)

logger = logging.getLogger(__name__)

# Slugs owned by built-in ingest paths; generic senders must pick their own.
# "operator"/"intake" are incident sources (dashboard / public phone form),
# "divera" is the vendor adapter, "training" is the exercise generator.
#
# This is the UNION with KP Front's list — "migrated" is Front's, kept here so a station
# running both can feed one dispatch system into both apps without discovering on the second
# integration that a slug accepted by one is rejected by the other. Reserving a name this app
# doesn't use costs nothing; it was never a valid external sender name anyway.
# Keep in sync with kp-front's app/schemas.py. See docs/RUNNING-BOTH.md.
RESERVED_ALARM_SOURCES = {"divera", "feld", "intake", "manual", "migrated", "operator", "training"}

_SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9_-]*$")


# Taken as sent, besides each `…_id` and `…_ids`: a cleaned identity or credential could be that of
# something else, a cleaned position another place.
_NEVER_CLEANED = {
    *("id", "opsID", "source", "upstream_source"),
    *("token", "code", "device", "fingerprint"),
    *("lat", "lng", "location_lat", "location_lng"),
}


def storable(value: Any) -> Any:
    """JSON data whose texts have no zero bytes and no half emojis (lone surrogates): PostgreSQL stores
    neither, and one of them kept the whole alarm or form out. For the alarm intake (`AlarmPayload`)
    and the routes where people write (`app/storable_body.py`)."""
    if isinstance(value, str):
        return value.replace("\x00", "").encode("utf-8", "ignore").decode("utf-8")
    if isinstance(value, list):
        return [storable(inner) for inner in value]
    if isinstance(value, dict):
        return {key: inner if _is_taken_as_sent(key) else storable(inner) for key, inner in value.items()}
    return value


def _is_taken_as_sent(key: str) -> bool:
    return key in _NEVER_CLEANED or key.endswith(("_id", "_ids"))


class AlarmPayload(BaseModel):
    """What every alarm sender's payload has in common (Divera, ``POST /api/alarms``, FireHub): the alarm
    comes in whatever stands in one field. Texts lose what no database stores (`storable`).

    A position that is no WGS84 coordinate (Swiss grid metres, NaN, a text) counts as no position:
    the pin then comes from the address, if that names one place (`services/alarm_pin.py`). Refused,
    it kept the alarm out.
    """

    lat: float | None = None
    lng: float | None = None

    @model_validator(mode="before")
    @classmethod
    def _storable_texts(cls, data: Any) -> Any:
        return storable(data)

    @field_validator("lat", "lng", mode="wrap")
    @classmethod
    def _unreadable_is_nan(cls, v: Any, handler: ValidatorFunctionWrapHandler) -> float | None:
        """An empty string, a text or a bool is a wrong value, not a missing one: `_only_wgs84` drops it."""
        try:
            return float("nan") if isinstance(v, bool) else handler(v)
        except ValidationError:
            return float("nan")

    @model_validator(mode="after")
    def _only_wgs84(self) -> Self:
        # written so that NaN, which compares false, is out too
        if not (abs(self.lat or 0) <= 90 and abs(self.lng or 0) <= 180):
            logger.warning("Alarm position is not WGS84, ignored")  # no values: they name the scene
            self.lat = self.lng = None
        return self


class AlarmIn(AlarmPayload):
    """A provider-neutral alarm as delivered by an external dispatch system."""

    # Sender identity: lowercase slug, one per sending system, flowing onto
    # incidents.source unchanged.
    #
    # The ceiling is 16, not the 20 this column holds, because KP Front's
    # `incidents.source` is a String(16) and a 17–20 char slug therefore passed
    # here and 422'd there — one relay, two answers, which is the whole thing
    # `docs/alarm-intake-conformance.json` exists to stop. Widening Front would
    # have meant a migration on a live station database to buy four characters
    # nobody uses. Nothing shipped is longer than "training" (8).
    source: str = Field(default="webhook", max_length=16)
    # Sender-side alarm id. Optional — when present, redelivery of the same
    # (source, source_id) is deduplicated instead of creating a second alarm.
    source_id: str | None = Field(default=None, max_length=255)
    title: str = Field(min_length=1, max_length=255)
    text: str | None = Field(default=None, max_length=5000)
    address: str | None = Field(default=None, max_length=500)
    # Sender reference number shown in the pool (like Divera's "E-123").
    number: str | None = Field(default=None, max_length=50)

    # --- Fields KP Front's `POST /api/alarms` already accepted --------------------------
    # Same path, same purpose, two incompatible payloads: a relay written against one app
    # got a 422 or silent data loss from the other. These three are accepted here so ONE
    # payload works against both. All optional, so nothing that sends today breaks.
    #
    # They are hints, not commands: an unknown `type` or an out-of-range `priority` falls
    # back to the keyword inference instead of failing the alarm. A dispatch system that
    # knows better than our keywords should be able to say so; a dispatch system with a
    # typo should not be able to drop an alarm on the floor.
    type: str | None = Field(default=None, max_length=50)
    priority: str | None = Field(default=None, max_length=20)
    # When the alarm went off at the sender, as opposed to when it reached us.
    started_at: datetime | None = None

    # --- The upstream alarm of a hand-over ---------------------------------------------------
    # A hand-over from the other app (KP Rück's «An KP Front übergeben») names the alarm its
    # Einsatz came from, e.g. `divera` + the Divera alarm id. KP Front answers with the Einsatz
    # that already holds that alarm instead of opening a second one; this intake answers with the
    # alarm when the pool has it, for KP Front only, and ignores the pair of any other sender. Both or neither; `upstream_source` has the slug shape of `source`, and a
    # reserved slug is allowed – it names where the alarm came from, not who sends it. Pinned in
    # docs/alarm-intake-conformance.json (owned by KP Front).
    upstream_source: str | None = Field(default=None, min_length=1, max_length=16, pattern=r"^[a-z0-9][a-z0-9_-]*$")
    upstream_id: str | None = Field(default=None, min_length=1, max_length=128)

    @field_validator("source")
    @classmethod
    def validate_source_slug(cls, v: str) -> str:
        if not _SLUG_RE.fullmatch(v):
            raise ValueError("source must be a lowercase slug (a-z, 0-9, '-', '_'), starting with a letter or digit")
        return v

    @field_validator("title", "text", "address", "source_id", "number", mode="before")
    @classmethod
    def strip_strings(cls, v: Any) -> Any:
        if isinstance(v, str):
            v = v.strip()
        return v or None

    @model_validator(mode="after")
    def validate_location_pair(self) -> "AlarmIn":
        if (self.lat is None) != (self.lng is None):
            raise ValueError("lat and lng must be provided together")
        return self

    @field_validator("upstream_id", mode="before")
    @classmethod
    def strip_upstream_id(cls, v: Any) -> Any:
        """Trimmed, all-whitespace = absent – like KP Front. Anything but a string goes on to the
        type check (a 0 or a false is no «absent» there either)."""
        if isinstance(v, str):
            return v.strip() or None
        return v

    @model_validator(mode="after")
    def validate_upstream_pair(self) -> "AlarmIn":
        """An upstream identity is a source AND an id – half of one matches nothing."""
        if (self.upstream_source is None) != (self.upstream_id is None):
            raise ValueError("upstream_source and upstream_id must be provided together")
        return self


class AlarmAck(BaseModel):
    """Acknowledgement returned to the sending system."""

    status: str = "ok"
    # False when the alarm was a redelivery and the existing pool entry was kept.
    created: bool
    emergency_id: UUID
    auto_attached_incident_id: UUID | None = None


class FireHubStartAck(AlarmAck):
    """FireHub's «Einsatzstart»: the generic alarm ack, plus which trigger it answers."""

    action: Literal["start"]


class FireHubEndAck(BaseModel):
    """FireHub's «Einsatzende»: noted on the incident's audit trail, nothing moved."""

    status: Literal["ok"]
    action: Literal["end"]
    #: False when no alarm with that opsID is known.
    noted: bool
    emergency_id: UUID | None
    incident_id: UUID | None


FireHubAck = FireHubStartAck | FireHubEndAck


# --- FireHub (Tercero) adapter ------------------------------------------------------------
# FireHub has no public REST API for our use case, but it fires a station-configured webhook
# on the "Einsatzstart" and "Einsatzende" triggers. That is enough for the board: a start
# becomes a pool alarm, an end is noted. The payload is a fixed nested shape (Tercero, confirmed
# 2026-08), mapped onto the provider-neutral AlarmIn below. See docs/ALARM-INTEGRATIONS.md.


class FireHubOperation(AlarmPayload):
    """The ``operation`` object of a FireHub webhook.

    Field names mirror FireHub's camelCase JSON via aliases. ``extra="ignore"`` so fields
    FireHub may add later never break intake before we map them.
    """

    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    # opsID is FireHub's stable operation identifier — it never changes, so it is our
    # idempotency and start↔end linking key. opsNumber is only a human-facing reference and
    # CAN change (Tercero confirmed: operations merged, or past ones backfilled), so it must
    # never be used to identify or dedupe — only displayed.
    ops_id: int = Field(alias="opsID")
    ops_number: int | None = Field(default=None, alias="opsNumber")
    category: str | None = None
    title: str = Field(min_length=1, max_length=255)
    street: str | None = None
    # Tercero is adding `city` so `street` alone isn't ambiguous across multi-Gemeinde
    # brigades; combined with street it makes the address reliably geocodable. Optional
    # because it ships slightly after this adapter and older payloads omit it.
    city: str | None = None
    created: datetime | None = None
    # FireHub sends no `lat`/`lng` today (only street + city). The day Tercero adds them they flow
    # straight through; until then the pin comes from the address (services/alarm_pin.py).


class FireHubTrigger(BaseModel):
    """The ``trigger`` object: which lifecycle event fired the webhook (``start``/``end``)."""

    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    type: str | None = None
    action: Literal["start", "end"]
    tech_name: str | None = Field(default=None, alias="techName")

    @field_validator("action", mode="before")
    @classmethod
    def normalize_action(cls, value: object) -> object:
        """Keep case-insensitive lifecycle input without treating unknown events as starts."""
        return value.lower() if isinstance(value, str) else value


class FireHubWebhook(BaseModel):
    """A FireHub Einsatzstart/Einsatzende webhook payload (``POST /api/firehub/webhook``)."""

    model_config = ConfigDict(extra="ignore")

    operation: FireHubOperation
    status: str | None = None
    trigger: FireHubTrigger

    def to_alarm(self) -> "AlarmIn":
        """Map onto the provider-neutral alarm the intake pipeline consumes.

        ``category`` ("firealarm") is deliberately not carried into ``text`` or ``type``: it
        is an English slug, and the German title ("Oberwil: Feueralarm") already carries the
        keyword our type inference reads. Keeping it out avoids showing a stray English word
        in the pool.
        """
        op = self.operation
        address = ", ".join(part for part in (op.street, op.city) if part) or None
        return AlarmIn(
            source="firehub",
            source_id=str(op.ops_id),
            title=op.title,
            address=address,
            lat=op.lat,
            lng=op.lng,
            number=str(op.ops_number) if op.ops_number is not None else None,
            started_at=op.created,
        )
