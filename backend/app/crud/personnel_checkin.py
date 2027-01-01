"""Personnel check-in CRUD operations."""

import uuid
from datetime import UTC, datetime

from fastapi import Request
from sqlalchemy import func, select, update
from sqlalchemy import text as sa_text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import set_committed_value

from .. import schemas
from ..models import (
    Event,
    EventAttendance,
    EventSpecialFunction,
    Personnel,
    User,
)
from ..services.audit import log_action, log_actions
from ..utils.error_codes import DomainError, ErrorCode
from ..utils.errors import ErrorMessages
from . import events as events_crud
from .active_resources import active_resource_ids
from .personnel import name_key

# The tag a guest who checked themselves in at the door carries, so the board's person cards
# (which show tags) say «Gast» without a board change. Station data, so German.
DOOR_GUEST_TAG = "Gast"

# A ceiling on guests per Ereignis through the door. Far above a real night (a handful of
# Nachbarhilfe); it only stops a leaked link from filling the board with names.
DOOR_GUESTS_PER_EVENT = 100


class CheckOutChangedError(Exception):
    """A resume, or the Appell's bin, found another departure than the one it acts on (→ 409)."""


def still_assigned_error() -> DomainError:
    """A check-out of a person who is still assigned or holds a function (409)."""
    return DomainError(ErrorCode.PERSON_STILL_ASSIGNED, "Die Person ist noch zugewiesen.")


def unavailable_error() -> DomainError:
    """Check-in or a plan for a person marked «nicht verfügbar» (409)."""
    return DomainError(ErrorCode.PERSON_UNAVAILABLE, "Diese Person ist als nicht verfügbar gemeldet.")


async def _require_event(db: AsyncSession, event_id: uuid.UUID) -> None:
    """Before the first attendance row of a person at an Ereignis: 404 when the Ereignis is gone.
    The board can ask with the id of an Ereignis that another desk deleted a moment before."""
    if await db.scalar(select(Event.id).where(Event.id == event_id)) is None:
        raise DomainError(ErrorCode.EVENT_NOT_FOUND, ErrorMessages.EVENT_NOT_FOUND, status_code=404)


def _response(
    person: Personnel, attendance: EventAttendance | None, *, is_assigned: bool, changed: bool = True
) -> schemas.PersonnelCheckInResponse:
    """One person's attendance at one Ereignis, as every route here answers it.

    ``changed=False``: the request found the state it asked for already there and wrote nothing.
    """
    return schemas.PersonnelCheckInResponse(
        id=person.id,
        name=person.name,
        kennung=person.kennung,
        role=person.role,
        status=person.status,
        tags=person.tags,
        checked_in=bool(attendance is not None and attendance.checked_in),
        checked_in_at=attendance.checked_in_at if attendance else None,
        checked_out_at=attendance.checked_out_at if attendance else None,
        planned_from=attendance.planned_from if attendance else None,
        planned_until=attendance.planned_until if attendance else None,
        earlier_stints=[
            schemas.AttendanceStint(
                checked_in_at=datetime.fromisoformat(start), checked_out_at=datetime.fromisoformat(end)
            )
            for start, end in ((attendance.earlier_stints or []) if attendance else [])
        ],
        is_assigned=is_assigned,
        changed=changed,
    )


async def _is_personnel_assigned(db: AsyncSession, event_id: uuid.UUID, personnel_id: uuid.UUID) -> bool:
    deployed = active_resource_ids("personnel", event_id=event_id).subquery()
    return bool(
        await db.scalar(select(select(deployed.c.resource_id).where(deployed.c.resource_id == personnel_id).exists()))
    )


async def _holds_function(db: AsyncSession, event_id: uuid.UUID, personnel_id: uuid.UUID) -> bool:
    """Any special function (Fahrer, Reko, Magazin, …) in this Ereignis."""
    held = select(EventSpecialFunction.id).where(
        EventSpecialFunction.event_id == event_id, EventSpecialFunction.personnel_id == personnel_id
    )
    return bool(await db.scalar(select(held.exists())))


