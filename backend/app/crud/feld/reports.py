"""The field writes: Angekommen, Einsatz beendet, Abholung, Meldung.

Also the primitives the Rapport builds on — ``FieldActor`` (who is writing:
a crew member through `/feld`, or a logged-in user), the report row
get-or-create, and the broadcast that puts a field write onto the board.
"""

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from fastapi import Request
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from ...database import after_commit
from ...models import (
    FieldRequest,
    Incident,
    IncidentAssignment,
    IncidentGroupAssignment,
    Notification,
    SchadenplatzReport,
    User,
    Vehicle,
)
from ...services import notification_params as texts
from ...services.audit import log_action
from ...services.incident_display import get_home_city, location_display
from ...services.notification_service import create_field_notification
from ...websocket_manager import broadcast_incident_update
from .. import events as events_crud
from ..locking import lock_incident_with_group
from .requests import (
    close_request,
    dismiss_pickup_bells,
    open_pickup_request,
    open_pickup_requests,
    user_display,
)

# ============================================
# Field reports — the writes (phase 1)
# ============================================
#
# Everything below is called from BOTH doors: token-gated on `/api/feld/...` for
# the crew, editor-gated on `/api/incidents/{id}/field-report` for the KP taking
# the same thing over the radio (decision 28). Two thin routers over one module —
# a second implementation is how the KP path silently loses a field.
#
# None of it touches ``incident_assignments``. That boundary (decisions 17/18) is
# what keeps this surface out of the board's conflict model, and it is asserted
# in the tests rather than left to review.


def is_automation_user(user_id: uuid.UUID | None) -> bool:
    """Was this write made by the GPS automation rather than by a person?

    The third provenance (§18.24). ``arrived_by_user_id`` pointing at the
    ``gps-automation`` system user is not "im KP erfasst" — no operator typed
    it — and rendering it as such would attribute a machine's inference to
    whoever happened to be sitting at the board.

    The constant is imported **inside** the function on purpose:
    ``services/gps_automation`` imports ``crud.incidents``, so a module-level
    import here would close a cycle through the ``crud`` package. One lazy
    import beats a duplicated UUID literal that can drift.
    """
    if user_id is None:
        return False
    from ...services.gps_automation import GPS_SYSTEM_USER_ID

    return user_id == GPS_SYSTEM_USER_ID


@dataclass(frozen=True)
class FieldActor:
    """Who is filing — and **exactly one side of this is ever populated**.

    Provenance is never faked (decision 28). A `/feld` write carries the
    ``Personnel`` row and stamps the ``*_by`` personnel FKs; a KP write carries
    the ``User``, leaves those columns NULL, and puts the user in the audit-log
    entry instead. A ``User`` is never guessed to be a ``Personnel`` — they are
    different people often enough that a wrong attribution on a billing document
    is worse than no attribution.

    **A third kind exists since §18.24: the GPS automation.** It is a ``User``
    actor like the KP one — the ``gps-automation`` row, which is already the
    actor of the status change it makes — but it must never be *worded* as a KP
    entry, because no operator did anything. Readers tell them apart by the user
    id (``is_automation_user``), so nothing has to be stored twice; this flag
    exists only so the notification wording is right at write time, where the
    row is not loaded yet.
    """

    personnel_id: uuid.UUID | None = None
    personnel_name: str | None = None
    user: User | None = None
    automation: bool = False

    @property
    def is_field(self) -> bool:
        """True for a crew filing on `/feld`, False for a KP radio entry."""
        return self.personnel_id is not None

    @property
    def kind(self) -> str:
        """Who, as the notification names it: ``field`` / ``gps`` / ``kp`` (`notification_params`)."""
        if self.is_field:
            return "field"
        return "gps" if self.automation else "kp"

    @property
    def suffix(self) -> str:
        """The German " · von wem" tail (the Übungssteuerung's inject replies still use it)."""
        return texts.actor_suffix(self.kind, self.personnel_name)


