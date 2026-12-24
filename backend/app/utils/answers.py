"""The answers of a route that are not its success, for the API description.

    @router.get("/{id}", responses=refusals({404: "No Ereignis has this id."}))

Name only what the route's own code answers. The answers that follow from its wiring – the
login, the role, the rate limit, the request body – are added by `app/api_description.py`.
`tests/conftest.py` fails a test whose answer the description does not name.
"""

from collections.abc import Mapping
from typing import Any, Literal, NotRequired, TypedDict

from .error_codes import ErrorCode


class Refusal(TypedDict):
    """A German sentence. `code` names the reason for a client that has its own words, `params`
    holds the numbers and names of that sentence (`utils/error_codes.py`)."""

    detail: str
    code: NotRequired[ErrorCode]
    params: NotRequired[dict[str, str | int | float]]


class RateLimited(TypedDict):
    """Too many requests from one address. `retry_after` is in seconds."""

    detail: str
    error: Literal["rate_limit_exceeded"]
    retry_after: int


class FeldDoorReason(TypedDict):
    error: Literal["code_required", "wrong_code", "code_length", "locked", "event_locked"]
    message: str
    #: With `wrong_code`.
    attempts_left: NotRequired[int]
    #: With `code_length`: how many digits the code has.
    code_length: NotRequired[int]
    #: With `locked` and `event_locked`, in seconds.
    retry_after: NotRequired[int]


class FeldDoorRefusal(TypedDict):
    """The Feld-Code door says its reason in `detail` itself."""

    detail: FeldDoorReason


type Answers = dict[int | str, dict[str, Any]]


def refusals(reasons: Mapping[int, str], form: Any = Refusal) -> Answers:
    """`responses=` of a route: each status its code answers, with the reason. Use a second
    call for the statuses that have another `form`."""
    return {status: {"model": form, "description": reason} for status, reason in reasons.items()}


#: `responses=` of a photo download. The file response also answers a part of the file.
PHOTO_FILE: Answers = {
    200: {"content": {"image/jpeg": {"schema": {"type": "string", "format": "binary"}}}},
    206: {"description": "The part of the photo that `Range` asked for."},
    416: {"description": "The photo has no such part."},
}

# The reasons many routes share.
NO_EVENT = "The Ereignis does not exist."
NO_INCIDENT = "The Einsatz does not exist."
NO_AUFTRAG = "The Auftrag does not exist."
EVENT_ARCHIVED = "The Ereignis is archived."
#: `crud/assignments.py::ensure_assignable`.
NOT_ASSIGNABLE = "The resource is archived, out of service or a guest elsewhere, or the Ereignis or Einsatz is closed."
LINK_ENDED = "The link is not valid, has ended or was revoked."
EVENT_OR_INCIDENT = "The Ereignis does not exist, or the Einsatz is not in it."
TRAINING_ONLY = "The Ereignis is not an Übung."
DEMO_OFF = "Not available in the public demo."
