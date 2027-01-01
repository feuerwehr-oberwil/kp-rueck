"""The live link to KP Front: a card and an Einsatz of KP Front that are the same one follow each other.

The contract is `app/live_link.py`, the whole picture docs/LIVE-LINK.md. `KP_FRONT_LINK` switches it
on, over the two connections that exist: what goes out uses `KP_FRONT_ALARM_URL` and its secret, what
comes in our alarm webhook secret. Never in the demo, on staging, on a standby box, or for an Übung.

* **Who connects:** only KP Front asks (`receive`). A certain match connects by itself (`_certain`):
  its Einsatz came to this card, was handed over from it, or both hold the same alarm. A card at the
  same place and time is asked, «Gleicher Einsatz?» (`_candidate`).
* **Which card:** the row keeps the card it was connected to first. The live one is read through
  `merged_into_id`, so a merge and «Trennen» need nothing here. Two Einsätze on one merged card:
  the card asks which one counts, and its own goes on until the answer (`_active`).
* **What comes in** is kept whole in `in_state`, and the board reads it from there
  (`kp_front_link_view.attach`). The
  Einsatzleiter is written to the card, and contact, address, people and photos follow
  `kp_front_link_fields`. «Verbindung lösen» takes back what the link wrote.
* **What goes out** is the card's whole state, sent by `tick` on a change and as a sign of life. No
  action on the board waits for KP Front, and no transaction is open while it is asked.

Logs name ids and status codes only, never a person, a number or the secret.
"""

import asyncio
import uuid
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from fastapi import Request
from pydantic import ValidationError
from sqlalchemy import String, and_, cast, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from .. import live_link
from ..config import settings
from ..crud.locking import lock_incident
from ..database import after_commit, async_session_maker
from ..live_link import Answer, Envelope, Person, Place, State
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
    Answers,
    SetLeader,
    active,
    answers_of,
    enabled,
    keep_answers,
    links_by_card,
    live_cards,
    state_of,
)
from .merge_links import live_incident_id
from .notification_service import _haversine_distance_meters

logger = get_logger(__name__)

#: An Einsatz of KP Front and a card that started further apart than this are never offered as one.
SAME_TIME = timedelta(hours=4)
LINKED_ACTION = "kp_front_linked"
RELEASED_ACTION = "kp_front_link_released"


# ---------------------------------------------------------------- which card


async def _certain(db: AsyncSession, envelope: Envelope) -> uuid.UUID | None:
    """The card that is this Einsatz without a doubt, or None."""
    front_id = str(envelope.incident)
    own = select(Incident.id).where(Incident.source == live_link.FRONT, Incident.source_ref == front_id)
    found = await db.scalar(own.order_by(Incident.created_at).limit(1))
    if found is not None:
        return found
    handed_over = select(AuditLog.resource_id).where(
        AuditLog.action_type == kp_front_handoff.AUDIT_ACTION,
        AuditLog.changes_json["kp_front_incident_id"].astext == front_id,
    )
    found = await db.scalar(handed_over.order_by(AuditLog.timestamp).limit(1))
    if found is not None and await db.get(Incident, found) is not None:
        return found
    for alarm in envelope.alarms:
        if alarm.source == live_link.RUECK:
            try:
                card = await db.get(Incident, uuid.UUID(alarm.id))
            except ValueError:
                card = None
            found = card.id if card else None
        else:
            found = await db.scalar(
                select(DiveraEmergency.created_incident_id)
                .where(
                    DiveraEmergency.source == alarm.source,
                    or_(
                        DiveraEmergency.source_id == alarm.id,
                        cast(DiveraEmergency.divera_id, String) == alarm.id,
                    ),
                    DiveraEmergency.created_incident_id.is_not(None),
                )
                .limit(1)
            ) or await db.scalar(
                select(Incident.id)
                .where(Incident.source == alarm.source, Incident.source_ref == alarm.id)
                .order_by(Incident.created_at)
                .limit(1)
            )
        if found is not None:
            return found
    return None