async def _location(db: AsyncSession, incident: Incident) -> str:
    """How a Schadenplatz is named in a notification: the SHORT address first.

    Same label the board card wears — street + number, home town stripped
    (`location_display`) — so a notification never says «Mühlemattstrasse 8,
    4104 Oberwil» about a card that reads «Mühlemattstrasse 8» (§19.2).
    """
    home_city = await get_home_city(db)
    return location_display(incident.location_address, home_city) or incident.title or "Unbekannt"


async def _get_or_create_report(
    db: AsyncSession,
    incident_id: uuid.UUID,
    actor: FieldActor,
) -> SchadenplatzReport:
    """The one Schadenplatz-Rapport row for this incident, created if absent.

    ``UNIQUE(incident_id)`` (decision 3): whoever files first creates it, anyone
    else assigned amends the same row. Created with ``is_draft=True`` — a row
    appears the moment someone taps "Angekommen", long before any form exists,
    so its default state must be "not yet filed".
    """
    result = await db.execute(select(SchadenplatzReport).where(SchadenplatzReport.incident_id == incident_id))
    report = result.scalar_one_or_none()
    if report is not None:
        return report

    report = SchadenplatzReport(
        incident_id=incident_id,
        is_draft=True,
        created_by_personnel_id=actor.personnel_id,
        created_by_user_id=actor.user.id if actor.user and not actor.is_field else None,
    )
    db.add(report)
    await db.flush()
    return report


def _stamp_updated_by(report: SchadenplatzReport, actor: FieldActor) -> None:
    """Record who last touched the report — one side only, never both."""
    if actor.is_field:
        report.updated_by_personnel_id = actor.personnel_id
        report.updated_by_user_id = None
    else:
        report.updated_by_personnel_id = None
        report.updated_by_user_id = actor.user.id if actor.user else None


#: The board's column order — the only ordering of statuses that exists. Used to
#: make the auto-move strictly forward: a report about a card that is already at
#: (or past) the target column must not drag it backwards.
_STATUS_FLOW = ("incoming", "reko", "reko_done", "enroute", "active", "returning", "complete")


async def _auto_move(
    db: AsyncSession,
    incident: Incident,
    *,
    target: str,
    actor: FieldActor,
    request: Request | None,
    notes: str | None = None,
) -> bool:
    """Field said it, the board follows (sweep 27 §P3.3).

    «Angekommen» moves the card to EINSATZ, «Einsatz beendet» to BEENDET /
    RÜCKFAHRT — exactly the two moves the FieldStatusNudge used to *ask* about,
    applied instead of asked, because the answer was always yes. Only for a
    genuine `/feld` tap (``actor.is_field``): a KP radio entry keeps the nudge
    as its manual path (the operator may be recording history, not news), and
    the GPS automation runs its own advance.

    Strictly forward, never into or out of `complete`: closing a Schadenplatz
    stays the operator's decision, unchanged.

    Goes through ``update_incident_status`` — the same path a drag takes — so
    the transition row, the audit entry (user None, ``source: feld``) and the
    auto-print on entering EINSATZ all behave exactly as if the operator had
    moved the card. Imported lazily: ``crud.incidents`` imports this package.
    """
    try:
        if _STATUS_FLOW.index(incident.status) >= _STATUS_FLOW.index(target):
            return False
    except ValueError:
        # An unknown status must never be "moved forward" from.
        return False

    from ..incidents import update_incident_status

    if notes is None:
        who = actor.personnel_name or "Feld"
        verb = "angekommen" if target == "active" else "beendet"
        notes = f"Automatisch – Feld meldet {verb} ({who})"
    updated = await update_incident_status(
        db,
        incident.id,
        target,
        # A KP write moves under the operator's name; a /feld tap under nobody's (see there).
        current_user=None if actor.is_field else actor.user,
        request=request,
        notes=notes,
    )
    if updated is None:
        return False
    # The board is watching this card: say the status moved without waiting for
    # the poll. Same partial shape the GPS advance sends.
    after_commit(db, broadcast_incident_update, {"id": str(incident.id), "status": target}, "update")
    return True