async def get_available_personnel(
    db: AsyncSession,
    event_id: uuid.UUID,
    include_checked_out: bool = True,
    include_unavailable: bool = False,
) -> list[schemas.PersonnelCheckInResponse]:
    """
    Get personnel eligible for check-in with event-specific attendance status.

    Args:
        db: Database session
        event_id: Event ID to check attendance for
        include_checked_out: If True, returns all available personnel
                           If False, only returns checked-in personnel
        include_unavailable: If True, unavailable personnel are listed too. The phone
                           never sees them (check-in would be refused); the board's
                           roll-call shows them greyed out with their reason, so the
                           operator does not look for a name that is simply not offered.

    Returns:
        List of personnel with event-specific check-in status
    """
    # Get all available personnel
    # The roster and this Ereignis's own guests (`Personnel.in_scope`).
    query = select(Personnel).where(Personnel.in_scope(event_id)).order_by(Personnel.name.asc())
    if not include_unavailable:
        query = query.where(Personnel.status != "unavailable")

    result = await db.execute(query)
    personnel_list = list(result.scalars().all())

    # Get event-specific attendance records
    attendance_query = select(EventAttendance).where(EventAttendance.event_id == event_id)
    attendance_result = await db.execute(attendance_query)
    attendance_map = {att.personnel_id: att for att in attendance_result.scalars().all()}

    assigned_personnel_ids = set(await db.scalars(active_resource_ids("personnel", event_id=event_id)))

    # Build response with event-specific check-in status
    response_list = []
    for person in personnel_list:
        attendance = attendance_map.get(person.id)
        checked_in = attendance.checked_in if attendance else False
        is_assigned = person.id in assigned_personnel_ids

        # Filter by checked-in status if requested
        if not include_checked_out and not checked_in:
            continue

        response_list.append(_response(person, attendance, is_assigned=is_assigned))

    return response_list


