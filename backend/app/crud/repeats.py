"""A write whose answer got lost comes back with the same client id: the first result answers it."""

import uuid

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from ..models import Incident, IncidentFieldMessage


async def already_sent[Sent: (Incident, IncidentFieldMessage)](
    db: AsyncSession, model: type[Sent], client_request_id: uuid.UUID | None
) -> Sent | None:
    """The row an earlier try with this id wrote, or None for a first try (or a client without ids).

    Call it before any other lock. The advisory lock lasts until the commit, so a repeat that
    arrives while the first try still runs waits for it instead of writing a second row.
    """
    if client_request_id is None:
        return None
    await db.execute(text("SELECT pg_advisory_xact_lock(hashtext(:key))"), {"key": f"sent:{client_request_id}"})
    found = await db.execute(select(model).where(model.client_request_id == client_request_id))
    return found.scalar_one_or_none()
