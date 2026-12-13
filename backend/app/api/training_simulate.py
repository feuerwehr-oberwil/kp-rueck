"""Training simulation API: the Übungssteuerung's injects (`/training/events/{id}/simulate/*`).

Each inject writes what a real crew, phone or alarm would – through the same CRUD the real
path uses – so the board cannot tell the exercise from the night. The helpers that build a
simulated filer or Rapport live next to `TrainingGenerator` in `services/training.py`.
"""

import asyncio
import logging
import random
from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, status
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..auth.dependencies import CurrentEditor
from ..config import settings
from ..crud import events as events_crud
from ..crud import feld as feld_crud
from ..crud import personnel_checkin as checkin_crud
from ..crud.locking import lock_incidents_with_groups
from ..database import after_commit, async_session_maker, get_db
from ..models import (
    Event,
    EventAttendance,
    Incident,
    IncidentAssignment,
    Notification,
    Personnel,
    SchadenplatzReport,
    Vehicle,
)
from ..schemas import (
    FeldIncidentCreate,
    IncidentPriority,
    IncidentResponse,
    IncidentType,
    SimulateBulkRapportResponse,
    SimulateCheckinRequest,
    SimulateCheckinResponse,
    SimulateCheckinStopResponse,
    SimulateInjectResponse,
    SimulatePickupRequest,
    SimulateRapportResponse,
    SimulateVehicleBreakdownResponse,
)
from ..services import incident_display, notification_params
from ..services.audit import log_action
from ..services.training import (
    file_simulated_rapport,
    simulated_filer,
    stranded_pickup_note,
)
from ..services.training_regie import place, record_history, sleep_unpaused
from ..services.training_simulation_data import (
    RAPPORT_SIM_PROFILE,
    generate_escalation,
    generate_field_message,
    generate_reinforcement_request,
)
from ..services.vehicle_facts import broke_down_in_exercise, record_vehicle_fact
from ..utils.error_codes import CodedHTTPException, DomainError, ErrorCode
from ..utils.errors import ErrorMessages
from ..websocket_manager import (
    broadcast_incident_update,
    broadcast_notification_update,
    broadcast_personnel_update,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/training", tags=["training"])


async def require_training_event(db: AsyncSession, event_id: UUID) -> Event:
    """Shared guard of the training routes (also `api/training_regie.py`): 404, or 400 on a non-training event."""
    event = await db.get(Event, event_id)
    if not event:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ErrorMessages.EVENT_NOT_FOUND)
    if not event.training_flag:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=ErrorMessages.TRAINING_EVENTS_ONLY)
    return event


async def get_event_incident(db: AsyncSession, event_id: UUID, incident_id: UUID) -> Incident:
    """The incident, when it is a live one of this event; else 404."""
    incident = await db.get(Incident, incident_id)
    if not incident or incident.event_id != event_id or incident.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ErrorMessages.INCIDENT_NOT_IN_EVENT)
    return incident


# One trickle task per event at most; module-level so requests share the guard
# and the task isn't garbage-collected mid-run. In-memory only — a backend
# restart drops pending trickles, which is fine for an exercise aid.
# `_trickle_pending` counts who has not arrived yet, for the stop's answer.
_trickle_tasks: dict[UUID, asyncio.Task[None]] = {}
_trickle_pending: dict[UUID, int] = {}


async def _trickle_checkins(event_id: UUID, people: list[tuple[UUID, str]], window_seconds: float) -> None:
    """Check `people` in one by one at random offsets across the window."""
    offsets = sorted(random.uniform(window_seconds * 0.05, window_seconds) for _ in people)
    elapsed = 0.0
    for (person_id, name), offset in zip(people, offsets, strict=False):
        await sleep_unpaused(max(0.0, offset - elapsed), event_id)  # the Regie's ⏸ holds the trickle
        elapsed = offset
        _trickle_pending[event_id] -= 1
        try:
            async with async_session_maker() as db:
                result = await checkin_crud.check_in_personnel(db, event_id, person_id)
                await db.commit()
            if result:
                await broadcast_personnel_update(
                    {"id": str(person_id), "name": name, "checked_in": True, "event_id": str(event_id)}, "checkin"
                )
        except DomainError as e:
            if e.code != ErrorCode.EVENT_ARCHIVED_NO_NEW:
                logger.error("Trickle check-in failed for %s: %s", name, e)
                continue
            # The Übung was archived: nobody else arrives either.
            _trickle_pending[event_id] = 0
            return
        except Exception as e:
            logger.error("Trickle check-in failed for %s: %s", name, e)


