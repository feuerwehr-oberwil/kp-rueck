"""The share links of an Ereignis – check-in, viewer, alarm intake – and how to take one back.

A share link is a signed token with an expiry. Without more, a leaked link works until it
expires (the alarm link: 30 days), and the only way to stop it was a new SECRET_KEY, which
ends every link, Reko form and Feld device of every Ereignis. So each Ereignis keeps one
generation number per kind of link:

- `issue` signs a token that carries the current generation;
- `event_of` opens the Ereignis only for a token of the current generation;
- `revoke` moves the number on. Every link of that kind issued before is dead, at once.

Every route that accepts one of these links asks `event_of`, never `tokens.link_claims` alone.
"""

from uuid import UUID

from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from ..demo_activity import visitor_seen
from ..environment import ROLE_STANDBY, deployment_role
from ..models import Event
from ..standby_sync import HOSTED, LINK_REVOKE_STEP, STANDBY
from .tokens import LinkKind, generate_link_token, link_claims

_GENERATION: dict[LinkKind, InstrumentedAttribute[int]] = {
    "checkin": Event.checkin_link_generation,
    "viewer": Event.viewer_link_generation,
    "alarm": Event.alarm_link_generation,
}


async def issue(db: AsyncSession, kind: LinkKind, event_id: UUID) -> str | None:
    """A new link token of the current generation. None when the Ereignis does not exist."""
    generation = await db.scalar(select(_GENERATION[kind]).where(Event.id == event_id))
    if generation is None:
        return None
    return generate_link_token(kind, event_id, generation)


async def event_of(db: AsyncSession, kind: LinkKind, token: str, *, lock: bool = False) -> UUID | None:
    """The Ereignis this link opens. None when it is forged, expired, of another kind or
    revoked, and when its Ereignis no longer exists (a deleted Ereignis has no generation left
    to compare, so its links open nothing).

    ``lock``: for a write through the link. Until the request commits, `revoke` of this kind
    waits (a shared advisory lock that `revoke` takes exclusively) and so does a delete of the
    Ereignis (a KEY SHARE row lock). So the write cannot land after a revoke or a delete that
    ran between this check and it. Neither blocks an ordinary update of the Ereignis row
    (`last_activity_at`), which the board writes while it holds incident and resource locks –
    a plain share lock here would deadlock against that. Take it before any other lock."""
    claims = link_claims(token, kind)
    if claims is None:
        return None
    query = select(_GENERATION[kind]).where(Event.id == claims.event_id)
    if lock:
        await db.execute(
            text("SELECT pg_advisory_xact_lock_shared(hashtext(:key))"), {"key": _lock_key(kind, claims.event_id)}
        )
        # `read=True` + `key_share=True` is FOR KEY SHARE; `key_share` alone is FOR NO KEY UPDATE.
        query = query.with_for_update(read=True, key_share=True)
    if await db.scalar(query) != claims.generation:
        return None
    # The public demo: a request through a link is its visitor being here (app/demo_activity.py).
    visitor_seen(claims.event_id)
    return claims.event_id


def _lock_key(kind: LinkKind, event_id: UUID) -> str:
    return f"share_link:{kind}:{event_id}"


async def revoke(db: AsyncSession, kind: LinkKind, event_id: UUID) -> bool:
    """End every link of this kind issued so far for this Ereignis. False: no such Ereignis.

    The number holds two counters, one for the hosted board and one for a standby box
    (standby_sync `LINK_REVOKE_STEP`); a revoke raises the counter of the system it runs on.
    Both can revoke while they are apart: the sync takes the higher of each counter, so after
    it no link issued on either side before either revoke matches any more.
    """
    step = LINK_REVOKE_STEP[STANDBY if deployment_role() == ROLE_STANDBY else HOSTED]
    # Waits for every write in flight through a link of this kind (`event_of(lock=True)`).
    await db.execute(text("SELECT pg_advisory_xact_lock(hashtext(:key))"), {"key": _lock_key(kind, event_id)})
    column = _GENERATION[kind]
    revoked = await db.scalar(
        update(Event).where(Event.id == event_id).values({column: column + step}).returning(Event.id)
    )
    return revoked is not None
