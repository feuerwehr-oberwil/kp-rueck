"""The JSON body of the routes where people write texts, without what no database stores.

PostgreSQL refuses a zero byte and half an emoji (a lone surrogate, from a paste for example). One
of them in one text kept a whole Reko form or Rapport out. So the character is dropped and the rest
is stored, by the rule of the alarm intake (`storable` in `schemas/alarms.py`; it names what is
taken as sent). A router takes part with ``route_class=StorableRoute``: every JSON body of its
routes is clean before it is validated or compared with a stored text.

Not for settings, station data, imports and logins: there such a value is refused
(`value_refusal.py`). A form with a file is not cleaned either: its other fields are ids.

⚠️ The device keeps its own text until it reads the server's. Where the app compares the two, it
drops the same characters (`frontend/lib/utils/storable-text.ts`).
"""

from collections.abc import Callable, Coroutine
from typing import Any

from fastapi import Request, Response
from fastapi.routing import APIRoute

from .schemas.alarms import storable


class _StorableRequest(Request):
    async def json(self) -> Any:
        return storable(await super().json())


class StorableRoute(APIRoute):
    """The route class of a router whose bodies carry texts that people write."""

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handler = super().get_route_handler()

        async def with_storable_body(request: Request) -> Response:
            return await handler(_StorableRequest(request.scope, request.receive))

        return with_storable_body
