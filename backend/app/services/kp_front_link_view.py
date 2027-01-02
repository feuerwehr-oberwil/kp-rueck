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
from ..live_link import Decision, Place, State
from ..models import Incident, KpFrontLink
from ..schemas.kp_front_link import KpFrontLinkView
from .merge_links import MAX_HOPS

#: After this long without KP Front the card offers a Rapport of its own.
OWN_RAPPORT_AFTER = timedelta(minutes=15)


class SetLeader(BaseModel):
    """The Einsatzleiter KP Front named, and what the card had before."""

    personnel_id: uuid.UUID
    before: uuid.UUID | None = None
    before_manual: bool = False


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
    #: The card that has what the link writes (kp_front_link._arrange). None: no card has it.
    on_card: uuid.UUID | None = None
    leader: SetLeader | None = None


def enabled() -> bool:
    """Switched on, both ends configured, and a deployment whose data is its own."""
    return (
        bool(settings.kp_front_link)
        and settings.kp_front_handoff_configured
        and not settings.demo_mode
        and not blocked_reason("handoff")
        and deployment_role() != ROLE_STANDBY
    )


def decision_of(link: KpFrontLink) -> Decision:
    return Decision(frozenset(link.steps))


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


def _silent(link: KpFrontLink, state: State, now: datetime, complete: bool) -> bool:
    """Whether the card says that KP Front is not reachable. Closed in both with a complete Rapport, nothing
    more is to come, so nothing is missing."""
    ended = state.closed_at is not None and complete
    return not (ended and state.report and state.report.done) and live_link.silent(link.in_at, now, closed=ended)


def offers_own_rapport(link: KpFrontLink, now: datetime, complete: bool) -> bool:
    """«Eigenen Rapport schreiben»: KP Front writes the Rapport, is away for long, and it is not complete."""
    state = state_of(link)
    return bool(
        state
        and state.report
        and not state.report.done
        and not answers_of(link).own_rapport
        and _silent(link, state, now, complete)
        and (link.in_at is None or now - link.in_at > OWN_RAPPORT_AFTER)
    )


def _view(
    link: KpFrontLink, *, status: Literal["linked", "released"], now: datetime, complete: bool
) -> KpFrontLinkView:
    state, answers = state_of(link), answers_of(link)
    if status == "released" or state is None:
        return _named(link, status)
    report = state.report
    return _named(link, status).model_copy(
        update={
            "silent": _silent(link, state, now, complete),
            "leader_name": state.leader.name if state.leader else None,
            "on_site_since": state.on_site_since,
            "summary": (report.summary.strip() or None) if report else None,
            "rapport_in_front": report is not None and not answers.own_rapport,
            "rapport_open": report.open if report else None,
            "rapport_done": bool(report and report.done),
            "offer_own_rapport": offers_own_rapport(link, now, complete),
            "closed_at": state.closed_at,
            "open_there": report is not None and complete and state.closed_at is None,
            "ask_end": state.closed_at is not None and not complete and answers.keep_open != state.closed_at,
        }
    )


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
    for card_id, links in on_card.items():
        complete = by_id[card_id].status == "complete"
        connected = [link for link in links if not link.released]
        entry = found.setdefault(card_id, CardLink())
        if not connected:
            entry.link = _view(links[0], status="released", now=now, complete=complete)
            continue
        counts, ask = active(card_id, connected)
        entry.link = _view(counts, status="linked", now=now, complete=complete)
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
