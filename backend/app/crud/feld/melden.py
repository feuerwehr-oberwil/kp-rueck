"""«Neue Meldung» — a Schadenplatz reported from the field (plan 26 §3, decision 14).

Two shapes behind one endpoint, and they are different products:

* **Melden** — "I saw a tree down at Hauptstrasse 12". Creates the incident with
  ``source='feld'`` and assigns nobody. The KP disposes as usual.
* **Wir übernehmen das gleich** — the same, and the crew takes it on, so it
  reaches the board already in progress.

The second one is where the design work is. "Take the crew with me" is NOT a
transfer: `IncidentGroupAssignment` already says resources belong to the
*Auftrag* and are shared across all of its stops, so a crew that is working a
route simply gets another stop. Nothing moves, nothing is copied, and the old
Schadenplatz keeps its own status until somebody taps "Einsatz beendet" on it.

Copying the resources onto the new incident instead would leave everyone
double-assigned (which the board flags as a conflict), and *moving* them would
strip the unfinished job of its crew. Neither is what a squad driving from one
tree to the next is doing.

Three cases, in the order they are tried:

1. the person is on an Auftrag — on one of its stops *or* on the route itself
   (``_current_route``) → append a stop, mirroring every open stop's resources up
   to route level so the new one arrives with the whole squad. An Auftrag whose
   stops are all closed takes no new stop: case 3.
2. the person is on a standalone Schadenplatz → open an Auftrag, the job they
   are on becomes stop 1 and the new one stop 2, and the active assignments are
   **mirrored** to route level (see ``group_assignments.mirror_to_auftrag``).
3. the person is on nothing → assign them, plus the vehicle they drive. No
   Auftrag: a route with one stop is a name for a thing that already has one.

The Auftrag and Einsatz of cases 1 and 2 are locked before the Meldung's row is
inserted (``_lock_takeover_target``); one that changed while we waited is case 3.
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any, Literal

from fastapi import Request
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from ... import schemas
from ...models import (
    AuditLog,
    Event,
    EventSpecialFunction,
    Incident,
    IncidentAssignment,
    IncidentGroup,
    IncidentGroupAssignment,
    Personnel,
    StatusTransition,
)
from ...services import notification_params as texts
from ...services.audit import log_action
from ...services.duplicates import merge_report
from ...services.notification_service import create_field_notification
from .. import events as events_crud
from ..assignments import ResourceNotAssignableError, ensure_assignable
from ..group_assignments import auftrag_is_closed, mirror_to_auftrag
from ..holdings import vehicles_at
from ..locking import lock_incidents_with_groups, lock_resources
from .reports import _location

#: What happened to the new Schadenplatz, so the phone can say so in one line.
TakeoverMode = Literal["none", "stop", "auftrag", "solo"]


async def _current_work(
    db: AsyncSession,
    event_id: uuid.UUID,
    personnel_id: uuid.UUID,
) -> tuple[uuid.UUID, uuid.UUID | None] | None:
    """The Schadenplatz this person is working right now, if any: (its id, its Auftrag).

    Active crew rows only: a released row is a place they have left, and a Reko
    auftrag is not work they can bring a second stop into. Columns, not the entity,
    so a read after a lock sees the committed Auftrag (the identity map would not).
    """
    result = await db.execute(
        select(Incident.id, Incident.group_id)
        .join(IncidentAssignment, IncidentAssignment.incident_id == Incident.id)
        .where(
            Incident.event_id == event_id,
            Incident.deleted_at.is_(None),
            IncidentAssignment.resource_type == "personnel",
            IncidentAssignment.resource_id == personnel_id,
            IncidentAssignment.unassigned_at.is_(None),
            IncidentAssignment.purpose == "crew",
        )
        .order_by(IncidentAssignment.assigned_at.desc())
        .limit(1)
    )
    row = result.first()
    return (row[0], row[1]) if row is not None else None


async def _current_route(
    db: AsyncSession,
    event_id: uuid.UUID,
    personnel_id: uuid.UUID,
) -> uuid.UUID | None:
    """The Auftrag this person is on via a **route-level** assignment.

    The half of "what is this person working" that `_current_work` cannot see,
    and the reason «wir übernehmen das gleich» once took only the Einsatzleiter
    along. Resources belong to an Auftrag or to a Schadenplatz, and the board
    writes whichever the operator picked — assign a squad to the Auftrag
    (`crud/group_assignments.py`) and not one of them has an `IncidentAssignment`
    row. `_current_work` then found nothing, the caller fell through to "on
    nothing", and the reporter was assigned alone to a Schadenplatz that never
    reached their Auftrag at all.
    """
    result = await db.execute(
        select(IncidentGroup.id)
        .join(IncidentGroupAssignment, IncidentGroupAssignment.incident_group_id == IncidentGroup.id)
        .where(
            IncidentGroup.event_id == event_id,
            IncidentGroup.deleted_at.is_(None),
            IncidentGroupAssignment.resource_type == "personnel",
            IncidentGroupAssignment.resource_id == personnel_id,
            IncidentGroupAssignment.unassigned_at.is_(None),
        )
        .order_by(IncidentGroupAssignment.assigned_at.desc())
        .limit(1)
    )
    return result.scalars().first()


async def _takeover_target(
    db: AsyncSession, event_id: uuid.UUID, personnel_id: uuid.UUID
) -> tuple[uuid.UUID | None, uuid.UUID | None]:
    """(the Schadenplatz they work, the Auftrag it is on) – either may be ``None``.

    The route they are on, whether that shows as a stop assignment or only as a
    route-level one. Without the second lookup a squad assigned to the Auftrag
    arrived in `_take_over` as "on nothing".
    """
    work = await _current_work(db, event_id, personnel_id)
    if work is not None:
        return work
    return None, await _current_route(db, event_id, personnel_id)


async def _lock_takeover_target(
    db: AsyncSession, event_id: uuid.UUID, personnel_id: uuid.UUID
) -> tuple[Incident | None, uuid.UUID | None]:
    """`_takeover_target`, locked – call it BEFORE the Meldung's row is inserted.

    The insert takes a key-share lock on the reporter's personnel row (the FK). A
    board assignment that holds their Auftrag or Einsatz and waits for the person
    (``FOR UPDATE``) would then wait for us while we wait for it (Sol review B
    round 3). Locked first, the order of ``crud/locking.py`` holds: Auftrag →
    Einsatz → person.

    Read unlocked, locked, then read again: a target that changed in between – the
    Auftrag deleted (its stops detached), the reporter released or moved – is no
    target, and the reporter takes the Meldung on alone. Returns the locked
    Einsatz (refreshed) and the locked Auftrag id.
    """
    seen = await _takeover_target(db, event_id, personnel_id)
    current_id, group_id = seen
    if current_id is None and group_id is None:
        return None, None
    locked = await lock_incidents_with_groups(db, [current_id] if current_id is not None else [], [group_id])
    if await _takeover_target(db, event_id, personnel_id) != seen:
        return None, None
    return (locked.get(current_id) if current_id is not None else None), group_id


async def _open_stop_ids(db: AsyncSession, group_id: uuid.UUID) -> list[uuid.UUID]:
    """Every live stop of this Auftrag that is not closed, in route order.

    A closed stop's remaining rows are material left on site – not the squad's.
    """
    result = await db.execute(
        select(Incident.id)
        .where(Incident.group_id == group_id, Incident.deleted_at.is_(None), Incident.status != "complete")
        .order_by(Incident.group_position)
    )
    return list(result.scalars().all())


async def _driven_vehicle_ids(
    db: AsyncSession,
    event_id: uuid.UUID,
    personnel_id: uuid.UUID,
) -> list[uuid.UUID]:
    """The vehicles this person drives in this Ereignis."""
    result = await db.execute(
        select(EventSpecialFunction.vehicle_id).where(
            EventSpecialFunction.event_id == event_id,
            EventSpecialFunction.personnel_id == personnel_id,
            EventSpecialFunction.function_type == "driver",
            EventSpecialFunction.vehicle_id.is_not(None),
        )
    )
    return [row[0] for row in result.all()]


async def _holds(db: AsyncSession, event_id: uuid.UUID, personnel_id: uuid.UUID, function: str) -> bool:
    """Does this person hold this role in this Ereignis?"""
    result = await db.execute(
        select(EventSpecialFunction.id)
        .where(
            EventSpecialFunction.event_id == event_id,
            EventSpecialFunction.personnel_id == personnel_id,
            EventSpecialFunction.function_type == function,
        )
        .limit(1)
    )
    return result.first() is not None


async def create_field_report(
    db: AsyncSession,
    event_id: uuid.UUID,
    person: Personnel,
    payload: schemas.FeldIncidentCreate,
    request: Request,
    *,
    merge_target: Incident | None = None,
) -> tuple[Incident, TakeoverMode]:
    """Create the Schadenplatz, and take it on if the crew said they would.

    ``merge_target``: the reporter answered «Zusammenführen» to «Möglicherweise
    dasselbe wie …». The Meldung is still written as its own row (it is the
    report, and «Trennen» brings it back) but folded straight into that card as
    a Nachtrag (services/duplicates.py); no take-over, and the bell names the
    card it went into.

    ``source='feld'`` rather than ``'intake'``: both are somebody outside the KP
    saying "there is something here", but one is a phone call taken by an
    operator and the other is a known firefighter standing in front of it. The
    board draws them differently for that reason. (Since sweep 27 an editor may
    also claim both — «Telefonisch gemeldet» / «Vom Feld gemeldet» — for the
    call or radio message they typed in themselves; this path stays the
    authoritative writer for reports that really came through ``/feld``.)
    """
    # The Telefondienst variant (decision 6). Claiming it is not enough —
    # holding the role is, and the server checks rather than trusting the flag,
    # because "this was a phone call" is provenance and provenance is never
    # faked from the client.
    took_a_call = payload.as_phone_call and await _holds(db, event_id, person.id, "telefondienst")
    taking_over = payload.take_over and merge_target is None
    # Before the insert below – see `_lock_takeover_target`.
    current, group_id = await _lock_takeover_target(db, event_id, person.id) if taking_over else (None, None)
    # Nothing new on an archived Ereignis – the crew's page may still be open.
    await events_crud.ensure_event_open(db, event_id)

    incident = Incident(
        title=payload.title,
        type=payload.type,
        priority=payload.priority,
        description=payload.description,
        # «Weitere Hinweise» is not the Meldung — see FeldIncidentCreate.
        internal_notes=payload.internal_notes,
        location_address=payload.location_address,
        location_lat=payload.location_lat,
        location_lng=payload.location_lng,
        # The Melder — only meaningful when somebody took a call; a firefighter
        # standing in front of it IS the Melder and the audit row says so.
        contact=payload.contact if took_a_call else None,
        contact_phone=payload.contact_phone if took_a_call else None,
        event_id=event_id,
        status="incoming",
        source="intake" if took_a_call else "feld",
        # No user: this came through a login-less door. The audit row below
        # carries the reporter's name too, which is what an operator reads.
        created_by=None,
        # …and the id, which is what the reporter's own «Von mir gemeldet» list
        # is read back by. The audit row cannot serve that: it is a log, and a
        # correction has to find the incident, not the entry about it.
        reported_by_personnel_id=person.id,
        client_request_id=payload.client_request_id,
    )
    db.add(incident)
    await db.flush()

    mode: TakeoverMode = "none"
    if merge_target is not None:
        await merge_report(
            db, report=incident, target=merge_target, user=None, request=request, reporter_name=person.name
        )
    elif taking_over:
        mode = await _take_over(db, event_id, person, incident, current, group_id)
        # "Wir übernehmen das gleich" means somebody is on the way to it, so it
        # does not sit in Eingegangen waiting to be disponiert — the crew just
        # disponierte it themselves. Left as `incoming` this reads on the board
        # as an unhandled alarm, which is the opposite of what was reported.
        # Unless nobody could be put on it ("none"): then the KP disposes after all.
        if mode != "none":
            incident.status = "enroute"

    await log_action(
        db=db,
        action_type="create",
        resource_type="incident",
        resource_id=incident.id,
        user=None,
        changes={
            "created": payload.model_dump(mode="json", exclude={"take_over", "client_request_id"}),
            "source": "intake" if took_a_call else "feld",
            "reported_by": person.name,
            "takeover": mode,
            **({"merged_into": str(merge_target.id)} if merge_target is not None else {}),
        },
        request=request,
    )
    await db.flush()
    await db.refresh(incident)

    if merge_target is not None:
        await db.refresh(merge_target)
        message, params = texts.field_merged(await _location(db, merge_target), person.name)
        await create_field_notification(
            db,
            notification_type="field_report",
            incident_id=merge_target.id,
            event_id=event_id,
            message=message,
            params=params,
            severity="info",
        )
        return incident, mode

    # …and the bell. Every other `/feld` action raises one; the one that creates
    # a whole Schadenplatz did not, so a Meldung arrived as a card silently
    # appearing in a column. Two severities, because the two cases are not
    # equally easy to miss: a plain Meldung waits in Eingegangen where somebody
    # is looking, while a taken-over one is already `enroute` and never passes
    # through that column at all — a crew is driving to an address nobody at the
    # KP has been told about.
    message, params = texts.field_report(await _location(db, incident), person.name, direct=mode != "none")
    await create_field_notification(
        db,
        notification_type="field_report",
        incident_id=incident.id,
        event_id=event_id,
        message=message,
        params=params,
        severity="info" if mode == "none" else "warning",
    )
    return incident, mode


async def takeover_of(db: AsyncSession, incident: Incident) -> TakeoverMode:
    """What became of «wir übernehmen» when this report was written: the answer a repeat gets again."""
    changes = await db.scalar(
        select(AuditLog.changes_json).where(AuditLog.resource_id == incident.id, AuditLog.action_type == "create")
    )
    mode: TakeoverMode = (changes or {}).get("takeover", "none")
    return mode


async def _take_over(
    db: AsyncSession,
    event_id: uuid.UUID,
    person: Personnel,
    incident: Incident,
    current: Incident | None,
    group_id: uuid.UUID | None,
) -> TakeoverMode:
    """Put this crew on the new Schadenplatz — see the module docstring.

    ``current`` / ``group_id``: what the reporter works on, already locked by
    `_lock_takeover_target`.
    """
    # 1. Already on a route: one more stop, and the route's resources cover it –
    # unless every stop of it is closed (the crew can still be on it): a finished
    # route takes no new stop (Sol review B round 2), so they report as on nothing.
    # Checked under the Auftrag's lock, which the stop attach and the mirroring
    # below need anyway.
    if group_id is not None:
        if await auftrag_is_closed(db, group_id):
            return await _take_over_alone(db, event_id, person, incident)
        stop_ids = await _open_stop_ids(db, group_id)
        max_pos = await db.scalar(
            select(Incident.group_position)
            .where(Incident.group_id == group_id, Incident.deleted_at.is_(None))
            .order_by(Incident.group_position.desc())
            .limit(1)
        )
        incident.group_id = group_id
        incident.group_position = (max_pos + 1) if max_pos is not None else 0
        # Belonging to the Auftrag is not the same as the Auftrag having a crew.
        # A squad can be working a stop with everybody assigned to that *stop* —
        # which is what the board's own assign flow writes — and then the route
        # owns nobody, so a new stop appended here would arrive empty and the
        # crew standing on it would be the only people who could not see it.
        # Mirroring first is what makes "the route's resources cover it" true,
        # and it reads every open stop rather than only the one the reporter is
        # standing on: the squad's vehicle can be booked on stop 1 while they
        # are working stop 3. A closed stop holds only what stayed on site.
        await mirror_to_auftrag(db, group_id, *stop_ids)
        await db.flush()
        return "stop"

    # 2. On a single job: this is the second one, which makes it a route.
    if current is not None:
        # Named after the crew, which is how the KP talks about a route on the
        # radio ("was macht Brunner?"). It outlives the reason for it if the
        # crew changes — the board can rename it in two seconds, and a name
        # somebody recognises beats a correct one nobody uses.
        group = IncidentGroup(event_id=event_id, name=f"Auftrag {person.name}", position=0)
        db.add(group)
        await db.flush()
        current.group_id = group.id
        current.group_position = 0
        incident.group_id = group.id
        incident.group_position = 1
        await mirror_to_auftrag(db, group.id, current.id)
        await db.flush()
        return "auftrag"

    return await _take_over_alone(db, event_id, person, incident)


async def _take_over_alone(
    db: AsyncSession,
    event_id: uuid.UUID,
    person: Personnel,
    incident: Incident,
) -> TakeoverMode:
    """`_take_over`'s last case: the reporter (and what they drive) on the new Schadenplatz."""
    # 3. On nothing: just this person, and whatever they drive. New assignments,
    # so `ensure_assignable` decides – but a refusal skips that resource instead of
    # losing the Meldung: a TLF marked «nicht einsatzbereit» stays off the card, and
    # on an archived Ereignis nobody is put on it (takeover "none"). The incident is
    # ours (just inserted), so the resource locks come after it, as the order wants –
    # all of them up front and sorted (`locking.lock_resources`).
    event = await db.get(Event, event_id)
    if event is None:
        raise LookupError(f"event {event_id} does not exist")
    wanted: list[tuple[str, uuid.UUID]] = [("personnel", person.id)]
    wanted += [("vehicle", vehicle_id) for vehicle_id in await _driven_vehicle_ids(db, event_id, person.id)]
    resources = await lock_resources(db, wanted)  # all of them, sorted, before any work
    for resource_type, resource_id in wanted:
        resource = resources.get((resource_type, resource_id))
        if resource is not None:
            try:
                ensure_assignable(resource, event=event, incident=incident)
            except ResourceNotAssignableError:
                resource = None
        if resource is None:
            if resource_type == "personnel":
                return "none"
            continue
        db.add(
            IncidentAssignment(
                incident_id=incident.id,
                resource_type=resource_type,
                resource_id=resource_id,
                purpose="crew",  # the column default for vehicles too; only a Reko auftrag differs
                assigned_at=datetime.now(UTC),
            )
        )
    await db.flush()
    return "solo"


