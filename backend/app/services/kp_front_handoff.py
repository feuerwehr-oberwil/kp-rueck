"""«An KP Front übergeben»: one Einsatz goes to KP Front, which opens an Einsatz of its own.

KP Front takes alarms from any sender at `POST /api/alarms` (its docs/ALARM-INTEGRATIONS.md):
the generic alarm payload both apps accept, authenticated with its alarm webhook secret in
`X-Webhook-Secret`, answered `201 {"incident_id", "created": true}` – or `200` with
`"created": false` when the same `(source, source_id)` came before. This module is the one
sender: `KP_FRONT_ALARM_URL` + `KP_FRONT_ALARM_SECRET` (config.py) switch it on.

What goes: place with coordinates, Meldung, Einsatzart, Priorität, the time the Einsatz came
in here, and a reference back – `source` «kp-rueck» with this Einsatz's id as `source_id`, and
«Übergeben von KP Rück · Einsatz 14» under the Meldung. An Einsatz that came as an alarm also
names that alarm (`upstream_source` + `upstream_id`, e.g. `divera` + the Divera id): a Divera
alarm reaches both apps, and KP Front then answers `created: false` with the Einsatz that holds
it instead of opening a second one. What stays: the caller and the phone
number (the payload has no field for them – they go by radio), the notes, the crew.

What the operator confirms is what goes: the board shows this module's `preview` – the payload
itself, with a fingerprint – and the send carries that fingerprint back. When the Einsatz
changed in between (another operator typed into the Meldung), the send is refused with 409
`kp_front_changed`, and the confirm shows the new payload for a second look.

Idempotent by that reference: KP Front makes one Einsatz per `(source, source_id)`, so a
second click, a retry after a timeout or a send from the standby box as well never makes a
second one. Here the mark is set once (`incidents.kp_front_handoff_at`), with one audit row
that the journal hook turns into the Verlauf line.

A send is on the card BEFORE the POST (`incidents.kp_front_handoff_started`), so a lost answer, a
crash or a merge while it is out does not lose it. It says only that KP Front may have an Einsatz
under this card's reference; no screen shows it. A definite refusal takes it off again. The card
that survives a merge finds it through `merged_into_id` and sends under that reference
(`_first_send`), and an answer marks the card it was sent for and every card that one was merged
into (`_lock_survivors`). A correction is noted the same way: until KP Front answered it, the card says
«seither geändert» and can be sent again, also with the address KP Front confirmed – only another
send withdraws the offer KP Front may show its crew (`_open_correction`).

`created: false` is no confirmation of what was sent (owner, 22.12.2026). KP Front keeps its own
version, offers a new address to its crew while the Einsatz is open there, does nothing on a closed
one – and answers the same each time. So only a `created: true` payload counts as KP Front's
version (`kp_front_handoff_sent`); any other stays `kp_front_handoff_unconfirmed`, and the card says
«gesendet, nicht bestätigt», amber: the KP settles it by radio and says so on the card («per Funk
abgeglichen», `mark_radio`; owner pick 6A, 23.12.2026). That holds for the version read out: a later
change of the card, or a send of another version, makes the chip amber again.

Off in the demo, in an Übung, for a card from an exercise alarm, on a deployment role that refuses
`handoff` (staging), and on the system that does not lead the Ereignis (app/services/event_lead.py): while a standby box
leads it, the box hands over, and the hosted board does not.
"""

import asyncio
import contextlib
import hashlib
import re
import uuid
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from typing import Any, Literal, NamedTuple

import httpx
from fastapi import Request
from pydantic import BaseModel, ValidationError
from sqlalchemy import null, or_, select, tuple_, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import set_committed_value

from ..config import settings
from ..crud.locking import lock_incident
from ..environment import blocked_reason
from ..models import AuditLog, DiveraEmergency, Event, Incident, JournalEntry, Notification, User
from ..schemas.incidents import KpFrontStatus
from ..utils.error_codes import DomainError, ErrorCode
from .audit import log_action
from .event_lead import system_leads
from .merge_links import MAX_HOPS, merged_into_ids
from .rapport_rows import LOCAL_TZ, TYPE_LABELS

#: KP Front's `source` slug for us: ≤16 characters, `^[a-z0-9][a-z0-9_-]*$`, none of its reserved ones.
SOURCE = "kp-rueck"
#: The audit action whose row is the Verlauf line (services/journal.py, INCIDENT_AUDIT_ACTIONS).
AUDIT_ACTION = "kp_front_handoff"
#: «Per Funk abgeglichen» and its «Zurücknehmen», each a Verlauf line of its own.
RADIO_ACTION = "kp_front_radio"
RADIO_UNDONE_ACTION = "kp_front_radio_undone"
#: One try per click, and the deadline for the WHOLE exchange (connect, send, answer) – httpx's
#: own timeout counts per network step, so a slow trickle could outlast the board's request and
#: mark the card later. A request that takes longer is answered «Keine Antwort von KP Front»; the
#: operator clicks again, and the reference keeps that from making a second Einsatz.
TIMEOUT_SECONDS = 10.0

# The portable limits (KP Front's docs/ALARM-INTEGRATIONS.md, «Talking to both»): KP Front
# refuses an address over 255 characters with 422, KP Rück a text over 5000.
_ADDRESS_MAX = 255
_TEXT_MAX = 5_000

HandoffState = Literal["off", "demo", "blocked", "ready"]

#: No answer, or a 5xx: KP Front may have the Einsatz or not – a retry settles it.
UNANSWERED = "Keine Antwort von KP Front. Nochmals senden – KP Front legt keinen zweiten Einsatz an."