@router.post("/events/{event_id}/simulate/checkin", response_model=SimulateCheckinResponse)
async def simulate_checkin(
    event_id: UUID,
    request: SimulateCheckinRequest,
    current_user: CurrentEditor,
    background_tasks: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
) -> SimulateCheckinResponse:
    """
    Simulate personnel check-in for a training event.

    Randomly selects unchecked personnel and checks them in — immediately, or
    trickled over ``over_minutes`` so arrivals mirror a real Aufgebot.
    """
    await require_training_event(db, event_id)

    # Validate count
    count = max(1, min(50, request.count))
    over_minutes = max(0, min(30, request.over_minutes))

    # Get available personnel
    all_personnel = await db.execute(
        select(Personnel)
        .where(Personnel.status != "unavailable", Personnel.in_scope(event_id))
        .order_by(Personnel.name.asc())
    )
    personnel_list = list(all_personnel.scalars().all())

    # Get already checked-in personnel for this event
    attendance_result = await db.execute(
        select(EventAttendance).where(EventAttendance.event_id == event_id, EventAttendance.checked_in == True)  # noqa: E712
    )
    checked_in_ids = {att.personnel_id for att in attendance_result.scalars().all()}

    # Filter to unchecked personnel
    unchecked = [p for p in personnel_list if p.id not in checked_in_ids]

    # Select random subset
    to_checkin = random.sample(unchecked, min(count, len(unchecked)))

    # Trickle mode: schedule the arrivals and return immediately – not on an archived Übung.
    if over_minutes > 0 and to_checkin:
        await events_crud.ensure_event_open(db, event_id)
        existing = _trickle_tasks.get(event_id)
        if existing and not existing.done():
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Ein gestaffeltes Einchecken läuft bereits",
            )
        people = [(p.id, p.name) for p in to_checkin]
        _trickle_pending[event_id] = len(people)
        _trickle_tasks[event_id] = asyncio.create_task(_trickle_checkins(event_id, people, over_minutes * 60.0))
        return SimulateCheckinResponse(
            checked_in=[],
            total_checked_in=len(checked_in_ids),
            total_available=len(personnel_list),
            scheduled=[name for _, name in people],
            trickle_minutes=over_minutes,
        )

    # Check them in. Everybody's row first, in id order (`crud/locking.py`): the first check-in
    # holds the numbering lock, and a board check-in of a later person holds that person while it
    # waits for it. FOR NO KEY UPDATE, as `check_in_personnel` takes it.
    await db.execute(
        select(Personnel.id)
        .where(Personnel.id.in_([p.id for p in to_checkin]))
        .order_by(Personnel.id)
        .with_for_update(key_share=True)
    )
    checked_in_names = []
    for person in to_checkin:
        result = await checkin_crud.check_in_personnel(db, event_id, person.id)
        if result:
            checked_in_names.append(result.name)
            background_tasks.add_task(
                broadcast_personnel_update,
                {"id": str(person.id), "name": person.name, "checked_in": True, "event_id": str(event_id)},
                "checkin",
            )

    return SimulateCheckinResponse(
        checked_in=checked_in_names,
        total_checked_in=len(checked_in_ids) + len(checked_in_names),
        total_available=len(personnel_list),
    )


@router.delete("/events/{event_id}/simulate/checkin", response_model=SimulateCheckinStopResponse)
async def stop_simulated_checkin(
    event_id: UUID, current_user: CurrentEditor, db: AsyncSession = Depends(get_db)
) -> SimulateCheckinStopResponse:
    """Stop a trickled check-in: whoever has not arrived yet stays away. 0 when none is running."""
    # The trickle lives in memory. In the public demo it must still be the caller's Ereignis
    # (app/demo_scope.py hides another visitor's); elsewhere a stop always stops.
    if settings.demo_mode and await db.get(Event, event_id) is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ErrorMessages.EVENT_NOT_FOUND)
    task = _trickle_tasks.pop(event_id, None)
    pending = _trickle_pending.pop(event_id, 0)
    if not task or task.done():
        return SimulateCheckinStopResponse(stopped=0)
    task.cancel()
    return SimulateCheckinStopResponse(stopped=pending)