def _broadcast(db: AsyncSession, incident: Incident) -> None:
    """Push the field state to the board, once `db` commits, without waiting for the 5 s poll.

    Deliberately ``broadcast_incident_update`` only: `/feld` never writes an
    assignment, so ``broadcast_assignment_update`` has no business here.

    **This payload is a NOTIFICATION, not the incident** — and it is the only
    producer of `incident_update` that is. Everywhere else (``api/intake.py``,
    ``api/reko.py``, ``api/divera.py``, the incident routes) sends a full
    ``IncidentResponse.model_dump()``. Do not build anything on the three fields
    below: the client's ``handleRemoteUpdate`` takes **no argument at all**
    (``lib/contexts/operations-context.tsx`` → ``decideRemoteUpdateAction``), it
    refetches the board, and the payload is discarded by every listener.

    It stays partial on purpose rather than being widened to match. A full
    ``IncidentResponse`` from here would mean assembling the incident's crew,
    vehicles, materials and Reko inside a CRUD module whose whole job is the
    field surface — a second, divergent serialisation of the board's central
    object, kept in step by nobody, for a payload that is thrown away on
    arrival. If a listener ever *does* need to read this event's body, widen it
    then, by reusing the incident serialiser rather than growing this dict.
    """
    after_commit(
        db,
        broadcast_incident_update,
        {
            "id": str(incident.id),
            "field_complete_reported_at": (
                incident.field_complete_reported_at.isoformat() if incident.field_complete_reported_at else None
            ),
            "pickup_needed": incident.pickup_needed,
        },
        "update",
    )


async def record_arrival(
    db: AsyncSession,
    incident: Incident,
    *,
    actor: FieldActor,
    at: datetime | None,
    only_if_unset: bool = False,
    move_card: bool = True,
    request: Request | None = None,
) -> bool:
    """ "Angekommen" — set or clear the arrival on the Schadenplatz-Rapport row.

    ``only_if_unset`` is what the field tap passes: a second tap does nothing,
    because a crew re-opening the page and hitting the big button again must not
    move a timestamp the KP has already acted on. The KP path leaves it False so
    an operator can correct or clear the time (``at=None``).

    A genuine field tap also **moves the card to EINSATZ** (sweep 27 §P3.3, see
    ``_auto_move``) — the nudge that used to ask is answered before it is asked.
    KP and automation writers move nothing here, and neither does the Übung's
    simulated arrival (``move_card=False``): there the operator moves the card,
    as after the GPS arrival prompt.

    Returns whether anything changed — the caller only notifies when it did.

    The arrival carries its **own** ``arrived_by_*`` pair rather than borrowing
    the row's ``created_by_*``. That shortcut was exact only while an arrival was
    the only thing that could create the row; since the KP can create a rapport
    first (decision 28), a crew arriving afterwards would otherwise have its
    arrival rendered "im KP erfasst". Exactly one side is written, and clearing
    the arrival clears both — "nobody has reported it" is not a KP report.

    Locks the Auftrag, then the incident (``crud/locking``) before any write: a
    field tap moves the card, and that move takes the same locks in that order.
    """
    await lock_incident_with_group(db, incident.id)
    report = await _get_or_create_report(db, incident.id, actor)
    if only_if_unset and report.arrived_at is not None:
        return False
    if report.arrived_at == at:
        return False

    report.arrived_at = at
    _stamp_updated_by(report, actor)
    if at is not None:
        report.arrived_by_personnel_id = actor.personnel_id
        report.arrived_by_user_id = actor.user.id if actor.user and not actor.is_field else None
    else:
        report.arrived_by_personnel_id = None
        report.arrived_by_user_id = None

    await log_action(
        db=db,
        action_type="field_arrived" if at is not None else "field_arrived_cleared",
        resource_type="incident",
        resource_id=incident.id,
        user=actor.user,
        changes={
            "arrived_at": at.isoformat() if at else None,
            "personnel_name": actor.personnel_name,
            "source": "feld" if actor.is_field else "kp",
        },
        request=request,
    )
    await db.flush()
    await db.refresh(report)

    moved = False
    if at is not None and actor.is_field and move_card:
        moved = await _auto_move(db, incident, target="active", actor=actor, request=request)

    if at is not None and incident.event_id:
        # The toast is the announcement of the move (§P3.3) — the card has
        # already gone where the sentence says.
        message, params = texts.field_arrived(
            await _location(db, incident), actor.kind, actor.personnel_name, "active" if moved else None
        )
        await create_field_notification(
            db,
            notification_type="field_arrived",
            incident_id=incident.id,
            event_id=incident.event_id,
            message=message,
            params=params,
        )
    _broadcast(db, incident)
    return True


