"""The live link to KP Front: a card and an Einsatz of KP Front that are the same one follow each other.

The contract is `app/live_link.py`, the whole picture docs/LIVE-LINK.md. `KP_FRONT_LINK` holds the
secret both apps share for it and switches it on; what goes out goes to `KP_FRONT_ALARM_URL`. Never in
the demo, on staging, on a standby box, or for an Übung.

* **Who connects:** only KP Front asks (`receive`). A certain match connects by itself (`_certain`):
  its Einsatz came to this card, was handed over from it, or both hold the same alarm. A card at the
  same place and time is asked, «Gleicher Einsatz?» (`_candidate`), one question per card.
* **Which card:** the row keeps the card it was connected to first, and that id is the card's for KP
  Front. The live one is read through `merged_into_id`. Two Einsätze on one merged card: the card asks
  which one counts, and its own goes on until the answer (`active`).
* **What comes in** is kept whole in `in_state`, and the board reads it from there
  (`kp_front_link_view.attach`). The Einsatzleiter is written to the card; contact, address, people and
  photos follow `kp_front_link_fields`.
* **What the link writes to a card** is on one card at most, `Answers.on_card`, with what stood there
  before. One rule (`_arrange`): a card holds the values of the link that counts on it, and every other
  link took its own back. A merge and «Trennen» run inside `moving`, so they see the cards' own values.
* **What goes out** is the card's whole state, sent by `tick` on a change and as a sign of life. No
  action on the board waits for KP Front, and no transaction is open while it is asked.

Lock order: the Einsatz of KP Front (advisory, `receive`), then the cards by id, then the link rows by
id. Whoever holds a link row waits for no card.

Logs name ids and status codes only, never a person, a number or the secret.
"""

import asyncio
import uuid
from collections.abc import AsyncIterator, Collection
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta

import httpx
from fastapi import Request
from pydantic import ValidationError
from sqlalchemy import String, and_, cast, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from .. import live_link
from ..config import settings
from ..crud.locking import lock_incident
from ..database import after_commit, async_session_maker
from ..live_link import Answer, Decision, Envelope, Person, Place, State
from ..logging_config import get_logger
from ..models import (
    AuditLog,
    DiveraEmergency,
    Event,
    Incident,
    IncidentAssignment,
    KpFrontLink,
    StatusTransition,
    User,
)
from ..schemas.kp_front_link import LinkAnswer
from ..websocket_manager import broadcast_incident_update
from . import kp_front_handoff
from . import kp_front_link_fields as fields
from .audit import log_action
from .duplicates import DUPLICATE_RADIUS_M, addresses_match
from .event_lead import system_leads
from .kp_front_link_view import (
    OWN_RAPPORT_AFTER,
    Elsewhere,
    SetLeader,
    active,
    answers_of,
    decision_of,
    enabled,
    keep_answers,
    links_by_card,
    live_cards,
    state_of,
)
from .merge_links import live_incident_id, merged_into_ids
from .notification_service import _haversine_distance_meters

logger = get_logger(__name__)

#: An Einsatz of KP Front and a card that started further apart than this are never offered as one.
SAME_TIME = timedelta(hours=4)
LINKED_ACTION = "kp_front_linked"
RELEASED_ACTION = "kp_front_link_released"


# ---------------------------------------------------------------- which card


async def _stands(db: AsyncSession, card: Incident | None, *, new: bool) -> bool:
    """Whether KP Front's Einsatz can be this card: on the board, and real. A new connection also
    wants an Ereignis that is not archived."""
    if card is None or card.deleted_at is not None:
        return False
    event = await db.get(Event, card.event_id)
    return event is not None and not event.training_flag and not (new and event.archived_at is not None)


async def _certain(db: AsyncSession, envelope: Envelope) -> uuid.UUID | None:
    """The card that is this Einsatz without a doubt, or None."""
    async for found in _claims(db, envelope):
        if await _stands(db, await db.get(Incident, await live_incident_id(db, found)), new=True):
            return found
    return None


