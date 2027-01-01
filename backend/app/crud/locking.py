"""Row locks for writes that span an Auftrag, its stops and the resources on them.

LOCK ORDER – every writer takes row locks in this order and never backwards:

  0. alarm rows (``divera_emergencies``)       ascending id: ``crud.divera.lock_divera_emergency``
                                               (one) / ``lock_divera_emergencies`` (a bulk attach)
     then the opening of an Ereignis by an alarm (``lock_event_opening``)
  1. ``incident_groups`` (Aufträge)            ascending id
  2. ``incidents`` (Einsätze, Auftrag stops)   ascending id
  3. resource rows (``personnel`` / ``vehicles`` / ``materials``)
                                               by (resource_type, id)
  4. the Ereignis row (``events``)             written last: ``events.update_event_activity``

Every card INSERT takes the Ereignis' numbering lock (``lock_incident_numbering``) to the
commit, so a writer that has created a card must not wait for an alarm row after it. A new
Einsatz or Auftrag takes it right before its insert through ``events.ensure_event_open``, and so
do the other writes of new open work (reopen, restore, unmerge, check-in, Pendenz, Abholung):
after their Auftrag and card locks, before any resource lock (a field takeover locks its reporter
after its insert) and before they stamp the Ereignis row. One that holds a card while it waits
for that lock holds it FOR NO KEY UPDATE or KEY SHARE where it can: the holder may key-share the
card (a new card flagged as its duplicate). The archive takes it after it has locked the
Ereignis' alarms (its purge writes them). A single
attach holds its alarm while it waits for that lock; a bulk attach that took its alarms one by
one held the lock while it waited for such an alarm. It locks all of them before its first card.

A status update holds its card and then stamps the Ereignis. A bulk attach stamped it with its
first card and then flagged (key-shared) another card for its second alarm: each waited for
the other. A writer of several cards stamps once, after the last
(``create_incident(touch_event=False)``).

Assignment rows (``incident_assignments``, ``incident_group_assignments``) are
leaves: write or lock them only while holding their parent (or, for the
lifecycle checks, the resource row they point to). An UPDATE takes the same row
lock implicitly, so writing a stop's ``group_position`` counts as locking it.

A writer that touches several resources (transfer, Standard-Auftrag, the field
takeover) locks all of them up front through ``lock_resources`` before any
per-resource work; one that touches a single resource uses ``lock_resource``.

Two writers that keep this order can wait for each other but never deadlock.
Completing a stop used to lock the incident and then its Auftrag, while a stop
reorder locked the Auftrag and then its stops – a forced overlap deadlocked
(audit 2026-10, F08). Who follows it: completion and reopen
(``incidents.update_incident_status`` / ``update_incident``), stop attach,
detach and reorder and Auftrag delete (``groups``), release
(``assignments.unassign_resource``, ``group_assignments.unassign_group_resource``; a Reko
replacement and handover lock the incoming person with the crew, ``lock_incident_crew``),
assignment (``assign_resource``, ``assign_group_resource``, ``transfer_assignments``,
``auftrag_templates.instantiate_auto_templates``, and ``feld/melden.create_field_report``,
which locks the reporter's Auftrag before its insert key-shares the reporter) and the
resource lifecycle (archive / purge / personnel delete, which first locks the
incidents its ``ON DELETE SET NULL`` will write), and the board's Reko draft (its
first save ``reko.get_or_create_kp_reko_report`` and its PATCH take the card before
the report). The public demo's delete of an away visitor's Ereignisse takes steps 0 to 4
without waiting (``lock_events_for_delete``) and then only deletes: its request seeds the new
Demo-Lage, which key-shares resource rows, before that. A Reko person's order
(``reko_assignment.reorder_reko_assignments``) takes
only step 3, the person's row – the lock every writer of their Reko rows already holds –
and writes the leaf rows under it. Assigning a special function
(``special_functions.create_special_function``) takes only step 3 too, so two assigns of
the same function cannot both insert. A merge locks only incidents, in id order
(``lock_incident`` / ``lock_pair`` below).

A «mögliches Duplikat» flag key-shares the card it points at (its foreign key) while its writer
holds the numbering lock: an alarm attach looks the candidate up under that lock, a /feld or
intake Meldung flags after its insert. ``lock_incident`` therefore takes FOR NO KEY UPDATE, which
lets that key-share through: a merge holds its target and then takes the numbering lock for its
new Meldung, and with FOR UPDATE an attach flagging that target waited for the merge while the
merge waited for the attach (hunt follow-up q35). The card a merge folds away stays FOR UPDATE
(``lock_pair``): the merge moves every flag that points at it to the target, so a flag being
written must commit before the merge looks. So does the card an alarm detach
deletes, once it holds the numbering lock: no flag is then being written.
"""