async def record_field_complete(
    db: AsyncSession,
    incident: Incident,
    *,
    actor: FieldActor,
    at: datetime | None,
    only_if_unset: bool = False,
    request: Request | None = None,
) -> bool:
    """ "Einsatz beendet" — the field reports it, the KP still closes.

    A genuine field tap moves the card to BEENDET / RÜCKFAHRT (sweep 27 §P3.3,
    ``_auto_move``) — that column IS the state the crew just described, and the
    nudge that used to ask this always got a yes. What stays the operator's
    alone is `complete`: closing a Schadenplatz runs the release cascade and the
    material gate, and no field report does that. KP writes move nothing — an
    operator recording a radio message keeps the nudge as the manual path.

    ``field_complete_reported_by`` stays NULL for a KP write (decision 28); the
    audit-log entry carries the user instead.

    Locks the Auftrag, then the incident (``crud/locking``) before the write, as
    ``record_arrival`` does.
    """
    await lock_incident_with_group(db, incident.id)
    if only_if_unset and incident.field_complete_reported_at is not None:
        return False
    if incident.field_complete_reported_at == at and (
        at is None or incident.field_complete_reported_by == actor.personnel_id
    ):
        return False

    incident.field_complete_reported_at = at
    incident.field_complete_reported_by = actor.personnel_id if at is not None else None

    await log_action(
        db=db,
        action_type="field_complete" if at is not None else "field_complete_cleared",
        resource_type="incident",
        resource_id=incident.id,
        user=actor.user,
        changes={
            "field_complete_reported_at": at.isoformat() if at else None,
            "personnel_name": actor.personnel_name,
            "source": "feld" if actor.is_field else "kp",
        },
        request=request,
    )
    await db.flush()
    await db.refresh(incident)

    moved = False
    if at is not None and actor.is_field:
        moved = await _auto_move(db, incident, target="returning", actor=actor, request=request)

    if at is not None and incident.event_id:
        message, params = texts.field_complete(
            await _location(db, incident), actor.kind, actor.personnel_name, "returning" if moved else None
        )
        await create_field_notification(
            db,
            notification_type="field_complete",
            incident_id=incident.id,
            event_id=incident.event_id,
            message=message,
            params=params,
        )
    _broadcast(db, incident)
    return True