# ---------------------------------------------------------------------------
# Trainer injects: escalations, reinforcements, field reports
# ---------------------------------------------------------------------------


@router.post("/events/{event_id}/simulate/escalate/{incident_id}", response_model=IncidentResponse)
async def simulate_escalation(
    event_id: UUID,
    incident_id: UUID,
    current_user: CurrentEditor,
    background_tasks: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
) -> IncidentResponse:
    """Inject "Lage verschärft sich": the field reports a worsening situation.

    Bumps the incident to high priority, appends the Lagemeldung to the
    description and raises a critical bell notification — the trainee has to
    reassess resources and priorities mid-incident. The Lagemeldung is also a dated
    fact (audit ``situation_escalated`` → Journal and Chronik): the bell is
    dismissible and the description is editable.
    """
    await require_training_event(db, event_id)
    incident = await get_event_incident(db, event_id, incident_id)

    if incident.status == "complete" or incident.completed_at is not None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Abgeschlossene Einsätze können nicht eskaliert werden",
        )

    text = generate_escalation(incident.type)
    incident.priority = "high"
    incident.description = f"{incident.description or ''}\n\n⚠️ Lagemeldung Feld: {text}".strip()
    await log_action(
        db=db,
        action_type="situation_escalated",
        resource_type="incident",
        resource_id=incident.id,
        user=current_user,
        changes={"text": text, "source": "training"},
    )

    message, params = notification_params.training_escalation(incident.title, text)
    db.add(
        Notification(
            type="training_emergency",
            severity="critical",
            message=message,
            params=params,
            incident_id=incident.id,
            event_id=event_id,
            dismissed=False,
        )
    )
    await db.flush()
    await db.refresh(incident)
    await record_history(db, event_id, f"Lage verschärft sich · {place(incident)}", incident_id=incident.id)

    response = await incident_display.incident_with_display(db, incident)
    background_tasks.add_task(broadcast_incident_update, response.model_dump(mode="json"), "update")
    return response


@router.post("/events/{event_id}/simulate/reinforcement/{incident_id}", response_model=SimulateInjectResponse)
async def simulate_reinforcement_request(
    event_id: UUID,
    incident_id: UUID,
    request: Request,
    current_user: CurrentEditor,
    db: AsyncSession = Depends(get_db),
) -> SimulateInjectResponse:
    """Inject "Feld fordert Verstärkung": the crew on scene asks for more.

    The same write a crew's «Verstärkung nötig» or «Material nötig» on `/feld` makes
    (``crud.feld.create_field_request``, kind ``personnel`` or ``material`` as the text's
    pool entry says – `generate_reinforcement_request`): a work item in the
    Rapport tab, a bell entry, a Journal line and a Chronik row. It used to be a
    bell entry only, so the request was gone once dismissed (owner, 23.11.2026).
    What (and whether) to send is the trainee's decision on the board.
    """
    await require_training_event(db, event_id)
    incident = await get_event_incident(db, event_id, incident_id)

    if incident.status == "complete" or incident.completed_at is not None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Abgeschlossene Einsätze können keine Verstärkung anfordern",
        )

    actor = await simulated_filer(db, incident, current_user, random.Random())
    kind, item = generate_reinforcement_request(incident.type)
    created = await feld_crud.create_field_request(
        db,
        incident,
        actor=actor,
        message="",
        kind=kind,
        item=item[:120],
        request=request,
    )
    if created is None:  # never: the item is always set
        raise HTTPException(status_code=500, detail="Verstärkung konnte nicht erfasst werden")
    work_item, notification = created
    await record_history(db, event_id, f"Verstärkung angefordert · {place(incident)}", incident_id=incident.id)

    return SimulateInjectResponse(message=notification.message if notification else work_item.label)


