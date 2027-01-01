"""Outbound Divera 24/7 services: alarms (Ausalarmierung) and Mitteilungen.

Both live here because they are the same transport, the same validation quirk
and the same field caps — Divera's ``/api/v2/news`` is an alarm's quieter
sibling, not a separate integration. ``send_news`` below is the Mitteilung; it
is what an *informational* message ("KP-Rück ist aktiv, Telefon mitnehmen")
should use, because a full alarm is a siren-grade event on every phone.

The alarm half:

Sends alarms to individual people via the Divera v2 API, targeting them by their
``user_cluster_relation`` id with ``notification_type = 4`` (= selected users
only — NEVER 2, which is everyone). Hardened along the lines of the fwo-divera
client:

- treats HTTP 200 + ``success: false`` as a failure (Divera's documented quirk),
- retries transient network errors with backoff; before an alarm is sent again it
  looks if the lost one arrived (``_sent_already``),
- never triggers the pager (``send_pager = False``) so it can't double-page via
  the fwo-divera e-Call bridge, which pages on every alarm it sees and only skips
  ``foreign_id`` prefixes it recognises.

Optional by design: if no access key is configured the caller gets a clear error
and nothing is sent. Installations that don't use Divera never reach this code.
"""

import asyncio
import logging
from collections.abc import Awaitable, Callable
from functools import partial
from typing import Any

import httpx

from ..config import settings
from .divera_responses import as_int

logger = logging.getLogger(__name__)

# Divera v2 Empfänger-Auswahl. 4 = selected users only.
# 2 = ALL of the location — must never be used for an ALARM. A Mitteilung is the
# one thing that legitimately goes to everybody (see NOTIFICATION_TYPE_ALL below).
NOTIFICATION_TYPE_SELECTED_USERS = 4
NOTIFICATION_TYPE_SELECTED_GROUPS = 3
NOTIFICATION_TYPE_ALL = 2

# Starts the ``foreign_id`` of everything KP Rück sends out. Divera lists those alarms too, and
# hands them back through the poll and the webhook (``alarm_attach.is_own_alarm``).
OWN_PREFIX = "kprueck-"

# Field caps enforced client-side (Divera truncates/ rejects beyond these).
MAX_TITLE = 50
MAX_TEXT = 1000
MAX_ADDRESS = 200

# No answer came, or none that anybody can read (a proxy's page, `_UnreadableError`).
_NO_ANSWER = (httpx.RequestError, TimeoutError, ValueError)
# Of these, what is tried again for a Mitteilung. An alarm is tried again after all of them.
_RETRYABLE = (httpx.ConnectError, httpx.TimeoutException, httpx.ReadError)
# Of these, the request never left: Divera has nothing.
_NEVER_SENT = (httpx.ConnectError, httpx.ConnectTimeout)

# One alarm takes at most 5 s for the first look, three tries of 15 s, the waits of 0.5 s and 1 s
# between them and two looks of 3 s: 57.5 s. The board waits longer than that
# (ALARM_TIMEOUT_MS in frontend/lib/api/resources/divera.ts): change them together.
TRY_SECONDS = 15.0
# The look for an earlier alarm of the Einsatz, before the first try.
FIRST_LOOK_SECONDS = 5.0
# The most that one look for a lost alarm may hold up the next try.
LOOK_SECONDS = 3.0

# Where a row of the alarm list names its recipients; the first list in it counts. Divera answers
# with the first one, its API page says the second. The third is who was asked for.
_RECIPIENT_FIELDS = ("ucr_addressed", "ucr_adressed", "user_cluster_relation")


class DiveraAlarmError(Exception):
    """Raised when an outbound alarm or Mitteilung cannot be sent."""


class _UnreadableError(ValueError):
    """An answer that does not say what became of the request. The text names nothing of it."""


class DiveraNoAnswerError(DiveraAlarmError):
    """No answer came, so nobody knows if it arrived. Never call this one «not sent»."""


def _truncate(value: str | None, limit: int) -> str | None:
    if value is None:
        return None
    return value[:limit]