import uuid
from collections.abc import Collection, Iterable
from typing import Literal, overload

from sqlalchemy import ColumnElement, func, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from ..demo_scope import unscoped
from ..models import (
    DiveraEmergency,
    Event,
    Incident,
    IncidentAssignment,
    IncidentGroup,
    Material,
    Personnel,
    Vehicle,
)

AssignableResource = Personnel | Vehicle | Material

_RESOURCE_MODELS: dict[str, type[AssignableResource]] = {
    "personnel": Personnel,
    "vehicle": Vehicle,
    "material": Material,
}

# A stop that changes Auftrag between our unlocked look and our lock makes us start
# over; each retry needs another committed move of the same stop in that instant.
_MAX_MEMBERSHIP_ATTEMPTS = 3


async def lock_groups(db: AsyncSession, group_ids: Iterable[uuid.UUID | None]) -> None:
    """Step 1: row-lock Aufträge in ascending id order (deleted ones included, ``None`` skipped)."""
    for group_id in sorted({group_id for group_id in group_ids if group_id is not None}):
        await db.execute(select(IncidentGroup.id).where(IncidentGroup.id == group_id).with_for_update())


async def lock_incidents_with_groups(
    db: AsyncSession,
    incident_ids: Iterable[uuid.UUID],
    extra_group_ids: Iterable[uuid.UUID | None] = (),
    *,
    key_share: bool = False,
) -> dict[uuid.UUID, Incident]:
    """Lock the incidents' current Aufträge plus ``extra_group_ids``, then the incidents.

    ``key_share``: the incidents FOR NO KEY UPDATE – for a writer that then waits for the
    numbering lock, whose holder may key-share the card (a new card flagged as its duplicate).

    The Auftrag an incident belongs to is only known by reading the incident, which
    must not be locked yet (step 2 before step 1). So the membership is read without
    a lock, the Aufträge and incidents are locked in order inside a savepoint, and if
    an incident moved to another Auftrag in between, the savepoint is rolled back –
    which releases its row locks – and the whole thing is taken again. Moving a stop
    always holds the Auftrag it leaves, so once our locks are held the membership
    stays put.

    Returns the locked incidents by id (refreshed, ``populate_existing``); unknown
    ids are absent. Flushes pending changes (the savepoint does).
    """
    ids = sorted(set(incident_ids))
    extra = {group_id for group_id in extra_group_ids if group_id is not None}
    for _ in range(_MAX_MEMBERSHIP_ATTEMPTS):
        rows = await db.execute(select(Incident.id, Incident.group_id).where(Incident.id.in_(ids)))
        seen = dict(rows.tuples().all())
        savepoint = await db.begin_nested()
        await lock_groups(db, {*extra, *seen.values()})
        locked: dict[uuid.UUID, Incident] = {}
        for incident_id in ids:
            incident = await db.scalar(
                select(Incident)
                .where(Incident.id == incident_id)
                .with_for_update(key_share=key_share)
                .execution_options(populate_existing=True)
            )
            if incident is not None:
                locked[incident_id] = incident
        if all(seen.get(incident_id) == incident.group_id for incident_id, incident in locked.items()):
            await savepoint.commit()  # RELEASE SAVEPOINT – the locks stay with the transaction
            return locked
        await savepoint.rollback()
    raise RuntimeError("Auftrag membership kept changing while locking; giving up")


async def lock_incident_with_group(
    db: AsyncSession,
    incident_id: uuid.UUID,
    extra_group_ids: Iterable[uuid.UUID | None] = (),
    *,
    key_share: bool = False,
) -> Incident | None:
    """``lock_incidents_with_groups`` for one incident: its Auftrag (if any) first, then it."""
    return (await lock_incidents_with_groups(db, [incident_id], extra_group_ids, key_share=key_share)).get(incident_id)


async def lock_incident_numbering(db: AsyncSession, event_id: uuid.UUID) -> None:
    """Take, early, the per-Ereignis lock every incident INSERT takes anyway.

    The numbering trigger (``models.INCIDENT_NUMBER_TRIGGER_SQL``) holds it to the commit. A
    writer that must see every card created before its own – the duplicate lookup of an alarm
    attach – takes it before it looks, so a concurrent attach's card is committed and visible.
    """
    await db.execute(
        text("SELECT pg_advisory_xact_lock(hashtext('incident_number:' || :event_id))"), {"event_id": str(event_id)}
    )


