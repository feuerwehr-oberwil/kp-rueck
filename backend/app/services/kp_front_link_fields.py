"""The live link to KP Front: the values both apps may write, and the people and photos.

`kp_front_link` connects and carries the states; this half says what a state does to the card.

* **Contact and address** follow the shared rules (`live_link.judge`) on one `Track` each. A new
  contact is written when only KP Front changed it, else the card asks. A new address always asks,
  with the card's own «Neue Adresse» (`new_address`).
* **People:** who is present in KP Front and free here joins the crew once per stay. Somebody on another
  Einsatz stays there, and the card asks. Nobody is released here but those the link put on the card.
* **Photos** are read from KP Front after its state named them, and go when it names them no more.
"""

import asyncio
import uuid
from collections.abc import Callable, Iterable
from contextlib import AbstractAsyncContextManager
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from fastapi import Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import live_link
from ..config import settings
from ..crud.locking import lock_incident
from ..database import after_commit
from ..live_link import Address, Contact, Person, Photo, Shared, State, Track
from ..logging_config import get_logger
from ..models import (
    EventAttendance,
    Incident,
    IncidentAssignment,
    IncidentGroupAssignment,
    KpFrontLink,
    KpFrontPhoto,
    Personnel,
    PersonnelExternalIdentity,
    RekoReport,
    SchadenplatzReport,
    User,
    Vehicle,
)
from ..utils.error_codes import DomainError, ErrorCode
from .address_display import same_place
from .kp_front_link_view import Elsewhere, Joined, answers_of, keep_answers, state_of
from .photo_storage import photo_storage
from .settings import HOME_CITY, read

logger = get_logger(__name__)

#: Photos read per run, so a card with many of them holds up nothing else.
PHOTOS_PER_TICK = 4
PHOTO_RETRY = timedelta(minutes=1)
_photo_wait: dict[uuid.UUID, datetime] = {}


def stale() -> DomainError:
    return DomainError(
        ErrorCode.KP_FRONT_LINK_CHANGED, "Das wurde inzwischen anders beantwortet – bitte den neuen Stand prüfen."
    )


# ---------------------------------------------------------------- what this card says


def address_of(card: Incident) -> Address | None:
    text = (card.location_address or "").strip()
    if not text:
        return None
    lat, lng = (None if axis is None else float(axis) for axis in (card.location_lat, card.location_lng))
    return Address(address=text[:1000], lat=lat, lng=lng)


def contact_of(card: Incident) -> Contact:
    return Contact(name=(card.contact or "").strip()[:500], phone=(card.contact_phone or "").strip())


async def out_fields(db: AsyncSession, card: Incident, link: KpFrontLink) -> dict[str, Any]:
    """The shared values, the crew, the vehicles and the photos of a card, for `State`."""
    rows = (
        await db.execute(
            select(IncidentAssignment.resource_type, IncidentAssignment.resource_id)
            .where(
                IncidentAssignment.incident_id == card.id,
                IncidentAssignment.unassigned_at.is_(None),
                IncidentAssignment.purpose != "reko",
                IncidentAssignment.resource_type.in_(("personnel", "vehicle")),
            )
            .order_by(IncidentAssignment.assigned_at, IncidentAssignment.id)
        )
    ).tuples()
    crew: list[uuid.UUID] = []
    vehicles: list[uuid.UUID] = []
    for kind, resource_id in rows:
        (crew if kind == "personnel" else vehicles).append(resource_id)
    people = {p.id: p for p in await db.scalars(select(Personnel).where(Personnel.id.in_(crew)))} if crew else {}
    known = await as_persons(db, people.values())
    names = {
        row.id: row.name for row in await db.execute(select(Vehicle.id, Vehicle.name).where(Vehicle.id.in_(vehicles)))
    }
    tracks = answers_of(link).tracks
    return {
        "address": address_of(card),
        "contact": contact_of(card),
        "refused": {field: track.refused for field, track in sorted(tracks.items()) if track.refused},
        "people": [known[p] for p in crew if p in known],
        "vehicles": [names[v] for v in vehicles if v in names],
        "photos": [Photo(id=photo) for photo in await own_photos(db, card.id)],
    }