def handoff_state() -> HandoffState:
    """Whether this deployment can hand over at all – the board's button reads it.

    ``demo``: the public demo shows the button switched off. ``off``: not configured, no button.
    ``blocked``: configured, but the deployment role refuses it. An Übung and a standby lead are
    per Ereignis and checked at the send.
    """
    if settings.demo_mode:
        return "demo"
    if not settings.kp_front_handoff_configured:
        return "off"
    if blocked_reason("handoff"):
        return "blocked"
    return "ready"


class KpFrontAlarm(BaseModel):
    """The alarm KP Front gets – the portable subset of both apps' `AlarmIn`."""

    source: str
    source_id: str
    title: str
    text: str
    address: str | None
    lat: float | None
    lng: float | None
    #: KP Front keeps the Einsatzart as its German label.
    type: str
    #: KP Front knows only these two.
    priority: Literal["HIGH", "LOW"]
    started_at: datetime | None
    number: str | None
    #: The alarm this Einsatz came from (`upstream`), both or neither.
    upstream_source: str | None = None
    upstream_id: str | None = None


#: The fields «Mit KP Front abgleichen» lists only when KP Front may have another value.
ReadAlso = Literal["title", "type", "priority"]


class KpFrontPreview(BaseModel):
    """What the confirm shows, and the fingerprint the send carries back (`hand_over`)."""

    alarm: KpFrontAlarm
    fingerprint: str
    #: The card's own priority now: KP Front's «LOW» is «Mittel» or «Niedrig» here.
    source_priority: str
    #: True: `alarm.started_at` is the alarm's time; False: the card's creation stands in.
    alarm_time_known: bool
    #: How the card stands to KP Front (`handoff_status`); None before a hand-over.
    sent: KpFrontStatus | None = None
    #: When it was handed over: the confirm's own word, not the board's card.
    handed_at: datetime | None = None
    #: The version sent last, answered or not: the correction's old address.
    previous: KpFrontAlarm | None = None
    #: The address moved since that version, or a correction is still open: the send goes as a
    #: correction – KP Front offers the new address and pin to its crew. Only the address: KP Front
    #: compares nothing else on a repeat, the rest goes by radio.
    correction: bool = False
    #: The card's Meldung alone, without the reference `alarm.text` ends with: what is read out by
    #: radio.
    meldung: str
    #: What to read out besides place, pin and Meldung: where KP Front may have another one (`_read_also`).
    read_also: list[ReadAlso] = []


class KpFrontSend(BaseModel):
    """The body of a send and of «Per Funk abgeglichen»: the fingerprint of the preview the
    operator confirmed or read out."""

    fingerprint: str


async def preview(db: AsyncSession, incident: Incident) -> KpFrontPreview:
    """The alarm this Einsatz would send now, with its fingerprint.

    After the hand-over the alarm time and the upstream pair stay those of the version sent: KP
    Front looks for the first hand-over, then for that pair, so an alarm merged in since must not route a
    correction to another crew (Sol review #503). The fingerprint covers that version too: a
    confirm read before the hand-over was marked is refused, not sent as a correction.
    """
    previous = _last_sent(incident)
    if previous is None:
        alarm, time_known, _ = await _first_send(db, incident)
        fingerprint = _digest(alarm)
    else:
        alarm = _as_sent(incident, previous)
        fingerprint = hashlib.sha256(f"{_digest(alarm)}|{_digest(previous)}".encode()).hexdigest()
        time_known = previous.started_at != incident.created_at
    open_correction = _open_correction(incident)
    status = handoff_status(incident)
    if status == "unknown":
        # Handed over before the versions were stored: the fingerprint tells.
        status = "same" if incident.kp_front_handoff_fingerprint == _digest(alarm) else "changed"
    return KpFrontPreview(
        alarm=alarm,
        fingerprint=fingerprint,
        source_priority=incident.priority,
        alarm_time_known=time_known,
        sent=status,
        handed_at=incident.kp_front_handoff_at,
        previous=open_correction if open_correction and open_correction.address != alarm.address else previous,
        # KP Front offers a new address, never an empty one. A mark carried in by a merge is
        # another card's Einsatz: under this card's reference KP Front would open a second one.
        correction=previous is not None
        and previous.source_id == str(incident.id)
        and bool(alarm.address)
        and (open_correction is not None or previous.address != alarm.address),
        meldung=(incident.description or "").strip(),
        read_also=_read_also(incident, alarm),
    )


class FirstSend(NamedTuple):
    """The send of a card without a hand-over mark (`_first_send`)."""

    alarm: KpFrontAlarm
    #: `KpFrontPreview.alarm_time_known`.
    time_known: bool
    #: The upstream pair that goes on the wire: the alarm's, or the reference of another open send.
    lookup: tuple[str, str] | tuple[None, None]