async def check_in_personnel(
    db: AsyncSession,
    event_id: uuid.UUID,
    personnel_id: uuid.UUID,
    current_user: User | None = None,
    request: Request | None = None,
    resume: datetime | None = None,
    from_event_start: bool = False,
) -> schemas.PersonnelCheckInResponse | None:
    """
    Check in a person for a specific event (mark as present on-site).

    Args:
        db: Database session
        event_id: Event ID to check in for
        personnel_id: ID of personnel to check in
        current_user: Optional user performing the action (for audit log)
        request: Optional request object (for audit log)
        resume: The board's «Rückgängig» after its own «Auschecken»: the ``checked_out_at``
                that check-out answered. Takes back exactly that departure instead of
                starting a new stint, so «anwesend seit» (time on duty) and the plan
                survive.
        from_event_start: The operator's tick in the Appell: a FIRST arrival starts at the
                Ereignisbeginn, because the roll-call is often ticked long after everybody
                came. A return starts at the clock, like every other check-in.

    Returns:
        Updated personnel with event-specific check-in status, or None if not found (a
        guest of another Ereignis counts as not found)

    Raises:
        DomainError: ``person_unavailable`` – the person is marked unavailable;
            ``event_archived_no_new`` – the Ereignis is archived
        CheckOutChangedError: ``resume`` given, but the row is no longer that departure
            (somebody checked the person in, out again, or cleared them meanwhile).
    """
    # Nobody arrives at an archived Ereignis, and one archived meanwhile is waited for: its
    # check-out of everyone present must not miss this check-in. Before the person's row lock,
    # like a field takeover that locks its reporter after its insert (`crud/locking.py`).
    await events_crud.ensure_event_open(db, event_id)
    # The person's row lock (crud/locking.py step 3) orders this against a concurrent
    # check-out, so a resume compares against the departure that is really there.
    result = await db.execute(select(Personnel).where(Personnel.id == personnel_id).with_for_update())
    person = result.scalar_one_or_none()

    # A guest of another Ereignis is nobody this one lists (`Personnel.in_scope`).
    if not person or person.guest_event_id not in (None, event_id):
        return None

    # Can't check in if unavailable
    if person.status == "unavailable":
        raise unavailable_error()

    is_assigned = await _is_personnel_assigned(db, event_id, personnel_id)

    # Get or create event attendance record. The person's row lock above serialises two
    # check-ins of one person (the tablet and the guest door, a double tap), so the second
    # finds the first one's row instead of inserting a duplicate.
    attendance_result = await db.execute(
        select(EventAttendance).where(
            EventAttendance.event_id == event_id, EventAttendance.personnel_id == personnel_id
        )
    )
    attendance = attendance_result.scalar_one_or_none()

    now = datetime.now(UTC)

    if resume is not None:
        # An undo is a new write that must still be valid now: only the departure it
        # names, still standing, is taken back. Anything else is somebody else's change.
        if (
            attendance is None
            or attendance.checked_in
            or attendance.checked_in_at is None
            or attendance.checked_out_at != resume
        ):
            raise CheckOutChangedError(personnel_id)
        attendance.checked_in = True
        attendance.checked_out_at = None
        attendance.checked_out_by_user_id = None
        attendance.updated_at = now
        if current_user and request:
            await log_action(
                db=db,
                action_type="check_out_undone",
                resource_type="personnel",
                resource_id=person.id,
                user=current_user,
                changes={"name": person.name, "event_id": str(event_id), "checked_in": True},
                request=request,
            )
        await db.flush()
        await db.refresh(attendance)
        return _response(person, attendance, is_assigned=is_assigned)

    if attendance:
        # Already checked in for this event
        if attendance.checked_in:
            return _response(person, attendance, is_assigned=is_assigned, changed=False)
        # Coming BACK after a departure starts a new stint: the old «kommt um» / «geht um»
        # were about the one that ended, and a spent «geht um» would ring the bell again.
        # A first arrival keeps both – «geht um» is often said before somebody is in.
        if attendance.checked_out_at is not None:
            attendance.planned_from = None
            attendance.planned_until = None
            # …and the stint that ended is kept for the hours, the departure cleared: the row
            # holds one arrival and one departure (kp-rueck-7).
            if attendance.checked_in_at is not None:
                attendance.earlier_stints = [
                    *attendance.earlier_stints,
                    [attendance.checked_in_at.isoformat(), attendance.checked_out_at.isoformat()],
                ]
            attendance.checked_out_at = None
            attendance.checked_out_by_user_id = None
        # Update existing record
        attendance.checked_in = True
        attendance.checked_in_at = await _arrival(db, event_id, attendance, now, from_event_start)
        attendance.checked_in_by_user_id = current_user.id if current_user else None
        attendance.updated_at = now
    else:
        # Create new attendance record
        await _require_event(db, event_id)
        attendance = EventAttendance(
            event_id=event_id,
            personnel_id=personnel_id,
            checked_in=True,
            checked_in_at=await _arrival(db, event_id, None, now, from_event_start),
            checked_in_by_user_id=current_user.id if current_user else None,
        )
        db.add(attendance)

    # Log action
    if current_user and request:
        await log_action(
            db=db,
            action_type="check_in",
            resource_type="personnel",
            resource_id=person.id,
            user=current_user,
            changes={"name": person.name, "event_id": str(event_id), "checked_in": True},
            request=request,
        )

    await db.flush()
    await db.refresh(attendance)

    return _response(person, attendance, is_assigned=is_assigned)


async def _arrival(
    db: AsyncSession, event_id: uuid.UUID, attendance: EventAttendance | None, now: datetime, from_event_start: bool
) -> datetime:
    """When a check-in starts: the clock, or the Ereignisbeginn for the Appell's first tick of a
    person (`from_event_start`). Somebody with an earlier stint came back: the clock."""
    if not from_event_start or (attendance is not None and attendance.earlier_stints):
        return now
    started = await db.scalar(select(Event.created_at).where(Event.id == event_id))
    return min(started, now) if started is not None else now


class GuestCheckInRefusedError(Exception):
    """The door cannot settle this name on its own: the person must go to the KP.

    Raised for a name that matches more than one person, a person marked unavailable, and an
    Ereignis that has reached ``DOOR_GUESTS_PER_EVENT``. ``reason`` is for the log only.
    """

    def __init__(self, reason: str) -> None:
        self.reason = reason
        super().__init__(reason)