async def vehicles_with_crew(db: AsyncSession, incident: Incident) -> list[tuple[str, bool | None]]:
    """The vehicles with this Schadenplatz's crew now, as ``(name, stays)``.

    Its own active vehicle rows carry the board's driver-stay flag («bleibt vor
    Ort» = True, «kehrt zurück» = False). An Auftrag vehicle covers every stop of
    the route and carries ``None``: it travels with the crew, and its flag is not
    a decision anybody made (the same rule as ``FeldVehicleLine.stays``). A
    vehicle at both levels (``_mirror``) is its Auftrag row, as on /feld
    (``feld/briefings``: the route's copy wins).
    """
    route: list[tuple[uuid.UUID, str]] = []
    if incident.group_id is not None:
        route_rows = await db.execute(
            select(Vehicle.id, Vehicle.name)
            .select_from(IncidentGroupAssignment)
            .join(Vehicle, Vehicle.id == IncidentGroupAssignment.resource_id)
            .where(
                IncidentGroupAssignment.incident_group_id == incident.group_id,
                IncidentGroupAssignment.resource_type == "vehicle",
                IncidentGroupAssignment.unassigned_at.is_(None),
            )
        )
        route = [(vehicle_id, name) for vehicle_id, name in route_rows.tuples().all()]
    on_route = {vehicle_id for vehicle_id, _ in route}
    own = await db.execute(
        select(Vehicle.id, Vehicle.name, IncidentAssignment.driver_stay)
        .join(Vehicle, Vehicle.id == IncidentAssignment.resource_id)
        .where(
            IncidentAssignment.incident_id == incident.id,
            IncidentAssignment.resource_type == "vehicle",
            IncidentAssignment.unassigned_at.is_(None),
        )
        .order_by(Vehicle.display_order, Vehicle.name)
    )
    lines: list[tuple[str, bool | None]] = [
        (name, bool(stays)) for vehicle_id, name, stays in own.tuples().all() if vehicle_id not in on_route
    ]
    lines.extend((name, None) for _, name in route)
    return lines


async def vehicle_on_site(db: AsyncSession, incident: Incident) -> str | None:
    """The name of a vehicle standing at this Schadenplatz, or None.

    On site = with the crew and NOT «kehrt zurück» (owner, 23.11.2026, #7): while
    one is there, the crew most likely drives back itself. A suggestion, never a
    refusal – the KP may have forgotten the pill: /feld leads with «Wir fahren
    selbst», the KP toggle names the vehicle, the simulator answers «fährt selbst».
    """
    return next((name for name, stays in await vehicles_with_crew(db, incident) if stays is not False), None)


