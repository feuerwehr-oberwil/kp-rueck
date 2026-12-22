"""A save the database cancelled is repeated once, by the server.

Two saves that lock the same rows in opposite order wait for each other. Postgres then ends one of
them (SQLSTATE 40P01) and rolls it back whole; the other goes through. The operator of the ended one
got «Interner Serverfehler» and had to save again. Each repeat is one WARNING in the log – that is
also how we learn how often it happens.

Repeated is a request that failed – an exception, or a 5xx its route made of it – after a deadlock,
and only while nothing of the first try is out:

- no answer sent, and nothing a rollback does not undo (``database.RequestRun.final``). A route that
  commits in the middle would do that part twice; the ones that alarm over Divera or hand over to
  KP Front commit before they send. Broadcasts wait for the commit (``after_commit``).
- not an upload: its files are on disk, its body is megabytes.
- not the standby sync: the box asks again by itself (``app/standby_sync.py``).

A route that goes on after a failed part (one alarm of several) would answer 200 and get no repeat:
it re-raises while ``database.deadlock_repeats()`` says so.

Mounted innermost (``main.py``), so the audit row and the headers are those of the final answer.
Pure ASGI, like its neighbours.
"""

import logging

from starlette.types import ASGIApp, Message, Receive, Scope, Send

from ..database import RequestRun, request_run

logger = logging.getLogger(__name__)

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
        run = RequestRun()
        read: list[Message] = []
        answered = False
        withheld = False  # the route's own 5xx for the cancelled save: the repeat answers instead

        async def keeping_receive() -> Message:
            message = await receive()
            read.append(message)
            return message

        async def watched_send(message: Message) -> None:
            nonlocal answered, withheld
            if message["type"] == "http.response.start":
                withheld = message["status"] >= 500 and run.deadlocked and not run.final
            if not withheld:
                answered = True
                await send(message)

        token = request_run.set(run)
        try:
            await self.app(scope, keeping_receive, watched_send)
        except Exception:
            if answered or run.final or not run.deadlocked:
                raise
        else:
            if not withheld:
                return
        finally:
            request_run.reset(token)

        logger.warning("%s %s: cancelled by a database deadlock, repeating it once", scope["method"], scope["path"])
        again = iter(read)

        async def replayed_receive() -> Message:
            return next(again, None) or await receive()

        await self.app(untouched, replayed_receive, send)