async def check_in_guest(
    db: AsyncSession,
    event_id: uuid.UUID,
    name: str,
    request: Request | None = None,
) -> tuple[schemas.PersonnelCheckInResponse, bool]:
    """«‹Name› als Gast einchecken» – the check-in link's walk-in door (phone sweep 24.11., 7A).

    The name is compared with everybody this Ereignis lists (the roster and its own guests,
    ``Personnel.in_scope``) by ``name_key`` without the Kennung. One match is that person,
    checked in as if their row had been tapped; no match creates a guest of this Ereignis
    (``guest_event_id``, tag ``DOOR_GUEST_TAG``) and checks them in. Two or more matches, an
    unavailable match, or a full Ereignis raise ``GuestCheckInRefusedError``.

    A transaction-scoped advisory lock per Ereignis serialises the look-up and the insert,
    so a double tap or two phones typing the same name make one guest, not two. It is taken
    before any row lock and no other writer takes it, so the row-lock order is untouched.

    Returns the person's attendance and whether a guest was created. One audit row either
    way (``check_in_guest``, no user: the link is anonymous).
    """
    await db.execute(sa_text("SELECT pg_advisory_xact_lock(hashtext(:key))"), {"key": f"checkin_guest:{event_id}"})

    wanted = name_key(name, None)[0]
    listed = await db.scalars(select(Personnel).where(Personnel.in_scope(event_id)))
    matches = [p for p in listed if name_key(p.name, None)[0] == wanted]

    if len(matches) > 1:
        raise GuestCheckInRefusedError("name matches several people")
    if matches and matches[0].status == "unavailable":
        raise GuestCheckInRefusedError("name matches an unavailable person")

    created = not matches
    if matches:
        person = matches[0]
    else:
        guests = await db.scalar(
            select(func.count()).select_from(Personnel).where(Personnel.guest_event_id == event_id)
        )
        if (guests or 0) >= DOOR_GUESTS_PER_EVENT:
            raise GuestCheckInRefusedError("guest limit reached")
        person = Personnel(name=name, status="available", tags=[DOOR_GUEST_TAG], guest_event_id=event_id)
        db.add(person)
        await db.flush()

    await log_action(
        db=db,
        action_type="check_in_guest",
        resource_type="personnel",
        resource_id=person.id,
        user=None,
        changes={"name": person.name, "event_id": str(event_id), "created": created, "via": "checkin_link"},
        request=request,
    )

    response = await check_in_personnel(db, event_id=event_id, personnel_id=person.id)
    if response is None:  # unreachable: the person is in scope and was just read or written
        raise GuestCheckInRefusedError("person vanished")
    return response, created