# ---------------------------------------------------------------------------
# Schadenplatz-Rapport injects (plan 25, §16)
# ---------------------------------------------------------------------------
#
# All of them run through `crud/feld.py` — the ONE implementation both the
# `/feld` door and the KP-parity endpoints of the incidents router sit on
# (decision 28). A simulator with its own write path is not a rehearsal, and it
# is exactly how the KP path silently loses a field six months later.
#
# The identity differs by inject, and that is deliberate rather than sloppy:
#
# * "Einsatz beendet" calls the KP-parity endpoint as the editor, because the
#   Übungsleiter genuinely sits in the KP — the personnel FK stays NULL and the
#   audit entry carries the user, which is the honest provenance.
# * The Rapport, the Meldung, das Angekommen and die Abholung carry a
#   **simulated field identity** (the Einsatzleiter most of the time, decision
#   22), because "erfasst von Muster Hans (Feld)" versus "im KP erfasst
#   (Funkmeldung)" is one of the things the exercise has to show. A Meldung vom
#   Feld has no KP twin at all, on purpose (§6.1): the KP is its recipient.
#
# With "Angekommen" and the standalone "Abholung" the console can now produce
# all five field reports a real crew can — which is the point: an exercise the
# KP can only half-experience rehearses half a board.


@router.post("/events/{event_id}/simulate/rapport/{incident_id}", response_model=SimulateRapportResponse)
async def simulate_rapport(
    event_id: UUID,
    incident_id: UUID,
    request: Request,
    current_user: CurrentEditor,
    db: AsyncSession = Depends(get_db),
) -> SimulateRapportResponse:
    """Inject "Rapport eingetroffen": one filled and submitted Schadenplatz-Rapport.

    Trains the KP side of plan 25 — the badge, the return list, the Restliste,
    the Einsätze export — without forty phones in the room. The content
    follows ``RAPPORT_SIM_PROFILE``: realistically patchy, because chasing the
    gaps is the skill being trained.
    """
    await require_training_event(db, event_id)
    incident = await get_event_incident(db, event_id, incident_id)
    rapport = await file_simulated_rapport(
        db, incident, current_user=current_user, rng=random.Random(), request=request
    )
    await record_history(db, event_id, f"Rapport eingetroffen · {place(incident)}", incident_id=incident.id)
    return rapport


@router.post("/events/{event_id}/simulate/rapport", response_model=SimulateBulkRapportResponse)
async def simulate_rapports_bulk(
    event_id: UUID,
    request: Request,
    current_user: CurrentEditor,
    db: AsyncSession = Depends(get_db),
) -> SimulateBulkRapportResponse:
    """Inject "Rapporte eingetroffen": 80 % of the missing ones arrive at once.

    Twenty-three Schadenplätze would otherwise be twenty-three clicks. The
    remaining fifth is **deliberate and rounded down**, so a gap always stays:
    those are why the Restliste exists, and finding them is the exercise.

    Candidates are the completed Schadenplätze without a *submitted* rapport —
    the same set the Restliste calls "ohne Rapport", drafts included, since a
    draft is somebody who started and walked away rather than a filed rapport.
    """
    await require_training_event(db, event_id)

    incidents_result = await db.execute(
        select(Incident)
        .where(
            Incident.event_id == event_id,
            Incident.deleted_at.is_(None),
            (Incident.status == "complete") | (Incident.completed_at.isnot(None)),
        )
        .order_by(Incident.created_at)
    )
    incidents = list(incidents_result.scalars().all())

    filed_result = await db.execute(
        select(SchadenplatzReport.incident_id).where(
            SchadenplatzReport.incident_id.in_([i.id for i in incidents]),
            SchadenplatzReport.is_draft.is_(False),
        )
        if incidents
        else select(SchadenplatzReport.incident_id).where(SchadenplatzReport.incident_id.is_(None))
    )
    already_filed = {row[0] for row in filed_result.all()}
    candidates = [incident for incident in incidents if incident.id not in already_filed]

    rng = random.Random()
    covered_count = int(len(candidates) * RAPPORT_SIM_PROFILE.bulk_coverage)
    chosen = set(rng.sample(range(len(candidates)), covered_count)) if covered_count else set()

    picked = [incident for index, incident in enumerate(candidates) if index in chosen]
    # All their locks first, in the one order (`crud/locking.py`): each filing takes its Einsatz
    # and Auftrag lock, and two bulk runs taking them stop by stop could deadlock on A→B / B→A.
    await lock_incidents_with_groups(db, [incident.id for incident in picked])
    rapports = [
        await file_simulated_rapport(db, incident, current_user=current_user, rng=rng, request=request)
        for incident in picked
    ]

    skipped = len(candidates) - len(rapports)
    if rapports:
        await record_history(db, event_id, f"{len(rapports)} Rapporte eingetroffen")
    return SimulateBulkRapportResponse(
        candidates=len(candidates),
        covered=len(rapports),
        skipped=skipped,
        rapports=rapports,
        message=(
            f"{len(rapports)} von {len(candidates)} Rapporten erfasst · {skipped} fehlen weiterhin"
            if candidates
            else "Keine abgeschlossenen Einsätze ohne Rapport"
        ),
    )