def _validate(data: dict[str, Any]) -> None:
    """Divera returns HTTP 200 with ``success: false`` on rejection. Without a yes or no it is no answer."""
    success = data.get("success")
    if not isinstance(success, bool):
        raise _UnreadableError("no «success»")
    if not success:
        errors = data.get("errors") or data.get("message") or data
        raise DiveraAlarmError(f"Divera rejected the alarm: {errors}")


async def _request(
    method: str,
    url: str,
    *,
    params: dict[str, Any],
    json_body: dict[str, Any] | None = None,
    seconds: float | None = None,
) -> Any:
    """One Divera HTTP call with body-level validation, over after ``seconds`` if given.

    Returns the parsed ``data`` field (shape depends on the endpoint: an alarm
    object for POST/PUT, an items map/list for the GET list).
    """
    # httpx counts its limit per connect, write and read; `seconds` is for the whole call.
    async with asyncio.timeout(seconds), httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.request(method, url, params=params, json=json_body)
    try:
        resp.raise_for_status()
    except httpx.HTTPStatusError as exc:
        if exc.response.is_server_error or exc.response.status_code == httpx.codes.REQUEST_TIMEOUT:
            # The word of a server that broke down or gave up, maybe after it took the alarm.
            raise _UnreadableError(f"HTTP {exc.response.status_code}") from None
        raise
    data = resp.json()
    if not isinstance(data, dict):
        raise _UnreadableError("no object")
    _validate(data)
    return data.get("data")


async def _request_with_retry(
    method: str,
    url: str,
    *,
    params: dict[str, Any],
    json_body: dict[str, Any] | None = None,
    seconds: float | None = None,
    again_after: tuple[type[Exception], ...] = _RETRYABLE,
    sent_already: Callable[[], Awaitable[dict[str, Any] | None]] | None = None,
) -> Any:
    """`_request`, up to three times when no answer comes.

    ``sent_already`` is asked before each new try, once one can have arrived. What it returns
    is the answer that got lost, and nothing is sent again.

    Raises :class:`DiveraNoAnswerError` when one of the tries can have arrived, also if a later
    one was refused, and :class:`DiveraAlarmError` when it is known that none did.
    """
    maybe_arrived = False
    # The messages become an API 502 detail (alerting → api/divera), so they name the kind of
    # failure and nothing that came from the request itself.
    reason = ""
    for attempt in range(3):
        if attempt:
            await asyncio.sleep(0.5 * attempt)
            if maybe_arrived and sent_already and (sent := await sent_already()) is not None:
                return sent
        try:
            return await _request(method, url, params=params, json_body=json_body, seconds=seconds)
        except _NO_ANSWER as exc:
            maybe_arrived = maybe_arrived or not isinstance(exc, _NEVER_SENT)
            # Of httpx only the error TYPE: the request URL carries `?accesskey=`.
            reason = str(exc) if isinstance(exc, _UnreadableError) else type(exc).__name__
            logger.warning("Divera %s attempt %d failed: %s", method, attempt + 1, reason)
            if not isinstance(exc, again_after):
                break
        except httpx.HTTPStatusError as exc:
            message = f"Divera returned HTTP {exc.response.status_code}"
            raise (DiveraNoAnswerError if maybe_arrived else DiveraAlarmError)(message) from exc
        except DiveraAlarmError as exc:
            if maybe_arrived:
                raise DiveraNoAnswerError(str(exc)) from exc
            raise

    message = f"Divera unreachable after retries ({reason})"
    raise DiveraNoAnswerError(message) if maybe_arrived else DiveraAlarmError(message)


def _our_alarms(list_data: Any, foreign_id: str) -> list[dict[str, Any]]:
    """The alarms of a v2 list answer that carry exactly our ``foreign_id``.

    Divera's API page knows no filter by ``foreign_id``, so the list can hold the alarms of
    others too. An alarm without the field is not ours.

    Divera returns either ``{"items": {"<id>": {...}}}``, a bare ``{"<id>": {...}}``
    map, or a list of objects — handle all three. Anything else does not say that there is none.
    """
    items = list_data.get("items", list_data) if isinstance(list_data, dict) else list_data
    if isinstance(items, dict):
        items = [{**item, "id": key} if isinstance(item, dict) else item for key, item in items.items()]
    if not isinstance(items, list) or not all(isinstance(item, dict) for item in items):
        raise _UnreadableError("no list")
    return [
        {**item, "id": alarm_id}
        for item in items
        if item.get("foreign_id") == foreign_id and (alarm_id := as_int(item.get("id"))) is not None
    ]


