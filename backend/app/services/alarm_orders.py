"""The reference of an alarm by hand at KP Alarm, made here so that every device gets the same one.

KP Alarm rings nobody twice for one reference. So the same order – same Einsatz, same people, same words – keeps its
reference while nobody knows whether it went out, and for some minutes after it rang: a second device, a reopened
window or a second press must not ring the crew again. And while one is open, no alarm of that Einsatz goes to Divera
without the operator's word (``unanswered``).
"""

import hashlib
import json
from collections.abc import Iterable
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

from sqlalchemy import delete, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from ..crud.locking import lock_incident
from ..models import AlarmOrder

#: After it rang, the same order is the same alarm for this long.
SAME_ORDER = timedelta(minutes=10)
#: An order without an answer stays open for this long.
OPEN_ORDER = timedelta(hours=24)


def fingerprint(people: Iterable[UUID], *words: str) -> str:
    """What makes an order of an Einsatz this one. The people count without their sequence."""
    same = [sorted(str(p) for p in people), [w.strip() for w in words]]
    return hashlib.sha256(json.dumps(same).encode()).hexdigest()


async def reference(db: AsyncSession, incident_id: UUID, key: str) -> UUID:
    """The order this one is, committed BEFORE anything is sent. Then call ``rang``, ``forget`` or ``not_sent``;
    none of them when the outcome is not known."""
    now = datetime.now(UTC)
    await lock_incident(db, incident_id)  # two devices at once: the second one finds the order of the first
    order = await db.scalar(
        select(AlarmOrder)
        .where(
            AlarmOrder.incident_id == incident_id,
            AlarmOrder.fingerprint == key,
            or_(
                AlarmOrder.rang_at > now - SAME_ORDER,
                AlarmOrder.rang_at.is_(None) & (AlarmOrder.created_at > now - OPEN_ORDER),
            ),
        )
        .order_by(AlarmOrder.created_at.desc())
        .limit(1)
        .execution_options(populate_existing=True)
    )
    if order is None:
        order = AlarmOrder(id=uuid4(), incident_id=incident_id, fingerprint=key, open_tries=0, created_at=now)
        db.add(order)
    order.open_tries += 1
    await db.commit()
    return order.id


async def rang(db: AsyncSession, order_id: UUID) -> None:
    """Phones ring for it."""
    await db.execute(
        update(AlarmOrder)
        .where(AlarmOrder.id == order_id)
        .values(rang_at=func.coalesce(AlarmOrder.rang_at, datetime.now(UTC)))
    )


async def forget(db: AsyncSession, order_id: UUID) -> None:
    """KP Alarm took it and no phone rang (trial run): the same words are a new order."""
    await db.execute(delete(AlarmOrder).where(AlarmOrder.id == order_id))


async def not_sent(db: AsyncSession, order_id: UUID) -> None:
    """This try sent nothing. An earlier one without an answer keeps the order open."""
    await db.execute(update(AlarmOrder).where(AlarmOrder.id == order_id).values(open_tries=AlarmOrder.open_tries - 1))
    await db.execute(
        delete(AlarmOrder).where(AlarmOrder.id == order_id, AlarmOrder.open_tries <= 0, AlarmOrder.rang_at.is_(None))
    )


async def unanswered(db: AsyncSession, incident_id: UUID) -> bool:
    """An alarm of this Einsatz perhaps went out through KP Alarm. Whatever its words: people and text differ
    easily between the two ways."""
    return bool(
        await db.scalar(
            select(AlarmOrder.id)
            .where(
                AlarmOrder.incident_id == incident_id,
                AlarmOrder.rang_at.is_(None),
                AlarmOrder.created_at > datetime.now(UTC) - OPEN_ORDER,
            )
            .limit(1)
        )
    )
