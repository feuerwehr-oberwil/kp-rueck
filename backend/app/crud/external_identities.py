"""Provider-neutral personnel identity CRUD.

Providers attach identity (provider slug + opaque external id) to canonical
local personnel via ``personnel_external_identities`` instead of vendor
columns. This table is the only place a person's id at a provider lives —
the deprecated ``personnel.divera_user_id`` dual-write is gone.
"""

from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import models


async def set_identity(
    db: AsyncSession,
    personnel_id: UUID,
    provider: str,
    external_id: str,
    metadata: dict[str, Any] | None = None,
) -> models.PersonnelExternalIdentity:
    """Create or update a person's identity at a provider (upsert; flushes, the caller commits)."""
    existing = (
        await db.execute(
            select(models.PersonnelExternalIdentity)
            .where(models.PersonnelExternalIdentity.personnel_id == personnel_id)
            .where(models.PersonnelExternalIdentity.provider == provider)
        )
    ).scalar_one_or_none()

    if existing:
        existing.external_id = external_id
        if metadata is not None:
            existing.metadata_json = metadata
        await db.flush()
        return existing

    identity = models.PersonnelExternalIdentity(
        personnel_id=personnel_id,
        provider=provider,
        external_id=external_id,
        metadata_json=metadata,
    )
    db.add(identity)
    await db.flush()
    return identity


async def get_one_identity(db: AsyncSession, first: str, personnel_ids: list[UUID] | None = None) -> dict[UUID, str]:
    """Map personnel_id -> ONE id of the person as ``provider:external_id``, that of ``first`` before any other.

    Never two: where they belong to two people of the other system, both would be alarmed."""
    identity = models.PersonnelExternalIdentity
    query = select(identity.personnel_id, identity.provider, identity.external_id).order_by(
        identity.provider != first, identity.provider
    )
    if personnel_ids is not None:
        query = query.where(identity.personnel_id.in_(personnel_ids))
    out: dict[UUID, str] = {}
    for pid, provider, external_id in await db.execute(query):
        out.setdefault(pid, f"{provider}:{external_id}")
    return out


async def get_identity_map(db: AsyncSession, provider: str, personnel_ids: list[UUID] | None = None) -> dict[UUID, str]:
    """Map personnel_id -> external_id at a provider (optionally restricted)."""
    query = select(
        models.PersonnelExternalIdentity.personnel_id,
        models.PersonnelExternalIdentity.external_id,
    ).where(models.PersonnelExternalIdentity.provider == provider)
    if personnel_ids is not None:
        query = query.where(models.PersonnelExternalIdentity.personnel_id.in_(personnel_ids))

    rows = (await db.execute(query)).tuples().all()
    return dict(rows)