async def _look(foreign_id: str, seconds: float) -> list[dict[str, Any]] | None:
    """Our alarms that Divera lists, or None when it did not say. One short look.

    An alarm never waits for a look, and never fails because of one: a missing alarm is worse
    than a double one.
    """
    params = {"accesskey": settings.divera_access_key, "foreign_id": foreign_id}
    try:
        list_data = await _request("GET", f"{settings.divera_api_url}/alarms", params=params, seconds=seconds)
        return _our_alarms(list_data, foreign_id)
    except Exception as exc:
        # The error TYPE only: the request URL carries `?accesskey=`.
        logger.warning("Look for our Divera alarm failed: %s", type(exc).__name__)
        return None


async def _sent_already(foreign_id: str, user_cluster_relation: list[int]) -> dict[str, Any] | None:
    """The alarm of a try whose answer got lost, if Divera lists it: its id and recipient count.

    In doubt it is «not there», and the alarm is sent again. So the listed alarm must have
    reached all our people: a second board can alarm the same Einsatz for others in the same
    moment.
    """
    people = {str(person) for person in user_cluster_relation}
    for alarm in await _look(foreign_id, LOOK_SECONDS) or []:
        addressed: list[Any] = next(
            (alarm[field] for field in _RECIPIENT_FIELDS if isinstance(alarm.get(field), list)), []
        )
        count = as_int(alarm.get("count_recipients"))
        if people <= {str(person) for person in addressed} and count != 0:
            logger.info("Divera alarm %s arrived, only its answer got lost", alarm["id"])
            return {"id": alarm["id"], "count_recipients": count}
    return None


async def send_alarm(
    *,
    user_cluster_relation: list[int],
    title: str,
    text: str,
    foreign_id: str,
    priority: bool = False,
    address: str | None = None,
    lat: float | None = None,
    lng: float | None = None,
    send_push: bool = True,
    send_sms: bool = False,
    send_call: bool = False,
    send_mail: bool = False,
) -> dict[str, Any]:
    """Create or update a Divera alarm targeting the given users.

    A stable ``foreign_id`` (e.g. ``kprueck-<incident_id>``) keeps re-sends on a
    single alarm per incident: we look up an existing alarm by foreign_id and PUT
    it, otherwise POST a new one. (v2 does not merge on POST — it duplicates.) When the
    answer to that POST does not come, we look first and send again only if the alarm is
    not there. Without an answer to the first look the alarm goes out as a new one.

    Returns the Divera ``data`` object (id, count_recipients, ...).
    Raises :class:`DiveraAlarmError` on misconfiguration or Divera rejection, and
    :class:`DiveraNoAnswerError` when it can have arrived.
    """
    if not settings.divera_access_key:
        raise DiveraAlarmError("Divera access key not configured")
    if not user_cluster_relation:
        raise DiveraAlarmError("No Divera recipients to alarm")

    alarm: dict[str, Any] = {
        "title": _truncate(title, MAX_TITLE) or "Alarm",
        "text": _truncate(text, MAX_TEXT) or "",
        "priority": bool(priority),
        # notification_type echoed on update too (Divera silently no-ops a PUT
        # that omits it). 4 = selected users only — never 2 (= everyone).
        "notification_type": NOTIFICATION_TYPE_SELECTED_USERS,
        "user_cluster_relation": user_cluster_relation,
        "send_push": send_push,
        "send_sms": send_sms,
        "send_call": send_call,
        "send_mail": send_mail,
        "send_pager": False,  # never page — avoids double-paging via the e-Call bridge
        "foreign_id": foreign_id,
    }
    if address:
        alarm["address"] = _truncate(address, MAX_ADDRESS)
    if lat is not None and lng is not None:
        alarm["lat"] = lat
        alarm["lng"] = lng

    payload = {
        "Alarm": alarm,
        "instructions": {"user_cluster_relation": {"mapping": "id"}},
    }
    base = settings.divera_api_url
    params = {"accesskey": settings.divera_access_key}

    send = partial(_request_with_retry, params=params, json_body=payload, seconds=TRY_SECONDS, again_after=_NO_ANSWER)
    earlier = await _look(foreign_id, FIRST_LOOK_SECONDS)
    if earlier:
        existing_id = max(alarm["id"] for alarm in earlier)
        logger.info("Updating existing Divera alarm %s (foreign_id=%s)", existing_id, foreign_id)
        data = await send("PUT", f"{base}/alarms/{existing_id}")
    else:
        # When Divera did not say if there is an earlier alarm, one that it lists later proves
        # nothing: it can be the earlier one. Then every new try sends.
        sent_already = None if earlier is None else lambda: _sent_already(foreign_id, user_cluster_relation)
        data = await send("POST", f"{base}/alarms", sent_already=sent_already)

    return data if isinstance(data, dict) else {}