async def own_photos(db: AsyncSession, card_id: uuid.UUID) -> list[uuid.UUID]:
    """The photos taken for this card in KP Rück: of its sent Rekos and its Rapport."""
    lists = [
        *await db.scalars(
            select(RekoReport.photos_json).where(RekoReport.incident_id == card_id, RekoReport.is_draft.is_(False))
        ),
        *await db.scalars(select(SchadenplatzReport.photos_json).where(SchadenplatzReport.incident_id == card_id)),
    ]
    found: dict[uuid.UUID, None] = {}
    for name in (name for names in lists for name in names or []):
        try:
            found[uuid.UUID(name.removesuffix(".jpg"))] = None
        except ValueError:
            continue
    return sorted(found)[:500]


# ---------------------------------------------------------------- people


async def as_persons(db: AsyncSession, people: Iterable[Personnel]) -> dict[uuid.UUID, Person]:
    """People of the roster as the link names them, by their id here."""
    people = list(people)
    ids: dict[uuid.UUID, list[str]] = {}
    rows = await db.scalars(
        select(PersonnelExternalIdentity).where(
            PersonnelExternalIdentity.personnel_id.in_([person.id for person in people])
        )
    )
    for row in rows:
        ids.setdefault(row.personnel_id, []).append(f"{row.provider}:{row.external_id}")
    return {
        person.id: Person(name=person.name, ids=sorted(ids.get(person.id, []))[: live_link.IDS_MAX])
        for person in people
    }


class Roster:
    """Who a person KP Front names is here: one person of the Ereignis's roster, or nobody."""

    def __init__(self, known: dict[uuid.UUID, Person]) -> None:
        self._known = known

    @classmethod
    async def of(cls, db: AsyncSession, event_id: uuid.UUID) -> "Roster":
        return cls(await as_persons(db, await db.scalars(select(Personnel).where(Personnel.in_scope(event_id)))))

    def find(self, person: Person) -> uuid.UUID | None:
        fits = [key for key, known in self._known.items() if live_link.same_person(person, known)]
        return fits[0] if len(fits) == 1 else None


async def _follow_people(db: AsyncSession, link: KpFrontLink, card: Incident, people: list[Person]) -> bool:
    """Put who is present there on the card here. `card` is locked. Returns whether anything changed."""
    from ..crud import assignments as crud  # lazy: crud.assignments imports services
    from ..crud.planned_assignments import ResourceBusyError, jetzt_holders

    answers = answers_of(link)
    before = answers.model_copy(deep=True)
    roster = await Roster.of(db, card.event_id) if people else None
    present = {found: person for person in people if roster and (found := roster.find(person)) is not None}

    for person_id in sorted(answers.joined.keys() - present.keys()):
        written = answers.joined.pop(person_id).assignment_id
        if written is not None and card.status != "complete":
            await crud.unassign_resource(db, written, None, None, incident_id=card.id)

    here = set(
        await db.scalars(
            select(IncidentAssignment.resource_id).where(
                IncidentAssignment.incident_id == card.id,
                IncidentAssignment.resource_type == "personnel",
                IncidentAssignment.unassigned_at.is_(None),
            )
        )
    )
    checked_in = set(
        await db.scalars(
            select(EventAttendance.personnel_id).where(
                EventAttendance.event_id == card.event_id, EventAttendance.checked_in.is_(True)
            )
        )
    )
    away = sorted(present.keys() - here)
    holders = await jetzt_holders(db, card.event_id, "personnel", away)
    answers.elsewhere = []
    for person_id in away if card.status != "complete" else []:
        person = present[person_id]
        if holders[person_id]:
            at = holders[person_id][0]
            if answers.stay.get(person_id) != at.holder_id:
                answers.elsewhere.append(
                    Elsewhere(
                        personnel_id=person_id,
                        name=person.name,
                        since=person.since,
                        holder_id=at.holder_id,
                        on_auftrag=at.kind == "group",
                        holder=at.label,
                    )
                )
            continue
        known = answers.joined.get(person_id)
        # Once per stay: whoever was taken off the card here is not put back.
        if person_id not in checked_in or (known is not None and known.since == person.since):
            continue
        try:
            row = await crud.assign_resource(db, card.id, "personnel", person_id, None, None, exclusive=True)
        except (crud.ResourceNotAssignableError, ResourceBusyError):
            continue
        answers.joined[person_id] = Joined(since=person.since, assignment_id=row.id)
    for person_id in present.keys() & here:
        known = answers.joined.get(person_id)
        if known is None or known.since != present[person_id].since:
            row_id = known.assignment_id if known else None
            answers.joined[person_id] = Joined(since=present[person_id].since, assignment_id=row_id)
    if answers == before:
        return False
    keep_answers(link, answers)
    return True