async def check_out_personnel(
    db: AsyncSession,
    event_id: uuid.UUID,
    personnel_id: uuid.UUID,
    current_user: User | None = None,
    request: Request | None = None,
    allow_assigned: bool = False,
    refuse_bound: bool = False,
) -> schemas.PersonnelCheckInResponse | None:
    """
    Check out a person from a specific event (mark as left site).

    Args:
        db: Database session
        event_id: Event ID to check out from
        personnel_id: ID of personnel to check out
        current_user: Optional user performing the action (for audit log)
        request: Optional request object (for audit log)
        allow_assigned: Check out even while the person is assigned to an incident.
                      The phone says no (it cannot release the assignment either, so a
                      block is the only honest answer there); the board warns and
                      proceeds, because it is the surface that *can* release it and a
                      hard block would force a surface change to send somebody home.
                      Either way the assignment is left intact — never released silently.
        refuse_bound: The person popover's «Auschecken» for somebody it shows as free: refuse
                      when an assignment OR a function binds them after all (a board that
                      had not caught up yet), so the popover can ask its question first.

    Returns:
        Updated personnel with event-specific check-in status, or None if not found (a
        guest of another Ereignis counts as not found)

    Raises:
        DomainError: ``person_still_assigned`` – assigned without ``allow_assigned``, or
            bound (assigned or holding a function) with ``refuse_bound``.
        PersonStillBoundError: ``refuse_bound`` and the person is bound.
    """
    # The person's row lock (crud/locking.py step 3): a new assignment and a new function
    # take it too, so what is read below cannot change before this check-out lands.
    result = await db.execute(select(Personnel).where(Personnel.id == personnel_id).with_for_update())
    person = result.scalar_one_or_none()

    # A guest of another Ereignis is nobody this one lists (`Personnel.in_scope`).
    if not person or person.guest_event_id not in (None, event_id):
        return None

    is_assigned = await _is_personnel_assigned(db, event_id, personnel_id)

    if refuse_bound and (is_assigned or await _holds_function(db, event_id, personnel_id)):
        raise still_assigned_error()

    # Prevent checkout if assigned to an incident
    if is_assigned and not allow_assigned:
        raise still_assigned_error()

    # Locked and read fresh: «Alle abmelden» locks attendance rows, not the person. A departure
    # it just wrote is seen here, and this check-out reports no change instead of writing over it.
    attendance_result = await db.execute(
        select(EventAttendance)
        .where(EventAttendance.event_id == event_id, EventAttendance.personnel_id == personnel_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    attendance = attendance_result.scalar_one_or_none()

    now = datetime.now(UTC)

    if attendance:
        # Already checked out for this event – by somebody else, maybe: ``changed=False``, so a
        # stale popover offers no undo of a departure it did not write.
        if not attendance.checked_in and attendance.checked_out_at is not None:
            return _response(person, attendance, is_assigned=is_assigned, changed=False)
        # Update existing record
        attendance.checked_in = False
        attendance.checked_out_at = now
        attendance.checked_out_by_user_id = current_user.id if current_user else None
        attendance.updated_at = now
    else:
        # Create new attendance record marked as checked out
        # (This handles the case where someone was never checked in but we want to explicitly mark them as out)
        await _require_event(db, event_id)
        attendance = EventAttendance(
            event_id=event_id,
            personnel_id=personnel_id,
            checked_in=False,
            checked_out_at=now,
            checked_out_by_user_id=current_user.id if current_user else None,
        )
        db.add(attendance)

    # Log action
    if current_user and request:
        await log_action(
            db=db,
            action_type="check_out",
            resource_type="personnel",
            resource_id=person.id,
            user=current_user,
            changes={"name": person.name, "event_id": str(event_id), "checked_in": False},
            request=request,
        )

    await db.flush()
    await db.refresh(attendance)

    return _response(person, attendance, is_assigned=is_assigned)


async def clear_personnel_attendance(
    db: AsyncSession,
    event_id: uuid.UUID,
    personnel_id: uuid.UUID,
    current_user: User | None = None,
    request: Request | None = None,
    *,
    departure: datetime | None = None,
) -> schemas.PersonnelCheckInResponse | None:
    """Take a person back to "nicht anwesend" — as if the row had never been written.

    The third step of the board's roll-call cycle (anwesend → gegangen → nicht
    anwesend). Until now the cycle wrapped from *gegangen* straight back to
    *anwesend*, so a mis-tick could be corrected to "went home" but never to "was
    never here" — and those are not the same fact. The Ereignis report reads the
    difference, and check-out even *creates* a row for somebody who never came, so
    without this there was no way back out of one.

    Deletes the attendance row rather than blanking its timestamps: "nicht
    anwesend" is the absence of a record. A plan («kommt um», `set_attendance_plan`)
    goes with it – the correction is "this person is not part of tonight". Somebody
    who left and came back keeps the row: the correction undoes the latest stint, and the
    stint before it (``earlier_stints``) is the current one again – «gegangen» at its
    departure. Each further clear takes one more stint.

    Unlike check-out this does not consult the assignment: an assignment is a
    reason to warn before sending somebody home, not a reason to refuse undoing a
    typo. The caller (the board) already warns on the way *out*.

    ``departure``: the stint the Appell's bin names («Eintrag 05:27 – 05:28 löschen») by its
    departure. Another current stint under the lock – a second desk's bin took it already, or
    the person checked in again – raises `CheckOutChangedError`: a stale click never takes a
    stint it did not show.

    Takes the person's row lock like check-in and check-out, so a check-out undo
    (``check_in_personnel(resume=…)``) that read the row cannot have it deleted under
    it – it waits, then sees the row gone (409).

    None if not found – a guest of another Ereignis counts as not found, as in
    check-in and check-out.
    """
    result = await db.execute(select(Personnel).where(Personnel.id == personnel_id).with_for_update())
    person = result.scalar_one_or_none()
    # A guest of another Ereignis is nobody this one lists (`Personnel.in_scope`).
    if not person or person.guest_event_id not in (None, event_id):
        return None

    # Locked and read fresh: «Alle abmelden» locks attendance rows only, not the person – a
    # departure it just wrote must be seen here, so the clear writes over it instead of leaving it.
    attendance_result = await db.execute(
        select(EventAttendance)
        .where(EventAttendance.event_id == event_id, EventAttendance.personnel_id == personnel_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    attendance = attendance_result.scalar_one_or_none()

    # A present person has no departure, so a check-in since is «another departure» too; a row
    # gone already (a second desk's bin took the only stint) is not the stint the click showed.
    if departure is not None and (attendance is None or attendance.checked_out_at != departure):
        raise CheckOutChangedError
    if attendance is not None:
        if attendance.earlier_stints:
            # Somebody who left and came back: the correction takes the latest stint only, and the
            # one before it is the current one again – «gegangen» at its departure (Sol review,
            # kp-rueck-7; the Appell's bin, mock pick 16B).
            *rest, (start, end) = attendance.earlier_stints
            attendance.earlier_stints = rest
            attendance.checked_in = False
            attendance.checked_in_at = datetime.fromisoformat(start)
            attendance.checked_out_at = datetime.fromisoformat(end)
            attendance.checked_out_by_user_id = None
            attendance.planned_from = None
            attendance.planned_until = None
            kept: EventAttendance | None = attendance
        else:
            await db.delete(attendance)
            kept = None
        if current_user and request:
            await log_action(
                db=db,
                action_type="check_in_cleared",
                resource_type="personnel",
                resource_id=person.id,
                user=current_user,
                changes={"name": person.name, "event_id": str(event_id)},
                request=request,
            )
        await db.flush()
    else:
        kept = None

    return _response(person, kept, is_assigned=await _is_personnel_assigned(db, event_id, personnel_id))


async def set_attendance_plan(
    db: AsyncSession,
    event_id: uuid.UUID,
    personnel_id: uuid.UUID,
    plan: schemas.AttendancePlanUpdate,
    current_user: User | None = None,
    request: Request | None = None,
) -> schemas.PersonnelCheckInResponse | None:
    """Set or clear «kommt um» / «geht um» for one person at one Ereignis.

    Only the fields the client sent change (`plan.model_fields_set`); an explicit null
    clears one. Somebody who has no row yet gets one for the plan alone – checked_in
    False and both stamps NULL, which reads «nicht anwesend» everywhere. The plan never
    touches the record: arriving and leaving stay the check-in/-out (KP Front's rule:
    the plan says what should happen, the attendance what did).

    Returns None when the person is not listed at this Ereignis (unknown, or a guest of
    another one). Raises ``DomainError`` for an unavailable person, like check-in, and when
    the result would end before it starts (``feld_plan_invalid``, 400).
    """
    person = await db.scalar(select(Personnel).where(Personnel.id == personnel_id))
    if not person or person.guest_event_id not in (None, event_id):
        return None
    if person.status == "unavailable":
        raise unavailable_error()

    attendance = await db.scalar(
        select(EventAttendance).where(
            EventAttendance.event_id == event_id, EventAttendance.personnel_id == personnel_id
        )
    )
    if attendance is None:
        await _require_event(db, event_id)
        attendance = EventAttendance(event_id=event_id, personnel_id=personnel_id, checked_in=False)
        db.add(attendance)

    sent = plan.model_fields_set
    planned_from = plan.planned_from if "planned_from" in sent else attendance.planned_from
    planned_until = plan.planned_until if "planned_until" in sent else attendance.planned_until
    if planned_from and planned_until and planned_until <= planned_from:
        raise DomainError(ErrorCode.FELD_PLAN_INVALID, "Diese Zeit geht nicht. Bitte neu wählen.", status_code=400)
    attendance.planned_from = planned_from
    attendance.planned_until = planned_until

    if current_user and request:
        await log_action(
            db=db,
            action_type="attendance_plan",
            resource_type="personnel",
            resource_id=person.id,
            user=current_user,
            changes={
                "name": person.name,
                "event_id": str(event_id),
                "planned_from": planned_from.isoformat() if planned_from else None,
                "planned_until": planned_until.isoformat() if planned_until else None,
            },
            request=request,
        )

    await db.flush()
    await db.refresh(attendance)
    return _response(person, attendance, is_assigned=await _is_personnel_assigned(db, event_id, personnel_id))


async def correct_attendance_times(
    db: AsyncSession,
    event_id: uuid.UUID,
    personnel_id: uuid.UUID,
    update: schemas.AttendanceTimesUpdate,
    current_user: User,
    request: Request,
) -> schemas.PersonnelCheckInResponse | None:
    """Write the recorded «von – bis» stretches of one person: the Appell's sheet, board only.

    ``update.stints`` is the whole record, oldest first: a time corrected, a «Bis» set on the
    stretch that still runs (the person is «gegangen» at it), an end opened again, a stretch added
    or taken away – and none at all («war nie da»; a plan keeps its row). Only the last stretch
    may be open. The Appell's undo and redo are this write too: it lands only while the record is
    still ``update.expected``.

    A correction is allowed at an archived Ereignis (`events.ensure_event_open`); a stretch that
    is opened there is not, nor for a person marked unavailable – that is an arrival.

    Returns None when the person is not listed at this Ereignis. Raises `CheckOutChangedError`
    when the stints are not the ``expected`` ones any more, and ``DomainError``
    (``feld_plan_invalid``, 400) for times that overlap, run backwards or lie in the future.
    """
    before_sent = [(s.checked_in_at, s.checked_out_at) for s in update.expected]
    after = [(s.checked_in_at, s.checked_out_at) for s in update.stints]
    was_open = bool(before_sent) and before_sent[-1][1] is None
    opens = bool(after) and after[-1][1] is None and not was_open
    if opens:
        # Before the person's row lock, as in check-in: an archive at the same time is waited for.
        await events_crud.ensure_event_open(db, event_id)

    # Same locks as the clear: the person, then the row, read fresh.
    person = await db.scalar(select(Personnel).where(Personnel.id == personnel_id).with_for_update())
    if not person or person.guest_event_id not in (None, event_id):
        return None
    attendance = await db.scalar(
        select(EventAttendance)
        .where(EventAttendance.event_id == event_id, EventAttendance.personnel_id == personnel_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    before = attendance.stints() if attendance is not None else []
    if before != before_sent:
        raise CheckOutChangedError(personnel_id)
    is_assigned = await _is_personnel_assigned(db, event_id, personnel_id)
    if after == before:
        return _response(person, attendance, is_assigned=is_assigned, changed=False)

    now = datetime.now(UTC)
    instants = [at for stint in after for at in stint if at is not None]
    ended_before_last = all(end is not None for _, end in after[:-1])
    if not ended_before_last or instants != sorted(instants) or (instants and instants[-1] > now):
        raise DomainError(ErrorCode.FELD_PLAN_INVALID, "Diese Zeit geht nicht. Bitte neu wählen.", status_code=400)
    if opens and person.status == "unavailable":
        raise unavailable_error()

    kept: EventAttendance | None
    if after:
        if attendance is None:
            await _require_event(db, event_id)
            attendance = EventAttendance(event_id=event_id, personnel_id=personnel_id, checked_in=False)
            db.add(attendance)
        *earlier, (arrival, departure) = after
        attendance.earlier_stints = [[start.isoformat(), end.isoformat()] for start, end in earlier if end is not None]
        attendance.checked_in = departure is None
        attendance.checked_in_at = arrival
        attendance.checked_out_at = departure
        if opens:
            attendance.checked_in_by_user_id = current_user.id
            attendance.checked_out_by_user_id = None
        elif was_open and departure is not None:
            attendance.checked_out_by_user_id = current_user.id
        attendance.updated_at = now
        kept = attendance
    elif attendance is not None and (attendance.planned_from or attendance.planned_until):
        # «War nie da», but the plan is not the record: the row stays for it, as before a first tick.
        attendance.earlier_stints = []
        attendance.checked_in = False
        attendance.checked_in_at = None
        attendance.checked_out_at = None
        attendance.checked_in_by_user_id = None
        attendance.checked_out_by_user_id = None
        attendance.updated_at = now
        kept = attendance
    else:
        if attendance is not None:
            await db.delete(attendance)
        kept = None

    def logged(stints: list[tuple[datetime, datetime | None]]) -> list[list[str | None]]:
        return [[start.isoformat(), end.isoformat() if end else None] for start, end in stints]

    await log_action(
        db=db,
        action_type="attendance_times",
        resource_type="personnel",
        resource_id=person.id,
        user=current_user,
        changes={
            "name": person.name,
            "event_id": str(event_id),
            "before": logged(before),
            "after": logged(after),
        },
        request=request,
    )
    await db.flush()
    if kept is not None:
        await db.refresh(kept)
    return _response(person, kept, is_assigned=is_assigned)


async def check_out_all_personnel(
    db: AsyncSession,
    event_id: uuid.UUID,
    current_user: User,
    request: Request | None = None,
    at: datetime | None = None,
) -> list[schemas.PersonnelCheckInResponse]:
    """
    Send everyone who is still present at this Ereignis home ("Alle abmelden").

    The end of an Ereignis is the moment thirty-four people want to leave at once, and
    the alternative to this is thirty-four clicks. It is deliberately narrow:

    - it only touches rows that are **currently present**; somebody who already left at
      20:40 keeps their own ``checked_out_at`` rather than having it rewritten to now,
    - it never creates a row, so a person who never came does not acquire a departure,
    - it never touches another Ereignis, and
    - it never releases an assignment (plan 26 decision 16).

    Set-based: one read that locks the rows, one ``UPDATE`` and one insert of the audit entries –
    every person still gets their own entry, and sixty people cost what six do. All of it lands in
    the caller's one commit, so the Ereignis never ends half-closed.

    ``at``: the departure clock to stamp — the archive flow passes the event's
    ``archived_at`` so «Abmeldezeit = Ereignisende» holds to the second.

    Returns:
        The people who were checked out, in name order — empty when nobody was present.
    """
    now = at or datetime.now(UTC)

    # The attendance rows locked in id order – the same for two sweeps at once, whatever a
    # rename did in between – and read fresh: a check-out and return in the same moment is
    # committed before the sweep reads the row, not written over by it.
    result = await db.execute(
        select(EventAttendance, Personnel)
        .join(Personnel, EventAttendance.personnel_id == Personnel.id)
        .where(EventAttendance.event_id == event_id, EventAttendance.checked_in)
        .order_by(EventAttendance.id)
        .with_for_update(of=EventAttendance)
        .execution_options(populate_existing=True)
    )
    rows = sorted(result.all(), key=lambda row: row[1].name)
    if not rows:
        return []

    # Somebody who arrived after the sweep's clock leaves at their arrival, never before it.
    arrived = func.coalesce(EventAttendance.checked_in_at, now)
    await db.execute(
        update(EventAttendance)
        .where(EventAttendance.id.in_([attendance.id for attendance, _ in rows]))
        .values(
            checked_in=False,
            checked_out_at=func.greatest(now, arrived),
            checked_out_by_user_id=current_user.id,
            updated_at=now,
        )
        .execution_options(synchronize_session=False)
    )
    # The rows in memory as the statement left them, without a second write or a read.
    for attendance, _ in rows:
        set_committed_value(attendance, "checked_in", False)
        set_committed_value(attendance, "checked_out_at", max(now, attendance.checked_in_at or now))
        set_committed_value(attendance, "checked_out_by_user_id", current_user.id)
        set_committed_value(attendance, "updated_at", now)

    if request is not None:
        await log_actions(
            db,
            "check_out",
            "personnel",
            [
                (person.id, {"name": person.name, "event_id": str(event_id), "checked_in": False, "bulk": True})
                for _, person in rows
            ],
            user=current_user,
            request=request,
        )

    assigned = set(await db.scalars(active_resource_ids("personnel", event_id=event_id)))
    return [_response(person, attendance, is_assigned=person.id in assigned) for attendance, person in rows]
