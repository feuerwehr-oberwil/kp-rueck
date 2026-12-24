"""Every answer in the suite must be in the API description (`docs/openapi.json`).

`conftest.py` puts this middleware on the app, so a route whose code gains a status, or another
form of an answer, fails the first test that sees it. Name the answer on the route
(`app/utils/answers.py::refusals`).
"""

from typing import Any, TypedDict

from pydantic import TypeAdapter, ValidationError
from starlette.datastructures import Headers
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


class DescribedAnswers:
    """Compare each answer of a described route with its operation. An error of the test's own
    making (an exception out of a route) has no answer and passes through."""

    def __init__(self, app: ASGIApp, described: dict[str, Any]) -> None:
        self.app = app
        self.described = described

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
        operation = self.described.get(getattr(context, "path_format", None), {}).get(scope["method"].lower())
        if operation is None:  # no route, or a hidden one
            return
        name = f"{scope['method']} {context.path_format} answered {status}"
        answer = operation["responses"].get(str(status))
        assert answer is not None, f"{name}, which its description does not name: {body[:300]!r}"
        if status >= 400 and "content" in answer:
            form = answer["content"].get(media_type)
            assert form is not None, f"{name} as {media_type!r}, which its description does not name"
            assert media_type != "application/json" or _fits(form["schema"], body), (
                f"{name} in a form its description does not name: {body[:300]!r}"
            )
