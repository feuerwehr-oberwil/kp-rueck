"""Every answer in the suite must be in the API description (`docs/openapi.json`).

`conftest.py` puts this middleware on the app, so a route whose code gains a status, or another
form of an answer, fails the first test that sees it. Name the answer on the route
(`app/utils/answers.py::refusals`).
"""

from typing import Any, TypedDict

import pytest
from pydantic import TypeAdapter, ValidationError
from starlette.datastructures import Headers
from starlette.routing import compile_path
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.utils.answers import FeldDoorRefusal, RateLimited, Refusal


class HTTPValidationError(TypedDict):
    detail: list[dict[str, Any]]


_FORMS = {form.__name__: TypeAdapter(form) for form in (Refusal, RateLimited, FeldDoorRefusal, HTTPValidationError)}


def _fits(schema: dict[str, Any], body: bytes) -> bool:
    for form in schema.get("anyOf", [schema]):
        try:
            _FORMS[form["$ref"].rpartition("/")[2]].validate_json(body)
        except ValidationError:
            continue
        return True
    return False


def _problem(operation: dict[str, Any], status: int, media_type: str, body: bytes) -> str | None:
    answer = operation["responses"].get(str(status))
    if answer is None:
        return "which its description does not name"
    if status >= 400 and "content" in answer:
        form = answer["content"].get(media_type)
        if form is None:
            return f"as {media_type!r}, which its description does not name"
        if media_type == "application/json" and not _fits(form["schema"], body):
            return "in a form its description does not name"
    return None


class DescribedAnswers:
    """Compare each answer of a described route with its operation. An error of the test's own
    making (an exception out of a route) has no answer and passes through."""

    def __init__(self, app: ASGIApp, described: dict[str, Any]) -> None:
        self.app = app
        self.described = described
        # The path with the fewest parameters first, as the routes are declared.
        self.paths = [(compile_path(path)[0], path) for path in sorted(described, key=lambda path: path.count("{"))]

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        status, body, media_type = 0, b"", ""

        async def watch(message: Message) -> None:
            nonlocal status, body, media_type
            if message["type"] == "http.response.start":
                status = message["status"]
                media_type = Headers(raw=message["headers"]).get("content-type", "").partition(";")[0]
            elif message["type"] == "http.response.body" and status >= 400:
                body += message.get("body", b"")
            await send(message)

        await self.app(scope, receive, watch)
        context = scope.get("fastapi", {}).get("effective_route_context") or scope.get("route")
        # A middleware can refuse before the router has found the route.
        path = context.path_format if context else self._described_path(scope["path"])
        operation = self.described.get(path, {}).get(scope["method"].lower())
        if operation is None:  # no route, or a hidden one
            return
        problem = _problem(operation, status, media_type, body)
        if problem:  # `pytest.fail`: a client with `raise_app_exceptions=False` would swallow an assertion
            pytest.fail(f"{scope['method']} {path} answered {status}, {problem}: {body[:300]!r}")

    def _described_path(self, path: str) -> str:
        return next((template for regex, template in self.paths if regex.match(path)), "")
