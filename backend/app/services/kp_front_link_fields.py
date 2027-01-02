"""The live link to KP Front: the values both apps may write, and the people and photos.

`kp_front_link` connects and carries the states; this half says what a state does to the card.

* **Contact and address** follow the shared rules (`live_link.judge`) on one `Track` each. A contact of
  KP Front that counts is written, also an emptied one; two that knew nothing of each other are a
  question. A new address always asks, with the card's own «Neue Adresse» (`new_address`).
* **People** are matched by an id both apps have, never by name. Who is present in KP Front and free here
  joins the crew, once per stay. Somebody on another Einsatz stays there, and the card asks. The link ends
  only a crew row that it wrote and nobody here touched (`_own_rows`).
* **Photos** are read from KP Front in a job of their own (`photo_tick`), and go when it names them no more.

Lock order as in `kp_front_link`: the cards, then the link.
"""

import asyncio
import uuid
from collections.abc import Iterable, Sequence
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from fastapi import HTTPException, Request
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from .. import live_link
from ..config import settings
from ..database import after_commit, async_session_maker
from ..live_link import Address, Contact, Person, Photo, Shared, Track, Verdict
from ..logging_config import get_logger
from ..models import (
    AddressOffer,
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
from ..schemas.incidents import NewAddressAnswer
from ..utils.error_codes import DomainError, ErrorCode
from .kp_front_link_view import (
    Answers,
    Elsewhere,
    Joined,
    Stays,
    answers_of,
    contact_of,
    enabled,
    judged,
    keep_answers,
    rev,
    state_of,
)
from .merge_links import live_incident_id
from .photo_storage import photo_storage

logger = get_logger(__name__)

#: Photos read per run, so a card with many of them holds up no other one.
PHOTOS_PER_TICK = 4
PHOTO_RETRY = timedelta(minutes=1)
PHOTO_SECONDS = 60.0
_photo_wait: dict[uuid.UUID, datetime] = {}


def stale() -> DomainError:
    return DomainError(
        ErrorCode.KP_FRONT_LINK_CHANGED, "Das wurde inzwischen anders beantwortet – bitte den neuen Stand prüfen."
    )


# ---------------------------------------------------------------- what this card says


def look(link: KpFrontLink, card: Incident) -> dict[Shared, tuple[Track, Verdict]]:
    """Judge both values as they are now and keep what this app's own are marked with. Changes nothing on
    the card. `link` is locked."""
    answers = answers_of(link)
    found = judged(link, answers, card)
    tracks = {field: track for field, (track, _verdict) in found.items()}
    if tracks != answers.tracks or answers.tracks_of != card.id:
        if answers.tracks_of != card.id:
            answers.contact_before = answers.offered = None
        answers.tracks, answers.tracks_of = tracks, card.id
        keep_answers(link, answers)
    return found


async def out_fields(db: AsyncSession, card: Incident, link: KpFrontLink, now: datetime) -> dict[str, Any]:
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
    found = look(link, card)
    address, contact = address_of(card), found["contact"][0]
    return {
        "address": address and address.model_copy(update={"mark": found["address"][0].value.mark}),
        "contact": contact_of(card, contact).model_copy(update={"mark": contact.value.mark}),
        "people": [known[p] for p in crew if p in known],
        "vehicles": [names[v] for v in vehicles if v in names],
        "photos": await own_photos(db, card.id),
    }


async def own_photos(db: AsyncSession, card_id: uuid.UUID) -> list[Photo]:
    """The photos taken for this card in KP Rück: of its sent Rekos and its Rapport. Nobody writes down when
    one was taken, and it can arrive much later, so none has a time."""
    lists = [
        *await db.scalars(
            select(RekoReport.photos_json).where(RekoReport.incident_id == card_id, RekoReport.is_draft.is_(False))
        ),
        *await db.scalars(select(SchadenplatzReport.photos_json).where(SchadenplatzReport.incident_id == card_id)),
    ]
    found: set[uuid.UUID] = set()
    for name in (name for names in lists for name in names or []):
        try:
            found.add(uuid.UUID(name.removesuffix(".jpg")))
        except ValueError:
            continue
    return [Photo(id=photo) for photo in sorted(found)]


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
        person.id: Person(
            name=person.name[:200], ids=sorted(ids.get(person.id, []))[: live_link.IDS_MAX], ref=str(person.id)
        )
        for person in people
    }


