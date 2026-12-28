"""Divera247 member sync service.

Fetches member names from Divera API and compares them with existing personnel
to produce a sync preview and execute synchronization.
"""

import logging
import unicodedata
from collections.abc import Mapping, Sequence
from typing import Any
from uuid import UUID

import httpx
from fastapi import Request
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from ..models import Personnel, User
from .divera_responses import status_catalogue

logger = logging.getLogger(__name__)

# Same base as every other Divera call (app.divera247.com serves pull/ too) —
# configured centrally via DIVERA_API_URL instead of a second hardcoded host.
DIVERA_PULL_BASE_URL = settings.divera_api_url


#: The width of `personnel.name` (`schemas.fields.PersonName`).
MAX_NAME_LENGTH = 100


def _normalize_name(name: str) -> str:
    """Normalize a name for comparison (lowercase, strip accents, collapse whitespace)."""
    name = " ".join(name.split()).strip().lower()
    # Normalize unicode (NFD decomposition), strip combining chars
    name = unicodedata.normalize("NFD", name)
    name = "".join(c for c in name if unicodedata.category(c) != "Mn")
    return name


def _as_written(name: str) -> str:
    """A name in the form in which the roster stores it (`schemas.fields.PersonName`): each run
    of whitespace is one space. Capital letters and accents stay."""
    return " ".join(name.split())


def _format_name(stdformat_name: str, firstname: str, lastname: str) -> str | None:
    """Build display name from Divera fields.

    Returns "Lastname Firstname" for easy searching by last name.
    stdformat_name from Divera is "Lastname, Firstname".
    """
    if stdformat_name:
        parts = stdformat_name.split(",", 1)
        if len(parts) == 2:
            return f"{parts[0].strip()} {parts[1].strip()}"
        return stdformat_name.strip()
    if firstname and lastname:
        return f"{lastname} {firstname}"
    if lastname:
        return lastname
    return None


async def fetch_divera_members() -> list[dict[str, Any]]:
    """Fetch member names from Divera pull API.

    Returns list of dicts with keys: divera_id, name
    """
    if not settings.divera_access_key:
        raise ValueError("Divera access key not configured")

    url = f"{DIVERA_PULL_BASE_URL}/pull/all"
    params = {"accesskey": settings.divera_access_key}

    async with httpx.AsyncClient(timeout=30.0) as client:
        response = await client.get(url, params=params)
        response.raise_for_status()
        data = response.json()

    if not data.get("success"):
        raise ValueError("Divera API returned success=false")

    cluster_data = data.get("data", {}).get("cluster", {})
    # The same answer carries the status catalogue the Rückmeldungen need — keep it, so the
    # poller does not fetch `/pull/all` a second time for it.
    status_catalogue.remember(cluster_data)
    consumer_data = cluster_data.get("consumer", {})
    members: list[dict[str, Any]] = []

    for member_id_str, member_info in consumer_data.items():
        if not isinstance(member_info, dict):
            continue

        try:
            divera_id = int(member_id_str)
        except (ValueError, TypeError):
            continue

        # Build name
        firstname = (member_info.get("firstname") or "").strip()
        lastname = (member_info.get("lastname") or "").strip()
        stdformat_name = (member_info.get("stdformat_name") or "").strip()

        # Cut here to what the roster stores, so that one member never fails the whole sync and
        # the next sync compares the same name.
        name = _as_written(_format_name(stdformat_name, firstname, lastname) or "")[:MAX_NAME_LENGTH].rstrip()
        if not name:
            continue  # Skip members without a name

        members.append(
            {
                "divera_id": divera_id,
                "name": name,
            }
        )

    logger.info(f"Fetched {len(members)} members from Divera")
    return members


async def fetch_divera_groups() -> list[dict[str, Any]]:
    """Fetch the unit's Divera groups (Gruppen) — id + name, sorted by name.

    Exists so a Mitteilung can be addressed at "Pikett" rather than at the whole
    Feuerwehr. Same ``pull/all`` payload the member sync reads; Divera returns
    the groups as an id-keyed map under ``cluster.group``, but older payloads
    hand back a list, so both shapes are accepted.
    """
    if not settings.divera_access_key:
        raise ValueError("Divera access key not configured")

    url = f"{DIVERA_PULL_BASE_URL}/pull/all"
    params = {"accesskey": settings.divera_access_key}

    async with httpx.AsyncClient(timeout=30.0) as client:
        response = await client.get(url, params=params)
        response.raise_for_status()
        data = response.json()

    if not data.get("success"):
        raise ValueError("Divera API returned success=false")

    cluster_data = data.get("data", {}).get("cluster", {})
    status_catalogue.remember(cluster_data)
    raw = cluster_data.get("group", {})
    entries = raw.items() if isinstance(raw, dict) else [(g.get("id"), g) for g in raw or []]

    groups: list[dict[str, Any]] = []
    for group_id, info in entries:
        if not isinstance(info, dict):
            continue
        try:
            divera_id = int(group_id)
        except (ValueError, TypeError):
            continue
        name = (info.get("name") or info.get("shortname") or "").strip()
        if not name:
            continue
        groups.append({"divera_id": divera_id, "name": name})

    groups.sort(key=lambda g: g["name"].lower())
    logger.info("Fetched %d groups from Divera", len(groups))
    return groups