async def move_here(
    db: AsyncSession, card_id: uuid.UUID, asked: Elsewhere, *, user: User, request: Request | None
) -> None:
    """«Hierher umteilen»: off the other Einsatz or Auftrag and onto this card, or a 409."""
    from ..crud import assignments as crud  # lazy: crud.assignments imports services
    from ..crud.group_assignments import unassign_group_resource

    if asked.on_auftrag:
        row = await db.scalar(
            select(IncidentGroupAssignment.id).where(
                IncidentGroupAssignment.incident_group_id == asked.holder_id,
                IncidentGroupAssignment.resource_type == "personnel",
                IncidentGroupAssignment.resource_id == asked.personnel_id,
                IncidentGroupAssignment.unassigned_at.is_(None),
            )
        )
        if row is None or not await unassign_group_resource(db, asked.holder_id, row, user, request):
            raise stale()
        await crud.assign_resource(db, card_id, "personnel", asked.personnel_id, user, request, exclusive=True)
        return
    row = await db.scalar(
        select(IncidentAssignment.id).where(
            IncidentAssignment.incident_id == asked.holder_id,
            IncidentAssignment.resource_type == "personnel",
            IncidentAssignment.resource_id == asked.personnel_id,
            IncidentAssignment.unassigned_at.is_(None),
            IncidentAssignment.purpose != "reko",
        )
    )
    if row is None:
        raise stale()
    await crud.transfer_assignments(
        db, asked.holder_id, card_id, user, request, only_assignment_ids=[row], exclusive=True
    )


# ---------------------------------------------------------------- contact and address


def _values(card: Incident, state: State) -> dict[Shared, tuple[str, str | None]]:
    """Both writings of the shared values, as keys: ours, and theirs (None: KP Front does not say)."""
    key = live_link.value_key
    return {
        "contact": (key(contact_of(card)), None if state.contact is None else key(state.contact)),
        "address": (key(address_of(card)), None if state.address is None else key(state.address)),
    }


