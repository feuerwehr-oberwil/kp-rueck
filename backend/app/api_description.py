"""The API description (`docs/openapi.json`), with the answers that follow from the wiring.

A route names the answers of its own code (`utils/answers.py::refusals`). What comes from a
dependency, a middleware or an exception handler is the same on every route that has it, so
`DescribedAPI` reads it from the route itself: a new route with `CurrentEditor` says 401 and
403 without a line of its own.

Not described: an unexpected 500, because it is a defect and not an answer.
"""

from collections.abc import Callable, Iterator
from typing import Any

from fastapi import FastAPI
from fastapi.dependencies.models import Dependant
from fastapi.routing import APIRoute, iter_route_contexts
from pydantic import TypeAdapter

from .api.feld import require_feld_claims, require_feld_token
from .api.print import require_print_agent
from .api.weather import require_board_or_viewer_token
from .auth.dependencies import get_current_admin, get_current_editor, get_current_user, get_session_user
from .auth.schemes import link_token
from .demo_station import refuse_station_writes
from .middleware.rate_limit import limiter
from .middleware.standby_readonly import WRITE_METHODS, is_mirror_write
from .utils.answers import RateLimited, Refusal

type Operation = dict[str, Any]

#: What a dependency answers on each route that has it.
_BY_DEPENDENCY: dict[Callable[..., Any], tuple[tuple[int, str], ...]] = {
    get_session_user: ((401, "Not signed in, or the session has ended."),),
    get_current_user: (
        (401, "Not signed in, or the session has ended."),
        (403, "No administrator allowed the account yet, or it reads only and the Ereignis is archived."),
    ),
    get_current_editor: ((403, "The account may only read."),),
    get_current_admin: ((403, "The account is not an admin."),),
    require_feld_token: ((401, "The link is not valid, has ended, or its device was signed out."),),
    require_feld_claims: ((410, "The Ereignis was archived more than 48 hours ago."),),
    require_board_or_viewer_token: ((401, "Nobody is signed in, and no live wall display link was sent."),),
    require_print_agent: (
        (401, "The agent token is wrong."),
        (403, "This deployment has no print agent."),
    ),
}


def _ref(form: type) -> dict[str, str]:
    return {"$ref": f"#/components/schemas/{form.__name__}"}


_VALIDATION = {"$ref": "#/components/schemas/HTTPValidationError"}


def _dependencies(dependant: Dependant) -> Iterator[Callable[..., Any] | None]:
    for child in dependant.dependencies:
        yield child.call
        yield from _dependencies(child)


def _is_rate_limited(endpoint: Callable[..., Any]) -> bool:
    """Whether `@limiter.limit` is on this endpoint (slowapi's key for it)."""
    return f"{endpoint.__module__}.{endpoint.__name__}" in limiter._route_limits


def _wired_answers(route: Any, method: str, operation: Operation) -> Iterator[tuple[int, str, dict[str, str]]]:
    """(status, reason, form) of each answer this operation has through its wiring."""
    calls = set(_dependencies(route.dependant))
    for dependency, answers in _BY_DEPENDENCY.items():
        if dependency in calls:
            for status, reason in answers:
                yield status, reason, _ref(Refusal)
    if method in WRITE_METHODS:
        if refuse_station_writes in calls:
            yield 403, "The public demo does not change station data.", _ref(Refusal)
        if is_mirror_write(method, route.path_format):
            yield 403, "A standby mirror is look-only until it leads an Ereignis.", _ref(Refusal)
    if "requestBody" in operation:
        yield 400, "The body cannot be read.", _ref(Refusal)
        yield 413, "The body is too large.", _ref(Refusal)
    if "422" in operation["responses"]:
        yield 422, "A value is not valid: the list of faults,", _VALIDATION
        yield 422, "or one sentence for a value that cannot be stored.", _ref(Refusal)
    if _is_rate_limited(route.endpoint):
        yield 429, "Too many requests from this address.", _ref(RateLimited)


def _add_answer(operation: Operation, status: int, reason: str, form: dict[str, str]) -> None:
    """Add one answer; a status the operation has already keeps its own reason and form too."""
    answer = operation["responses"].setdefault(str(status), {"description": ""})
    known = answer["description"]
    answer["description"] = reason if known in ("", "Validation Error") else f"{known} {reason}"
    content = answer.setdefault("content", {}).setdefault("application/json", {})
    schema = content.get("schema")
    forms = [] if schema is None else schema.get("anyOf", [schema])
    if form not in forms:
        forms = [*forms, form]
    content["schema"] = forms[0] if len(forms) == 1 else {"anyOf": forms}


class DescribedAPI(FastAPI):
    """FastAPI whose description also names the answers of the wiring."""

    _described: dict[str, Any] | None = None

    def openapi(self) -> dict[str, Any]:
        schema = super().openapi()
        if schema is not self._described:  # FastAPI caches it, so it is described once
            for route in iter_route_contexts(self.routes):
                if not isinstance(route.original_route, APIRoute) or not route.include_in_schema:
                    continue
                for method in route.methods or ():
                    operation = schema["paths"][route.path_format][method.lower()]
                    for status, reason, form in list(_wired_answers(route, method, operation)):
                        _add_answer(operation, status, reason, form)
                    if require_feld_token in _dependencies(route.dependant):
                        # Beside the link, never in its place: a session replaces only the Feld-Code.
                        link: dict[str, list[str]] = {link_token.scheme_name: []}
                        operation["security"] = [link | way for way in operation["security"]]
                    operation["responses"] = dict(sorted(operation["responses"].items()))
            schema["components"]["schemas"][RateLimited.__name__] = TypeAdapter(RateLimited).json_schema()
            self._described = schema
        return schema