async def record_pickup(
    db: AsyncSession,
    incident: Incident,
    *,
    actor: FieldActor,
    needed: bool,
    note: str | None = None,
    at: datetime | None = None,
    request: Request | None = None,
    self_drive: bool | None = None,
) -> bool:
    """ "Abholung nötig" / "abgeholt" (decision 24).

    Not a status: a Schadenplatz can be finished and still have three people
    standing in the rain. Deliberately **not** cleared by completing the
    incident — ``crud/incidents.auto_release_incident_resources`` releases the
    crew on `complete` while they are physically still at the address, which is
    exactly the moment this flag has to survive.

    Clearing wipes the note and both provenance columns: "abgeholt" is the end of
    the fact, not a historical record, and the audit log keeps the history.

    Two rules from the owner round of 23.11.2026:

    * «Wir fahren selbst» from the crew is always written down with the crew
      member's name (audit row ``field_pickup_cleared`` with ``self_drive`` →
      Journal and Chronik), also when no Abholung was open. Then nothing else
      changes and the result is False.

      ``self_drive`` says which answer a «keine Abholung» is: the crew's «Wir
      fahren selbst» (True) or a lift that came or was disponiert (False).
      Unset, the actor decides – a crew's own «nein» on /feld is «Wir fahren
      selbst», a KP write is «disponiert». The Übungssteuerung passes it, because
      its actor does not say which answer it simulates.
    * Closing an open Abholung while a vehicle is with the crew moves the card to
      RÜCKFAHRT if it is still before it (``_auto_move``, strictly forward).

    The incident row is locked first, after its Auftrag (R13, ``crud/locking``):
    two crews tapping «Abholung» at the same moment are applied one after the
    other, so the second one edits the first one's work item instead of opening
    a second (the partial unique index ``uq_field_requests_open_pickup`` backs
    that up).
    """
    # FOR NO KEY UPDATE: a new card flagged as this one's duplicate key-shares it while it holds
    # the numbering lock this may wait for below (`crud/locking.py`).
    await lock_incident_with_group(db, incident.id, key_share=True)
    await db.refresh(incident)
    # A new Abholung is open work: not on an archived Ereignis (``events.ensure_event_open``).
    # Clearing one, or editing its note, stays allowed.
    if needed and not incident.pickup_needed:
        await events_crud.ensure_event_open(db, incident.event_id)
    self_drive = not needed and (actor.is_field if self_drive is None else self_drive)
    if incident.pickup_needed == needed and (not needed or (incident.pickup_note or None) == (note or None)):
        if self_drive:
            await _log_pickup(db, incident, actor, needed=False, self_drive=True, note=note, request=request)
        await db.flush()
        return False

    incident.pickup_needed = needed
    # The Abholung's work item (R13) moves with the flag, in the same commit —
    # «erledigt» in the sidebar and «Abholung disponiert» on the chip are one
    # action, so the two can never disagree.
    work_item = await open_pickup_request(db, incident.id)
    if needed:
        incident.pickup_note = note or None
        # Keep the ORIGINAL request time when only the note is edited — the
        # operationally decisive fact at 02:00 is how long they have been waiting.
        incident.pickup_requested_at = at or incident.pickup_requested_at or datetime.now(UTC)
        incident.pickup_requested_by = actor.personnel_id
        if work_item is None:
            work_item = FieldRequest(
                incident_id=incident.id,
                kind="pickup",
                status="open",
                created_by_personnel_id=actor.personnel_id,
                created_by_user_id=actor.user.id if actor.user and not actor.is_field else None,
                created_by_name=actor.personnel_name if actor.is_field else user_display(actor.user),
                created_at=incident.pickup_requested_at,
            )
            db.add(work_item)
        work_item.text = note or None
    else:
        incident.pickup_note = None
        incident.pickup_requested_at = None
        incident.pickup_requested_by = None
        # «Wir fahren selbst» from the crew closes it too — with the crew's name
        # on it, because that is who answered it. The answer itself is stored
        # (`self_drive`), not read from who closed it: the request list reads
        # «fährt selbst» from it (`FieldRequest.done_in_field`). ALL open rows,
        # should a race ever have left two, and every «Abholung nötig» bell of
        # the incident (a note edit adds one each time) — the request is answered.
        closer = None if actor.is_field else actor.user
        now = datetime.now(UTC)
        for open_row in await open_pickup_requests(db, incident.id):
            close_request(
                open_row,
                user=closer,
                name=actor.personnel_name if actor.is_field else user_display(actor.user),
                now=now,
                self_drive=self_drive,
            )
        await dismiss_pickup_bells(db, incident.id, closer, now)

    await _log_pickup(db, incident, actor, needed=needed, self_drive=self_drive, note=note, request=request)
    await db.flush()
    await db.refresh(incident)

    if incident.event_id:
        message, params = texts.field_pickup(
            await _location(db, incident), actor.kind, actor.personnel_name, needed=needed, note=note
        )
        bell = await create_field_notification(
            db,
            notification_type="field_pickup",
            incident_id=incident.id,
            event_id=incident.event_id,
            message=message,
            params=params,
            # The only warning of the five. A waiting crew is the one field
            # event that is time-critical for the KP.
            severity="warning" if needed else "info",
        )
        # Link the FIRST bell entry only: «gesehen» is about the request,
        # and a note edit must not make an already-seen request unseen.
        if needed and work_item is not None and work_item.notification_id is None:
            work_item.notification_id = bell.id
            await db.flush()

    if not needed and (vehicles := await vehicles_with_crew(db, incident)):
        # The Abholung is disponiert and a vehicle is with them: they are on the way back.
        names = ", ".join(name for name, _ in vehicles)
        await _auto_move(
            db,
            incident,
            target="returning",
            actor=actor,
            request=request,
            notes=(
                f"Automatisch – Feld fährt selbst ({actor.personnel_name or 'Feld'})"
                if self_drive
                else f"Automatisch – Abholung disponiert ({names})"
            ),
        )
    _broadcast(db, incident)
    return True