@router.post("/events/{event_id}/simulate/field-message/{incident_id}", response_model=SimulateInjectResponse)
async def simulate_field_message(
    event_id: UUID,
    incident_id: UUID,
    request: Request,
    current_user: CurrentEditor,
    db: AsyncSession = Depends(get_db),
) -> SimulateInjectResponse:
    """Inject "Meldung vom Feld": a chip or a typed sentence reaches the KP.

    The generic channel, using the station's configurable `feld.message_chips`
    (decision 20). It overlaps "Feld fordert Verstärkung" on purpose — that one
    stays as the specific inject; this one is what a crew actually taps, and it
    lands as a `field_message` notification plus a Journal entry.
    """
    from ..services.settings import FELD_MESSAGE_CHIPS, read

    await require_training_event(db, event_id)
    incident = await get_event_incident(db, event_id, incident_id)

    rng = random.Random()
    chips = list(await read(db, FELD_MESSAGE_CHIPS))
    text = generate_field_message(incident.type, chips, rng)
    actor = await simulated_filer(db, incident, current_user, rng)

    notification = await feld_crud.record_field_message(db, incident, actor=actor, message=text, request=request)
    await record_history(db, event_id, f"Meldung vom Feld · {place(incident)}", incident_id=incident.id)
    return SimulateInjectResponse(message=notification.message if notification else text)


class SimulateFieldReportRequest(BaseModel):
    """The free text of a simulated «Neue Meldung» — what the Trupp says."""

    text: str


class SimulateFieldReportResponse(BaseModel):
    incident_id: UUID
    reported_by: str
    message: str


@router.post(
    "/events/{event_id}/simulate/field-report/{incident_id}",
    response_model=SimulateFieldReportResponse,
)
async def simulate_field_report(
    event_id: UUID,
    incident_id: UUID,
    payload: SimulateFieldReportRequest,
    request: Request,
    current_user: CurrentEditor,
    db: AsyncSession = Depends(get_db),
) -> SimulateFieldReportResponse:
    """Inject «Neue Meldung»: the incident's Trupp reports a fresh emergency.

    Trains the REAL intake path (plan 26 §3, decision 14) — the same
    ``create_field_report`` a crew's phone reaches, so the KP gets a genuine
    ``source='feld'`` Schadenplatz in Eingegangen, the «Meldung vom Feld» bell,
    the audit row with the reporter's name — not a trainer shortcut that plants
    a finished card.

    The reporter is drawn from the chosen incident's crew (leader-weighted, the
    same pick as the rapport inject), because a Meldung's provenance is a known
    firefighter standing in front of the thing. An incident with nobody
    assigned is refused: there is no Trupp to speak.

    The new Schadenplatz inherits the parent's type and address — the crew
    reports what they found where they are standing — and the free text becomes
    the Meldung (``description``), which is what the card prints and the KP
    reads out. Priority stays medium: triaging it is the operator's job.
    """
    await require_training_event(db, event_id)
    incident = await get_event_incident(db, event_id, incident_id)

    text = payload.text.strip()
    if not text:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Meldungstext fehlt")

    actor = await simulated_filer(db, incident, current_user, random.Random())
    if actor.personnel_id is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Dem Einsatz ist kein Trupp zugewiesen – eine Meldung vom Feld braucht eine Person im Feld",
        )
    person = await db.get(Personnel, actor.personnel_id)
    if person is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Person nicht gefunden")

    feld_payload = FeldIncidentCreate(
        # Field Meldungen are titled with where they are (see crud/feld/melden.py);
        # only a report without an address falls back to the text itself.
        title=(incident.location_address or text)[:200],
        # The columns are plain strings; the str-Enums live in the schema, and
        # pydantic still rejects a value that is not one of them.
        type=IncidentType(incident.type),
        priority=IncidentPriority.MEDIUM,
        location_address=incident.location_address,
        location_lat=incident.location_lat,
        location_lng=incident.location_lng,
        description=text,
    )
    new_incident, _mode = await feld_crud.create_field_report(db, event_id, person, feld_payload, request)

    # Same broadcast as the real /feld endpoint — the card must not be a ghost
    # until somebody polls.
    after_commit(db, broadcast_incident_update, {"id": str(new_incident.id), "status": new_incident.status}, "create")
    await record_history(db, event_id, f"Neue Meldung · {place(new_incident)}", incident_id=new_incident.id)

    return SimulateFieldReportResponse(
        incident_id=new_incident.id,
        reported_by=person.name,
        message=f"Meldung vom Feld: {new_incident.location_address or new_incident.title} ({person.name})",
    )