async def _first_send(db: AsyncSession, incident: Incident) -> FirstSend:
    """What a card KP Front has not confirmed sends: the card as it is, under the reference of the
    send still open on it or on a card merged into it, else under its own.

    The upstream pair is always that of the cards as they are now: an alarm that «Trennen» took out
    since would lead KP Front to that alarm's Einsatz.

    Several open sends in one card: one POST settles them all. It goes under the reference of one,
    and its upstream pair names another – that one's alarm, or its reference where it has none. KP
    Front looks for both before it opens anything. The other sends
    stay open on their own cards and count again only after «Trennen». An extra Einsatz stays possible
    where a POST cannot name the send that arrived: beside a third identity (another open send, or an
    alarm that belongs to neither), and when the second one came from an alarm of the generic webhook
    – KP Front finds an Einsatz by the alarm it was handed over with only for Divera.
    """
    started_at = await alarm_started_at(db, incident)
    pair = await upstream(db, incident)
    alarm = alarm_payload(incident, pair, started_at=started_at)
    if incident.kp_front_handoff_at is not None:
        return FirstSend(alarm, started_at is not None, pair)
    cards = await db.scalars(
        select(Incident)
        .where(
            Incident.id.in_([incident.id, *await merged_into_ids(db, incident.id)]),
            Incident.kp_front_handoff_at.is_(None),
        )
        .order_by(Incident.created_at, Incident.id)
    )
    sends = []
    for card in cards:
        if card.kp_front_handoff_started:
            noted = KpFrontAlarm.model_validate(card.kp_front_handoff_started)
            its_pair = await upstream(db, card)
            # Every try named the alarm it still has: KP Front finds it by that alarm too.
            by_alarm = its_pair != (None, None) and its_pair == _upstream_of(noted)
            sends.append((noted.source_id, its_pair if by_alarm else None, card.created_at))
    if not sends:
        return FirstSend(alarm, started_at is not None, pair)
    # A send that only its reference finds goes first.
    first = min(sends, key=lambda send: (send[1] is not None, send[0] != alarm.source_id))
    others = [send for send in sends if send is not first]
    pair = next((its_pair for _, its_pair, _ in others if its_pair), pair)
    alarm = alarm.model_copy(
        update={
            "source_id": first[0],
            "upstream_source": pair[0],
            "upstream_id": pair[1],
            # Without an alarm time, when the card under that reference was typed in.
            "started_at": started_at or first[2],
        }
    )
    lookup = (SOURCE, others[0][0]) if others and pair == (None, None) else pair
    return FirstSend(alarm, started_at is not None, lookup)


def _upstream_of(alarm: KpFrontAlarm) -> tuple[str, str] | tuple[None, None]:
    if alarm.upstream_source and alarm.upstream_id:
        return alarm.upstream_source, alarm.upstream_id
    return None, None


def _read_also(incident: Incident, alarm: KpFrontAlarm) -> list[ReadAlso]:
    """What differs from the version KP Front opened – not from the last one sent: of a correction it
    takes only the address. All three where that version is unknown, or where KP Front heard
    another one by radio since, also when that no longer counts (`_forget_radio_version`). A title
    that is the place in both versions is said with it."""
    fields: list[ReadAlso] = ["title", "type", "priority"]
    if incident.kp_front_handoff_sent is None or incident.kp_front_radio_at is not None:
        return fields
    opened = KpFrontAlarm.model_validate(incident.kp_front_handoff_sent)
    if alarm.title == alarm.address and opened.title == opened.address:
        fields.remove("title")
    return [field for field in fields if getattr(opened, field) != getattr(alarm, field)]


def _digest(alarm: KpFrontAlarm) -> str:
    """The stored fingerprint of a version (`kp_front_handoff_fingerprint`)."""
    return hashlib.sha256(alarm.model_dump_json().encode()).hexdigest()


def _last_sent(incident: Incident) -> KpFrontAlarm | None:
    """The version KP Front answered last, confirmed or not, when this system knows it."""
    stored = incident.kp_front_handoff_unconfirmed or incident.kp_front_handoff_sent
    if incident.kp_front_handoff_at is None or stored is None:
        return None
    return KpFrontAlarm.model_validate(stored)


def _open_correction(incident: Incident) -> KpFrontAlarm | None:
    """The correction KP Front has not answered: its crew may see that address on offer. None for a
    mark a merge carried in – an open send of such a card is its own first one (`_first_send`)."""
    answered = _last_sent(incident)
    if answered is None or answered.source_id != str(incident.id) or incident.kp_front_handoff_started is None:
        return None
    return KpFrontAlarm.model_validate(incident.kp_front_handoff_started)


def _settles(answered: KpFrontAlarm, card: Incident) -> bool:
    """Whether the answer to `answered` settles the open send of the card: the note has its content,
    not that of another send since. The pair does not count (`_post_noted` can leave it out)."""
    if card.kp_front_handoff_started is None:
        return False
    no_pair = {"upstream_source": None, "upstream_id": None}
    noted = KpFrontAlarm.model_validate(card.kp_front_handoff_started)
    return noted.model_copy(update=no_pair) == answered.model_copy(update=no_pair)


def _as_sent(incident: Incident, previous: KpFrontAlarm) -> KpFrontAlarm:
    """The card as an alarm now, with the reference, alarm time and upstream pair of the version sent."""
    alarm = alarm_payload(incident, _upstream_of(previous), started_at=previous.started_at)
    return alarm.model_copy(update={"source_id": previous.source_id})


def _as_read(incident: Incident) -> str:
    """The fingerprint of what the card says now, for `mark_radio`: the same for the same card
    whichever version went to KP Front, and under whichever card's reference."""
    previous = _last_sent(incident)
    alarm = _as_sent(incident, previous) if previous else alarm_payload(incident)
    return _digest(alarm.model_copy(update={"source_id": str(incident.id)}))