async def follow_values(db: AsyncSession, link: KpFrontLink, card: Incident, state: State, now: datetime) -> bool:
    """What KP Front's contact and address do to the card. Returns whether the card or the link changed.
    The caller holds the card's lock, or discards the result (`moved`)."""
    answers = answers_of(link)
    before = answers.model_copy(deep=True)
    values = _values(card, state)

    mine, theirs = values["contact"]
    track = live_link.follow("contact", answers.tracks.get("contact", Track()), mine, theirs)
    verdict = live_link.judge("contact", track, mine, theirs or "", state.refused.get("contact"))
    if verdict in ("theirs", "refused") and theirs and state.contact:
        answers.contact_before = contact_of(card)
        _write_contact(card, state.contact)
        track = live_link.take(theirs, now)
    answers.tracks["contact"] = track

    mine, theirs = values["address"]
    track = live_link.follow("address", answers.tracks.get("address", Track()), mine, theirs)
    offer = card.address_offer
    offered = bool(offer and theirs and live_link.same_value("address", _address_key(offer["address"]), theirs))
    if offered and theirs and offer and offer["answer"] == "refused":
        track = live_link.refuse(track, theirs)
    verdict = live_link.judge("address", track, mine, theirs or "", state.refused.get("address"))
    if verdict == "refused" and theirs:
        # Decided in KP Front: this card keeps its own and shows that the two differ.
        track = track.model_copy(update={"base": theirs})
    ask = (
        verdict in ("theirs", "both")
        and state.address is not None
        and not same_place(card.location_address, state.address.address, await read(db, HOME_CITY))
    )
    if ask and state.address and not (offered and offer and offer["answer"] is None):
        answers.offered = state.address.address
        card.address_offer = {
            "address": state.address.address,
            "lat": state.address.lat,
            "lng": state.address.lng,
            "revision": offer["revision"] if offer else None,
            "answer": None,
        }
        card.updated_at = now
    elif not ask:
        _withdraw_address(answers.offered, card, now)
    answers.tracks["address"] = track
    if answers == before:
        return False
    keep_answers(link, answers)
    return True


def _address_key(text: str) -> str:
    return live_link.value_key(Address(address=text[:1000]))


def _withdraw_address(offered: str | None, card: Incident, now: datetime) -> None:
    """Take back a question of the link that is still open."""
    offer = card.address_offer
    if offered and offer and offer["address"] == offered and offer["answer"] is None:
        card.address_offer = {**offer, "answer": "withdrawn"}
        card.updated_at = now


def _write_contact(card: Incident, contact: Contact) -> None:
    card.contact, card.contact_phone = contact.name.strip() or None, contact.phone.strip()[:50] or None
    card.updated_at = datetime.now(UTC)


async def follow(db: AsyncSession, link: KpFrontLink, card: Incident, state: State, now: datetime) -> bool:
    """Everything a state does to the card. `card` is locked. Returns whether anything changed."""
    changed = await follow_values(db, link, card, state, now)
    if state.people is not None:
        changed = await _follow_people(db, link, card, state.people) or changed
    await db.flush()
    return changed


def moved(link: KpFrontLink, card: Incident, state: State) -> bool:
    """Whether the card's own contact or address changed since the link looked at it last."""
    tracks = answers_of(link).tracks
    offer, offered = card.address_offer, answers_of(link).offered
    answered = offered and offer and offer["address"] == offered and offer["answer"] == "refused"
    for field, (mine, theirs) in _values(card, state).items():
        track = tracks.get(field, Track())
        if live_link.follow(field, track, mine, theirs) != track:
            return True
    return bool(answered and tracks.get("address", Track()).refused is None)


def answer_contact(link: KpFrontLink, card: Incident, *, take: bool, name: str | None, phone: str | None) -> None:
    """One of the two contacts on the card; a 409 when KP Front's is another one by now."""
    state, answers = state_of(link), answers_of(link)
    theirs = state.contact if state else None
    if theirs is None or (theirs.name, theirs.phone) != (name or "", phone or ""):
        raise stale()
    key, track = live_link.value_key(theirs), answers.tracks.get("contact", Track())
    if take:
        answers.contact_before = contact_of(card)
        _write_contact(card, theirs)
        track = live_link.take(key, datetime.now(UTC))
    else:
        track = live_link.refuse(track, key)
    answers.tracks["contact"] = track
    keep_answers(link, answers)


async def forget(db: AsyncSession, link: KpFrontLink, card: Incident | None) -> None:
    """Take back what the link itself wrote: a contact and a crew nobody touched since, an open
    question, the photos. `card` is locked."""
    from ..crud.assignments import unassign_resource  # lazy: crud.assignments imports services

    answers = answers_of(link)
    if card is not None:
        track = answers.tracks.get("contact")
        if track and track.taken and answers.contact_before and live_link.value_key(contact_of(card)) == track.taken:
            _write_contact(card, answers.contact_before)
        _withdraw_address(answers.offered, card, datetime.now(UTC))
        for joined in answers.joined.values() if card.status != "complete" else []:
            if joined.assignment_id is not None:
                await unassign_resource(db, joined.assignment_id, None, None, incident_id=card.id)
    answers.tracks, answers.joined, answers.elsewhere = {}, {}, []
    answers.contact_before = answers.offered = None
    keep_answers(link, answers)
    await _drop_photos(db, link.front_id, set())
    await db.flush()