@router.post("/events/{event_id}/simulate/arrived/{incident_id}", response_model=SimulateInjectResponse)
async def simulate_field_arrived(
    event_id: UUID,
    incident_id: UUID,
    request: Request,
    current_user: CurrentEditor,
    db: AsyncSession = Depends(get_db),
) -> SimulateInjectResponse:
    """Inject "Angekommen": the crew reports it is on the Schadenplatz.

    The fifth field report, and the last one an exercise could not produce. It
    stamps ``schadenplatz_reports.arrived_at`` through ``crud.feld.record_arrival``
    — the same call the `/feld` button and the KP-parity endpoint make — so the
    KP sees the arrival badge, the bell entry and the Rapport row exactly as it
    would in an Ernstfall.

    ``only_if_unset=True``, the same as the field tap: a second click never
    moves a time the KP has already acted on, and the arrival the GPS automation
    stamped keeps its own provenance.
    """
    await require_training_event(db, event_id)
    incident = await get_event_incident(db, event_id, incident_id)

    actor = await simulated_filer(db, incident, current_user, random.Random())
    changed = await feld_crud.record_arrival(
        db,
        incident,
        actor=actor,
        at=datetime.now(UTC),
        only_if_unset=True,
        request=request,
    )

    where = place(incident)
    if not changed:
        return SimulateInjectResponse(message=f"Angekommen war bereits gemeldet: {where}")
    await record_history(db, event_id, f"Angekommen · {where}", incident_id=incident.id)
    return SimulateInjectResponse(message=f"Angekommen: {where}{actor.suffix}")


@router.post("/events/{event_id}/simulate/pickup/{incident_id}", response_model=SimulateInjectResponse)
async def simulate_pickup(
    event_id: UUID,
    incident_id: UUID,
    request: Request,
    current_user: CurrentEditor,
    payload: SimulatePickupRequest | None = None,
    db: AsyncSession = Depends(get_db),
) -> SimulateInjectResponse:
    """Inject "Abholung nötig" / "Abholung erledigt" on its own (decision 24).

    Until now a pickup could only be simulated bundled with "Einsatz beendet",
    which is the one moment a real crew often does *not* know yet: the vehicle
    drives on half an hour later, and only then do three people need a lift. The
    other half — "der Bus war da" — had no way in at all, so an exercise could
    raise the warning but never clear it.

    Goes through ``crud.feld.record_pickup``, so the Restliste, the map and the
    warning bell behave exactly as they do for a crew tapping on `/feld`. «erledigt»
    is the lift that came (``self_drive=False``), never «Wir fahren selbst».
    """
    await require_training_event(db, event_id)
    incident = await get_event_incident(db, event_id, incident_id)

    needed = payload.needed if payload else True
    note = (payload.note if payload else None) or (stranded_pickup_note(incident) if needed else None)

    actor = await simulated_filer(db, incident, current_user, random.Random())
    changed = await feld_crud.record_pickup(
        db,
        incident,
        actor=actor,
        needed=needed,
        note=note,
        request=request,
        self_drive=False,
    )

    where = place(incident)
    if not changed:
        return SimulateInjectResponse(
            message=(f"Abholung war bereits gemeldet: {where}" if needed else f"Keine offene Abholung: {where}")
        )
    await record_history(
        db, event_id, f"Abholung {'nötig' if needed else 'erledigt'} · {where}", incident_id=incident.id
    )
    if needed:
        return SimulateInjectResponse(message=f"Abholung nötig: {where} ({note}){actor.suffix}")
    return SimulateInjectResponse(message=f"Abholung erledigt: {where}{actor.suffix}")