def handoff_status(incident: Incident) -> KpFrontStatus | None:
    """How the card stands to KP Front, for the board's chip (mock pick 18 A) and the confirm;
    None before a hand-over. Read without a query: the alarm time and upstream pair come from the
    version sent, so only what the card itself says counts (place, pin, Meldung, title,
    Einsatzart, Priorität, number)."""
    if incident.kp_front_handoff_at is None:
        return None
    if incident.kp_front_radio_fingerprint is not None:
        # What KP Front heard last counts, also when the card went back to the version sent.
        return "radio" if incident.kp_front_radio_fingerprint == _as_read(incident) else "changed"
    previous = _last_sent(incident)
    if previous is None:
        # Marked before the versions were stored: a fingerprint says that KP Front opened it.
        return "unconfirmed" if incident.kp_front_handoff_fingerprint is None else "unknown"
    if _open_correction(incident) is not None or _as_sent(incident, previous) != previous:
        return "changed"
    if incident.kp_front_handoff_unconfirmed is None:
        # Not `same` once KP Front heard a version by radio, also when that was taken back.
        return "same" if incident.kp_front_radio_at is None else "changed"
    return "unconfirmed" if incident.kp_front_handoff_sent is None else "correction_unconfirmed"


def alarm_sent_at(emergency: DiveraEmergency) -> datetime | None:
    """When the alarm went out, as its sender said, in UTC: `started_at` (the generic intake;
    without an offset it is station time) or Divera's `ts_create` (Unix seconds). None when the
    sender gave neither, or a value no clock reads – the card's creation then stands in. A
    station time the clock change skips or repeats (29.03. 02:30, 25.10. 02:30) is no time
    either: it names no instant, or two."""
    raw = emergency.raw_payload_json or {}
    started = raw.get("started_at")
    if isinstance(started, str):
        with contextlib.suppress(ValueError, OverflowError):
            parsed = datetime.fromisoformat(started)
            if parsed.tzinfo is None:
                first, second = parsed.replace(tzinfo=LOCAL_TZ), parsed.replace(tzinfo=LOCAL_TZ, fold=1)
                if first.utcoffset() != second.utcoffset():
                    return None
                parsed = first
            return parsed.astimezone(UTC)
    created = raw.get("ts_create")
    if isinstance(created, int | float) and created > 0:
        # A millisecond stamp is past the year 9999 and raises: no time, not a 500.
        with contextlib.suppress(ValueError, OverflowError, OSError):
            return datetime.fromtimestamp(created, UTC)
    return None


async def alarm_started_at(db: AsyncSession, incident: Incident) -> datetime | None:
    """The alarm time of the alarm(s) this Einsatz came from – its own, or one merged into it –
    the earliest when several. None for a card typed in here (Astra hunt 2026-12-12,
    kp-rueck-X3: the hand-over sent the card's creation as the alarm time)."""
    times = [time for alarm in await _alarms(db, incident) if (time := alarm_sent_at(alarm)) is not None]
    return min(times) if times else None


async def _alarms(db: AsyncSession, incident: Incident) -> list[DiveraEmergency]:
    """The pool alarms this Einsatz came from: its own, and those of the cards merged into it."""
    cards = [incident.id, *await merged_into_ids(db, incident.id)]
    # By the card's link, and by the alarm each card names (`source`, `source_ref`): attaching
    # the alarm to another Ereignis moves the link, but this card still came from that alarm.
    # The raw pair, not `_pair`: KP Front's limits decide what goes upstream, not which alarm
    # this card came from. An alarm sent without an id names none – the link is all there is.
    reports = await db.scalars(select(Incident).where(Incident.id.in_(cards)))
    pairs = [(report.source, report.source_ref) for report in reports if report.source_ref]
    named = tuple_(DiveraEmergency.source, DiveraEmergency.source_id).in_(pairs) if pairs else None
    linked = DiveraEmergency.created_incident_id.in_(cards)
    alarms = await db.scalars(select(DiveraEmergency).where(or_(linked, named) if named is not None else linked))
    return list(alarms)


async def _from_exercise(db: AsyncSession, incident: Incident) -> bool:
    """Whether the Übungssteuerung made or played this card, or one merged into it: through a pool
    alarm, or straight onto the board, where only the bell's message names the card."""
    if any(alarm.is_training for alarm in await _alarms(db, incident)):
        return True
    played = select(Notification.id).where(
        Notification.type == "training_emergency",
        Notification.incident_id.in_([incident.id, *await merged_into_ids(db, incident.id)]),
    )
    return await db.scalar(played.limit(1)) is not None


#: Typed in here, through the public form, or reported from /feld: no alarm upstream that
#: KP Front could hold.
_NOT_UPSTREAM = frozenset({"operator", "intake", "feld"})
#: KP Front's limits on the pair (its AlarmIn): a slug of ≤16 characters, an id of ≤128.
_UPSTREAM_SOURCE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,15}$")
_UPSTREAM_ID_MAX = 128


def _pair(incident: Incident) -> tuple[str, str] | tuple[None, None]:
    """One card's alarm as KP Front's intake takes it, or (None, None).

    A card made from a pool alarm carries its sender and the sender's id (`source`,
    `source_ref`; services/alarm_attach.py). A pair the intake would refuse goes as neither: the
    hand-over then opens an Einsatz as before instead of failing.
    """
    source, ref = incident.source, (incident.source_ref or "").strip()
    if source in _NOT_UPSTREAM or not ref or len(ref) > _UPSTREAM_ID_MAX or not _UPSTREAM_SOURCE.fullmatch(source):
        return None, None
    return source, ref


async def upstream(db: AsyncSession, incident: Incident) -> tuple[str, str] | tuple[None, None]:
    """The alarm this Einsatz came from: its own, else the one alarm merged into it.

    A card typed in from a phone call often gets its Divera alarm merged in afterwards
    (services/duplicates.py): the report keeps the alarm's identity, the card does not. Every
    card merged in counts, along a chain too (A into B, B into this one). Two different alarms
    merged in name no single one – then neither goes, and KP Front opens an Einsatz as before.
    """
    own = _pair(incident)
    if own != (None, None):
        return own
    merged = await merged_into_ids(db, incident.id)
    reports = await db.scalars(select(Incident).where(Incident.id.in_(merged)))
    pairs = {pair for report in reports if (pair := _pair(report)) != (None, None)}
    return pairs.pop() if len(pairs) == 1 else (None, None)