# ---------------------------------------------------------------- photos


async def _drop_photos(db: AsyncSession, front_id: uuid.UUID, keep: set[uuid.UUID]) -> bool:
    """Remove the photos KP Front names no more. Their files go after the commit."""
    gone = [
        photo
        for photo in await db.scalars(select(KpFrontPhoto).where(KpFrontPhoto.front_id == front_id))
        if photo.photo_id not in keep
    ]
    for photo in gone:
        await db.delete(photo)
        after_commit(db, photo_storage.delete_photo, photo.incident_id, f"{photo.photo_id}.jpg")
    return bool(gone)


async def sync_photos(
    factory: Callable[[], AbstractAsyncContextManager[AsyncSession]],
    client: httpx.AsyncClient,
    links: list[tuple[uuid.UUID, uuid.UUID]],
    now: datetime,
) -> list[uuid.UUID]:
    """Bring the photos of connected Einsätze (link, card) in line with what KP Front names. No
    transaction is open while one is read. Returns the cards that changed."""
    wanted: list[tuple[uuid.UUID, uuid.UUID, Photo]] = []
    changed: set[uuid.UUID] = set()
    async with factory() as db:
        for front_id, card_id in links:
            link = await db.get(KpFrontLink, front_id)
            state = state_of(link) if link else None
            if state is None or state.photos is None:
                continue
            if await _drop_photos(db, front_id, {photo.id for photo in state.photos}):
                changed.add(card_id)
            have = set(await db.scalars(select(KpFrontPhoto.photo_id).where(KpFrontPhoto.front_id == front_id)))
            wanted += [(front_id, card_id, photo) for photo in state.photos if photo.id not in have]
        await db.commit()
    due = [entry for entry in wanted if _photo_wait.get(entry[2].id, now) <= now][:PHOTOS_PER_TICK]
    for front_id, card_id, photo in due:
        _photo_wait[photo.id] = now + PHOTO_RETRY
        content = await _read_photo(client, front_id, photo.id)
        if content is None:
            continue
        try:
            await asyncio.to_thread(photo_storage.store_synced_photo, card_id, f"{photo.id}.jpg", content)
        except Exception as exc:  # a refused file must not stop the other ones
            logger.warning("A photo of KP Front was not kept: %s", type(exc).__name__)
            continue
        async with factory() as db:
            link = await db.get(KpFrontLink, front_id, with_for_update=True)
            if link is None or link.released:
                photo_storage.delete_photo(card_id, f"{photo.id}.jpg")
                continue
            db.add(KpFrontPhoto(photo_id=photo.id, front_id=front_id, incident_id=card_id, taken_at=photo.at))
            await db.commit()
        _photo_wait.pop(photo.id, None)
        changed.add(card_id)
    return sorted(changed)


async def _read_photo(client: httpx.AsyncClient, front_id: uuid.UUID, photo_id: uuid.UUID) -> bytes | None:
    try:
        response = await client.get(
            live_link.photo_url(settings.kp_front_alarm_url, front_id, photo_id),
            headers={"X-Webhook-Secret": settings.kp_front_alarm_secret.strip()},
        )
    except httpx.HTTPError as exc:
        logger.warning("KP Front did not give a photo: %s", type(exc).__name__)
        return None
    return response.content if response.status_code == 200 else None


async def lock_live(db: AsyncSession, card_id: uuid.UUID) -> Incident | None:
    """The card, locked and read again; None when it is not on the board."""
    card = await lock_incident(db, card_id)
    return card if card is not None and card.deleted_at is None else None