async def _candidate(
    db: AsyncSession, place: Place, declined: Iterable[uuid.UUID], front_id: uuid.UUID
) -> uuid.UUID | None:
    """The open card at the same place and time, the nearest first. A hint, never a proof."""
    taken = select(KpFrontLink.incident_id).where(
        KpFrontLink.incident_id.is_not(None), KpFrontLink.released.is_(False), KpFrontLink.front_id != front_id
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
                Incident.created_at.between(place.started_at - SAME_TIME, place.started_at + SAME_TIME),
                Incident.id.not_in(list(declined)),
                Incident.id.not_in(taken),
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
        if addresses_match(place.address, card.location_address) or (
            distance is not None and distance <= DUPLICATE_RADIUS_M
        ):
            near.append((distance if distance is not None else DUPLICATE_RADIUS_M, card.created_at, card.id))
    return min(near)[2] if near else None


# ---------------------------------------------------------------- what comes in


async def receive(db: AsyncSession, envelope: Envelope, *, now: datetime | None = None) -> Answer:
    """Take one envelope of KP Front. Flushes; the caller commits."""
    now = now or datetime.now(UTC)
    front_id = envelope.incident
    # Two deliveries of one Einsatz wait for each other, also the two first ones.
    await db.execute(select(func.pg_advisory_xact_lock(func.hashtextextended(f"kp-front-link:{front_id}", 0))))
    link = await db.get(KpFrontLink, front_id, with_for_update=True, populate_existing=True)
    if envelope.exercise:
        if link is not None:
            await _forget(db, link)
            card_id = await _card_of(db, link)
            await db.delete(link)
            await db.flush()
            if card_id is not None:
                await _tell_card(db, card_id)
        return Answer(status="exercise")
    if link is not None and live_link.newer_turn(envelope.turn, envelope.released, link.turn, link.released):
        await _turn(db, link, released=envelope.released, turn=envelope.turn)
        link.sent_turn = envelope.turn  # KP Front knows its own decision
        await _tell(db, link)
    if link is not None and link.released:
        return Answer(status="apart", released=True, turn=link.turn)
    if envelope.released:
        return Answer(status="apart", released=True, turn=envelope.turn)

    if link is None or link.incident_id is None:
        link, answer = await _find(db, envelope, link)
        if answer is not None or link is None:
            return answer or Answer(status="unknown")
    return await _take(db, link, envelope, now)


async def _find(
    db: AsyncSession, envelope: Envelope, link: KpFrontLink | None
) -> tuple[KpFrontLink | None, Answer | None]:
    """Connect an Einsatz that has no card yet, or ask about one."""
    found = await _certain(db, envelope)
    if found is not None:
        if link is None:
            link = KpFrontLink(front_id=envelope.incident, turn=envelope.turn, answers={})
            db.add(link)
        if envelope.place:
            link.place = envelope.place.model_dump(mode="json")
        asked, link.candidate_id, link.incident_id = link.candidate_id, None, found
        await db.flush()
        await log_action(db, LINKED_ACTION, "incident", await live_incident_id(db, found))
        if asked is not None and asked != found:
            await _tell_card(db, asked)
        return link, None
    if envelope.place is None:
        return link, Answer(status="unknown")
    answers = answers_of(link) if link else Answers()
    candidate = await _candidate(db, envelope.place, answers.declined, envelope.incident)
    if candidate is not None:
        # One question per card: another Einsatz of KP Front waits for its answer.
        other = await db.scalar(
            select(KpFrontLink.front_id)
            .where(
                KpFrontLink.candidate_id == candidate,
                KpFrontLink.front_id != envelope.incident,
                KpFrontLink.released.is_(False),
            )
            .limit(1)
        )
        if other is not None:
            candidate = None
    if link is None and candidate is None:
        return None, Answer(status="unknown")
    if link is None:
        link = KpFrontLink(front_id=envelope.incident, turn=envelope.turn, answers={})
        db.add(link)
    before, link.candidate_id, link.place = link.candidate_id, candidate, envelope.place.model_dump(mode="json")
    await db.flush()
    if before != candidate:
        for card_id in (before, candidate):
            if card_id is not None:
                await _tell_card(db, card_id)
    return link, Answer(status="waiting" if candidate else "unknown")


async def _take(db: AsyncSession, link: KpFrontLink, envelope: Envelope, now: datetime) -> Answer:
    """A connected Einsatz: keep its state when it is newer than the one here."""
    card_id = (await live_cards(db, [link]))[link.front_id]
    card = await lock_incident(db, card_id)
    if card is None or card.deleted_at is not None:
        return Answer(status="unknown")
    event = await db.get(Event, card.event_id)
    if event is not None and event.training_flag:
        return Answer(status="exercise")
    if not (await system_leads(db))(card.event_id):
        return Answer(status="paused")
    counts, _ask = active(card_id, (await links_by_card(db))[card_id])
    if envelope.place:
        link.place = envelope.place.model_dump(mode="json")
    if counts is not link:
        # Kept, so «Dieser zählt» and «Trennen» have its values at once.
        if envelope.state is not None and live_link.news(envelope.version, link.in_version):
            link.in_state, link.in_version = envelope.state.model_dump(mode="json"), envelope.version
            link.in_at = now
            _wait(link, True)
        return Answer(status="apart", incident=card.id, number=card.number, have=link.in_version, turn=link.turn)

    told = link.in_at, link.told_silent
    changed = False
    if envelope.state is not None:
        if live_link.news(envelope.version, link.in_version):
            # A state that waited is not on the card yet, so nothing of it counts as applied.
            before = None if answers_of(link).waiting else state_of(link)
            link.in_state, link.in_version = envelope.state.model_dump(mode="json"), envelope.version
            await _apply(db, link, card, before, envelope.state)
            changed = True
        elif answers_of(link).waiting and (kept := state_of(link)) is not None:
            # Another Einsatz counted on this card until now: nothing of this one is on it yet.
            await _apply(db, link, card, None, kept)
            changed = True
        elif envelope.version == link.in_version:
            # A sign of life: somebody may be free by now, or assigned elsewhere.
            changed = await fields.follow(db, link, card, envelope.state, now)
        if envelope.version == link.in_version:
            link.in_at, link.told_silent = now, False
            heard = answers_of(link)
            if heard.told_long or heard.waiting:
                keep_answers(link, heard.model_copy(update={"told_long": False, "waiting": False}))
    await db.flush()
    # A new minute of «Stand» is told too, or an unchanged card would seem to fall behind.
    if changed or told[1] or told[0] is None or _minute(told[0]) != _minute(link.in_at):
        await _tell_card(db, card.id)
    return Answer(status="linked", incident=card.id, number=card.number, have=link.in_version, turn=link.turn)


def _wait(link: KpFrontLink, waiting: bool) -> None:
    keep_answers(link, answers_of(link).model_copy(update={"waiting": waiting}))


def _minute(at: datetime | None) -> datetime | None:
    return at.astimezone(UTC).replace(second=0, microsecond=0) if at else None


async def _apply(db: AsyncSession, link: KpFrontLink, card: Incident, before: State | None, state: State) -> None:
    """What a new state writes to the card itself. `card` is locked."""
    if state.leader != (before.leader if before else None):
        await _set_leader(db, link, card, state.leader)
    await fields.follow(db, link, card, state, datetime.now(UTC))


async def _set_leader(db: AsyncSession, link: KpFrontLink, card: Incident, leader: Person | None) -> None:
    """The scene knows who leads: its Einsatzleiter is this card's, until «Verbindung lösen» or a
    later pick here. A name the roster does not have shows in the block from KP Front only."""
    person_id = (await fields.Roster.of(db, card.event_id)).find(leader) if leader else None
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


async def _undo_leader(db: AsyncSession, link: KpFrontLink, card: Incident) -> None:
    """Take the link's Einsatzleiter back, unless somebody picked another one here since."""
    from ..crud.assignments import sync_auto_leader  # lazy: crud.assignments imports services

    answers = answers_of(link)
    was, answers.leader = answers.leader, None
    keep_answers(link, answers)
    if was is None or card.leader_personnel_id != was.personnel_id:
        return
    await _write_leader(db, card, was.before)
    card.leader_manual = was.before_manual
    await db.flush()
    if not was.before_manual:
        await sync_auto_leader(db, card.id)


async def _forget(db: AsyncSession, link: KpFrontLink) -> None:
    """Take away what came from KP Front. What people typed or confirmed here stays."""
    if link.incident_id is not None:
        card = await lock_incident(db, await live_incident_id(db, link.incident_id))
        if card is not None:
            await _undo_leader(db, link, card)
        await fields.forget(db, link, card)
    link.in_state, link.in_version, link.in_at, link.told_silent = None, 0, None, False


async def _turn(db: AsyncSession, link: KpFrontLink, *, released: bool, turn: int) -> None:
    """«Verbindung lösen» or «Wieder verbinden», decided here or in KP Front."""
    link.released, link.turn = released, turn
    link.sent_digest, link.attempts, link.next_attempt_at = None, 0, None
    if released:
        await _forget(db, link)
    if link.incident_id is not None:
        await log_action(
            db,
            RELEASED_ACTION if released else LINKED_ACTION,
            "incident",
            await live_incident_id(db, link.incident_id),
        )
    await db.flush()


# ---------------------------------------------------------------- the board


async def answer(
    db: AsyncSession, card_id: uuid.UUID, reply: LinkAnswer, *, user: User, request: Request | None = None
) -> Incident | None:
    """One tap on the card; returns the card, None when it is not on the board. The first answer
    counts: one that no longer fits the question is a 409 that changes nothing, the same one twice is
    one. Flushes.

    Locks in the order of `receive`: the links first, then the card."""
    wanted = {reply.front_id, *(link.front_id for link in (await links_by_card(db)).get(card_id, []))}
    links = {
        link.front_id: link
        for link in await db.scalars(
            select(KpFrontLink)
            .where(KpFrontLink.front_id.in_(wanted))
            .order_by(KpFrontLink.front_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    }
    link = links.get(reply.front_id)
    if link is not None and reply.action == "person" and reply.take:
        # Before the card's own lock: a move takes both Einsätze in the order of crud/locking.py.
        row = next((row for row in answers_of(link).elsewhere if row.personnel_id == reply.personnel_id), None)
        if row is None or row.holder_id != reply.holder_id:
            raise fields.stale()
        await fields.move_here(db, card_id, row, user=user, request=request)
    card = await lock_incident(db, card_id)
    if card is None or card.deleted_at is not None:
        return None
    if link is None:
        raise fields.stale()
    await _decide(db, link, card, reply, user=user, request=request)
    await _tell_card(db, card.id)
    return card


async def _decide(
    db: AsyncSession, link: KpFrontLink, card: Incident, reply: LinkAnswer, *, user: User, request: Request | None
) -> None:
    answers = answers_of(link)
    if reply.action in ("connect", "decline"):
        done = link.incident_id == card.id if reply.action == "connect" else card.id in answers.declined
        if done:
            return
        if link.candidate_id != card.id:
            raise fields.stale()
        link.candidate_id = None
        if reply.action == "connect":
            link.incident_id = card.id
            await log_action(db, LINKED_ACTION, "incident", card.id, user=user, request=request)
        else:
            answers.declined.append(card.id)
            keep_answers(link, answers)
        return

    if link.incident_id is None or await live_incident_id(db, link.incident_id) != card.id:
        raise fields.stale()
    if reply.action == "count":
        on_card = (await links_by_card(db)).get(card.id, [])
        if link not in on_card or any(other.chosen_card == card.id for other in on_card if other is not link):
            raise fields.stale()
        before, _ask = active(card.id, on_card)
        for other in on_card:
            other.chosen_card = card.id if other is link else None
        await db.flush()
        if before is not link:
            await _undo_leader(db, before, card)
            _wait(before, True)
            _wait(link, False)
            state = state_of(link)
            if state is not None:
                await _apply(db, link, card, None, state)
        link.next_attempt_at = None
    elif reply.action in ("release", "reconnect"):
        released = reply.action == "release"
        if link.released == released:
            return
        link.released, link.turn = released, link.turn + 1
        link.sent_digest, link.attempts, link.next_attempt_at = None, 0, None
        if released:
            await _forget(db, link)
        await log_action(
            db, RELEASED_ACTION if released else LINKED_ACTION, "incident", card.id, user=user, request=request
        )
    elif reply.action == "keep_open":
        state = state_of(link)
        if state is None or reply.closed_at is None or state.closed_at != reply.closed_at:
            raise fields.stale()
        answers.keep_open = reply.closed_at
        keep_answers(link, answers)
    elif reply.action == "contact":
        value = reply.contact
        fields.answer_contact(
            link, card, take=reply.take, name=value.name if value else None, phone=value.phone if value else None
        )
    elif reply.action == "person":
        asked = next((row for row in answers.elsewhere if row.personnel_id == reply.personnel_id), None)
        if asked is None or asked.holder_id != reply.holder_id:
            raise fields.stale()
        if not reply.take:
            answers.stay[asked.personnel_id] = asked.holder_id
        answers.elsewhere.remove(asked)
        keep_answers(link, answers)
    else:
        answers.own_rapport = True
        keep_answers(link, answers)
    card.updated_at = datetime.now(UTC)


async def _card_of(db: AsyncSession, link: KpFrontLink) -> uuid.UUID | None:
    """The card that shows this link, or its question."""
    return link.candidate_id if link.incident_id is None else await live_incident_id(db, link.incident_id)


async def _tell(db: AsyncSession, link: KpFrontLink) -> None:
    card_id = await _card_of(db, link)
    if card_id is not None:
        await _tell_card(db, card_id)


async def _tell_card(db: AsyncSession, card_id: uuid.UUID) -> None:
    """Every board redraws the card after the commit."""
    from .board_cards import board_response  # lazy: it imports crud.incidents, which imports this

    await db.flush()
    card = await db.get(Incident, card_id)
    if card is not None and card.deleted_at is None:
        response = await board_response(db, card)
        after_commit(db, broadcast_incident_update, response.model_dump(mode="json"), "update")


# ---------------------------------------------------------------- what goes out


async def out_state(db: AsyncSession, card: Incident, link: KpFrontLink) -> State:
    """What this board says about its card."""
    closed_at = None
    if card.status == "complete":
        closed_at = await db.scalar(
            select(func.max(StatusTransition.timestamp)).where(
                StatusTransition.incident_id == card.id, StatusTransition.to_status == "complete"
            )
        )
        closed_at = closed_at or card.updated_at
    return State(number=card.number, closed_at=closed_at, **await fields.out_fields(db, card, link))


@dataclass
class _Outgoing:
    envelope: Envelope
    digest: str | None


def _client() -> httpx.AsyncClient:
    """The HTTP client of one tick; tests replace it. No redirects and no proxy from the
    environment: the secret goes to the configured address and nowhere else."""
    return httpx.AsyncClient(timeout=live_link.TIMEOUT_SECONDS, follow_redirects=False, trust_env=False)


async def _due(db: AsyncSession, now: datetime) -> list[_Outgoing]:
    """The envelopes to send now. Raises a changed state's version before it goes out."""
    links = (
        await db.scalars(
            select(KpFrontLink)
            .where(
                KpFrontLink.incident_id.is_not(None),
                or_(KpFrontLink.next_attempt_at.is_(None), KpFrontLink.next_attempt_at <= now),
                or_(KpFrontLink.released.is_(False), KpFrontLink.sent_turn < KpFrontLink.turn),
            )
            .order_by(KpFrontLink.front_id)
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
    due: list[_Outgoing] = []
    for link in links:
        card = cards.get(live[link.front_id])
        if card is None or card.event_id in exercises or not leads(card.event_id):
            continue
        base = Envelope(sender=live_link.RUECK, incident=card.id, peer=link.front_id, turn=link.turn)
        if link.released:
            due.append(_Outgoing(base.model_copy(update={"released": True}), None))
            continue
        if card.deleted_at is not None:
            continue
        if active(card.id, connected[card.id])[0] is not link:
            continue
        theirs = state_of(link)
        if theirs is not None and fields.moved(link, card, theirs):
            locked = await fields.lock_live(db, card.id)
            if locked is not None and await fields.follow_values(db, link, locked, theirs, now):
                await _tell_card(db, card.id)
        state = await out_state(db, card, link)
        closed = state.closed_at is not None and theirs is not None and theirs.closed_at is not None
        if closed and theirs and theirs.closed_at and now - theirs.closed_at > live_link.KEEP_CLOSED:
            continue
        digest = live_link.digest(state)
        beat = live_link.HEARTBEAT_CLOSED if closed else live_link.HEARTBEAT
        known = digest == link.sent_digest and link.sent_turn == link.turn
        if known and link.sent_at is not None and now - link.sent_at < beat:
            continue
        if digest != link.sent_digest:
            # Forgotten until KP Front has it: after a lost answer no older state may pass for known.
            link.out_version, link.sent_digest = live_link.next_version(link.out_version, 0), None
        due.append(_Outgoing(base.model_copy(update={"version": link.out_version, "state": state}), digest))
    return due


async def _post(client: httpx.AsyncClient, envelope: Envelope) -> Answer | httpx.HTTPError | None:
    """One try: KP Front's answer, None when it has no link yet, or what went wrong."""
    try:
        response = await client.post(
            live_link.link_url(settings.kp_front_alarm_url),
            content=envelope.model_dump_json(),
            headers={
                "Content-Type": "application/json",
                "X-Webhook-Secret": settings.kp_front_alarm_secret.strip(),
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


async def _settle(db: AsyncSession, sent: _Outgoing, result: Answer | httpx.HTTPError | None, now: datetime) -> None:
    """Write down what came of one try."""
    link = await db.get(KpFrontLink, sent.envelope.peer, with_for_update=True, populate_existing=True)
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
    if live_link.newer_turn(result.turn, result.released, link.turn, link.released):
        await _turn(db, link, released=result.released, turn=result.turn)
        link.sent_turn = result.turn
        await _tell(db, link)
        return
    if link.turn != sent.envelope.turn:
        return  # decided again meanwhile: the next tick says so
    link.sent_turn, link.sent_at = link.turn, now
    if result.status != "linked" or result.have > link.out_version:
        # Nothing was kept there, or it holds a version from before a restored backup.
        link.out_version = max(link.out_version, result.have)
        link.sent_digest = None
        link.next_attempt_at = now + (timedelta(0) if result.status == "linked" else live_link.HEARTBEAT)
        return
    link.sent_digest = sent.digest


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
            await _tell(db, link)


async def tick(factory: async_sessionmaker[AsyncSession] | None = None, *, now: datetime | None = None) -> None:
    """Send what is due. No transaction is open while KP Front is asked."""
    if not enabled():
        return
    session = factory or async_session_maker
    at = now or datetime.now(UTC)
    async with session() as db:
        due = await _due(db, at)
        await db.commit()
    async with session() as db:
        await _tell_silent(db, at)
        connected = [
            (active(card_id, links)[0].front_id, card_id) for card_id, links in (await links_by_card(db)).items()
        ]
        await db.commit()
    if not connected and not due:
        return
    async with _client() as client:
        results: list[Any] = await asyncio.gather(*(_post(client, sent.envelope) for sent in due))
        for sent, result in zip(due, results, strict=True):
            async with session() as db:
                await _settle(db, sent, result, at)
                await db.commit()
        changed = await fields.sync_photos(session, client, connected, at)
    async with session() as db:
        for card_id in changed:
            await _tell_card(db, card_id)
        await db.commit()
