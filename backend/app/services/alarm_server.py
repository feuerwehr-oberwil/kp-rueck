"""KP Alarm, the station's own alarm server, as KP Rück reads and asks it (docs/ALARM-INTEGRATIONS.md).

KP Rück is one of its consumers: it reads who is coming and it can order an alarm by hand
(``alerting/kp_alarm.py``). It holds no phones, no push and nobody of that server. Off until
``ALARM_SERVER_URL`` and ``ALARM_SERVER_KEY`` are set.

* **An alarm is found by its number alone**, never by title or time: the number the alerting
  system gave both apps (``number_of``).
* **Only a live, open alarm speaks.** In a trial run (``shadow``) no phone rang, so its «nobody
  answered» says nothing and must not hide the answers people gave in Divera.
* **People are matched by an id that both know** (provider + external id), never by name.
* An error never carries the address, the key or a word of the other server: the board and the log say our own
  sentence for its ``code``.
"""

import asyncio
import logging
import time
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Literal
from urllib.parse import quote, urlsplit
from uuid import UUID

import httpx
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import models
from ..config import settings

logger = logging.getLogger(__name__)

Mode = Literal["off", "shadow", "live"]
Problem = Literal["unreachable", "refused"]
#: Its refusals after which nothing went out (``unknown`` is not one of them).
NOTHING_SENT = {
    "crew_sender_mode",
    "crew_other_target",
    "unknown_target",
    "nobody",
    "invalid",
    "not_sent",
    "sending_off",
    "key_wrong",
    "right_missing",
    "no_consumer",
}

READ_SECONDS = 5.0
DISPATCH_SECONDS = 15.0
#: Every open board asks every few seconds; the server hears one question per alarm in this time.
ANSWERS_FRESH_SECONDS = 5.0
#: An Ereignis can hold dozens of alarms.
_AT_ONCE = asyncio.Semaphore(5)
#: The server refuses a longer number.
_MAX_NUMBER = 120


class AlarmServerError(Exception):
    """``unreachable``: no answer. ``refused``: it, or something else at that address, said no.

    ⚠️ ``maybe_sent``: the request left and no answer of the server's own says that nothing went out. A page of a
    proxy, also a «200» or a «503», proves nothing."""

    def __init__(self, problem: Problem, status: int = 0, *, code: str | None = None, maybe_sent: bool = True) -> None:
        super().__init__(problem)
        self.problem, self.status, self.code, self.maybe_sent = problem, status, code, maybe_sent


class ExternalId(BaseModel):
    provider: str
    external_id: str


class Counts(BaseModel):
    coming: int = 0
    not_coming: int = 0
    open: int = 0


class AnsweredPerson(BaseModel):
    person_id: str
    answer: str | None = None
    identities: list[ExternalId] = Field(default_factory=list)


class Answers(BaseModel):
    kind: str
    mode: Mode
    open: bool
    counts: Counts
    #: None = the key may not see names
    people: list[AnsweredPerson] | None = None


class Dispatched(BaseModel):
    alarm_id: str
    mode: Mode
    phones: int
    without_phone: int
    not_on_list: int = 0
    unknown: list[ExternalId] = Field(default_factory=list)
    repeated: bool = False


class _State(BaseModel):
    mode: Mode
    #: what our key may do; None = this server does not tell
    rights: list[str] | None = None


def configured() -> bool:
    return bool(settings.alarm_server_url.strip() and settings.alarm_server_key.strip())


def secure(url: str) -> bool:
    """The key travels over https only; plain http to this machine is for a test."""
    parts = urlsplit(url)
    return parts.scheme == "https" or (parts.scheme == "http" and parts.hostname in ("localhost", "127.0.0.1", "::1"))


async def _call(method: str, path: str, *, json: dict[str, Any] | None = None, seconds: float = READ_SECONDS) -> Any:
    url = settings.alarm_server_url.strip().rstrip("/") + "/api/station" + path
    if not secure(url):
        raise AlarmServerError("unreachable", maybe_sent=False)
    headers = {"Authorization": f"Bearer {settings.alarm_server_key.strip()}"}
    try:
        async with asyncio.timeout(seconds), httpx.AsyncClient(timeout=seconds) as client:
            answer = await client.request(method, url, json=json, headers=headers)
    except (httpx.ConnectError, httpx.ConnectTimeout, httpx.InvalidURL, httpx.UnsupportedProtocol) as e:
        logger.warning("Alarm server: no connection (%s)", type(e).__name__)
        raise AlarmServerError("unreachable", maybe_sent=False) from None
    except (httpx.HTTPError, TimeoutError, ValueError) as e:
        logger.warning("Alarm server: no answer (%s)", type(e).__name__)
        raise AlarmServerError("unreachable") from None
    try:
        body = answer.json()
    except ValueError:
        body = None
    if answer.is_success and body is not None:
        return body
    logger.warning("Alarm server: HTTP %s", answer.status_code)
    detail = body.get("detail") if isinstance(body, dict) else None
    code = detail.get("code") if isinstance(detail, dict) else None
    if isinstance(code, str) and code in NOTHING_SENT:
        raise AlarmServerError("refused", answer.status_code, code=code, maybe_sent=False)
    raise AlarmServerError("unreachable" if answer.is_server_error else "refused", answer.status_code)