def alarm_payload(
    incident: Incident,
    alarm: tuple[str, str] | tuple[None, None] = (None, None),
    *,
    started_at: datetime | None = None,
) -> KpFrontAlarm:
    """The alarm KP Front gets for this Einsatz, read while the session is open; `alarm` is
    the `upstream` pair, `started_at` the alarm time (`alarm_started_at`) – the card's creation
    stands in for a card typed in here, where the call reached the KP."""
    reference = f"Übergeben von KP Rück · Einsatz {incident.number}" if incident.number else "Übergeben von KP Rück"
    meldung = (incident.description or "").strip()
    text = f"{meldung}\n\n{reference}" if meldung else reference
    if len(text) > _TEXT_MAX:
        # The reference survives; the Meldung is cut.
        text = f"{meldung[: _TEXT_MAX - len(reference) - 3]}…\n\n{reference}"
    address = (incident.location_address or "").strip()
    lat, lng = incident.location_lat, incident.location_lng
    # Both or neither: KP Front places the Einsatz on its map only with a full pair.
    coordinates = (float(lat), float(lng)) if lat is not None and lng is not None else (None, None)
    upstream_source, upstream_id = alarm
    return KpFrontAlarm(
        source=SOURCE,
        source_id=str(incident.id),
        title=(incident.title or "").strip() or address or reference,
        text=text,
        address=address[:_ADDRESS_MAX] or None,
        lat=coordinates[0],
        lng=coordinates[1],
        type=TYPE_LABELS.get(incident.type, incident.type),
        priority="HIGH" if incident.priority == "high" else "LOW",
        started_at=started_at or incident.created_at,
        number=str(incident.number) if incident.number else None,
        upstream_source=upstream_source,
        upstream_id=upstream_id,
    )


class KpFrontAnswer(BaseModel):
    """KP Front's confirmation (its schemas.py · AlarmOut)."""

    incident_id: uuid.UUID
    created: bool


def _client() -> httpx.AsyncClient:
    """The HTTP client for one send. Tests replace it with a MockTransport client.

    No redirects: a redirected POST loses its body, and a 3xx is no confirmation. No proxy from
    the environment (`trust_env`): the secret goes to the configured address and nowhere else.
    """
    return httpx.AsyncClient(timeout=TIMEOUT_SECONDS, follow_redirects=False, trust_env=False)


class NothingOpenedError(DomainError):
    """KP Front refused the send with a definite 4xx: it opened nothing from it."""


async def post_alarm(alarm: KpFrontAlarm) -> KpFrontAnswer:
    """POST the alarm to KP Front and return its confirmation, or raise the coded 502."""
    try:
        async with asyncio.timeout(TIMEOUT_SECONDS), _client() as client:
            response = await client.post(
                settings.kp_front_alarm_url.strip(),
                json=alarm.model_dump(mode="json"),
                headers={"X-Webhook-Secret": settings.kp_front_alarm_secret.strip()},
            )
    except (httpx.HTTPError, TimeoutError) as exc:
        raise DomainError(ErrorCode.KP_FRONT_UNREACHABLE, UNANSWERED, status_code=502) from exc
    if response.status_code in (401, 403):
        raise NothingOpenedError(
            ErrorCode.KP_FRONT_REFUSED,
            "KP Front lehnt das Secret ab (KP_FRONT_ALARM_SECRET). Nichts übergeben.",
            status_code=502,
        )
    if response.status_code >= 500:
        raise DomainError(ErrorCode.KP_FRONT_UNREACHABLE, UNANSWERED, status_code=502)
    if response.status_code not in (200, 201):
        # 408 is a timeout, a 3xx an answer from somewhere on the way: neither says what KP Front did.
        definite = 400 <= response.status_code < 500 and response.status_code != 408
        raise (NothingOpenedError if definite else DomainError)(
            ErrorCode.KP_FRONT_REJECTED,
            f"KP Front hat den Einsatz nicht angenommen (HTTP {response.status_code}).",
            status_code=502,
        )
    try:
        return KpFrontAnswer.model_validate_json(response.content)
    except ValidationError as exc:
        # A success we cannot read: KP Front may well have the Einsatz – a retry settles it.
        raise DomainError(ErrorCode.KP_FRONT_UNREACHABLE, UNANSWERED, status_code=502) from exc


class HandedOver(NamedTuple):
    """What `hand_over` did: the Einsatz (marked) and KP Front's answer."""

    incident: Incident
    #: True: KP Front opened the Einsatz now. False: it had it already – an earlier send whose
    #: answer was lost, the other system's, or the Einsatz holding the alarm this one came from
    #: – and keeps THAT version, not this one. None: the
    #: card was marked before; nothing was sent.
    created: bool | None
    #: The send went to a marked card as a correction of its address (`KpFrontPreview.correction`).
    #: KP Front does not confirm it.
    corrected: bool = False


async def _marked_kp_front_incident(db: AsyncSession, incident_id: uuid.UUID) -> str | None:
    """The KP Front Einsatz the hand-over mark names (its audit row, written with the mark)."""
    changes = await db.scalar(
        select(AuditLog.changes_json)
        .where(AuditLog.resource_id == incident_id, AuditLog.action_type == AUDIT_ACTION)
        .order_by(AuditLog.timestamp.desc())
        .limit(1)
    )
    value = (changes or {}).get("kp_front_incident_id")
    return str(value) if value is not None else None