def report_summary(incident: Incident, mode: TakeoverMode) -> dict[str, Any]:
    """What the phone needs back: the id, and what happened to it."""
    return {"incident_id": str(incident.id), "takeover": mode}


#: The phases in which the person who reported a Schadenplatz may still correct
#: it. «Eingegangen» is obvious — nobody has been sent anywhere yet. Reko counts
#: too: a caller who is still typing while the Reko-Trupp is already looking is
#: *adding* information, and blocking that only pushes it onto the radio for no
#: gain. The window shuts once a crew is actually committed to the address, and
#: the correction goes over the radio, like it always did. Enforced server-side;
#: `/feld` and the `/alarm` receipt share this one rule so the two surfaces
#: cannot drift apart.
EDITABLE_STATUSES = frozenset({"incoming", "reko", "reko_done"})


def report_is_editable(incident: Incident) -> bool:
    """Can the person who reported this still correct it?

    Status only, and deliberately *stateful*: it answers "is a crew committed to
    this address right now?". Both correction paths put
    ``never_left_the_window`` on top of it — an operator dragging a card back
    into these phases must not hand the phone the pen again (see there).
    """
    return incident.status in EDITABLE_STATUSES and incident.deleted_at is None


async def reports_that_left_the_window(db: AsyncSession, incident_ids: Sequence[uuid.UUID]) -> set[uuid.UUID]:
    """Which of these Schadenplätze have been outside the editable phases at least once.

    One query for a whole list, because the reporter's «Von mir gemeldet» list
    asks it of every row at once and a per-row lookup would be N+1 on the one
    request a phone in a cellar retries.
    """
    if not incident_ids:
        return set()
    rows = await db.execute(
        select(StatusTransition.incident_id).where(
            StatusTransition.incident_id.in_(incident_ids),
            StatusTransition.to_status.notin_(EDITABLE_STATUSES),
        )
    )
    return set(rows.scalars().all())