async def members(db: AsyncSession, people: Sequence[Person]) -> dict[uuid.UUID, Person]:
    """Who the people KP Front names are here. Nobody for a person without an id both apps have."""
    wanted = {one for person in people for one in person.ids}
    if not wanted:
        return {}
    one = PersonnelExternalIdentity.provider + ":" + PersonnelExternalIdentity.external_id
    rows = await db.execute(select(one, PersonnelExternalIdentity.personnel_id).where(one.in_(wanted)))
    known = dict(rows.tuples().all())
    found: dict[uuid.UUID, Person] = {}
    for person in people:
        fits = {known[name] for name in person.ids if name in known}
        if len(fits) == 1:
            found.setdefault(fits.pop(), person)
    return found


async def _own_rows(db: AsyncSession, answers: Answers, card_id: uuid.UUID) -> set[uuid.UUID]:
    """The crew rows of this card that the link wrote and nobody touched. Whoever picks, moves or edits
    a row here stands in `assigned_by`, and it is theirs."""
    written = [joined.assignment_id for joined in answers.joined.values() if joined.assignment_id is not None]
    if not written:
        return set()
    return set(
        await db.scalars(
            select(IncidentAssignment.id).where(
                IncidentAssignment.id.in_(written),
                IncidentAssignment.incident_id == card_id,
                IncidentAssignment.unassigned_at.is_(None),
                IncidentAssignment.assigned_by.is_(None),
                IncidentAssignment.purpose == "crew",
            )
        )
    )


async def follow_people(db: AsyncSession, link: KpFrontLink, card: Incident) -> bool:
    """Put who is present there on the card here. `card` and `link` are locked. Returns whether anything
    changed."""
    from ..crud import assignments as crud  # lazy: crud.assignments imports services
    from ..crud.planned_assignments import ResourceBusyError, jetzt_holders

    state = state_of(link)
    if state is None or state.people is None or card.status == "complete":
        return False
    answers = answers_of(link)
    before = answers.model_copy(deep=True)
    present = await members(db, state.people)
    own = await _own_rows(db, answers, card.id)

    for person_id in sorted(answers.joined.keys() - present.keys()):
        written = answers.joined[person_id].assignment_id
        if written in own and written is not None:
            await crud.unassign_resource(db, written, None, None, incident_id=card.id)
            del answers.joined[person_id]
        # Taken off here, or the desk's own: the stay is remembered, so the same one puts nobody back.

    await db.flush()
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
    for person_id in sorted(present.keys() & here):
        known, stay = answers.joined.get(person_id), present[person_id].stay
        written = known.assignment_id if known and known.assignment_id in own else None
        answers.joined[person_id] = Joined(stay=max(stay, known.stay if known else 0), assignment_id=written)

    away = sorted(present.keys() - here)
    holders = await jetzt_holders(db, card.event_id, "personnel", away)
    answers.elsewhere = []
    for person_id in away:
        person, known = present[person_id], answers.joined.get(person_id)
        # Was on the card in this stay: somebody here took them off or moved them on.
        if known is not None and person.stay <= known.stay:
            continue
        if holders[person_id]:
            at = holders[person_id][0]
            if answers.stay.get(person_id) != Stays(holder_id=at.holder_id, stay=person.stay):
                answers.elsewhere.append(
                    Elsewhere(
                        personnel_id=person_id,
                        name=person.name,
                        since=person.since,
                        holder_id=at.holder_id,
                        on_auftrag=at.kind == "group",
                        holder=at.label,
                        stay=person.stay,
                    )
                )
            continue
        if person_id not in checked_in:
            continue
        try:
            row = await crud.assign_resource(db, card.id, "personnel", person_id, None, None, exclusive=True)
        except (crud.ResourceNotAssignableError, ResourceBusyError):
            continue
        answers.joined[person_id] = Joined(stay=person.stay, assignment_id=row.id)
    if answers == before:
        return False
    keep_answers(link, answers)
    await db.flush()
    return True