async def _record_correction(
    db: AsyncSession, locked: Incident, now: KpFrontPreview, answer: KpFrontAnswer, user: User, request: Request
) -> HandedOver:
    """Store a correction KP Front answered with its existing Einsatz, under the card's lock.

    Not confirmed: the version KP Front opened and the hand-over time stay as they are. Two desks at
    once: the same correction writes one Verlauf line; of two different ones the last answer is
    kept – when that is not the card's address, the card says «seither geändert» and offers it again.
    """
    settled = _settles(now.alarm, locked)
    if settled:
        locked.kp_front_handoff_started = None
    # Settled with the version answered last: it withdrew a correction whose answer was lost.
    if settled or _last_sent(locked) != now.alarm:
        locked.kp_front_handoff_unconfirmed = now.alarm.model_dump(mode="json")
        if locked.kp_front_radio_fingerprint != _digest(now.alarm):
            # KP Front has now been sent something else than it heard by radio.
            _forget_radio_version(locked)
        await log_action(
            db=db,
            action_type=AUDIT_ACTION,
            resource_type="incident",
            resource_id=locked.id,
            user=user,
            changes={
                "kp_front_incident_id": str(answer.incident_id),
                "created": False,
                "correction": {"from": now.previous.address if now.previous else None, "to": now.alarm.address},
            },
            request=request,
        )
    return HandedOver(locked, False, corrected=True)


def _forget_radio_version(incident: Incident) -> None:
    """The version read out no longer counts: another one was sent, or «Zurücknehmen». The time
    stays: KP Front may still have the title, Einsatzart or Priorität it heard then (`_read_also`)."""
    incident.kp_front_radio_fingerprint = None


async def mark_radio(
    db: AsyncSession, incident_id: uuid.UUID, fingerprint: str, user: User, request: Request
) -> Incident | None:
    """«Per Funk abgeglichen»: the KP read the card out and KP Front has it now. Returns the
    Einsatz, or None when it does not exist. Works also where the hand-over is off: nothing is sent.

    ``fingerprint``: the one of the `preview` the operator read from; another one means the card
    changed meanwhile – 409 `kp_front_changed`, nothing marked. Two desks at once write one line.
    """
    incident = await lock_incident(db, incident_id)
    if incident is None or incident.deleted_at is not None:
        return None
    if incident.kp_front_handoff_at is None:
        raise DomainError(ErrorCode.KP_FRONT_CHANGED, "Dieser Einsatz ging nicht an KP Front.")
    if (await preview(db, incident)).fingerprint != fingerprint:
        raise DomainError(
            ErrorCode.KP_FRONT_CHANGED,
            "Der Einsatz wurde inzwischen geändert – die neue Fassung am Funk vorlesen.",
        )
    if handoff_status(incident) != "radio":
        incident.kp_front_radio_at = datetime.now(UTC)
        incident.kp_front_radio_fingerprint = _as_read(incident)
        await _log_radio(db, incident, RADIO_ACTION, user, request)
    return incident


async def clear_radio(db: AsyncSession, incident_id: uuid.UUID, user: User, request: Request) -> Incident | None:
    """«Zurücknehmen»: the card says again how the last send stands. None when it does not exist."""
    incident = await lock_incident(db, incident_id)
    if incident is None or incident.deleted_at is not None:
        return None
    if incident.kp_front_radio_fingerprint is not None:
        _forget_radio_version(incident)
        await _log_radio(db, incident, RADIO_UNDONE_ACTION, user, request)
    return incident


async def _log_radio(db: AsyncSession, incident: Incident, action: str, user: User, request: Request) -> None:
    """The audit row; the journal hook writes the Verlauf line from it."""
    await log_action(
        db=db, action_type=action, resource_type="incident", resource_id=incident.id, user=user, request=request
    )


def carry_mark(source: Incident | None, target: Incident) -> None:
    """Put the hand-over mark of `source` on `target`, or take the mark off (None)."""
    target.kp_front_handoff_at = source.kp_front_handoff_at if source else None
    target.kp_front_handoff_fingerprint = source.kp_front_handoff_fingerprint if source else None
    target.kp_front_handoff_sent = source.kp_front_handoff_sent if source else None
    target.kp_front_handoff_unconfirmed = source.kp_front_handoff_unconfirmed if source else None
    target.kp_front_radio_at = source.kp_front_radio_at if source else None
    target.kp_front_radio_fingerprint = source.kp_front_radio_fingerprint if source else None


async def _handed_over_itself(db: AsyncSession, card: Incident) -> bool:
    """True when the card's mark is its own: its Verlauf line says so. A carried mark has none."""
    line = await db.scalar(
        select(JournalEntry.id)
        .where(JournalEntry.incident_id == card.id, JournalEntry.data["action"].astext == AUDIT_ACTION)
        .limit(1)
    )
    return line is not None


async def mark_from_merged(db: AsyncSession, target: Incident, *, leaving_id: uuid.UUID) -> None:
    """«Trennen» of `leaving_id` from `target`: the mark a merge carried in goes with it.

    A card handed over itself keeps its mark – its Verlauf line says so (the journal is kept and
    goes with a standby sync; the audit row may be swept or stay on the other system). Any other
    card's mark came from the cards merged into it (``duplicates.merge_report``): it takes the
    earliest one still merged in, or none.
    """
    if await _handed_over_itself(db, target):
        return
    source = await db.scalar(
        select(Incident)
        .where(
            Incident.merged_into_id == target.id,
            Incident.id != leaving_id,
            Incident.kp_front_handoff_at.is_not(None),
        )
        .order_by(Incident.kp_front_handoff_at)
        .limit(1)
    )
    if source is not None and source.kp_front_handoff_at == target.kp_front_handoff_at:
        # The hand-over it carries stays attached: a «per Funk abgeglichen» said on it since stays too.
        return
    carry_mark(source, target)