def build_sync_preview(
    divera_members: list[dict[str, Any]],
    existing_personnel: Sequence[Personnel],
    divera_ids: Mapping[UUID, str],
) -> dict[str, Any]:
    """Compare the Divera members with the roster.

    ``divera_ids`` is each person's Divera id from ``personnel_external_identities`` (the
    source of truth for "addressable for outbound alarms") – the caller fetches the map in
    one query.

    A member is the person who holds its Divera id, whatever the two names say: with another
    name that person is ``renamed``, and the sync gives them the name of Divera. For them the
    two names are compared as written, so a capital letter or an accent is a change. Only a
    member whose id nobody holds is matched by the name (capitals and accents aside), with a
    person who holds no id of a member in this list: that person keeps the name they have.
    The preview route and the execute route both call this, so they decide alike.

    Returns dict with keys: new, renamed, unchanged, not_in_divera
    """
    member_ids = {str(member["divera_id"]) for member in divera_members}
    holder_of: dict[str, Personnel] = {}
    free_by_name: dict[str, list[Personnel]] = {}
    for person in existing_personnel:
        divera_id = divera_ids.get(person.id)
        if divera_id is not None and divera_id in member_ids:
            holder_of[divera_id] = person
        else:
            free_by_name.setdefault(_normalize_name(person.name), []).append(person)

    matched_existing_ids: set[UUID] = set()
    new_items: list[dict[str, Any]] = []
    renamed_items: list[dict[str, Any]] = []
    unchanged_items: list[dict[str, Any]] = []

    for member in divera_members:
        key = _normalize_name(member["name"])
        holder = holder_of.get(str(member["divera_id"]))
        # By the name: the first person of that name that no other member took.
        match = holder or next((p for p in free_by_name.get(key, []) if p.id not in matched_existing_ids), None)

        if match is None:
            new_items.append({"member": member, "status": "new", "existing_id": None})
            continue

        matched_existing_ids.add(match.id)
        if holder is not None and _as_written(holder.name) != _as_written(member["name"]):
            renamed_items.append(
                {
                    "member": member,
                    "status": "renamed",
                    "existing_id": str(match.id),
                    "existing_name": match.name,
                    "divera_linked": True,
                }
            )
        else:
            unchanged_items.append(
                {
                    "member": member,
                    "status": "unchanged",
                    "existing_id": str(match.id),
                    # Whether this person already has a Divera identity row.
                    # False here means execute_sync will backfill it.
                    "divera_linked": match.id in divera_ids,
                }
            )

    # Find personnel not in Divera
    not_in_divera = []
    for person in existing_personnel:
        if person.id not in matched_existing_ids:
            not_in_divera.append(
                {
                    "member": {
                        "divera_id": 0,
                        "name": person.name,
                    },
                    "status": "not_in_divera",
                    "existing_id": str(person.id),
                }
            )

    return {
        "new": new_items,
        "renamed": renamed_items,
        "unchanged": unchanged_items,
        "not_in_divera": not_in_divera,
    }


async def execute_sync(
    db: AsyncSession,
    preview: dict[str, Any],
    remove_stale: bool,
    current_user: User,
    request: Request,
) -> dict[str, int]:
    """Execute the sync based on preview data.

    Creates new personnel, renames the people whose name changed in Divera, and optionally
    deletes stale ones.

    Returns the counts: created, renamed, deleted, linked, unchanged, and ``kept_assigned`` –
    stale people ``delete_personnel`` refused because they are still on an open
    Einsatz or Auftrag. They stay on the roster and the next sync offers them again.
    """
    from .. import schemas
    from ..crud import external_identities as identities_crud
    from ..crud import personnel as personnel_crud

    created = 0
    renamed = 0
    deleted = 0
    kept_assigned = 0
    linked = 0  # existing people backfilled with their Divera id

    # A member with a new name: the person who holds its Divera id takes the name of Divera.
    # A same-name pair is kept, as for a new person below.
    for item in preview["renamed"]:
        person = await personnel_crud.update_personnel(
            db,
            UUID(item["existing_id"]),
            schemas.PersonnelUpdate(name=item["member"]["name"]),
            current_user,
            request,
            allow_duplicate_name=True,
        )
        if person is not None:  # deleted since the preview was made: nothing was renamed
            renamed += 1

    # Create new personnel, storing the Divera user_cluster_relation id so they
    # can be targeted directly by outbound alarms. Identity lives only in the
    # provider-neutral table.
    for item in preview["new"]:
        member = item["member"]
        personnel_data = schemas.PersonnelCreate(
            name=member["name"],
            status="available",
        )
        # Divera's names are the members' real names; a same-name pair is kept and shown
        # flagged on the board until somebody gives one of them a Kennung.
        person = await personnel_crud.create_personnel(
            db, personnel_data, current_user, request, allow_duplicate_name=True
        )
        created += 1
        divera_id = member.get("divera_id")
        if divera_id:
            await identities_crud.set_identity(db, person.id, "divera", str(divera_id))
            linked += 1

    # Backfill the Divera id on existing matches that don't have it yet — the id
    # is what makes a person addressable for outbound alarms. One identity query
    # for the whole batch; set_identity upserts, so a changed id is an update.
    current_ids = await identities_crud.get_identity_map(db, "divera")
    for item in preview["unchanged"]:
        divera_id = item["member"].get("divera_id")
        existing_id = item.get("existing_id")
        if not divera_id or not existing_id:
            continue
        existing_person = await personnel_crud.get_personnel(db, UUID(existing_id))
        if existing_person is not None and current_ids.get(existing_person.id) != str(divera_id):
            await identities_crud.set_identity(db, existing_person.id, "divera", str(divera_id))
            linked += 1

    # Delete stale personnel
    if remove_stale:
        for item in preview["not_in_divera"]:
            outcome = await personnel_crud.delete_personnel(db, UUID(item["existing_id"]), current_user, request)
            if outcome == "deleted":
                deleted += 1
            elif outcome == "in_use":
                kept_assigned += 1

    return {
        "created": created,
        "renamed": renamed,
        "deleted": deleted,
        "kept_assigned": kept_assigned,
        "linked": linked,
        "unchanged": len(preview["unchanged"]),
    }