async def release_people(db: AsyncSession, link: KpFrontLink, card: Incident) -> None:
    """The crew the link put on the card goes with it, as far as nobody here touched it. `card` is locked."""
    from ..crud.assignments import unassign_resource  # lazy: crud.assignments imports services

    answers = answers_of(link)
    own = await _own_rows(db, answers, card.id) if card.status != "complete" else set()
    for person_id, joined in list(answers.joined.items()):
        if joined.assignment_id in own and joined.assignment_id is not None:
            await unassign_resource(db, joined.assignment_id, None, None, incident_id=card.id)
            del answers.joined[person_id]
    answers.elsewhere = []
    keep_answers(link, answers)


def reset(link: KpFrontLink) -> None:
    """The link is on no card any more: what was decided on the old one says nothing about the next."""
    answers = answers_of(link)
    answers.tracks, answers.joined, answers.stay, answers.elsewhere = {}, {}, {}, []
    answers.tracks_of = answers.contact_before = answers.offered = None
    keep_answers(link, answers)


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


def address_of(card: Incident) -> Address | None:
    text = (card.location_address or "").strip()
    lat, lng = (None if axis is None else float(axis) for axis in (card.location_lat, card.location_lng))
    return Address(address=text[:1000], lat=lat, lng=lng) if text else None


def follow_values(link: KpFrontLink, card: Incident, now: datetime) -> bool:
    """What KP Front's contact and address do to the card. `card` and `link` are locked. Returns whether
    the card changed."""
    state, found = state_of(link), look(link, card)
    if state is None:
        return False
    answers, changed = answers_of(link), False

    track, verdict = found["contact"]
    if verdict == "theirs" and state.contact is not None:
        if track.taken_at is None or answers.contact_before is None:
            answers.contact_before = track
        _write_contact(card, state.contact, now)
        answers.tracks["contact"] = live_link.take(track, state.contact, now)
        changed = True

    track, verdict = found["address"]
    offer = card.address_offer
    if verdict in ("theirs", "both") and state.address is not None:
        asked = offer is not None and live_link.same_value(_offered(offer), state.address)
        if asked and offer and offer["answer"] == "refused" and not offer.get("kept"):
            answers.tracks["address"] = live_link.keep(track, state.address)
            # For these two values only: after the next change here or there it is a question again.
            card.address_offer = {**offer, "kept": True}
        elif asked or offer is None or offer["answer"] is not None or offer["address"] == answers.offered:
            new = _offer(card, track, state.address)
            answers.offered = state.address.address
            if offer != new:
                card.address_offer, changed = new, True
        # Else the alarm itself asks about another address: one question at a time.
    elif _withdraw(answers.offered, card):
        changed = True
    if changed:
        card.updated_at = now
    keep_answers(link, answers)
    return changed


def _offer(card: Incident, track: Track, theirs: Address) -> AddressOffer:
    """KP Front's address as the question on the card (`new_address`)."""
    offer: AddressOffer = {
        "address": theirs.address,
        "lat": theirs.lat,
        "lng": theirs.lng,
        "revision": card.address_offer["revision"] if card.address_offer else None,
        "answer": None,
        "front": True,
    }
    if live_link.same_value(track.value.model_copy(update={"lat": None}), theirs):
        offer["pin"] = True
    return offer


def behind(link: KpFrontLink, card: Incident) -> bool:
    """Whether somebody changed or answered a value on the card since `follow_values` ran."""
    answers = answers_of(link)
    found = judged(link, answers, card)
    if answers.tracks_of != card.id or any(track != answers.tracks.get(field) for field, (track, _v) in found.items()):
        return True
    offer = card.address_offer
    return found["address"][1] in ("theirs", "both") and (offer is None or offer["answer"] is not None)


def take_off(link: KpFrontLink, card: Incident, now: datetime) -> None:
    """The card has its own values again: a contact the link wrote and nobody confirmed or changed goes
    back to what stood there, and an open question is withdrawn. `card` is locked."""
    answers = answers_of(link)
    track, before = answers.tracks.get("contact"), answers.contact_before
    # `taken_at`: the value is still the one the link wrote, not one somebody typed over it.
    stands = (
        track is not None and track.taken_at is not None and live_link.same_value(track.value, contact_of(card, track))
    )
    if stands and before is not None and isinstance(before.value, Contact):
        _write_contact(card, before.value, now)
        answers.tracks["contact"] = before
    if _withdraw(answers.offered, card):
        card.updated_at = now
    answers.contact_before = answers.offered = None
    keep_answers(link, answers)