async def _lock_cards(
    db: AsyncSession, read_ids: Callable[[], Awaitable[list[uuid.UUID]]]
) -> tuple[list[uuid.UUID], dict[uuid.UUID, Incident]]:
    """Row-lock the cards `read_ids` names, in id order (crud/locking.py), so no merge or «Trennen»
    changes them until the commit. Which cards belong together is read before their locks: when it
    changed until they were held, the locks go back and it starts over."""
    for _ in range(MAX_HOPS):
        ids = await read_ids()
        savepoint = await db.begin_nested()
        cards = {i: card for i in sorted(ids) if (card := await lock_incident(db, i)) is not None}
        if await read_ids() == ids:
            await savepoint.commit()  # RELEASE SAVEPOINT – the locks stay with the transaction
            return ids, cards
        await savepoint.rollback()
    raise RuntimeError("The merges of a card kept changing while locking; giving up")


async def _lock_with_merged(db: AsyncSession, incident_id: uuid.UUID) -> dict[uuid.UUID, Incident]:
    """Lock the card and every card merged into it: their open sends are its own (`_first_send`)."""

    async def read_ids() -> list[uuid.UUID]:
        return [incident_id, *sorted(await merged_into_ids(db, incident_id))]

    return (await _lock_cards(db, read_ids))[1]


async def _lock_survivors(db: AsyncSession, incident_id: uuid.UUID) -> list[Incident]:
    """Lock the card and the cards it was merged into, along the chain; the last one is on the board."""

    async def read_ids() -> list[uuid.UUID]:
        ids = [incident_id]
        while len(ids) <= MAX_HOPS:
            following = await db.scalar(select(Incident.merged_into_id).where(Incident.id == ids[-1]))
            if following is None:
                break
            ids.append(following)
        return ids

    ids, cards = await _lock_cards(db, read_ids)
    return [cards[i] for i in ids if i in cards]


async def _note_started(db: AsyncSession, card: Incident, started: dict[str, Any] | None, *, radio: str | None) -> None:
    """Write the open send of a card, and the version KP Front heard by radio. `updated_at` stays:
    the board shows what changes here only with the next edit or answer, and both stamp it."""
    await db.execute(
        update(Incident)
        .where(Incident.id == card.id)
        .values(
            kp_front_handoff_started=null() if started is None else started,
            kp_front_radio_fingerprint=radio,
            updated_at=Incident.updated_at,
        )
        .execution_options(synchronize_session=False)
    )
    set_committed_value(card, "kp_front_handoff_started", started)
    set_committed_value(card, "kp_front_radio_fingerprint", radio)


async def _post_noted(db: AsyncSession, card: Incident, alarm: KpFrontAlarm, wire: KpFrontAlarm) -> KpFrontAnswer:
    """POST `wire` (`alarm` with its `FirstSend.lookup`) with the open send noted on `card`, the one
    the alarm names, committed before anything leaves.

    The note keeps an upstream pair only while every try named the same one: an Einsatz opened
    without it is found by the card's reference alone (`_first_send`).
    A definite refusal puts back what stood there before: this try opened nothing, an earlier lost
    one may have. Not when another desk's try was noted since – that one is still out.

    What KP Front heard by radio before counts no longer once a send says something else; a refusal
    puts that back too.
    """
    before, attempt = card.kp_front_handoff_started, uuid.uuid4().hex
    radio = card.kp_front_radio_fingerprint
    noted = {**alarm.model_dump(mode="json"), "attempt": attempt}
    if before is not None and _upstream_of(KpFrontAlarm.model_validate(before)) != _upstream_of(alarm):
        noted |= {"upstream_source": None, "upstream_id": None}
    await _note_started(db, card, noted, radio=radio if radio == _digest(alarm) else None)
    await db.commit()
    try:
        return await post_alarm(wire)
    except NothingOpenedError:
        locked = await lock_incident(db, card.id)
        if locked is not None and (locked.kp_front_handoff_started or {}).get("attempt") == attempt:
            await _note_started(db, locked, before, radio=locked.kp_front_radio_fingerprint or radio)
        # The refusal goes on to the board, and with it the rollback of this request.
        await db.commit()
        raise


def _carry_up(cards: list[Incident], marked_before: datetime | None) -> None:
    """Put what an answer changed on the first card on the cards it was merged into, as the merge
    would have: a card with a hand-over of its own keeps it. `marked_before`: the first card's mark
    before the answer; a card that carries it follows. What was said by radio on it stays."""
    first, *survivors = cards
    for card in survivors:
        if card.kp_front_handoff_at not in (None, marked_before):
            continue
        same_mark = card.kp_front_handoff_at is not None and first.kp_front_handoff_at == marked_before
        radio = (card.kp_front_radio_at, card.kp_front_radio_fingerprint)
        carry_mark(first, card)
        if same_mark:
            card.kp_front_radio_at, card.kp_front_radio_fingerprint = radio