async def correct_pickup_time(
    db: AsyncSession,
    incident: Incident,
    *,
    actor: FieldActor,
    at: datetime,
    request: Request | None = None,
) -> bool:
    """The KP corrects WHEN an open Abholung was asked for (the time field beside «Abholung nötig»).

    Only the clock moves, on the incident and on its work item. It is still the same request:
    the note, who asked and its bell stay, and nothing is announced again. The audit row keeps
    the old and the new time. False without an open Abholung, or when the time is the same.

    Locks as ``record_pickup`` does, so a crew's «abgeholt» at the same moment is not re-opened.
    """
    await lock_incident_with_group(db, incident.id)
    await db.refresh(incident)
    previous = incident.pickup_requested_at
    if not incident.pickup_needed or previous == at:
        return False
    incident.pickup_requested_at = at
    if work_item := await open_pickup_request(db, incident.id):
        work_item.created_at = at
    await log_action(
        db=db,
        action_type="update",
        resource_type="incident",
        resource_id=incident.id,
        user=actor.user,
        changes={
            "pickup_requested_at": {"before": previous.isoformat() if previous else None, "after": at.isoformat()}
        },
        request=request,
    )
    await db.flush()
    _broadcast(db, incident)
    return True


async def _log_pickup(
    db: AsyncSession,
    incident: Incident,
    actor: FieldActor,
    *,
    needed: bool,
    self_drive: bool,
    note: str | None,
    request: Request | None,
) -> None:
    """The audit row of one Abholung answer — the Journal and the Chronik read it.

    ``self_drive`` marks the crew's «Wir fahren selbst», so it never reads as
    the KP's «Abholung disponiert».
    """
    await log_action(
        db=db,
        action_type="field_pickup_requested" if needed else "field_pickup_cleared",
        resource_type="incident",
        resource_id=incident.id,
        user=actor.user,
        changes={
            "pickup_needed": needed,
            "pickup_note": note,
            "personnel_name": actor.personnel_name,
            "self_drive": self_drive,
            "source": "feld" if actor.is_field else "kp",
        },
        request=request,
    )


async def create_field_request(
    db: AsyncSession,
    incident: Incident,
    *,
    actor: FieldActor,
    message: str,
    kind: str = "message",
    item: str | None = None,
    quantity: int | None = None,
    client_request_id: uuid.UUID | None = None,
    request: Request | None = None,
) -> tuple[FieldRequest, Notification | None] | None:
    """A Meldung an den KP — a work item, a bell entry **and** a Journal entry.

    All three on purpose: the ``FieldRequest`` row is what the KP works (card,
    detail, sidebar — R13), the notification is how the KP hears of it now, and
    the audit-log entry is how it survives into the Einsatztagebuch and the
    Verlauf. Append-only and attributed, which is also the mitigation for two
    crews overwriting one another's Kurzbericht (§12).

    ``kind`` = ``material`` / ``personnel`` is the structured «Material nötig» /
    «Verstärkung nötig» (``item`` × ``quantity``, ``message`` = the note). The
    audit row's ``message`` is the one-line label, so the thread and the Verlauf
    read «Material: Tauchpumpe Gr. ×2» exactly as they read a sentence today.
    """
    text = message.strip()
    item = (item or "").strip() or None
    if kind == "message" and not text:
        return None
    if kind != "message" and not (text or item or quantity):
        return None

    # «Nochmals senden» after an answer that got lost on the way back repeats
    # the phone's own id: the request already exists, and a repeat is a no-op —
    # no second work item, no second bell, no second Journal line.
    if client_request_id is not None:
        existing = await _request_by_client_id(db, client_request_id)
        if existing is not None:
            return existing, None

    work_item = FieldRequest(
        incident_id=incident.id,
        kind=kind,
        status="open",
        text=text or None,
        item=item if kind != "message" else None,
        quantity=quantity if kind != "message" else None,
        created_by_personnel_id=actor.personnel_id,
        created_by_user_id=actor.user.id if actor.user and not actor.is_field else None,
        created_by_name=actor.personnel_name if actor.is_field else user_display(actor.user),
        client_request_id=client_request_id,
    )
    try:
        # A savepoint, so losing the race undoes this insert and nothing else of the request.
        async with db.begin_nested():
            db.add(work_item)
    except IntegrityError:
        # The same id raced in from a second tap: the other one won.
        if client_request_id is not None and (existing := await _request_by_client_id(db, client_request_id)):
            return existing, None
        raise
    label = work_item.label

    await log_action(
        db=db,
        action_type="field_message",
        resource_type="incident",
        resource_id=incident.id,
        user=actor.user,
        changes={
            "message": label,
            "personnel_id": str(actor.personnel_id) if actor.personnel_id else None,
            "personnel_name": actor.personnel_name,
            "source": "feld" if actor.is_field else "kp",
            "request_id": str(work_item.id),
            "kind": kind,
            "item": work_item.item,
            "quantity": work_item.quantity,
        },
        request=request,
    )
    await db.flush()
    text = label

    notification: Notification | None = None
    if incident.event_id:
        message_text, params = texts.field_message(
            await _location(db, incident),
            actor.kind,
            actor.personnel_name,
            text,
            request_kind=kind,
            item=work_item.item,
            quantity=work_item.quantity,
            note=work_item.text,
        )
        notification = await create_field_notification(
            db,
            notification_type="field_message",
            incident_id=incident.id,
            event_id=incident.event_id,
            message=message_text,
            params=params,
        )
        work_item.notification_id = notification.id
        await db.flush()
        await db.refresh(work_item)
    _broadcast(db, incident)
    return work_item, notification