async def send_news(
    *,
    title: str,
    text: str,
    foreign_id: str,
    group_ids: list[int] | None = None,
    user_cluster_relation: list[int] | None = None,
    to_everyone: bool = False,
    send_push: bool = True,
    send_sms: bool = False,
    send_call: bool = False,
    send_mail: bool = False,
) -> dict[str, Any]:
    """Post a Divera *Mitteilung* (``/api/v2/news``) — an informational message.

    The KP's standby message ("KP-Rück ist aktiv, Telefon mitnehmen") is exactly
    this: everybody should read it, nobody should be woken by a siren. Which is
    also why a Mitteilung MAY go to the whole Standort where an alarm may not —
    but never by accident: the caller has to say ``to_everyone=True``, because
    the difference between "die Gruppe Pikett" and "die ganze Feuerwehr" is one
    forgotten argument.

    Recipients, in order of precedence: ``group_ids`` (notification_type 3),
    ``user_cluster_relation`` (4), ``to_everyone`` (2). Nothing at all is an
    error rather than a silent broadcast.

    Never touches the pager, for the same reason the alarm doesn't: the
    fwo-divera e-Call bridge pages on everything it sees.

    Unlike an alarm this is always a POST — a Mitteilung is a moment, not a
    living object that later re-sends get folded into, so there is no
    lookup-then-update dance. ``foreign_id`` is still stamped so the message can
    be recognised in Divera later.

    Note for FREE-tier units: Divera allows one Mitteilung per five minutes.

    Returns the Divera ``data`` object. Raises :class:`DiveraAlarmError`.
    """
    if not settings.divera_access_key:
        raise DiveraAlarmError("Divera access key not configured")
    if not group_ids and not user_cluster_relation and not to_everyone:
        raise DiveraAlarmError("Keine Empfänger für die Mitteilung ausgewählt")

    if group_ids:
        notification_type = NOTIFICATION_TYPE_SELECTED_GROUPS
    elif user_cluster_relation:
        notification_type = NOTIFICATION_TYPE_SELECTED_USERS
    else:
        notification_type = NOTIFICATION_TYPE_ALL

    news: dict[str, Any] = {
        "title": _truncate(title, MAX_TITLE) or "Mitteilung",
        "text": _truncate(text, MAX_TEXT) or "",
        "notification_type": notification_type,
        "send_push": send_push,
        "send_sms": send_sms,
        "send_call": send_call,
        "send_mail": send_mail,
        "send_pager": False,  # never page — avoids double-paging via the e-Call bridge
        "foreign_id": foreign_id,
    }
    payload: dict[str, Any] = {"News": news}
    instructions: dict[str, Any] = {}
    if group_ids:
        news["group"] = group_ids
        instructions["group"] = {"mapping": "id"}
    elif user_cluster_relation:
        news["user_cluster_relation"] = user_cluster_relation
        instructions["user_cluster_relation"] = {"mapping": "id"}
    if instructions:
        payload["instructions"] = instructions

    params = {"accesskey": settings.divera_access_key}
    data = await _request_with_retry("POST", f"{settings.divera_api_url}/news", params=params, json_body=payload)
    return data if isinstance(data, dict) else {}