async def _claims(db: AsyncSession, envelope: Envelope) -> AsyncIterator[uuid.UUID]:
    """Every card something names as this Einsatz, the surest first."""
    if envelope.peer is not None and await db.get(Incident, envelope.peer) is not None:
        yield envelope.peer  # connected before, and this board was restored from a backup since
    front_id = str(envelope.incident)
    own = select(Incident.id).where(Incident.source == live_link.FRONT, Incident.source_ref == front_id)
    for found in await db.scalars(own.order_by(Incident.created_at)):
        yield found
    handed_over = select(AuditLog.resource_id).where(
        AuditLog.action_type == kp_front_handoff.AUDIT_ACTION,
        AuditLog.changes_json["kp_front_incident_id"].astext == front_id,
    )
    for handed in await db.scalars(handed_over.order_by(AuditLog.timestamp)):
        if handed is not None and await db.get(Incident, handed) is not None:
            yield handed
    for alarm in envelope.alarms:
        if alarm.source == live_link.RUECK:
            try:
                card = await db.get(Incident, uuid.UUID(alarm.id))
            except ValueError:
                card = None
            if card is not None:
                yield card.id
            continue
        of_alarm = select(DiveraEmergency.created_incident_id).where(
            DiveraEmergency.source == alarm.source,
            or_(DiveraEmergency.source_id == alarm.id, cast(DiveraEmergency.divera_id, String) == alarm.id),
            DiveraEmergency.created_incident_id.is_not(None),
        )
        for made in await db.scalars(of_alarm):
            if made is not None:
                yield made
        named = select(Incident.id).where(Incident.source == alarm.source, Incident.source_ref == alarm.id)
        for found in await db.scalars(named.order_by(Incident.created_at)):
            yield found


async def same_time(db: AsyncSession, card: Incident, at: datetime) -> bool:
    """Whether the card's alarm went out about then. A card without an alarm time counts from when it was made."""
    started = await kp_front_handoff.alarm_started_at(db, card) or card.created_at
    return abs(started - at) <= SAME_TIME


async def _candidate(
    db: AsyncSession, place: Place, declined: Collection[uuid.UUID], front_id: uuid.UUID
) -> uuid.UUID | None:
    """The open card at the same place and time, the nearest first. A hint, never a proof. Not one
    that is connected, or that is asked about another Einsatz of KP Front: one question per card."""
    asked = select(KpFrontLink.candidate_id).where(
        KpFrontLink.candidate_id.is_not(None), KpFrontLink.front_id != front_id
    )
    cards = (
        await db.scalars(
            select(Incident)
            .join(Event, Event.id == Incident.event_id)
            .where(
                Event.training_flag.is_(False),
                Event.archived_at.is_(None),
                Incident.deleted_at.is_(None),
                Incident.merged_into_id.is_(None),
                Incident.status != "complete",
                # Roughly: an alarm can be put on the board long after it went out (`same_time`).
                Incident.created_at.between(place.started_at - SAME_TIME, place.started_at + 12 * SAME_TIME),
                Incident.id.not_in({*declined, *await links_by_card(db)}),
                Incident.id.not_in(asked),
            )
        )
    ).all()
    near: list[tuple[float, datetime, uuid.UUID]] = []
    for card in cards:
        distance = None
        if None not in (place.lat, place.lng, card.location_lat, card.location_lng):
            distance = _haversine_distance_meters(
                place.lat,  # type: ignore[arg-type]
                place.lng,  # type: ignore[arg-type]
                float(card.location_lat),  # type: ignore[arg-type]
                float(card.location_lng),  # type: ignore[arg-type]
            )
        here = addresses_match(place.address, card.location_address) or (
            distance is not None and distance <= DUPLICATE_RADIUS_M
        )
        if here and await same_time(db, card, place.started_at):
            near.append((distance if distance is not None else DUPLICATE_RADIUS_M, card.created_at, card.id))
    return min(near)[2] if near else None


# ---------------------------------------------------------------- what the link writes to a card