async def _request_by_client_id(db: AsyncSession, client_request_id: uuid.UUID) -> FieldRequest | None:
    result = await db.execute(select(FieldRequest).where(FieldRequest.client_request_id == client_request_id))
    return result.scalar_one_or_none()


async def record_field_message(
    db: AsyncSession,
    incident: Incident,
    *,
    actor: FieldActor,
    message: str,
    kind: str = "message",
    item: str | None = None,
    quantity: int | None = None,
    client_request_id: uuid.UUID | None = None,
    request: Request | None = None,
) -> Notification | None:
    """``create_field_request`` for callers that only want the bell entry back."""
    created = await create_field_request(
        db,
        incident,
        actor=actor,
        message=message,
        kind=kind,
        item=item,
        quantity=quantity,
        client_request_id=client_request_id,
        request=request,
    )
    return created[1] if created else None


async def field_report_state(db: AsyncSession, incident: Incident) -> dict[str, Any]:
    """The three field reports of one incident, as both routers return them.

    ``arrived_by_*`` is the arrival's own pair, not the row's ``created_by_*`` —
    see the note in ``record_arrival``.

    Three provenances, not two (§18.24): a crew tapping on `/feld`, an operator
    taking it over the radio, and the GPS automation having watched an assigned
    vehicle reach the address. ``arrived_in_kp`` deliberately excludes the third
    — it is what the UI words as "im KP erfasst", and no operator was involved.
    """
    result = await db.execute(select(SchadenplatzReport).where(SchadenplatzReport.incident_id == incident.id))
    report = result.scalar_one_or_none()
    by_automation = bool(report and report.arrived_at and is_automation_user(report.arrived_by_user_id))
    return {
        "incident_id": incident.id,
        "arrived_at": report.arrived_at if report else None,
        "arrived_by_personnel_id": report.arrived_by_personnel_id if report else None,
        "arrived_by_automation": by_automation,
        "arrived_in_kp": bool(
            report and report.arrived_at and report.arrived_by_personnel_id is None and not by_automation
        ),
        "field_complete_reported_at": incident.field_complete_reported_at,
        "field_complete_reported_by": incident.field_complete_reported_by,
        "pickup_needed": incident.pickup_needed,
        "pickup_note": incident.pickup_note,
        "pickup_requested_at": incident.pickup_requested_at,
        "pickup_requested_by": incident.pickup_requested_by,
    }
