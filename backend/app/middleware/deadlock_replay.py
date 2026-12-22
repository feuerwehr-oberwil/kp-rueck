"""A save the database cancelled is repeated once, by the server.

Two saves that lock the same rows in opposite order wait for each other. Postgres then ends one of
them (SQLSTATE 40P01) and rolls it back whole; the other goes through. The operator of the ended one
got «Interner Serverfehler» and had to save again. Each repeat is one WARNING in the log – that is
also how we learn how often it happens.

Repeated only while nothing of the first try is out:

- no answer sent, and nothing committed (``database.request_commits``). A route that commits in the
  middle would do that part twice; the ones that alarm over Divera or hand over to KP Front commit
  before they send. Broadcasts wait for the commit (``after_commit``), so none went out.
- not an upload: its files are on disk, its body is megabytes.
- not the standby sync: the box asks again by itself (``app/standby_sync.py``).

Mounted innermost (``main.py``), so the audit row and the headers are those of the final answer.
Pure ASGI, like its neighbours.
"""

import logging

from sqlalchemy.exc import DBAPIError
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from ..database import RequestCommits, request_commits

logger = logging.getLogger(__name__)

_DEADLOCK = "40P01"
_STANDBY_SYNC = "/api/standby/"


def _is_upload(scope: Scope) -> bool:
    return any(name == b"content-type" and value.startswith(b"multipart/") for name, value in scope["headers"])


class DeadlockReplayMiddleware:
    """Run a request a second time when a deadlock ended the first (module docstring)."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["path"].startswith(_STANDBY_SYNC) or _is_upload(scope):
            await self.app(scope, receive, send)
            return

        untouched = dict(scope)  # the router writes its match into the first try's scope
        read: list[Message] = []
        answered = False

        async def keeping_receive() -> Message:
            message = await receive()
            read.append(message)
            return message

        async def watched_send(message: Message) -> None:
            nonlocal answered
            answered = True
            await send(message)

        commits = RequestCommits()
        token = request_commits.set(commits)
        try:
            await self.app(scope, keeping_receive, watched_send)
            return
        except DBAPIError as exc:
            if getattr(exc.orig, "sqlstate", None) != _DEADLOCK or answered or commits.any:
                raise
        finally:
            request_commits.reset(token)

        logger.warning("%s %s: cancelled by a database deadlock, repeating it once", scope["method"], scope["path"])
        again = iter(read)

        async def replayed_receive() -> Message:
            return next(again, None) or await receive()

        await self.app(untouched, replayed_receive, send)