async def never_left_the_window(db: AsyncSession, incident: Incident) -> bool:
    """Has this card stayed inside the editable phases its whole life?

    Stricter than `report_is_editable`, and deliberately so. That rule is
    stateful, so an operator dragging a disponierte Karte back to «Eingegangen»
    would reopen the reporter's window. By then the Meldung may carry operator
    edits, and `description` is assign-semantics: the phone sends its whole
    cached form back, so a stale tab pressing «Korrektur senden» would replace
    the KP's refined text with the reporter's original sentence, silently.
    «Notizen» is safe (it appends, see `append_reporter_note`); this closes the
    same hole one column over.

    Reko does not count as leaving: a reporter still typing while the Trupp is
    looking is adding information, which is the point. Only a card that has
    genuinely been committed to at some point stops being the reporter's.

    The twin of `api/intake.py::_never_left_the_window` — the `/alarm` receipt
    and `/feld` share `report_is_editable`, so they share this guard too. The
    honest difference is who is holding the phone: a `/feld` reporter is a known
    crew member at the Schadenplatz rather than an anonymous caller, so the risk
    of a stale correction is smaller — the failure mode, silently overwriting
    what the KP typed, is identical.
    """
    return incident.id not in await reports_that_left_the_window(db, [incident.id])


async def own_reports(
    db: AsyncSession,
    event_id: uuid.UUID,
    personnel_id: uuid.UUID,
) -> list[dict[str, Any]]:
    """The Meldungen this person made in this Ereignis, newest first.

    **Not part of the visibility union**, on purpose. That union answers "which
    Schadenplätze are mine to work on", and a reported tree the KP gave to
    somebody else is not one — it would show up as an Auftrag the reporter does
    not have. This answers a different question, "what did I send in", and it is
    scoped by the same two-step: the caller is bound to this person, and rows are
    matched on `reported_by_personnel_id`.
    """
    rows = await db.execute(
        select(Incident)
        .where(
            Incident.event_id == event_id,
            Incident.reported_by_personnel_id == personnel_id,
            # A Meldung the KP merged into an open card is hidden from the board,
            # not gone: the reporter still sees it, as «zusammengeführt in …».
            or_(Incident.deleted_at.is_(None), Incident.merged_into_id.is_not(None)),
        )
        .order_by(Incident.created_at.desc())
    )
    incidents = list(rows.scalars().all())
    if not incidents:
        return []

    # The card each merged Meldung went into, by the words the reporter knows it by.
    target_ids = {incident.merged_into_id for incident in incidents if incident.merged_into_id}
    merged_into: dict[uuid.UUID, Incident] = {}
    if target_ids:
        target_rows = await db.execute(select(Incident).where(Incident.id.in_(target_ids)))
        merged_into = {target.id: target for target in target_rows.scalars().all()}

    # Which vehicles the KP put on each one. It is the only thing a reporter
    # actually wants from the board's side of the story: "das TLF 2 fährt hin"
    # is the answer to "hat das jemand gesehen?".
    vehicles = {
        incident_id: list({vehicle.id: vehicle.name for vehicle, _ in found}.values())
        for incident_id, found in (await vehicles_at(db, incidents)).items()
    }

    # Both halves of the rule, so «Korrigieren» on the phone and the 409 on the
    # write path never disagree: a card the KP disponierte and then dragged back
    # reads as closed here too.
    left = await reports_that_left_the_window(db, [incident.id for incident in incidents])

    return [
        {
            "incident_id": incident.id,
            "title": incident.title,
            "type": incident.type,
            "priority": incident.priority,
            "description": incident.description,
            "location_address": incident.location_address,
            "location_lat": incident.location_lat,
            "location_lng": incident.location_lng,
            "contact": incident.contact,
            "contact_phone": incident.contact_phone,
            "status": incident.status,
            "created_at": incident.created_at,
            # A merged Meldung is a Nachtrag on somebody else's card now: not the
            # reporter's to correct (the KP can «Trennen» it).
            "editable": incident.merged_into_id is None and report_is_editable(incident) and incident.id not in left,
            "vehicles": vehicles.get(incident.id, []),
            "merged_into_id": incident.merged_into_id,
            "merged_into_address": (
                merged_into[incident.merged_into_id].location_address or merged_into[incident.merged_into_id].title
                if incident.merged_into_id in merged_into
                else None
            ),
        }
        for incident in incidents
    ]


