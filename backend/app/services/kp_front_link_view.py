"""The live link to KP Front, read: which card a link is on, and what the card shows of it.

The writing side is `kp_front_link.py`. This half imports no CRUD, so the board's queries
(crud/incidents, crud/feld) can use it.
"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal

from pydantic import AwareDatetime, BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import live_link
from ..config import settings
from ..environment import ROLE_STANDBY, blocked_reason, deployment_role
from ..live_link import Address, Contact, Place, Shared, State, Track
from ..models import Incident, KpFrontLink, KpFrontPhoto
from ..schemas.kp_front_link import (
    FrontContact,
    FrontElsewhere,
    FrontPerson,
    FrontPhoto,
    KpFrontLinkView,
)
from .merge_links import MAX_HOPS

#: After this long without KP Front the card offers a Rapport of its own.
OWN_RAPPORT_AFTER = timedelta(minutes=15)


class SetLeader(BaseModel):
    """The Einsatzleiter KP Front named, and what the card had before."""

    personnel_id: uuid.UUID
    before: uuid.UUID | None = None
    before_manual: bool = False


class Joined(BaseModel):
    """Somebody present in KP Front who is on the card."""

    #: The stay that was looked at, so nobody is put back on the card twice.
    since: AwareDatetime | None = None
    #: The crew row the link wrote; None when somebody here had assigned them.
    assignment_id: uuid.UUID | None = None


class Elsewhere(BaseModel):
    """Somebody present in KP Front who is on another Einsatz or Auftrag here."""

    personnel_id: uuid.UUID
    name: str
    since: AwareDatetime | None = None
    holder_id: uuid.UUID
    on_auftrag: bool = False
    holder: str


class Answers(BaseModel):
    """What people decided on the card, and what the link wrote there (`KpFrontLink.answers`)."""

    #: «Eigener Einsatz»: cards that are not this Einsatz.
    declined: list[uuid.UUID] = Field(default_factory=list)
    #: «Noch offen lassen»: for this end in KP Front.
    keep_open: AwareDatetime | None = None
    #: «Eigenen Rapport schreiben», while KP Front was away.
    own_rapport: bool = False
    #: The board was told that the own Rapport is offered, since KP Front was heard last.
    told_long: bool = False
    #: The state came while another Einsatz counted on the card: it is not on the card yet.
    waiting: bool = False
    leader: SetLeader | None = None
    #: The values both apps may write (kp_front_link_fields).
    tracks: dict[Shared, Track] = Field(default_factory=dict)
    contact_before: Contact | None = None
    #: The address the link asked about on the card.
    offered: str | None = None
    #: By the person's id: who joined from KP Front, and «Bei … lassen» with the Einsatz it was said for.
    joined: dict[uuid.UUID, Joined] = Field(default_factory=dict)
    stay: dict[uuid.UUID, uuid.UUID] = Field(default_factory=dict)
    elsewhere: list[Elsewhere] = Field(default_factory=list)


def enabled() -> bool:
    """Switched on, both ends configured, and a deployment whose data is its own."""
    return (
        settings.kp_front_link
        and settings.kp_front_handoff_configured
        and not settings.demo_mode
        and not blocked_reason("handoff")
        and deployment_role() != ROLE_STANDBY
    )


def answers_of(link: KpFrontLink) -> Answers:
    return Answers.model_validate(link.answers)


def keep_answers(link: KpFrontLink, answers: Answers) -> None:
    link.answers = answers.model_dump(mode="json")


def state_of(link: KpFrontLink) -> State | None:
    return State.model_validate(link.in_state) if link.in_state is not None else None


def active(card_id: uuid.UUID, links: Sequence[KpFrontLink]) -> tuple[KpFrontLink, KpFrontLink | None]:
    """Of the links on one live card: the one that counts, and another one the card has to ask about."""
    if len(links) == 1:
        return links[0], None
    order = sorted(links, key=lambda link: (link.incident_id != card_id, link.created_at, str(link.front_id)))
    chosen = next((link for link in order if link.chosen_card == card_id), None)
    return (chosen, None) if chosen else (order[0], order[1])


async def live_cards(db: AsyncSession, links: Sequence[KpFrontLink]) -> dict[uuid.UUID, uuid.UUID]:
    """The card each link is on now, by the link's id: a merged card's links are on the one it went into."""
    wanted = {link.incident_id for link in links if link.incident_id is not None}
    into: dict[uuid.UUID, uuid.UUID] = {}
    ask = set(wanted)
    for _ in range(MAX_HOPS):
        if not ask:
            break
        rows = await db.execute(
            select(Incident.id, Incident.merged_into_id).where(
                Incident.id.in_(ask), Incident.merged_into_id.is_not(None)
            )
        )
        found = {row.id: row.merged_into_id for row in rows}
        into |= found
        ask = set(found.values()) - into.keys()

    def live(card: uuid.UUID) -> uuid.UUID:
        for _ in range(MAX_HOPS):
            if card not in into:
                break
            card = into[card]
        return card

    return {link.front_id: live(link.incident_id) for link in links if link.incident_id is not None}


async def links_by_card(db: AsyncSession) -> dict[uuid.UUID, list[KpFrontLink]]:
    """Every connected link, by its live card."""
    links = (
        await db.scalars(
            select(KpFrontLink).where(KpFrontLink.incident_id.is_not(None), KpFrontLink.released.is_(False))
        )
    ).all()
    live = await live_cards(db, links)
    found: dict[uuid.UUID, list[KpFrontLink]] = {}
    for link in links:
        found.setdefault(live[link.front_id], []).append(link)
    return found


def _show_shared(view: KpFrontLinkView, card: Incident, state: State, tracks: dict[Shared, Track]) -> None:
    """What the card says of the values both apps may write."""
    key = live_link.value_key
    mine = key(Contact(name=(card.contact or "")[:500], phone=card.contact_phone or ""))
    track, theirs = tracks.get("contact", Track()), key(state.contact)
    if mine and mine == track.taken:
        view.contact_from_front_at = track.taken_at
    if state.contact and live_link.judge("contact", track, mine, theirs, state.refused.get("contact")) == "both":
        view.contact_question = FrontContact(name=state.contact.name, phone=state.contact.phone)
    own = key(Address(address=(card.location_address or "")[:1000]))
    if state.address and own and not live_link.same_value("address", own, key(state.address)):
        there = state.refused.get("address")
        decided = tracks.get("address", Track()).refused or (there and live_link.same_value("address", there, own))
        if decided and card.new_address is None:
            view.address_differs = state.address.address


def _view(
    link: KpFrontLink,
    *,
    status: Literal["linked", "released"],
    now: datetime,
    card: Incident,
    photos: Sequence[KpFrontPhoto] = (),
) -> KpFrontLinkView:
    state, answers = state_of(link), answers_of(link)
    complete = card.status == "complete"
    if status == "released" or state is None:
        return _named(link, status)
    report = state.report
    ended = state.closed_at is not None and complete
    # Closed in both with a complete Rapport: nothing more is to come, so nothing is missing.
    silent = not (ended and report and report.done) and live_link.silent(link.in_at, now, closed=ended)
    in_front = report is not None and not answers.own_rapport
    view = _named(link, status).model_copy(
        update={
            "silent": silent,
            "leader_name": state.leader.name if state.leader else None,
            "on_site_since": state.on_site_since,
            "summary": (report.summary.strip() or None) if report else None,
            "rapport_in_front": in_front,
            "rapport_open": report.open if report else None,
            "rapport_done": bool(report and report.done),
            "offer_own_rapport": bool(
                in_front
                and report
                and not report.done
                and silent
                and (link.in_at is None or now - link.in_at > OWN_RAPPORT_AFTER)
            ),
            "closed_at": state.closed_at,
            "ask_end": state.closed_at is not None and not complete and answers.keep_open != state.closed_at,
            "present": [
                FrontPerson(name=person.name, leads=bool(state.leader and live_link.same_person(person, state.leader)))
                for person in state.people or []
            ],
            "elsewhere": []
            if complete
            else [FrontElsewhere(**row.model_dump(exclude={"on_auftrag"})) for row in answers.elsewhere],
            "photos": [FrontPhoto(incident_id=p.incident_id, filename=f"{p.photo_id}.jpg") for p in photos],
        }
    )
    _show_shared(view, card, state, answers.tracks)
    return view


def _named(link: KpFrontLink, status: Literal["linked", "released", "same", "which"]) -> KpFrontLinkView:
    """Which Einsatz of KP Front it is: every question names it so."""
    place = Place.model_validate(link.place) if link.place else None
    return KpFrontLinkView(
        front_id=link.front_id,
        status=status,
        title=place.title if place else None,
        address=place.address if place else None,
        started_at=place.started_at if place else None,
        as_of=link.in_at,
    )


@dataclass
class CardLink:
    """What `attach` puts on a card."""

    link: KpFrontLinkView | None = None
    question: KpFrontLinkView | None = None


async def views(
    db: AsyncSession, cards: Sequence[Incident], *, now: datetime | None = None
) -> dict[uuid.UUID, CardLink]:
    """The links of these cards, in one go for the whole board. Empty while the link is off."""
    if not cards or not enabled():
        return {}
    now = now or datetime.now(UTC)
    rows = (
        await db.scalars(
            select(KpFrontLink).where(
                or_(KpFrontLink.incident_id.is_not(None), KpFrontLink.candidate_id.in_([card.id for card in cards]))
            )
        )
    ).all()
    live = await live_cards(db, rows)
    found: dict[uuid.UUID, CardLink] = {}
    by_id = {card.id: card for card in cards}
    on_card: dict[uuid.UUID, list[KpFrontLink]] = {}
    for link in rows:
        card_id = live.get(link.front_id)
        if card_id in by_id:
            on_card.setdefault(card_id, []).append(link)
        elif card_id is None and link.candidate_id in by_id and not link.released:
            found.setdefault(link.candidate_id, CardLink()).question = _named(link, "same")
    photos: dict[uuid.UUID, list[KpFrontPhoto]] = {}
    for photo in await db.scalars(
        select(KpFrontPhoto)
        .where(KpFrontPhoto.front_id.in_([link.front_id for links in on_card.values() for link in links]))
        .order_by(KpFrontPhoto.taken_at, KpFrontPhoto.photo_id)
    ):
        photos.setdefault(photo.front_id, []).append(photo)
    for card_id, links in on_card.items():
        card = by_id[card_id]
        connected = [link for link in links if not link.released]
        entry = found.setdefault(card_id, CardLink())
        if not connected:
            entry.link = _view(links[0], status="released", now=now, card=card)
            continue
        counts, ask = active(card_id, connected)
        entry.link = _view(counts, status="linked", now=now, card=card, photos=photos.get(counts.front_id, []))
        if ask is not None:
            entry.question = _named(ask, "which")
    return found


async def attach(db: AsyncSession, cards: Sequence[Incident]) -> None:
    """Put `kp_front_link` and `kp_front_question` on the cards (crud/incidents)."""
    found = await views(db, cards)
    for card in cards:
        entry = found.get(card.id, CardLink())
        card.kp_front_link, card.kp_front_question = entry.link, entry.question


async def front_writes_rapport(db: AsyncSession, cards: Sequence[Incident]) -> set[uuid.UUID]:
    """The cards whose Rapport KP Front writes (services/incident_dispatch.rapport_applies)."""
    return {
        card_id for card_id, entry in (await views(db, cards)).items() if entry.link and entry.link.rapport_in_front
    }