async def lock_event_opening(db: AsyncSession) -> None:
    """Only one alarm at a time may open an Ereignis, to the commit. The next one then finds the
    Ereignis of the first and joins it. Its holder waits for no alarm row after it."""
    await db.execute(text("SELECT pg_advisory_xact_lock(hashtext('alarm_opens_event'))"))


async def lock_incident(db: AsyncSession, incident_id: uuid.UUID, *, folded_away: bool = False) -> Incident | None:
    """Step 2 alone: row-lock an incident (deleted ones included) for a merge or its undo.

    Two merges into the same card both append to its «Notizen»; without the
    lock the second write would carry the first one's old text and drop its
    Nachtrag. FOR NO KEY UPDATE: it excludes every other writer of the row, but
    not a new card's duplicate flag pointing at it. ``folded_away``: FOR UPDATE,
    which waits for that flag too (see the module header).
    """
    incident: Incident | None = await db.scalar(
        select(Incident)
        .where(Incident.id == incident_id)
        .with_for_update(key_share=not folded_away)
        .execution_options(populate_existing=True)
    )
    return incident


async def lock_pair(
    db: AsyncSession, report_id: uuid.UUID, target_id: uuid.UUID
) -> tuple[Incident | None, Incident | None]:
    """Both incidents of a merge or its undo, locked in id order so two opposite merges cannot
    deadlock. The report is the card folded away (``lock_incident(folded_away=True)``)."""
    locked = {i: await lock_incident(db, i, folded_away=i == report_id) for i in sorted({report_id, target_id})}
    return locked.get(report_id), locked.get(target_id)


@overload
async def lock_resource(
    db: AsyncSession, resource_type: Literal["personnel"], resource_id: uuid.UUID
) -> Personnel | None: ...
@overload
async def lock_resource(
    db: AsyncSession, resource_type: Literal["vehicle"], resource_id: uuid.UUID
) -> Vehicle | None: ...
@overload
async def lock_resource(
    db: AsyncSession, resource_type: Literal["material"], resource_id: uuid.UUID
) -> Material | None: ...
@overload
async def lock_resource(db: AsyncSession, resource_type: str, resource_id: uuid.UUID) -> AssignableResource | None: ...
async def lock_resource(db: AsyncSession, resource_type: str, resource_id: uuid.UUID) -> AssignableResource | None:
    """Step 3: row-lock a personnel / vehicle / material row (fresh from the database).

    Every assignment writer and every lifecycle writer (archive, purge, delete) takes
    this lock, so an assignment cannot slip in between "is it in use?" and the archive
    or the delete. ``KeyError`` for a resource_type that is none of the three.
    """
    model = _RESOURCE_MODELS[resource_type]
    resource: AssignableResource | None = await db.scalar(
        select(model).where(model.id == resource_id).with_for_update().execution_options(populate_existing=True)
    )
    return resource


async def lock_resources(
    db: AsyncSession, refs: Iterable[tuple[str, uuid.UUID]]
) -> dict[tuple[str, uuid.UUID], AssignableResource]:
    """Step 3 for several resources: lock them all, sorted by (resource_type, id).

    Call it before any per-resource work so two writers sharing resources take them
    in the same order. Returns the locked rows by ``(resource_type, id)``; ids that
    no longer exist are absent.
    """
    locked: dict[tuple[str, uuid.UUID], AssignableResource] = {}
    for resource_type, resource_id in sorted(set(refs)):
        resource = await lock_resource(db, resource_type, resource_id)
        if resource is not None:
            locked[(resource_type, resource_id)] = resource
    return locked


async def lock_incident_crew(
    db: AsyncSession, incident_ids: Iterable[uuid.UUID], extra_personnel_ids: Iterable[uuid.UUID] = ()
) -> dict[tuple[str, uuid.UUID], AssignableResource]:
    """Step 3 for a writer that holds a person and releases a crew row: lock the person
    (``extra_personnel_ids``) and everyone active on the incidents, sorted, in one go.

    Releasing a crew row can hand the Einsatzleiter role on, and stamping the new leader
    key-shares their person row (``incidents.leader_personnel_id``). A Reko replacement or
    handover that held the incoming person first and only then reached the successor took
    two person rows out of order – against an incident delete that locks both sorted, a
    deadlock. Call it while holding the incidents (step 2), so their crew stays put.
    """
    crew = await db.scalars(
        select(IncidentAssignment.resource_id).where(
            IncidentAssignment.incident_id.in_(list(incident_ids)),
            IncidentAssignment.resource_type == "personnel",
            IncidentAssignment.unassigned_at.is_(None),
        )
    )
    return await lock_resources(db, [("personnel", person_id) for person_id in {*crew, *extra_personnel_ids}])