async def mode() -> Mode | None:
    """How the server runs now. None = it cannot be asked to ring (no answer, another website, or a key that is
    refused or may only read)."""
    try:
        state = _State.model_validate(await _call("GET", "/state"))
    except (AlarmServerError, ValidationError):
        return None
    return state.mode if state.rights is None or "dispatch" in state.rights else None


async def dispatch(order: dict[str, Any]) -> Dispatched:
    """⚠️ After an error with ``maybe_sent`` repeat it with the same ``external_ref`` only."""
    try:
        return Dispatched.model_validate(await _call("POST", "/dispatch", json=order, seconds=DISPATCH_SECONDS))
    except ValidationError:
        # it took the order and answered in words this build cannot read
        raise AlarmServerError("unreachable") from None


_fresh: dict[str, tuple[float, Answers | None]] = {}


async def answers(number: str) -> Answers | None:
    """None = the server does not know this alarm."""
    kept = _fresh.get(number)
    if kept and time.monotonic() - kept[0] < ANSWERS_FRESH_SECONDS:
        return kept[1]
    found: Answers | None
    async with _AT_ONCE:
        try:
            found = Answers.model_validate(await _call("GET", f"/alarms/{quote(number, safe='')}/answers"))
        except ValidationError:
            raise AlarmServerError("refused") from None
        except AlarmServerError as e:
            if e.status != 404:
                raise
            found = None
    now = time.monotonic()
    for old in [n for n, (at, _) in _fresh.items() if now - at > ANSWERS_FRESH_SECONDS]:
        del _fresh[old]
    _fresh[number] = (now, found)
    return found


def number_of(alarm: models.DiveraEmergency) -> str | None:
    """Divera's own id says nothing to another system; its number (the alerting system's) does."""
    number = alarm.divera_number if alarm.source == "divera" else alarm.source_id
    return number if number and len(number) <= _MAX_NUMBER else None


@dataclass(frozen=True)
class EventAnswers:
    """What the server says about the alarms of an Ereignis."""

    #: Per alarm row the stored form of ``divera_responses``, in the place of Divera's own
    snapshots: Mapping[UUID, dict[str, Any]] = field(default_factory=dict)
    #: Alarmed people without an answer; None = no alarm of this server
    open: int | None = None
    unreachable: bool = False


async def _ours(db: AsyncSession, people: Iterable[AnsweredPerson]) -> dict[str, str]:
    """Their person id → our personnel id, where the shared ids name exactly one of ours."""
    people = list(people)
    wanted = {i.external_id for p in people for i in p.identities}
    if not wanted:
        return {}
    identity = models.PersonnelExternalIdentity
    rows = await db.execute(
        select(identity.provider, identity.external_id, identity.personnel_id).where(identity.external_id.in_(wanted))
    )
    owner = {(provider, external_id): str(pid) for provider, external_id, pid in rows}
    out = {}
    for p in people:
        found = {owner[k] for i in p.identities if (k := (i.provider, i.external_id)) in owner}
        if len(found) == 1:
            out[p.person_id] = found.pop()
    return out


async def event_answers(db: AsyncSession, alarms: Sequence[models.DiveraEmergency]) -> EventAnswers:
    """The answers to these alarms, each in the form ``divera_responses.summarize`` merges."""
    numbered = sorted(((a, n) for a in alarms if (n := number_of(a))), key=lambda pair: pair[0].received_at)
    if not numbered:
        return EventAnswers()
    await db.commit()  # nothing is pending; no connection is held while another server is asked
    asked = await asyncio.gather(*(answers(n) for _, n in numbered), return_exceptions=True)
    unreachable = False
    live: list[tuple[models.DiveraEmergency, Answers]] = []
    for (alarm, _), found in zip(numbered, asked, strict=True):
        if isinstance(found, AlarmServerError):
            unreachable = True
        elif isinstance(found, BaseException):
            raise found
        elif found and found.mode == "live" and found.open and found.kind == "alarm":
            live.append((alarm, found))
    if not live:
        return EventAnswers(unreachable=unreachable)

    ours = await _ours(db, (p for _, a in live for p in a.people or []))
    snapshots: dict[UUID, dict[str, Any]] = {}
    said: dict[str, str | None] = {}
    for alarm, a in live:
        people: dict[str, str] = {}
        unmapped = {"coming": 0, "not_coming": 0}
        if a.people is None:
            unmapped = {"coming": a.counts.coming, "not_coming": a.counts.not_coming}
        for p in a.people or []:
            if p.answer or p.person_id not in said:
                said[p.person_id] = p.answer
            if p.answer not in unmapped:
                continue
            if p.person_id in ours:
                people[ours[p.person_id]] = p.answer
            else:
                unmapped[p.answer] += 1
        snapshots[alarm.id] = {"people": people, "unmapped": unmapped}
    # Without names one person in two alarms counts twice: take the larger alarm, never the sum.
    nameless = max((a.counts.open for _, a in live if a.people is None), default=0)
    return EventAnswers(snapshots, max(nameless, sum(a is None for a in said.values())), unreachable)