def _no_vehicle_to_break() -> CodedHTTPException:
    """Every assigned, ready vehicle already broke down in this Übung (or two trainers raced)."""
    return CodedHTTPException(
        status.HTTP_409_CONFLICT,
        ErrorCode.TRAINING_NO_VEHICLE_TO_BREAK,
        "Kein Fahrzeug dieses Einsatzes kann in der Übung noch ausfallen",
    )


@router.post(
    "/events/{event_id}/simulate/vehicle-breakdown/{incident_id}",
    response_model=SimulateVehicleBreakdownResponse,
)
async def simulate_vehicle_breakdown(
    event_id: UUID,
    incident_id: UUID,
    current_user: CurrentEditor,
    db: AsyncSession = Depends(get_db),
) -> SimulateVehicleBreakdownResponse:
    """Inject "Fahrzeug fällt aus": a random assigned vehicle breaks down – in the Übung only.

    Raises a critical exercise notification, writes the fact on the incident and stops the
    vehicle's simulated GPS drive (if any) – the trainee has to dispatch a replacement. The
    assignment is deliberately left in place: cleaning up is the exercise.

    The vehicle row is shared with real events, so its readiness (`out_of_service_since`)
    is never touched: a drill that marked the real TLF defect kept it out of every real
    alarm until someone cleared it by hand (Astra hunt 2026-12-12, kp-rueck-1). The fact,
    keyed by the assignment, is what marks the vehicle as down in this Übung.
    """
    from ..services.gps_simulation import gps_simulation

    await require_training_event(db, event_id)
    incident = await get_event_incident(db, event_id, incident_id)

    # Readiness is `out_of_service_since`, not the legacy `status` mirror, and an
    # archived vehicle is retired inventory that must not be picked as a victim.
    # A vehicle that already broke down on this assignment is not picked twice.
    candidates_result = await db.execute(
        select(Vehicle, IncidentAssignment.id)
        .join(IncidentAssignment, IncidentAssignment.resource_id == Vehicle.id)
        .where(IncidentAssignment.incident_id == incident_id)
        .where(IncidentAssignment.resource_type == "vehicle")
        .where(IncidentAssignment.unassigned_at.is_(None))
        .where(Vehicle.out_of_service_since.is_(None))
        .where(Vehicle.archived_at.is_(None))
        .where(~broke_down_in_exercise())
    )
    candidates = list(candidates_result.tuples().all())
    if not candidates:
        raise _no_vehicle_to_break()

    vehicle, assignment_id = random.choice(candidates)

    # The bell is dismissible; the fact stays on the incident (Journal, Chronik). Once per
    # assignment: a second trainer clicking at the same moment gets the 409, not a double.
    written = await record_vehicle_fact(
        db,
        incident_id=incident.id,
        fact="vehicle_down",
        vehicle_name=vehicle.name,
        source="training",
        assignment_id=assignment_id,
        user=current_user,
    )
    if not written:
        raise _no_vehicle_to_break()
    message, params = notification_params.training_vehicle_down(vehicle.name, incident.title)
    notification = Notification(
        type="training_emergency",
        severity="critical",
        message=message,
        params=params,
        incident_id=incident.id,
        event_id=event_id,
        dismissed=False,
    )
    db.add(notification)
    await record_history(
        db, event_id, f"Fahrzeug fällt aus · {vehicle.name} · {place(incident)}", incident_id=incident.id
    )
    # Flushed: the request's commit is the one commit. A failure before it rolls the breakdown
    # back with the 500, so a retry does not break a SECOND vehicle down (hunt 2026-11-24).
    await db.flush()

    # A broken-down vehicle stops rolling – once the breakdown is committed. The bell is the
    # board's only cue, so it is pushed, not left for the notification watch.
    after_commit(db, gps_simulation.stop, vehicle.name, incident_id=incident.id)
    after_commit(
        db,
        broadcast_notification_update,
        {"id": str(notification.id), "type": notification.type, "incident_id": str(incident.id)},
        "create",
    )

    return SimulateVehicleBreakdownResponse(vehicle_name=vehicle.name, message=message)
