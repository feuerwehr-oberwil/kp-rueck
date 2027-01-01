"""DB-backed JWT JTI blocklist with opportunistic + periodic pruning.

Revoked/logged-out tokens are persisted in the ``revoked_tokens`` table so they stay
revoked across restarts and across multiple instances. The previous in-memory store
silently re-validated them on restart: a user who logged out was logged out only until
the next ``docker compose up -d``, which is not what "logout" means.

Ported from kp-front, where this was fixed first. The two auth stacks are forks of each
other, so the interface, the table and the pruning behaviour are kept identical on
purpose — a future fix on either side should port across as a straight copy.

The public interface (``revoke`` / ``is_revoked`` / ``cleanup_expired`` and the cleanup
task lifecycle) is unchanged from the in-memory version, so ``dependencies.py``,
``api/auth.py`` and ``main.py`` did not change. The store opens its own short-lived
session per call via the app session factory; callers therefore still pass no DB handle.
This runs on every authenticated request, so ``is_revoked`` is a single indexed
primary-key lookup.
"""

import asyncio
import contextlib
import logging
from collections.abc import Callable
from datetime import UTC, datetime

from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from ..database import execute_dml
from ..models import RevokedToken

logger = logging.getLogger(__name__)


class TokenBlocklist:
    """Blocklist for revoked JWT tokens, backed by ``revoked_tokens``."""

    def __init__(self, session_factory: Callable[[], AsyncSession] | None = None) -> None:
        # Resolved lazily so importing this module never forces the engine to build
        # (keeps the pure/unit tests import-safe) and so tests can inject a test factory.
        self._session_factory = session_factory
        self._cleanup_task: asyncio.Task[None] | None = None
        self._cleanup_interval = 3600  # Clean up every hour

    def _factory(self) -> Callable[[], AsyncSession]:
        if self._session_factory is None:
            from ..database import async_session_maker

            self._session_factory = async_session_maker
        return self._session_factory

    # --- cleanup task lifecycle (unchanged interface) ------------------------------

    async def start_cleanup_task(self) -> None:
        """Start the background cleanup task."""
        if self._cleanup_task is None:
            self._cleanup_task = asyncio.create_task(self._cleanup_loop())
            logger.info("Token blocklist cleanup task started")

    async def stop_cleanup_task(self) -> None:
        """Stop the background cleanup task."""
        if self._cleanup_task:
            self._cleanup_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._cleanup_task
            self._cleanup_task = None
            logger.info("Token blocklist cleanup task stopped")

    async def _cleanup_loop(self) -> None:
        """Background loop to clean up expired entries."""
        while True:
            try:
                await asyncio.sleep(self._cleanup_interval)
                await self.cleanup_expired()
            except asyncio.CancelledError:
                break
            except Exception as e:
                logger.error(f"Token blocklist cleanup error: {e}")

    # --- public store API (unchanged signatures) -----------------------------------

    async def revoke(self, jti: str, expires_at: datetime) -> None:
        """Persist a token's JTI as revoked until its own expiry (idempotent).

        Args:
            jti: The JWT ID to revoke
            expires_at: When the original token expires (for pruning)
        """
        async with self._factory()() as session:
            # Opportunistic prune so the table can't grow unbounded between periodic sweeps.
            await session.execute(delete(RevokedToken).where(RevokedToken.expires_at <= datetime.now(UTC)))
            await self.revoke_in(session, jti, expires_at)
            await session.commit()
            logger.debug(f"Token revoked: {jti[:8]}... (expires: {expires_at})")

    async def is_revoked(self, *jtis: str) -> bool:
        """Hot path: one indexed PK lookup; ``True`` iff ANY of the JTIs is blocklisted.

        Takes several so a request checks its own token and its session family in one
        round trip (one pool checkout) instead of one per JTI.
        """
        async with self._factory()() as session:
            found = (
                await session.execute(select(RevokedToken.jti).where(RevokedToken.jti.in_(jtis)).limit(1))
            ).scalar_one_or_none()
            return found is not None

    async def cleanup_expired(self) -> int:
        """Delete rows whose tokens have already expired; returns rows removed."""
        async with self._factory()() as session:
            now = datetime.now(UTC)
            result = await execute_dml(session, delete(RevokedToken).where(RevokedToken.expires_at <= now))
            await session.commit()
            removed = result.rowcount or 0
            if removed:
                logger.debug(f"Cleaned up {removed} expired token blocklist entries")
            return removed

    async def revoke_in(self, session: AsyncSession, jti: str, expires_at: datetime) -> None:
        """`revoke` inside the caller's transaction: it counts once that commits. Uses ON CONFLICT on postgres; falls back to a
        select-then-insert elsewhere (e.g. SQLite in tests) so a double-logout is a no-op,
        never an IntegrityError on the auth hot path."""
        dialect = session.bind.dialect.name if session.bind is not None else ""
        if dialect == "postgresql":
            # Two tokens of one login may end at different times: the entry outlives both.
            stmt = pg_insert(RevokedToken).values(jti=jti, expires_at=expires_at)
            stmt = stmt.on_conflict_do_update(
                index_elements=["jti"], set_={"expires_at": func.greatest(RevokedToken.expires_at, expires_at)}
            )
            await session.execute(stmt)
            return

        exists = (await session.execute(select(RevokedToken.jti).where(RevokedToken.jti == jti))).scalar_one_or_none()
        if exists is None:
            session.add(RevokedToken(jti=jti, expires_at=expires_at))


# Global singleton instance
token_blocklist = TokenBlocklist()