def answer_contact(link: KpFrontLink, card: Incident, *, take: bool, shown: str | None) -> None:
    """One of the two contacts on the card; a 409 when it is another question by now, or none. `shown`:
    the `rev` of the question."""
    now = datetime.now(UTC)
    state, (track, verdict) = state_of(link), look(link, card)["contact"]
    open_to = ("both", "apart") if take else ("both",)
    if state is None or state.contact is None or verdict not in open_to or rev(track, state.contact) != shown:
        raise stale()
    answers = answers_of(link)
    if take:
        _write_contact(card, state.contact, now)
        track = live_link.take(track, state.contact, now)
    else:
        track = live_link.keep(track, state.contact)
    answers.tracks["contact"], answers.contact_before = track, None
    keep_answers(link, answers)


async def take_address(
    db: AsyncSession, link: KpFrontLink, card: Incident, *, shown: str | None, user: User, request: Request | None
) -> None:
    """«Übernehmen» on the address the two apps were told to keep apart; a 409 when it is another one by now.
    `shown`: its `rev`."""
    from . import new_address  # lazy: it imports half the app

    state, (track, verdict) = state_of(link), look(link, card)["address"]
    if state is None or state.address is None or verdict != "apart" or rev(track, state.address) != shown:
        raise stale()
    card.address_offer = _offer(card, track, state.address)
    reply = NewAddressAnswer(address=state.address.address, rev=card.new_address_rev, take=True)
    await new_address.answer(db, card, reply, user=user, request=request)


def _offered(offer: AddressOffer) -> Address:
    return Address(address=offer["address"][:1000], lat=offer["lat"], lng=offer["lng"])


def _withdraw(offered: str | None, card: Incident) -> bool:
    """Take back a question of the link that is still open."""
    offer = card.address_offer
    if not offered or not offer or offer["address"] != offered or offer["answer"] is not None:
        return False
    card.address_offer = {**offer, "answer": "withdrawn"}
    return True


def _write_contact(card: Incident, contact: Contact, now: datetime) -> None:
    card.contact, card.contact_phone = contact.name.strip() or None, contact.phone.strip()[:50] or None
    card.updated_at = now


# ---------------------------------------------------------------- photos


async def _match_photos(db: AsyncSession) -> set[uuid.UUID]:
    """Remove the photos KP Front names no more, and those of a link that is released, and take a
    corrected time. The files go after the commit. Returns the cards that changed."""
    links = (
        await db.scalars(
            select(KpFrontLink)
            .where(KpFrontLink.front_id.in_(select(KpFrontPhoto.front_id)))
            .order_by(KpFrontLink.front_id)
            .with_for_update(skip_locked=True)
        )
    ).all()
    named: dict[uuid.UUID, dict[uuid.UUID, datetime | None] | None] = {}
    for link in links:
        connected = not (link.released or link.withdrawn or link.incident_id is None)
        state = state_of(link) if connected else None
        # None: connected, and KP Front does not say.
        named[link.front_id] = (
            {} if not connected else {p.id: p.at for p in state.photos} if state and state.photos is not None else None
        )
    changed: set[uuid.UUID] = set()
    for photo in await db.scalars(select(KpFrontPhoto).where(KpFrontPhoto.front_id.in_(named))):
        keep = named[photo.front_id]
        if keep is not None and photo.photo_id not in keep:
            await db.delete(photo)
            after_commit(db, photo_storage.delete_photo, photo.incident_id, f"{photo.file_id}.jpg")
            changed.add(photo.incident_id)
        elif keep is not None and photo.taken_at != keep[photo.photo_id]:
            photo.taken_at = keep[photo.photo_id]
            changed.add(photo.incident_id)
    return changed