def reporter_note_prefix(reporter: str) -> str:
    """What marks a line in «Notizen» as a later addition by the reporter.

    `/alarm` writes a fixed «Nachtrag Melder: » because it has nobody to name.
    Here the reporter is a known crew member (`reported_by_personnel_id`), so
    the column says which one — an operator reading «Nachtrag Brunner Marco:
    Zufahrt doch frei» knows who to ask back, and that is worth the two words.
    Only the person a Meldung names may correct it, so the marker is stable for
    the whole column and the dedup below can split on it.
    """
    return f"Nachtrag {reporter}: "


def append_reporter_note(existing: str | None, addition: str, *, reporter: str) -> str | None:
    """«Notizen» grows from the field door; it is never overwritten through it.

    The column is shared with the KP — an operator types into «Notizen» while
    the Meldung sits in «Eingegangen» — and the phone sends its whole cached
    form back on every correction. Assigning here therefore replaced whatever
    the operator had written since, silently and with neither side told.
    Appending keeps the one legitimate reason to touch the column (the reporter
    fixing their own Hinweis) without ever costing the operator a word, and it
    is what a correction over the radio does anyway: you send a Nachtrag, you do
    not un-say what the KP already read.

    Empty text is *not* a clear: `""` clears the reporter's own fields, but this
    column is not theirs alone. A note that already stands in the column *as its
    own entry* is dropped, which is what makes a double tap – or a page that
    resends its whole draft – add nothing. Entry-exact, not substring: a short
    genuine Nachtrag («12») must not be swallowed just because those two
    characters occur somewhere inside an existing line.

    The twin of `api/intake.py::append_reporter_note`. The two doors share
    `report_is_editable`, so they share this resolution too.
    """
    text = addition.strip()
    if not text:
        return existing
    if not existing:
        return text
    # The column is the original Hinweis followed by prefixed Nachträge, so
    # splitting on the prefix recovers the entries a resend could duplicate.
    # Only an exact entry match dedups; everything else is new information.
    prefix = reporter_note_prefix(reporter)
    if text in existing.split(f"\n{prefix}"):
        return existing
    return f"{existing}\n{prefix}{text}"