async def hand_over(
    db: AsyncSession, incident_id: uuid.UUID, fingerprint: str, user: User, request: Request
) -> HandedOver | None:
    """Hand the Einsatz to KP Front: refuse where it is off, send, then mark it once.

    ``fingerprint``: the one of the `preview` the operator confirmed; another one means the
    Einsatz changed since – 409 `kp_front_changed`, nothing sent. Returns the Einsatz (marked)
    with KP Front's answer, or None when it does not exist. An Einsatz already marked goes again
    only as a correction of its address; otherwise it is returned without a send. A card merged
    into another one while its send was out is answered with that one. Commits the request's
    transaction before the send, so no pooled connection waits for KP Front.
    """
    state = handoff_state()
    if state == "demo":
        raise DomainError(ErrorCode.KP_FRONT_OFF, "Im Demo wird nichts an KP Front übergeben.", status_code=403)
    if state == "off":
        raise DomainError(
            ErrorCode.KP_FRONT_NOT_CONFIGURED,
            "Keine KP-Front-Anbindung konfiguriert (KP_FRONT_ALARM_URL, KP_FRONT_ALARM_SECRET).",
            status_code=400,
        )
    if state == "blocked":
        raise DomainError(ErrorCode.KP_FRONT_OFF, blocked_reason("handoff") or "", status_code=403)

    # Locked until the send is noted: a merge comes before it and is in the preview, or finds the note.
    cards = await _lock_with_merged(db, incident_id)
    incident = cards.get(incident_id)
    if incident is None or incident.deleted_at is not None:
        return None
    if incident.kp_front_handoff_at is not None and _last_sent(incident) is None:
        return HandedOver(incident, None)
    event = await db.get(Event, incident.event_id)
    # The card counts too: the flag of the Ereignis can change after the exercise made its cards.
    if (event is not None and event.training_flag) or await _from_exercise(db, incident):
        raise DomainError(ErrorCode.KP_FRONT_OFF, "In einer Übung wird nichts an KP Front übergeben.", status_code=403)
    if not (await system_leads(db))(incident.event_id):
        raise DomainError(
            ErrorCode.KP_FRONT_NOT_LEADING,
            "Dieses Ereignis wird auf dem anderen System geführt – dort an KP Front übergeben.",
        )
    now = await preview(db, incident)
    # A marked card goes again only as a correction of its address; anything else is said by
    # radio, and the second click – or the retry of a send whose answer was lost – stays a no-op.
    if incident.kp_front_handoff_at is not None and not now.correction:
        return HandedOver(incident, None)
    if now.fingerprint != fingerprint:
        raise DomainError(
            ErrorCode.KP_FRONT_CHANGED,
            "Der Einsatz wurde inzwischen geändert – die neue Fassung prüfen, dann nochmals senden.",
        )

    # `_post_noted` commits and hands the pooled connection back before it talks to KP Front (up to
    # TIMEOUT_SECONDS): a slow front post must not leave the board without connections.
    # `expire_on_commit=False` keeps the loaded rows usable.
    sent_for = uuid.UUID(now.alarm.source_id)
    if now.correction:
        answer = await _post_noted(db, incident, now.alarm, now.alarm)
    else:
        lookup_source, lookup_id = (await _first_send(db, incident)).lookup
        wire = now.alarm.model_copy(update={"upstream_source": lookup_source, "upstream_id": lookup_id})
        answer = await _post_noted(db, cards[sent_for], now.alarm, wire)

    survivors = await _lock_survivors(db, sent_for)
    if not survivors:
        return None
    marked_before = survivors[0].kp_front_handoff_at
    handed = await _record_answer(db, survivors[0], now, answer, user, request)
    _carry_up(survivors, marked_before)
    return handed._replace(incident=survivors[-1])


async def _record_answer(
    db: AsyncSession, locked: Incident, now: KpFrontPreview, answer: KpFrontAnswer, user: User, request: Request
) -> HandedOver:
    """Mark the card the send went for with KP Front's answer, under its lock."""
    if now.correction and not answer.created:
        return await _record_correction(db, locked, now, answer, user, request)
    if _settles(now.alarm, locked):
        locked.kp_front_handoff_started = None
    version = now.alarm.model_dump(mode="json")
    if locked.kp_front_handoff_at is not None and not now.correction and await _handed_over_itself(db, locked):
        # Another desk's send marked it while this one was out. KP Front opened the Einsatz from
        # THIS payload (`created`) – its version, even if the other answer named none, but only
        # when it is the Einsatz the mark names: a different payload (an alarm merged in between)
        # can resolve to another Einsatz in KP Front (Sol review).
        if (
            answer.created
            and locked.kp_front_handoff_sent is None
            and await _marked_kp_front_incident(db, locked.id) == str(answer.incident_id)
        ):
            locked.kp_front_handoff_fingerprint = _digest(now.alarm)
            locked.kp_front_handoff_sent = version
            if locked.kp_front_handoff_unconfirmed == version:
                locked.kp_front_handoff_unconfirmed = None
        return HandedOver(locked, answer.created)
    # The first hand-over, also under a mark a merge carried in: «Trennen» takes that one away and
    # leaves the card its own. Or a correction KP Front opened a new Einsatz from, because it had
    # deleted its own: a hand-over like the first (Sol review #503 S2).
    locked.kp_front_handoff_at = datetime.now(UTC)
    locked.kp_front_handoff_fingerprint = _digest(now.alarm) if answer.created else None
    locked.kp_front_handoff_sent = version if answer.created else None
    locked.kp_front_handoff_unconfirmed = None if answer.created else version
    # KP Front opened its Einsatz just now: it heard nothing about it by radio yet.
    locked.kp_front_radio_at = None
    locked.kp_front_radio_fingerprint = None
    # Flushes the mark with it; the journal hook writes the Verlauf line from this row.
    await log_action(
        db=db,
        action_type=AUDIT_ACTION,
        resource_type="incident",
        resource_id=locked.id,
        user=user,
        changes={"kp_front_incident_id": str(answer.incident_id), "created": answer.created},
        request=request,
    )
    return HandedOver(locked, answer.created)