# Every incidents column that points at a person (all ON DELETE SET NULL): deleting
# the person writes these incident rows, so they are step 2 of that delete.
_INCIDENT_PERSONNEL_COLUMNS = (
    Incident.leader_personnel_id,
    Incident.reported_by_personnel_id,
    Incident.field_complete_reported_by,
    Incident.pickup_requested_by,
)


async def lock_personnel_for_delete(db: AsyncSession, personnel_id: uuid.UUID) -> Personnel | None:
    """Lock what deleting a person writes, in order: the incidents that point at them
    (with their Aufträge), then the person.

    The ``ON DELETE SET NULL`` on ``incidents`` row-locks those incidents during the
    DELETE – after the person, the reverse of the order – so an assignment holding
    such an incident and waiting for the person deadlocked with the delete. The
    references are read unlocked, so after the person is locked they are read again;
    a new one (a Meldung committed in between) rolls the savepoint back and starts
    over. Once the person is held, a new reference has to wait for its FK check.
    Other tables with ``SET NULL`` / ``CASCADE`` to personnel are leaves nobody holds
    while waiting for a person row.
    """
    referencing = select(Incident.id).where(or_(*(column == personnel_id for column in _INCIDENT_PERSONNEL_COLUMNS)))
    for _ in range(_MAX_MEMBERSHIP_ATTEMPTS):
        # The DELETE locks every referencing incident, on every demo visitor's board too
        # (app/demo_scope.py); the person stays scoped, so another board's guest is not found.
        with unscoped(db):
            before = set((await db.scalars(referencing)).all())
        savepoint = await db.begin_nested()
        with unscoped(db):
            await lock_incidents_with_groups(db, before)
        person = await lock_resource(db, "personnel", personnel_id)
        with unscoped(db):
            after = set((await db.scalars(referencing)).all())
        if person is None or after <= before:
            await savepoint.commit()
            return person
        await savepoint.rollback()
    raise RuntimeError("references to the person kept changing while locking; giving up")


async def lock_events_for_delete(db: AsyncSession, event_ids: Collection[uuid.UUID]) -> bool:
    """Take what deleting these Ereignisse writes, in order and without waiting: the alarms
    attached to them (the delete empties their links), their Aufträge, their Einsätze, their
    guests (``Personnel.guest_event_id``), then the Ereignis rows.

    False – with none of the locks kept – when somebody else holds one of the rows, added one
    meanwhile or an Ereignis is gone: they are in use, and the caller leaves them alone. It
    never waits, so taking these rows cannot be part of a deadlock. What the caller does under
    them can: it deletes them and waits for no other row – a resource row would be out of
    order. The rows are counted only once the Ereignis rows are held: a new Einsatz, Auftrag
    or guest and an alarm that is attached key-share their Ereignis, so none can appear after
    that. Everything else under an Ereignis is a leaf of these rows.
    """
    ids = set(event_ids)
    owned: list[tuple[type[DiveraEmergency | IncidentGroup | Incident | Personnel | Event], ColumnElement[bool]]] = [
        (DiveraEmergency, DiveraEmergency.attached_to_event_id.in_(ids)),
        (IncidentGroup, IncidentGroup.event_id.in_(ids)),
        (Incident, Incident.event_id.in_(ids)),
        (Personnel, Personnel.guest_event_id.in_(ids)),
        (Event, Event.id.in_(ids)),
    ]
    # The Ereignisse of another demo visitor (app/demo_scope.py): the caller's login does not see them.
    with unscoped(db):
        savepoint = await db.begin_nested()
        held = [
            len(
                (
                    await db.scalars(select(model.id).where(rows).order_by(model.id).with_for_update(skip_locked=True))
                ).all()
            )
            for model, rows in owned
        ]
        there = [await db.scalar(select(func.count(model.id)).where(rows)) for model, rows in owned]
    if held == there and held[-1] == len(ids):
        await savepoint.commit()  # RELEASE SAVEPOINT – the locks stay with the transaction
        return True
    await savepoint.rollback()
    return False