async def update_field_report(
    db: AsyncSession,
    incident: Incident,
    person: Personnel,
    payload: schemas.FeldIncidentUpdate,
    request: Request,
) -> Incident:
    """Correct a Meldung that has not been disponiert yet.

    The caller has already been checked (`report_is_editable` and
    `never_left_the_window`, plus the reporter binding); this only writes and
    logs. Every field is optional — the phone sends the whole form back, but a
    Meldung that only had its description fixed must not have its address
    blanked by an omitted key.

    **«Notizen» is appended, never assigned** (`append_reporter_note`): it is
    the one column here the KP writes into as well, so the reporter's correction
    arrives as a marked Nachtrag instead of as a blind overwrite.

    **The title follows the address** when it was the address: a crew's Meldung
    is titled with the street it is at (`create_field_report`), so correcting the
    street and leaving «Hauptstrasse 12» on the board's card would make the
    correction invisible exactly where it is read.
    """
    before = {
        "title": incident.title,
        "type": incident.type,
        "priority": incident.priority,
        "location_address": incident.location_address,
        "description": incident.description,
        "internal_notes": incident.internal_notes,
    }
    old_address = incident.location_address

    if payload.type is not None:
        incident.type = payload.type
    if payload.priority is not None:
        incident.priority = payload.priority
    if payload.description is not None:
        incident.description = payload.description or None
    # Appended, never assigned — «Notizen» is shared with the operator, so a set
    # here would be a blind overwrite of text the reporter cannot even see.
    if payload.internal_notes is not None:
        incident.internal_notes = append_reporter_note(
            incident.internal_notes, payload.internal_notes, reporter=person.name
        )
    if payload.location_address is not None:
        incident.location_address = payload.location_address or None
    # The shared validator hands a coordinate over as a string; the column is
    # Numeric, so the conversion happens here rather than at the driver, and it
    # goes through str/Decimal rather than float to keep the exact digits.
    # Presence decides, not the value: the phone sends null for an address without a place, and
    # the old pin would point somewhere else. The twin of `api/intake.py`.
    if "location_lat" in payload.model_fields_set:
        incident.location_lat = Decimal(payload.location_lat) if payload.location_lat is not None else None
    if "location_lng" in payload.model_fields_set:
        incident.location_lng = Decimal(payload.location_lng) if payload.location_lng is not None else None
    if payload.contact is not None:
        incident.contact = payload.contact or None
    if payload.contact_phone is not None:
        incident.contact_phone = payload.contact_phone or None
    if payload.title is not None and payload.title.strip():
        incident.title = payload.title.strip()
    elif payload.location_address is not None and incident.title == old_address:
        incident.title = incident.location_address or incident.title

    await log_action(
        db=db,
        action_type="update",
        resource_type="incident",
        resource_id=incident.id,
        user=None,
        changes={
            "before": before,
            "after": {
                "title": incident.title,
                "type": incident.type,
                "priority": incident.priority,
                "location_address": incident.location_address,
                "description": incident.description,
                # Same keys before and after, so a Nachtrag in «Notizen» is
                # readable as one in the trail rather than as a column that
                # changed for no recorded reason.
                "internal_notes": incident.internal_notes,
            },
            "corrected_by": person.name,
            "source": "feld",
        },
        request=request,
    )
    await db.flush()
    await db.refresh(incident)
    return incident