async def photo_tick(factory: async_sessionmaker[AsyncSession] | None = None, *, now: datetime | None = None) -> None:
    """Bring the photos of KP Front in line with what it names. A job of its own, so a slow photo holds up
    no state. No transaction is open while one is read."""
    from . import kp_front_link  # lazy: it imports this module

    if not enabled():
        return
    session, at = factory or async_session_maker, now or datetime.now(UTC)
    async with session() as db:
        changed = await _match_photos(db)
        wanted = await _missing(db)
        for card_id in changed:
            await kp_front_link.tell_card(db, card_id)
        await db.commit()
    due = [entry for entry in wanted if _photo_wait.get(entry[1].id, at) <= at][:PHOTOS_PER_TICK]
    if not due:
        return
    async with kp_front_link.client() as client:
        for front_id, photo in due:
            _photo_wait[photo.id] = at + PHOTO_RETRY
            content = await _read_photo(client, front_id, photo.id)
            if content is None:
                continue
            async with session() as db:
                if await _keep_photo(db, front_id, photo, content):
                    _photo_wait.pop(photo.id, None)


async def _missing(db: AsyncSession) -> list[tuple[uuid.UUID, Photo]]:
    """The photos that connected Einsätze of KP Front name and this board does not have."""
    rows = await db.execute(
        select(KpFrontLink.front_id, KpFrontLink.in_state["photos"]).where(
            KpFrontLink.incident_id.is_not(None),
            KpFrontLink.released.is_(False),
            func.jsonb_typeof(KpFrontLink.in_state["photos"]) == "array",
        )
    )
    named = [(front_id, Photo.model_validate(photo)) for front_id, photos in rows.tuples() for photo in photos]
    have = set(await db.scalars(select(KpFrontPhoto.photo_id)))
    return [(front_id, photo) for front_id, photo in named if photo.id not in have]


async def _keep_photo(db: AsyncSession, front_id: uuid.UUID, photo: Photo, content: bytes) -> bool:
    """One row and one file per photo, and none when KP Front took it back meanwhile."""
    from . import kp_front_link  # lazy: it imports this module

    link, card = await kp_front_link.locked(db, front_id)
    state = state_of(link) if link is not None and not link.released else None
    if card is None or state is None or photo.id not in {named.id for named in state.photos or []}:
        return False
    file_id = uuid.uuid4()
    row = insert(KpFrontPhoto).values(
        photo_id=photo.id, file_id=file_id, front_id=front_id, incident_id=card.id, taken_at=photo.at
    )
    if not await db.scalar(row.on_conflict_do_nothing().returning(KpFrontPhoto.photo_id)):
        return True
    try:
        await asyncio.to_thread(photo_storage.store_synced_photo, card.id, f"{file_id}.jpg", content)
    except (HTTPException, OSError) as exc:  # a refused file must not stop the other ones
        logger.warning("A photo of KP Front was not kept: %s", type(exc).__name__)
        await db.rollback()
        return False
    try:
        await kp_front_link.tell_card(db, card.id)
        await db.commit()
    except BaseException:
        photo_storage.delete_photo(card.id, f"{file_id}.jpg")
        raise
    return True


async def _read_photo(client: httpx.AsyncClient, front_id: uuid.UUID, photo_id: uuid.UUID) -> bytes | None:
    url = live_link.photo_url(settings.kp_front_alarm_url, front_id, photo_id)
    content = bytearray()
    try:
        async with (
            asyncio.timeout(PHOTO_SECONDS),
            client.stream("GET", url, headers={"X-Webhook-Secret": settings.kp_front_link}) as response,
        ):
            if response.status_code != 200:
                return None
            async for chunk in response.aiter_bytes():
                content += chunk
                if len(content) > photo_storage.max_size_bytes:
                    logger.warning("A photo of KP Front was not kept: too large")
                    return None
    except (httpx.HTTPError, TimeoutError) as exc:
        logger.warning("KP Front did not give a photo: %s", type(exc).__name__)
        return None
    return bytes(content)


async def photo_for_front(
    db: AsyncSession, incident_id: uuid.UUID, photo_id: uuid.UUID
) -> tuple[uuid.UUID, str] | None:
    """Where a photo lies that a connected card names, for KP Front: the live card and the file.
    `incident_id`: the card the link was made with."""
    connected = select(KpFrontLink.front_id).where(
        KpFrontLink.incident_id == incident_id, KpFrontLink.released.is_(False)
    )
    if await db.scalar(connected.limit(1)) is None:
        return None
    card_id = await live_incident_id(db, incident_id)
    named = photo_id in {photo.id for photo in await own_photos(db, card_id)}
    return (card_id, f"{photo_id}.jpg") if named else None