async def _on_card(db: AsyncSession, card_id: uuid.UUID) -> list[KpFrontLink]:
    """The connected links of a live card, locked. The caller holds the card."""
    await db.flush()
    cards = [card_id, *await merged_into_ids(db, card_id)]
    links = await db.scalars(
        select(KpFrontLink)
        .where(KpFrontLink.incident_id.in_(cards), KpFrontLink.released.is_(False))
        .order_by(KpFrontLink.front_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return list(links)


async def locked(db: AsyncSession, front_id: uuid.UUID) -> tuple[KpFrontLink | None, Incident | None]:
    """A link with the card it is on, both locked, the cards first."""
    held: dict[uuid.UUID, Incident | None] = {}
    while True:
        link = await db.get(KpFrontLink, front_id, populate_existing=True)
        if link is None:
            return None, None
        wanted = {card_id for card_id in (await _card_of(db, link), answers_of(link).on_card) if card_id is not None}
        for card_id in sorted(wanted - held.keys()):
            held[card_id] = await lock_incident(db, card_id)
        link = await db.get(KpFrontLink, front_id, with_for_update=True, populate_existing=True)
        if link is None:
            return None, None
        live = await live_incident_id(db, link.incident_id) if link.incident_id else None
        if live is None or live in held:
            return link, held[live] if live else None
        # Merged between the two reads: the lock of the row goes with the next round's card.


async def _arrange(db: AsyncSession, card: Incident, *, overruled: Collection[uuid.UUID] = ()) -> None:
    """The card holds the values of the link that counts on it, and of no other. The caller holds the
    card, and every card whose values it took off before."""
    links = await _on_card(db, card.id)
    if not links:
        return
    counts, _ask = active(card.id, links)
    for link in links:
        if link is not counts:
            await _take_off(db, link)
    state = state_of(counts)
    if state is None or answers_of(counts).on_card == card.id:
        return
    await _take_off(db, counts)
    await _apply(db, counts, card, None, state, leader=counts.front_id not in overruled)
    keep_answers(counts, answers_of(counts).model_copy(update={"on_card": card.id}))
    await db.flush()


async def _take_off(db: AsyncSession, link: KpFrontLink) -> bool:
    """The link's values leave the card they are on. False when somebody picked another one there since."""
    answers = answers_of(link)
    if answers.on_card is None:
        return True
    card = await lock_incident(db, answers.on_card)
    stood = card is None or await _undo_leader(db, link, card)
    if card is not None:
        fields.take_off(link, card, datetime.now(UTC))
    keep_answers(link, answers_of(link).model_copy(update={"on_card": None}))
    await db.flush()
    return stood


@asynccontextmanager
async def moving(db: AsyncSession, *card_ids: uuid.UUID) -> AsyncIterator[None]:
    """Around a merge or «Trennen» of these cards, which the caller holds: while they change they have
    their own values, and after it each card has those of the link that counts on it."""
    links = {link.front_id: link for card_id in card_ids for link in await _on_card(db, card_id)}
    overruled = {front_id for front_id, link in links.items() if not await _take_off(db, link)}
    yield
    await db.flush()
    for card_id in card_ids:
        card = await db.get(Incident, card_id)
        if card is not None and card.deleted_at is None:
            await _arrange(db, card, overruled=overruled)


# ---------------------------------------------------------------- what comes in


async def receive(db: AsyncSession, envelope: Envelope, *, now: datetime | None = None) -> Answer:
    """Take one envelope of KP Front. Flushes; the caller commits."""
    now = now or datetime.now(UTC)
    # Two deliveries of one Einsatz wait for each other, also the two first ones.
    await db.execute(select(func.pg_advisory_xact_lock(func.hashtextextended(f"kp-front-link:{envelope.incident}", 0))))
    link, card = await locked(db, envelope.incident)
    if link is None and envelope.decision.apart:
        # Kept, so an envelope from before it that arrives later connects nothing.
        db.add(KpFrontLink(front_id=envelope.incident, answers={}, **envelope.decision._asdict()))
        await db.flush()
    if link is not None:
        decided = live_link.later(decision_of(link), envelope.decision)
        if decided != decision_of(link):
            await _decide(db, link, decided)
            if decided == envelope.decision:
                link.sent_turn = decided.turn  # KP Front knows its own decision
        if envelope.turn < decided.turn:
            return Answer(status="apart", **decided._asdict())
    if link is None or decision_of(link).apart:
        decided = decision_of(link) if link else envelope.decision
        if decided.apart:
            return Answer(status="apart", **decided._asdict())
    if link is not None and link.incident_id is not None:
        if envelope.peer not in (None, link.incident_id):
            return Answer(status="unknown", turn=link.turn)  # not its card: it asks afresh
        if not await _stands(db, card, new=False):
            await _detach(db, link)
            card = None

    if card is None:
        link, card, answer = await _find(db, envelope, link)
        if answer is not None:
            return answer
    if link is None or card is None:
        return Answer(status="unknown")
    return await _take(db, link, card, envelope, now)


async def _find(
    db: AsyncSession, envelope: Envelope, link: KpFrontLink | None
) -> tuple[KpFrontLink | None, Incident | None, Answer | None]:
    """Connect an Einsatz that has no card yet, or ask about one. Its row, when it has one, is on no
    card, so nobody who holds the card that is locked here waits for it."""
    found = await _certain(db, envelope)
    if found is not None:
        card = await lock_incident(db, await live_incident_id(db, found))
        if card is None or not await _stands(db, card, new=True):
            return link, None, Answer(status="unknown")
        if link is None:
            link = KpFrontLink(front_id=envelope.incident, turn=envelope.turn, answers={})
            db.add(link)
        asked = link.candidate_id or card.id
        await _connect(db, link, found, card)
        await log_action(db, LINKED_ACTION, "incident", card.id)
        for card_id in {card.id, asked}:
            await tell_card(db, card_id)
        return link, card, None
    if envelope.place is None:
        return link, None, Answer(status="unknown")
    declined = answers_of(link).declined if link else []
    candidate = await _candidate(db, envelope.place, declined, envelope.incident)
    if candidate is not None:
        # Looked up again under the card's lock: another Einsatz may have asked there meanwhile.
        await lock_incident(db, candidate)
        if await _candidate(db, envelope.place, declined, envelope.incident) != candidate:
            candidate = None
    if link is None and candidate is None:
        return None, None, Answer(status="unknown")
    if link is None:
        link = KpFrontLink(front_id=envelope.incident, turn=envelope.turn, answers={})
        db.add(link)
    before, link.candidate_id, link.place = link.candidate_id, candidate, envelope.place.model_dump(mode="json")
    await db.flush()
    if before != candidate:
        for shown in (before, candidate):
            if shown is not None:
                await tell_card(db, shown)
    return link, None, Answer(status="waiting" if candidate else "unknown", turn=link.turn)


async def _connect(db: AsyncSession, link: KpFrontLink, card_id: uuid.UUID, card: Incident) -> None:
    """The link is this card's now, `card` the live one. Nobody else is asked about it any more."""
    link.incident_id, link.candidate_id = card_id, None
    await db.flush()
    await db.execute(update(KpFrontLink).where(KpFrontLink.candidate_id == card.id).values(candidate_id=None))


async def _take(db: AsyncSession, link: KpFrontLink, card: Incident, envelope: Envelope, now: datetime) -> Answer:
    """A connected Einsatz: keep its state when it is newer than the one here."""
    if not (await system_leads(db))(card.event_id):
        return Answer(status="paused", turn=link.turn)
    if envelope.place:
        link.place = envelope.place.model_dump(mode="json")
    told = link.in_at, link.told_silent
    news, before = "old", state_of(link)
    if envelope.state is not None:
        news = live_link.news(envelope, link.in_version, link.in_digest)
    if news == "new" and envelope.state is not None:
        if answers_of(link).on_card == card.id:
            fields.look(link, card, now)  # a change from before this state
        link.in_state = envelope.state.model_dump(mode="json")
        link.in_version, link.in_digest = envelope.version, envelope.digest
        if answers_of(link).on_card == card.id:
            await _apply(db, link, card, before, envelope.state)
    if news != "old":
        link.in_at, link.told_silent = now, False
        if answers_of(link).told_long:
            keep_answers(link, answers_of(link).model_copy(update={"told_long": False}))
    await _arrange(db, card)
    counts, _ask = active(card.id, await _on_card(db, card.id))
    answer = Answer(
        status="linked" if counts is link else "apart",
        incident=link.incident_id,
        number=card.number,
        have=link.in_version,
        digest=link.in_digest,
        turn=link.turn,
    )
    if counts is not link:  # kept, so «Dieser zählt» and «Trennen» have its values at once
        return answer
    # A sign of life too: somebody may be free by now, or assigned elsewhere.
    changed = news == "same" and await _follow(db, link, card, now)
    # A new minute of «Stand» is told too, or an unchanged card would seem to fall behind.
    if changed or news == "new" or told[1] or told[0] is None or _minute(told[0]) != _minute(link.in_at):
        await tell_card(db, card.id)
    return answer


async def _follow(db: AsyncSession, link: KpFrontLink, card: Incident, now: datetime) -> bool:
    """The same state again, on a card that may have changed. Both are locked."""
    values = fields.follow_values(link, card, now)
    return await fields.follow_people(db, link, card) or values


def _minute(at: datetime | None) -> datetime | None:
    return at.astimezone(UTC).replace(second=0, microsecond=0) if at else None


async def _apply(
    db: AsyncSession, link: KpFrontLink, card: Incident, before: State | None, state: State, *, leader: bool = True
) -> None:
    """What a new state writes to the card itself. `card` is locked. `leader`: False when somebody
    picked another one here."""
    fields.follow_values(link, card, datetime.now(UTC))
    await fields.follow_people(db, link, card)
    if leader and state.leader != (before.leader if before else None):
        await _set_leader(db, link, card, state.leader)


async def _set_leader(db: AsyncSession, link: KpFrontLink, card: Incident, leader: Person | None) -> None:
    """The scene knows who leads: its Einsatzleiter is this card's, until «Verbindung lösen» or a
    later pick here. Somebody the roster does not know by id shows in the block from KP Front only."""
    person_id = next(iter(await fields.members(db, [leader])), None) if leader else None
    if person_id is None:
        await _undo_leader(db, link, card)
        return
    answers = answers_of(link)
    before = answers.leader
    if before is None or before.personnel_id != card.leader_personnel_id:
        # The first one from there, or somebody picked another one here since: that one comes back.
        before = SetLeader(personnel_id=person_id, before=card.leader_personnel_id, before_manual=card.leader_manual)
    answers.leader = before.model_copy(update={"personnel_id": person_id})
    keep_answers(link, answers)
    await _write_leader(db, card, person_id)
    card.leader_manual = True
    await db.flush()


async def _write_leader(db: AsyncSession, card: Incident, personnel_id: uuid.UUID | None) -> None:
    crew = (
        IncidentAssignment.incident_id == card.id,
        IncidentAssignment.resource_type == "personnel",
        IncidentAssignment.unassigned_at.is_(None),
    )
    # Off first: one active leader per card (a partial unique index).
    await db.execute(update(IncidentAssignment).where(*crew).values(is_leader=False))
    if personnel_id is not None:
        await db.execute(
            update(IncidentAssignment)
            .where(*crew, IncidentAssignment.resource_id == personnel_id)
            .values(is_leader=True)
        )
    card.leader_personnel_id = personnel_id
    card.updated_at = datetime.now(UTC)


async def _undo_leader(db: AsyncSession, link: KpFrontLink, card: Incident) -> bool:
    """Take the link's Einsatzleiter back. False when somebody picked another one here since: that stays."""
    from ..crud.assignments import sync_auto_leader  # lazy: crud.assignments imports services

    answers = answers_of(link)
    was, answers.leader = answers.leader, None
    keep_answers(link, answers)
    if was is None:
        return True
    if card.leader_personnel_id != was.personnel_id:
        return False
    await _write_leader(db, card, was.before)
    card.leader_manual = was.before_manual
    await db.flush()
    if not was.before_manual:
        await sync_auto_leader(db, card.id)
    return True


async def _forget(db: AsyncSession, link: KpFrontLink) -> None:
    """Take away what came from KP Front. What people typed or confirmed here stays. The caller holds the
    card."""
    await _take_off(db, link)
    card = await db.get(Incident, await live_incident_id(db, link.incident_id)) if link.incident_id else None
    if card is not None and card.deleted_at is None:
        await fields.release_people(db, link, card)
    link.in_state, link.in_version, link.in_digest, link.in_at, link.told_silent = None, 0, "", None, False


async def _detach(db: AsyncSession, link: KpFrontLink) -> None:
    """The card, or the Einsatz in KP Front, is gone: the link is on no card."""
    card_id = await _card_of(db, link)
    await _forget(db, link)
    fields.reset(link)
    link.incident_id = link.candidate_id = link.chosen_card = link.sent_digest = None
    if card_id is not None:
        await _left(db, card_id)


async def _left(db: AsyncSession, card_id: uuid.UUID) -> None:
    """A link left this card, which the caller holds: another one on it may count now."""
    await db.flush()
    card = await db.get(Incident, card_id)
    if card is not None and card.deleted_at is None:
        await _arrange(db, card)
    await tell_card(db, card_id)


async def _decide(
    db: AsyncSession,
    link: KpFrontLink,
    decision: Decision,
    *,
    user: User | None = None,
    request: Request | None = None,
) -> None:
    """«Verbindung lösen», «Wieder verbinden» or KP Front's withdrawal, decided here or there."""
    before, card_id = decision_of(link), await _card_of(db, link)
    link.turn, link.released, link.withdrawn = decision
    link.sent_digest, link.sent_at, link.attempts, link.next_attempt_at = None, None, 0, None
    if decision.apart:
        await _forget(db, link)
        link.candidate_id = None
    if decision.released != before.released and link.incident_id is not None:
        action = RELEASED_ACTION if decision.released else LINKED_ACTION
        await log_action(db, action, "incident", card_id, user=user, request=request)
    if decision.withdrawn:
        fields.reset(link)
        link.incident_id = link.chosen_card = link.place = None
    if card_id is not None:
        await _left(db, card_id)


# ---------------------------------------------------------------- the board


async def answer(
    db: AsyncSession, card_id: uuid.UUID, reply: LinkAnswer, *, user: User, request: Request | None = None
) -> Incident | None:
    """One tap on the card; returns the card, None when it is not on the board. The first answer
    counts: one that no longer fits the question is a 409 that changes nothing, the same one twice is
    one. Flushes."""
    asked = await db.get(KpFrontLink, reply.front_id, populate_existing=True)
    here = asked is not None and card_id in (asked.candidate_id, await _card_of(db, asked))
    if asked is not None and here and reply.action == "person" and reply.take:
        # Before the card's own lock: a move takes both Einsätze in the order of crud/locking.py.
        await fields.move_here(db, card_id, _elsewhere(asked, reply), user=user, request=request)
    card = await lock_incident(db, card_id)
    if card is None or card.deleted_at is not None:
        return None
    if not here and (asked is None or card_id not in answers_of(asked).declined):
        raise fields.stale()
    link = await db.get(KpFrontLink, reply.front_id, with_for_update=True, populate_existing=True)
    if link is None or link.withdrawn:
        raise fields.stale()
    await _answer(db, link, card, reply, user=user, request=request)
    await tell_card(db, card.id)
    return card


def _elsewhere(link: KpFrontLink, reply: LinkAnswer) -> Elsewhere:
    """The question about a person that was answered, or a 409."""
    for row in answers_of(link).elsewhere:
        if (row.personnel_id, row.holder_id) == (reply.personnel_id, reply.holder_id):
            return row
    raise fields.stale()


async def _answer(
    db: AsyncSession, link: KpFrontLink, card: Incident, reply: LinkAnswer, *, user: User, request: Request | None
) -> None:
    answers = answers_of(link)
    if reply.action in ("connect", "decline"):
        done = link.incident_id == card.id if reply.action == "connect" else card.id in answers.declined
        if done:
            return
        if link.candidate_id != card.id:
            raise fields.stale()
        if reply.action == "connect":
            await _connect(db, link, card.id, card)
            await log_action(db, LINKED_ACTION, "incident", card.id, user=user, request=request)
        else:
            link.candidate_id = None
            answers.declined.append(card.id)
            keep_answers(link, answers)
        return

    if link.incident_id is None or await live_incident_id(db, link.incident_id) != card.id:
        raise fields.stale()
    if reply.action == "count":
        on_card = await _on_card(db, card.id)
        if link not in on_card or any(other.chosen_card == card.id for other in on_card if other is not link):
            raise fields.stale()
        for other in on_card:
            other.chosen_card = card.id if other is link else None
        await _arrange(db, card)
        link.next_attempt_at = None
    elif reply.action in ("release", "reconnect"):
        released = reply.action == "release"
        if link.released != released:
            decision = decision_of(link)._replace(turn=link.turn + 1, released=released)
            await _decide(db, link, decision, user=user, request=request)
    elif reply.action in ("keep_open", "close"):
        # The end that was answered must still be the one KP Front says.
        state = state_of(link)
        if state is None or reply.closed_at is None or state.closed_at != reply.closed_at:
            raise fields.stale()
        if reply.action == "close":
            return  # the board closes the card itself, with its questions about crew and material
        answers.keep_open = reply.closed_at
        keep_answers(link, answers)
    elif reply.action == "contact":
        fields.answer_contact(link, card, take=reply.take, shown=reply.rev)
    elif reply.action == "person":
        asked = _elsewhere(link, reply)
        if not reply.take:
            answers.stay[asked.personnel_id] = asked.holder_id
        answers.elsewhere.remove(asked)
        keep_answers(link, answers)
        await db.flush()
        await fields.follow_people(db, link, card)
    else:
        answers.own_rapport = True
        keep_answers(link, answers)
    card.updated_at = datetime.now(UTC)


async def _card_of(db: AsyncSession, link: KpFrontLink) -> uuid.UUID | None:
    """The card that shows this link, or its question."""
    return link.candidate_id if link.incident_id is None else await live_incident_id(db, link.incident_id)


async def tell_card(db: AsyncSession, card_id: uuid.UUID) -> None:
    """Every board redraws the card after the commit."""
    from .board_cards import board_response  # lazy: it imports crud.incidents, which imports this

    await db.flush()
    card = await db.get(Incident, card_id)
    if card is not None and card.deleted_at is None:
        response = await board_response(db, card)
        after_commit(db, broadcast_incident_update, response.model_dump(mode="json"), "update")


# ---------------------------------------------------------------- what goes out


async def out_state(db: AsyncSession, card: Incident, link: KpFrontLink, now: datetime) -> State:
    """What this board says about its card."""
    closed_at = None
    if card.status == "complete":
        closed_at = await db.scalar(
            select(func.max(StatusTransition.timestamp)).where(
                StatusTransition.incident_id == card.id, StatusTransition.to_status == "complete"
            )
        )
        closed_at = closed_at or card.updated_at
    return State(number=card.number, closed_at=closed_at, **await fields.out_fields(db, card, link, now))


def client() -> httpx.AsyncClient:
    """The HTTP client of one tick; tests replace it. No redirects and no proxy from the
    environment: the secret goes to the configured address and nowhere else."""
    return httpx.AsyncClient(timeout=live_link.TIMEOUT_SECONDS, follow_redirects=False, trust_env=False)


async def _behind(db: AsyncSession, now: datetime) -> list[uuid.UUID]:
    """The links whose card was changed or answered here since KP Front's values were compared with it."""
    leads = await system_leads(db)
    counting = {
        card_id: active(card_id, links)[0]
        for card_id, links in (await links_by_card(db)).items()
        if any(link.in_state is not None for link in links)
    }
    cards = await db.scalars(select(Incident).where(Incident.id.in_(counting), Incident.deleted_at.is_(None)))
    return [
        counting[card.id].front_id
        for card in cards
        if answers_of(counting[card.id]).on_card == card.id
        and leads(card.event_id)
        and fields.behind(counting[card.id], card, now)
    ]


async def _catch_up(db: AsyncSession, front_id: uuid.UUID, now: datetime) -> None:
    """What a change or an answer on the card does to the open questions, before it goes out."""
    link, card = await locked(db, front_id)
    if link is None or card is None or answers_of(link).on_card != card.id:
        return
    if fields.follow_values(link, card, now):
        await tell_card(db, card.id)


async def _due(db: AsyncSession, now: datetime) -> list[Envelope]:
    """The envelopes to send now, the longest waiting first. Each row is claimed (`next_attempt_at`)
    before anything goes out, so a second worker sends none of them. Raises a changed state's version."""
    links = (
        await db.scalars(
            select(KpFrontLink)
            .where(
                KpFrontLink.incident_id.is_not(None),
                or_(KpFrontLink.next_attempt_at.is_(None), KpFrontLink.next_attempt_at <= now),
                or_(KpFrontLink.released.is_(False), KpFrontLink.sent_turn < KpFrontLink.turn),
            )
            .order_by(KpFrontLink.sent_at.asc().nulls_first(), KpFrontLink.front_id)
            .with_for_update(skip_locked=True)
        )
    ).all()
    if not links:
        return []
    leads = await system_leads(db)
    live = await live_cards(db, links)
    cards = {card.id: card for card in await db.scalars(select(Incident).where(Incident.id.in_(set(live.values()))))}
    exercises = set(
        await db.scalars(
            select(Event.id).where(
                Event.id.in_({card.event_id for card in cards.values()}), Event.training_flag.is_(True)
            )
        )
    )
    connected = await links_by_card(db)
    due: list[Envelope] = []
    for link in links:
        if len(due) == live_link.BATCH:
            break
        card = cards.get(live[link.front_id])
        if card is None or link.incident_id is None or not leads(card.event_id):
            continue
        base = Envelope(
            sender=live_link.RUECK, incident=link.incident_id, peer=link.front_id, **decision_of(link)._asdict()
        )
        if link.released:
            envelope: Envelope | None = base
        elif card.deleted_at is not None or card.event_id in exercises:
            continue  # KP Front hears it in the answer to its next sign of life
        elif active(card.id, connected[card.id])[0] is not link:
            continue
        else:
            envelope = await _news_of(db, link, card, base, now)
        if envelope is not None:
            link.next_attempt_at = now + live_link.CLAIM
            due.append(envelope)
    return due


async def _news_of(
    db: AsyncSession, link: KpFrontLink, card: Incident, base: Envelope, now: datetime
) -> Envelope | None:
    """The card's state when it changed or a sign of life is due, else None."""
    state = await out_state(db, card, link, now)
    digest = live_link.digest(state)
    theirs = state_of(link)
    closed = state.closed_at if theirs is not None and theirs.closed_at is not None else None
    if digest == link.sent_digest and link.sent_turn == link.turn and link.sent_at is not None:
        done = theirs is not None and theirs.report is not None and theirs.report.done
        if closed is not None and done and now - closed > live_link.KEEP_CLOSED:
            link.next_attempt_at = now + live_link.HEARTBEAT_CLOSED  # when to look for a change again
            return None
        if now - link.sent_at < (live_link.HEARTBEAT if closed is None else live_link.HEARTBEAT_CLOSED):
            return None
    if digest != link.sent_digest:
        # Forgotten until KP Front has it: after a lost answer no older state may pass for known.
        link.out_version, link.sent_digest = live_link.next_version(link.out_version, 0), None
    return base.model_copy(update={"version": link.out_version, "digest": digest, "state": state})


async def _post(client: httpx.AsyncClient, envelope: Envelope) -> Answer | httpx.HTTPError | None:
    """One try: KP Front's answer, None when it has no link yet, or what went wrong."""
    try:
        response = await client.post(
            live_link.link_url(settings.kp_front_alarm_url),
            content=envelope.model_dump_json(),
            headers={
                "Content-Type": "application/json",
                "X-Webhook-Secret": settings.kp_front_link,
            },
        )
        if response.status_code in (404, 405):
            return None
        if response.status_code != 200:
            return httpx.HTTPError(f"HTTP {response.status_code}")
        return Answer.model_validate_json(response.content)
    except ValidationError:
        return httpx.HTTPError("no answer of the link")
    except httpx.HTTPError as exc:
        return exc


async def _settle(db: AsyncSession, sent: Envelope, result: Answer | httpx.HTTPError | None, now: datetime) -> None:
    """Write down what came of one try."""
    link, _card = await locked(db, sent.peer) if sent.peer else (None, None)
    if link is None:
        return
    if result is None:
        link.next_attempt_at = now + live_link.UNSUPPORTED_WAIT
        return
    if isinstance(result, httpx.HTTPError):
        link.attempts += 1
        link.next_attempt_at = now + live_link.wait(link.attempts)
        if link.attempts == 1:  # the class or the status only: an httpx text can carry the URL
            reason = str(result) if str(result).startswith("HTTP ") else type(result).__name__
            logger.warning("KP Front does not answer on the live link: %s", reason)
        return
    link.attempts, link.next_attempt_at = 0, None
    decided = live_link.later(decision_of(link), result.decision)
    if decided != decision_of(link):
        await _decide(db, link, decided)
        link.sent_turn = link.turn  # KP Front knows its own decision
        return
    if link.turn != sent.turn:
        return  # decided again meanwhile: the next tick says so
    link.sent_turn, link.sent_at = link.turn, now
    if decided.apart:
        return
    if result.status == "unknown":
        await _detach(db, link)  # no such Einsatz there
        return
    if result.status == "linked" and live_link.held(sent, result):
        link.sent_digest = sent.digest
        return
    # Nothing was kept there, or it holds another content: ours goes again, above it.
    link.out_version, link.sent_digest = max(link.out_version, result.have), None
    if result.status == "linked":
        fields.lose(link)
    if result.status != "linked":
        link.next_attempt_at = now + live_link.HEARTBEAT


async def _tell_silent(db: AsyncSession, now: datetime) -> None:
    """KP Front went silent: the cards turn pale once, and once more when the own Rapport is offered.

    In a transaction of its own, in the lock order of `answer`, and without waiting for anything else."""
    links = (
        await db.scalars(
            select(KpFrontLink)
            .where(
                KpFrontLink.in_at.is_not(None),
                KpFrontLink.in_at < now - live_link.SILENT_AFTER,
                or_(
                    KpFrontLink.told_silent.is_(False),
                    and_(
                        KpFrontLink.in_at < now - OWN_RAPPORT_AFTER,
                        KpFrontLink.answers["told_long"].as_boolean().is_not(True),
                    ),
                ),
                KpFrontLink.released.is_(False),
                KpFrontLink.incident_id.is_not(None),
            )
            .order_by(KpFrontLink.front_id)
            .with_for_update(skip_locked=True)
        )
    ).all()
    live = await live_cards(db, links)
    for link in links:
        card = await db.get(Incident, live[link.front_id])
        state = state_of(link)
        closed = bool(state and state.closed_at and card and card.status == "complete")
        if live_link.silent(link.in_at, now, closed=closed):
            link.told_silent = True
            if link.in_at is not None and now - link.in_at > OWN_RAPPORT_AFTER:
                keep_answers(link, answers_of(link).model_copy(update={"told_long": True}))
            await tell_card(db, live[link.front_id])


async def tick(factory: async_sessionmaker[AsyncSession] | None = None, *, now: datetime | None = None) -> None:
    """Send what is due. No transaction is open while KP Front is asked."""
    if not enabled():
        return
    session = factory or async_session_maker
    at = now or datetime.now(UTC)
    async with session() as db:
        behind = await _behind(db, at)
    for front_id in behind:
        async with session() as db:
            await _catch_up(db, front_id, at)
            await db.commit()
    async with session() as db:
        due = await _due(db, at)
        await db.commit()
    async with session() as db:
        await _tell_silent(db, at)
        await db.commit()
    if not due:
        return
    one_at_a_time = asyncio.Lock()

    async def exchange(http: httpx.AsyncClient, sent: Envelope) -> None:
        result = await _post(http, sent)
        async with one_at_a_time, session() as db:
            await _settle(db, sent, result, at)
            await db.commit()

    async with client() as http:
        # Each answer is written by itself: a slow or a failed one holds back no other.
        done = await asyncio.gather(*(exchange(http, sent) for sent in due), return_exceptions=True)
    for error in done:
        if isinstance(error, Exception):
            logger.warning("An answer of KP Front was not kept: %s", type(error).__name__)
