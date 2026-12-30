"""Divera 24/7 webhook integration API endpoints."""

import logging
import re
from collections.abc import Awaitable, Callable
from typing import Annotated
from uuid import UUID, uuid4

import httpx
from fastapi import APIRouter, BackgroundTasks, Depends, Query, Request, Response, Security, status
from sqlalchemy import select
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from .. import models, schemas
from ..auth.dependencies import CurrentEditor, CurrentUser
from ..auth.schemes import webhook_header, webhook_query
from ..config import settings
from ..crud import assignments as assignments_crud
from ..crud import divera as divera_crud
from ..crud import events as events_crud
from ..crud import external_identities as identities_crud
from ..crud import incidents as incidents_crud
from ..crud import personnel as personnel_crud
from ..crud import special_functions as special_functions_crud
from ..crud.locking import lock_incident
from ..database import async_session_maker, deadlock_repeats, get_db
from ..middleware.rate_limit import RateLimits, limiter
from ..services import alarm_orders, alerting, divera_responses, duplicates, incident_display
from ..services import settings as settings_service
from ..services.alarm_attach import attach, fill_late_pin, try_auto_attach
from ..services.alarm_pin import look_up_after_commit
from ..services.audit import log_action
from ..services.divera_intake import broadcast_emergency_received, check_webhook_secret
from ..services.divera_members import (
    build_sync_preview,
    execute_sync,
    fetch_divera_groups,
    fetch_divera_members,
)
from ..services.divera_poller import divera_poller
from ..services.rapport_rows import TYPE_LABELS
from ..services.roster_snapshot_sync import roster_provider
from ..utils.answers import DEMO_OFF, EVENT_ARCHIVED, NO_EVENT, NO_INCIDENT, refusals
from ..utils.error_codes import CodedHTTPException, ErrorCode
from ..utils.errors import ErrorMessages
from ..value_refusal import refusal_for
from ..websocket_manager import broadcast_incident_update, broadcast_personnel_update

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/divera", tags=["divera"])

# What a failed read from Divera tells the CALLER. Fixed strings, never the exception: every
# Divera request authenticates with `?accesskey=` in the URL, and httpx's `HTTPStatusError`
# renders as "Client error '401 …' for url 'https://…?accesskey=<the key>'" — so `f"…{e}"` in a
# 502 detail handed the station's access key to any editor's browser (and the audit of it).
DIVERA_MEMBERS_UNAVAILABLE = "Divera-Mitglieder konnten nicht geladen werden"
DIVERA_GROUPS_UNAVAILABLE = "Divera-Gruppen konnten nicht geladen werden"


def _alerting_changed() -> CodedHTTPException:
    return CodedHTTPException(
        status.HTTP_409_CONFLICT,
        ErrorCode.ALERTING_CHANGED,
        "Die Alarmierung läuft jetzt anders als angezeigt. Es wurde nichts gesendet",
    )


def _send_failed(e: alerting.AlarmSendError) -> CodedHTTPException:
    """The provider refused or failed a send: 502 with its own text as `reason`.

    Without an answer it can have arrived, and the board must not say that nothing went out.
    """
    if isinstance(e, alerting.AlarmModeChangedError):
        return _alerting_changed()
    if isinstance(e, alerting.AlarmNoAnswerError):
        return CodedHTTPException(
            status.HTTP_502_BAD_GATEWAY,
            ErrorCode.ALERTING_NO_ANSWER,
            "Keine Antwort von der Alarmierung. Es ist vielleicht trotzdem angekommen – zuerst dort nachsehen",
        )
    return CodedHTTPException(
        status.HTTP_502_BAD_GATEWAY,
        ErrorCode.ALERTING_SEND_FAILED,
        f"Senden fehlgeschlagen: {e}",
        params={"reason": str(e)},
    )


async def _require_alerting(
    db: AsyncSession,
    no_provider: tuple[ErrorCode, str] = (ErrorCode.ALERTING_NO_PROVIDER, "Kein Alarmierungs-Provider konfiguriert"),
) -> alerting.AlarmProvider:
    """The provider for an outbound send – refused without one, while switched off, or in demo mode.

    ``no_provider`` is the refusal without a provider (the test alarm names the access key).
    """
    provider = alerting.get_provider()
    if provider is None:
        raise CodedHTTPException(status.HTTP_400_BAD_REQUEST, *no_provider)
    await _require_alerting_on(db)
    return provider


async def _require_alerting_on(db: AsyncSession) -> None:
    if not await settings_service.read(db, settings_service.ALERTING_ENABLED):
        raise CodedHTTPException(
            status.HTTP_403_FORBIDDEN, ErrorCode.ALERTING_DISABLED, "Ausalarmierung ist deaktiviert"
        )
    if settings.demo_mode:
        raise CodedHTTPException(
            status.HTTP_403_FORBIDDEN, ErrorCode.ALERTING_DEMO, "Ausalarmierung ist im Demo-Modus deaktiviert"
        )


async def _external_ids(
    db: AsyncSession, provider: alerting.AlarmProvider, personnel_ids: list[UUID] | None = None
) -> dict[UUID, str]:
    """How to name our people to the provider: by its own id, and to KP Alarm by the one of our roster."""
    if provider.slug != alerting.KpAlarmProvider.slug:
        return await identities_crud.get_identity_map(db, provider.slug, personnel_ids)
    return await identities_crud.get_one_identity(db, await roster_provider(db), personnel_ids)


def _upstream_error(e: Exception) -> str:
    """A loggable account of a failed Divera read — the status or error type, never the URL."""
    if isinstance(e, httpx.HTTPStatusError):
        return f"HTTP {e.response.status_code}"
    if isinstance(e, httpx.HTTPError):
        return type(e).__name__
    return str(e)  # our own ValueErrors ("success=false", "not configured") carry no URL


# Type/priority inference lives in services.divera_intake so the webhook,
# poller and attach endpoints share one source.


@router.post(
    "/webhook",
    status_code=status.HTTP_200_OK,
    response_model=schemas.DiveraWebhookAck,
    dependencies=[Security(webhook_header), Security(webhook_query)],
    responses=refusals(
        {
            403: "The alarm secret is missing or wrong.",
            409: "Two deliveries of one alarm met.",
            500: "The alarm could not be stored.",
        }
    ),
)
@limiter.limit(RateLimits.WEBHOOK)
async def receive_divera_webhook(
    payload: schemas.DiveraWebhookPayload,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db)],
    request: Request,
) -> schemas.DiveraWebhookStored | schemas.DiveraWebhookDuplicate:
    """
    Receive Divera 24/7 webhook and store emergency.

    This endpoint receives webhooks from Divera and:
    1. Validates webhook secret (query param or X-Webhook-Secret header)
    2. Stores the emergency in divera_emergencies table
    3. Auto-attaches it (as a new incident) to the newest active event that has
       auto-attach enabled — otherwise it stays in the pool for manual attachment
    4. Broadcasts WebSocket notification to frontend
    5. Returns 200 OK to Divera
    6. After the answer: an alarm with an address and no position gets its pin from the
       address lookup (``services/alarm_pin.py``)

    A repeat of a known alarm is ignored, except for coordinates its first version did not have
    (``fill_late_pin``).
    """
    # Validate webhook secret — shared with POST /api/alarms so both inbound paths to the
    # same board answer identically, and both fail closed when no secret is configured.
    await check_webhook_secret(db, request, label="Divera webhook")

    try:
        # Check if emergency already exists (deduplication)
        existing = await divera_crud.get_divera_emergency_by_divera_id(db, payload.id)
        if existing:
            logger.info(f"Duplicate Divera webhook ignored: ID {payload.id}")
            await fill_late_pin(db, payload)
            return schemas.DiveraWebhookDuplicate(status="ok", message="Duplicate emergency ignored")

        # Create new emergency
        emergency = await divera_crud.create_divera_emergency(db, payload)

        logger.info(
            f"New Divera emergency received: ID {emergency.id}, "
            f"Divera ID {emergency.divera_id}, Title: {emergency.title}"
        )

        # Auto-attach to the newest active event with the flag on (if any) —
        # the emergency lands on that event's board as a fresh incident.
        incident = await try_auto_attach(db, emergency)
        look_up_after_commit(db, emergency)

        # Broadcast WebSocket notification to frontend (pool + board)
        background_tasks.add_task(
            broadcast_emergency_received,
            schemas.DiveraEmergencyResponse.model_validate(emergency).model_dump(mode="json"),
            auto_attached=incident is not None,
        )

        return schemas.DiveraWebhookStored(
            status="ok",
            message="Emergency stored successfully",
            emergency_id=emergency.id,
            auto_attached_incident_id=incident.id if incident else None,
        )

    except IntegrityError:
        # A concurrent delivery of the same alarm raced past the dedupe check above and won
        # the unique `divera_id`. That is a duplicate, not a conflict: ack the winner exactly
        # like the lookup would have, as FireHub and POST /api/alarms do. A 409 here made
        # Divera log a failed delivery (and retry) for an alarm that is on the board.
        await db.rollback()
        if await divera_crud.get_divera_emergency_by_divera_id(db, payload.id):
            logger.info("Concurrent Divera webhook ignored: ID %s", payload.id)
            return schemas.DiveraWebhookDuplicate(status="ok", message="Duplicate emergency ignored")
        logger.exception("Divera webhook hit an integrity error with no winner to ack: ID %s", payload.id)
        raise CodedHTTPException(status.HTTP_409_CONFLICT, ErrorCode.ALARM_EXISTS, ErrorMessages.ALARM_EXISTS) from None
    except Exception as e:
        logger.error(f"Error processing Divera webhook: {e}")
        # A value that cannot be stored is the sender's to correct: the refusal of each route
        # answers, with its reason (`value_refusal.py`).
        if isinstance(e, DBAPIError) and refusal_for(e) is not None:
            raise
        raise CodedHTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR,
            ErrorCode.ALARM_WEBHOOK_FAILED,
            "Webhook konnte nicht verarbeitet werden",
        ) from e


@router.get("/emergencies", response_model=schemas.DiveraEmergencyListResponse)
async def list_divera_emergencies(
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentUser,
    attached: bool | None = Query(None, description="Filter by attachment status"),
    event_id: UUID | None = Query(None, description="Filter by event ID"),
    include_archived: bool = Query(False, description="Include archived emergencies"),
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=500),
) -> schemas.DiveraEmergencyListResponse:
    """
    List Divera emergencies with filters.

    Query parameters:
    - attached: true = only attached, false = only unattached, null = all
    - event_id: filter by specific event
    - include_archived: include archived emergencies
    - skip/limit: pagination
    """
    emergencies = await divera_crud.get_divera_emergencies(
        db=db,
        attached=attached,
        event_id=event_id,
        include_archived=include_archived,
        skip=skip,
        limit=limit,
    )

    total = await divera_crud.count_divera_emergencies(
        db=db,
        attached=attached,
        event_id=event_id,
        include_archived=include_archived,
    )

    unattached_count = await divera_crud.count_divera_emergencies(
        db=db,
        attached=False,
        include_archived=False,
    )

    return schemas.DiveraEmergencyListResponse(
        emergencies=[schemas.DiveraEmergencyResponse.model_validate(e) for e in emergencies],
        total=total,
        unattached_count=unattached_count,
    )


@router.get(
    "/emergencies/{emergency_id}",
    response_model=schemas.DiveraEmergencyResponse,
    responses=refusals({404: "The alarm does not exist."}),
)
async def get_divera_emergency(
    emergency_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentUser,
) -> schemas.DiveraEmergencyResponse:
    """Get a specific Divera emergency by ID."""
    emergency = await divera_crud.get_divera_emergency_by_id(db, emergency_id)
    if not emergency:
        raise CodedHTTPException(status.HTTP_404_NOT_FOUND, ErrorCode.ALARM_NOT_FOUND, "Divera-Alarm nicht gefunden")

    return schemas.DiveraEmergencyResponse.model_validate(emergency)


@router.post(
    "/emergencies/{emergency_id}/attach",
    response_model=schemas.IncidentResponse,
    status_code=status.HTTP_201_CREATED,
    responses=refusals(
        {
            400: "The alarm was on this Ereignis before and its Einsatz is gone (`alarm_already_attached`), a simulated alarm goes only into an Übung (`alarm_training_only`), or the two cannot be merged.",
            404: "The alarm, the Ereignis or the Einsatz to merge into does not exist.",
            409: "The Ereignis is archived, or the Einsatz to merge into is closed.",
        }
    )
    | {200: {"model": schemas.IncidentResponse, "description": "The alarm is on this Ereignis already: its Einsatz."}},
)
async def attach_emergency_to_event(
    emergency_id: UUID,
    request_data: schemas.AttachEmergencyRequest,
    request: Request,
    response: Response,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.IncidentResponse:
    """
    Attach a Divera emergency to an Event by creating an Incident.

    1. Fetches (and row-locks) the Divera emergency
    2. Verifies the Event exists
    3. Creates an Incident from the emergency data
    4. Links the emergency to the Event and Incident — in the same transaction as 3
    5. Broadcasts WebSocket update

    Idempotent per event: attaching an alarm to the event it is already on answers 200 with
    the incident it already made, instead of making a second one.

    Editor role required.
    """
    # Locked, not just read: see crud.divera.lock_divera_emergency. A concurrent attach of the
    # same alarm waits here until this one has committed its incident AND the link.
    emergency = await divera_crud.lock_divera_emergency(db, emergency_id)
    if not emergency:
        raise CodedHTTPException(status.HTTP_404_NOT_FOUND, ErrorCode.ALARM_NOT_FOUND, "Divera-Alarm nicht gefunden")

    # Already on this event: hand back the card it made. This is the double click, or the
    # second of two operators — both meant "put this alarm on that board", and it is there.
    if emergency.attached_to_event_id == request_data.event_id:
        existing = (
            await incidents_crud.get_incident(db, emergency.created_incident_id)
            if emergency.created_incident_id
            else None
        )
        if existing is None or existing.deleted_at is not None:
            # Attached once, but the card has since been deleted: re-attaching to the same
            # event stays refused, as it always was — that is a decision, not a double click.
            raise CodedHTTPException(
                status.HTTP_400_BAD_REQUEST,
                ErrorCode.ALARM_ALREADY_ATTACHED,
                "Alarm ist diesem Ereignis bereits zugeordnet",
            )
        response.status_code = status.HTTP_200_OK
        return await incident_display.incident_with_display(db, existing)

    # Allow re-attachment to different events

    # Verify event exists
    event = await events_crud.get_event_by_id(db, request_data.event_id)
    if not event:
        raise CodedHTTPException(status.HTTP_404_NOT_FOUND, ErrorCode.EVENT_NOT_FOUND, ErrorMessages.EVENT_NOT_FOUND)

    # Simulated training alarms never become real incidents.
    #
    # Only this direction is blocked, and that asymmetry is deliberate: a REAL
    # alarm may be attached to a training Ereignis, because a genuine call during
    # a running drill has to be carried somewhere and the same board is the
    # honest place for it. What stays different there (simulated Ausalarmierung,
    # 50% longer overdue thresholds) is named in the pool's confirmation dialog
    # before the operator attaches it — a question, not a verdict.
    if emergency.is_training and not event.training_flag:
        raise CodedHTTPException(
            status.HTTP_400_BAD_REQUEST,
            ErrorCode.ALARM_TRAINING_ONLY,
            "Übungs-Alarm kann nur an eine Übung angehängt werden",
        )

    # «Zusammenführen» answered in the attach dialog: the target must be an open
    # card of the event the alarm is being attached to. Locked, because the merge
    # appends to its «Notizen» (see crud/locking.py::lock_incident).
    merge_target: models.Incident | None = None
    if request_data.merge_into_incident_id is not None:
        merge_target = await lock_incident(db, request_data.merge_into_incident_id)
        if (
            merge_target is None
            or merge_target.deleted_at is not None
            or merge_target.event_id != request_data.event_id
        ):
            raise CodedHTTPException(
                status.HTTP_404_NOT_FOUND, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND
            )

    # The request's commit releases the row lock, so card and link land together.
    try:
        attached = await attach(
            db, emergency, request_data.event_id, actor=current_user, request=request, merge_into=merge_target
        )
    except duplicates.MergeRefusedError as e:
        await db.rollback()
        raise e.to_http() from None
    return attached.card


@router.post(
    "/emergencies/{emergency_id}/detach",
    status_code=status.HTTP_204_NO_CONTENT,
    responses=refusals({404: "The alarm does not exist.", 409: "Its Einsatz was changed meanwhile."}),
)
async def detach_emergency_from_event(
    emergency_id: UUID,
    request_data: schemas.DetachEmergencyRequest,
    request: Request,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> None:
    """
    «Rückgängig» of an attach: the alarm goes back into the Alarmeingang.

    An undo is a new write that must still be valid now (docs/FRONTEND.md «Undo never restores a
    snapshot blindly»): it runs only while the alarm is still linked to the card that attach
    made, and that card is as the attach left it – in «Eingegangen», on no Auftrag, with
    nothing assigned. Otherwise 409 and nothing changes: somebody has started working on it.
    The card is soft-deleted like any deleted card.

    Editor role required.
    """
    emergency = await divera_crud.lock_divera_emergency(db, emergency_id)
    if not emergency:
        raise CodedHTTPException(status.HTTP_404_NOT_FOUND, ErrorCode.ALARM_NOT_FOUND, "Divera-Alarm nicht gefunden")

    changed = CodedHTTPException(
        status.HTTP_409_CONFLICT,
        ErrorCode.ALARM_DETACH_CHANGED,
        "Der Einsatz wurde inzwischen bearbeitet – der Alarm bleibt angehängt.",
    )
    if emergency.attached_to_event_id is None or emergency.created_incident_id != request_data.incident_id:
        raise changed
    # FOR UPDATE, like a card a merge folds away: the card leaves the board (crud/locking.py).
    incident = await lock_incident(db, request_data.incident_id, folded_away=True)
    if incident is None or incident.deleted_at is not None or incident.status != "incoming" or incident.group_id:
        raise changed
    assigned = await db.scalar(
        select(models.IncidentAssignment.id)
        .where(
            models.IncidentAssignment.incident_id == incident.id,
            models.IncidentAssignment.unassigned_at.is_(None),
        )
        .limit(1)
    )
    if assigned is not None:
        raise changed

    event_id = emergency.attached_to_event_id
    await incidents_crud.delete_incident(db=db, incident_id=incident.id, current_user=current_user, request=request)
    await divera_crud.detach_emergency(db, emergency)

    background_tasks.add_task(broadcast_incident_update, {"id": str(incident.id)}, "delete")
    # «Anrückend» on that Ereignis no longer counts this alarm.
    background_tasks.add_task(divera_responses.broadcast_link_change, event_id, None)
    logger.info("Divera emergency %s detached from event %s (undo of attach)", emergency_id, event_id)


@router.post(
    "/emergencies/bulk-attach",
    response_model=schemas.BulkAttachEmergenciesResponse,
    responses=refusals({404: NO_EVENT, 409: EVENT_ARCHIVED}),
)
async def bulk_attach_emergencies(
    request_data: schemas.BulkAttachEmergenciesRequest,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.BulkAttachEmergenciesResponse:
    """
    Attach multiple Divera emergencies to an Event.

    Creates an Incident for each emergency and links them to the Event.
    Max 100 emergencies per request.

    Returns list of created Incidents.
    """
    # Verify event exists
    event = await events_crud.get_event_by_id(db, request_data.event_id)
    if not event:
        raise CodedHTTPException(status.HTTP_404_NOT_FOUND, ErrorCode.EVENT_NOT_FOUND, ErrorMessages.EVENT_NOT_FOUND)

    created_incidents: list[models.Incident] = []
    errors: list[str] = []
    # Read before the loop: a failed emergency rolls its savepoint back (below), which can
    # expire loaded objects, and a lazy reload from async code is a MissingGreenlet.
    event_is_training = event.training_flag
    rolled_back = False
    # All alarms before the first card (lock order, crud/locking.py): a card takes the
    # Ereignis' numbering lock, and a single attach of one of them waits for it.
    await divera_crud.lock_divera_emergencies(db, request_data.emergency_ids)
    # An archived Ereignis refuses the whole request with its reason (409), not one
    # generic line per alarm.
    await events_crud.ensure_event_open(db, request_data.event_id)

    for emergency_id in request_data.emergency_ids:
        title: str | None = None
        try:
            # One savepoint per alarm: a failed one drops its own card (and lock), and the
            # request's commit takes the others onto the board. `attach` queues its broadcasts
            # last, so nothing may fail after it in here.
            async with db.begin_nested():
                # Locked like the single attach — see crud.divera.lock_divera_emergency
                emergency = await divera_crud.lock_divera_emergency(db, emergency_id)
                if not emergency:
                    errors.append("Ein Alarm wurde nicht gefunden")
                    continue
                title = emergency.title

                if emergency.attached_to_event_id == request_data.event_id:
                    errors.append(f"«{title}»: Alarm ist diesem Ereignis bereits zugeordnet")
                    continue

                # Simulated training alarms never become real incidents (the reverse
                # direction is allowed — see the note on the single-attach route)
                if emergency.is_training and not event_is_training:
                    errors.append(f"«{title}»: Übungs-Alarm kann nur an eine Übung angehängt werden")
                    continue

                # Nobody answered a duplicate hint for each of up to 100 alarms: flagged
                # like an automatic door, never merged (`attach` without `merge_into`). The
                # Ereignis row waits until after the loop: a flag key-shares another card,
                # and a status update holds that card while it waits for the Ereignis row.
                attached = await attach(
                    db, emergency, request_data.event_id, actor=current_user, request=request, touch_event=False
                )
                created_incidents.append(attached.incident)

        except Exception:
            if deadlock_repeats():
                raise  # nothing is committed yet: the repeat attaches them all
            # The operator reads a German line; the exception goes to the log only.
            logger.exception("Error attaching emergency %s", emergency_id)
            errors.append(
                f"«{title}»: Alarm konnte nicht angehängt werden"
                if title
                else "Ein Alarm konnte nicht angehängt werden"
            )
            rolled_back = True

    if created_incidents:
        await events_crud.update_event_activity(db, request_data.event_id)

    if rolled_back:
        # The savepoint's rollback may have expired cards created before it; reload them.
        for incident in created_incidents:
            await db.refresh(incident)

    logger.info(f"Bulk attach completed: {len(created_incidents)} incidents created, {len(errors)} errors")

    return schemas.BulkAttachEmergenciesResponse(
        created=await incident_display.incidents_with_display(db, created_incidents),
        errors=errors,
    )


@router.delete(
    "/emergencies/{emergency_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    responses=refusals({404: "The alarm does not exist."}),
)
async def archive_divera_emergency(
    emergency_id: UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> None:
    """
    Archive a Divera emergency (soft delete).

    Editor role required.
    Note: This does not delete the linked Incident, just archives the emergency.
    """
    await divera_crud.archive_divera_emergency(db, emergency_id)
    logger.info(f"Divera emergency {emergency_id} archived by {current_user.username}")


@router.get(
    "/personnel-sync/preview",
    response_model=schemas.DiveraSyncPreview,
    responses=refusals({400: "Divera is not configured.", 403: DEMO_OFF, 502: "Divera does not answer."}),
)
async def get_personnel_sync_preview(
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.DiveraSyncPreview:
    """
    Preview personnel sync from Divera.

    Fetches current members from Divera API, compares with existing personnel,
    and returns a categorized diff (new, renamed, unchanged, not_in_divera).

    Editor role required. Divera access key must be configured.
    """
    if settings.demo_mode:
        raise CodedHTTPException(
            status.HTTP_403_FORBIDDEN, ErrorCode.PERSONNEL_SYNC_DEMO, "Personalabgleich ist im Demo-Modus deaktiviert"
        )

    if not settings.divera_access_key:
        raise CodedHTTPException(
            status.HTTP_400_BAD_REQUEST, ErrorCode.DIVERA_NOT_CONFIGURED, ErrorMessages.DIVERA_NOT_CONFIGURED
        )

    try:
        divera_members = await fetch_divera_members()
    except Exception as e:
        logger.error("Failed to fetch Divera members: %s", _upstream_error(e))
        raise CodedHTTPException(
            status.HTTP_502_BAD_GATEWAY, ErrorCode.DIVERA_MEMBERS_UNAVAILABLE, DIVERA_MEMBERS_UNAVAILABLE
        ) from e

    existing = await personnel_crud.get_all_personnel(db)
    divera_ids = await identities_crud.get_identity_map(db, "divera")
    preview = build_sync_preview(divera_members, existing, divera_ids)

    return schemas.DiveraSyncPreview(
        new=[schemas.DiveraSyncPreviewItem(**item) for item in preview["new"]],
        renamed=[schemas.DiveraSyncPreviewItem(**item) for item in preview["renamed"]],
        unchanged=[schemas.DiveraSyncPreviewItem(**item) for item in preview["unchanged"]],
        not_in_divera=[schemas.DiveraSyncPreviewItem(**item) for item in preview["not_in_divera"]],
    )


@router.post(
    "/personnel-sync/execute",
    response_model=schemas.DiveraSyncResult,
    responses=refusals(
        {
            400: "Divera is not configured.",
            403: "Not available in the public demo. To remove people needs an admin.",
            502: "Divera does not answer.",
        }
    ),
)
async def execute_personnel_sync(
    request_data: schemas.DiveraSyncExecute,
    request: Request,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.DiveraSyncResult:
    """
    Execute personnel sync from Divera.

    Fetches current members from Divera, compares with DB, and applies changes.
    Optionally removes personnel not found in Divera.

    Editor role required; `remove_stale` (deleting personnel) requires admin. Divera access key
    must be configured.
    """
    if settings.demo_mode:
        raise CodedHTTPException(
            status.HTTP_403_FORBIDDEN, ErrorCode.PERSONNEL_SYNC_DEMO, "Personalabgleich ist im Demo-Modus deaktiviert"
        )

    if request_data.remove_stale and current_user.role != "admin":
        raise CodedHTTPException(
            status.HTTP_403_FORBIDDEN,
            ErrorCode.PERSONNEL_SYNC_DELETE_ADMIN,
            "Entfernen von Personal beim Abgleich erfordert Admin-Berechtigung",
        )

    if not settings.divera_access_key:
        raise CodedHTTPException(
            status.HTTP_400_BAD_REQUEST, ErrorCode.DIVERA_NOT_CONFIGURED, ErrorMessages.DIVERA_NOT_CONFIGURED
        )

    try:
        divera_members = await fetch_divera_members()
    except Exception as e:
        logger.error("Failed to fetch Divera members: %s", _upstream_error(e))
        raise CodedHTTPException(
            status.HTTP_502_BAD_GATEWAY, ErrorCode.DIVERA_MEMBERS_UNAVAILABLE, DIVERA_MEMBERS_UNAVAILABLE
        ) from e

    existing = await personnel_crud.get_all_personnel(db)
    divera_ids = await identities_crud.get_identity_map(db, "divera")
    preview = build_sync_preview(divera_members, existing, divera_ids)

    result = await execute_sync(
        db=db,
        preview=preview,
        remove_stale=request_data.remove_stale,
        current_user=current_user,
        request=request,
    )

    logger.info(
        f"Divera personnel sync completed: "
        f"{result['created']} created, {result['renamed']} renamed, {result['deleted']} deleted, "
        f"{result['kept_assigned']} kept (still assigned), {result['unchanged']} unchanged"
    )
    if result["renamed"]:
        # The open boards read the roster again, as after an edit of one person.
        background_tasks.add_task(broadcast_personnel_update, {"renamed": result["renamed"]}, "sync")

    return schemas.DiveraSyncResult(**result)


# Outbound alarm (ausalarmierung). The defaults are the registry's, so the settings
# editor, the GET response and this fallback all agree.
DEFAULT_ALARM_TITLE = settings_service.ALERTING_TITLE_TEMPLATE.default
DEFAULT_ALARM_TEXT = settings_service.ALERTING_TEXT_TEMPLATE.default

_TOKEN_RE = re.compile(r"\{(\w+)\}")


def _render_alarm_template(template: str, incident: models.Incident) -> str:
    """Render an alarm title/text template against an incident.

    Same section engine as the frontend (message-template.ts): a line whose tokens
    all resolve empty is dropped, unknown tokens become empty, blank runs collapse.
    Token-replace (not str.format) so a stray brace can't raise.

    NOTE: this is only a fallback. The send dialog renders the message client-side
    (with crew/vehicle/material names) and sends it as an override, so tokens the
    backend can't fill here (vehicles/crew/materials/reko/...) just drop their line.
    """
    values = {
        "title": incident.title or "",
        # The label, as the client's renderer fills it (divera-formatter.ts) – never the enum key.
        "type": TYPE_LABELS.get(incident.type, incident.type) if incident.type else "",
        "location": incident.location_address or "",
        "priority": incident.priority or "",
        "notes": incident.description or "",
    }
    out: list[str] = []
    for line in template.split("\n"):
        line_tokens = _TOKEN_RE.findall(line)
        if not line_tokens:
            out.append(line)
            continue
        if all(not values.get(t, "") for t in line_tokens):
            continue
        out.append(_TOKEN_RE.sub(lambda m: values.get(m.group(1), ""), line))
    # Collapse blank runs and trim trailing blanks.
    collapsed: list[str] = []
    for line in out:
        if not line.strip() and (not collapsed or not collapsed[-1].strip()):
            continue
        collapsed.append(line)
    while collapsed and not collapsed[-1].strip():
        collapsed.pop()
    return "\n".join(collapsed)


async def _record_accepted_send(what: str, record: Callable[[AsyncSession], Awaitable[object]]) -> None:
    """Record a send the provider has ACCEPTED – in a session of its own, committed here.

    Never raises: once Divera took the alarm or Mitteilung, an error answer would only make
    the operator send it again – a Mitteilung gets a new foreign id, so a second message goes
    out (hunt 2026-11-24). Its own session, so nothing of it rides on the request's commit
    either; a failed record is logged and the send is reported as done.
    """
    try:
        async with async_session_maker() as record_db:
            await record(record_db)
            await record_db.commit()
    except Exception:
        logger.exception("Divera accepted the %s, but recording it here failed", what)


@router.post(
    "/incidents/{incident_id}/alarm",
    response_model=schemas.DiveraAlarmResponse,
    responses=refusals(
        {
            400: "No alerting provider is configured.",
            403: "Alerting is off, or this deployment does not send.",
            404: NO_INCIDENT,
            409: "The provider or its mode is not the one the page showed, or an alarm went out through KP Alarm "
            "a moment ago, or perhaps did. Nothing was sent.",
            502: "The provider did not take the alarm, or gave no answer: then it can have arrived.",
        }
    ),
)
async def send_incident_alarm(
    incident_id: UUID,
    request_data: schemas.DiveraAlarmRequest,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.DiveraAlarmResponse:
    """Alarm selected personnel assigned to an incident, through Divera or KP Alarm.

    Editor role. Off by default: requires ``alerting.enabled = true`` and a
    configured alerting provider. Never sends for training events or in demo
    mode. Recipients are restricted to personnel actually assigned to the
    incident; anyone not linked to the provider is skipped and reported, not
    silently dropped.
    """
    await db.commit()  # nothing is pending; no connection is held while KP Alarm is asked for its mode
    target = await alerting.get_incident_provider()
    if target is None:
        raise CodedHTTPException(
            status.HTTP_400_BAD_REQUEST, ErrorCode.ALERTING_NO_PROVIDER, "Kein Alarmierungs-Provider konfiguriert"
        )
    provider, mode = target
    await _require_alerting_on(db)
    shown = request_data.expected_provider
    # An unknown mode on the page is no promise, so only a page that expects no ringing is held back.
    if (shown and shown != provider.slug) or (request_data.expected_mode or "live") != (mode or "live"):
        raise _alerting_changed()

    incident = await incidents_crud.get_incident(db, incident_id)
    if not incident:
        raise CodedHTTPException(
            status.HTTP_404_NOT_FOUND, ErrorCode.INCIDENT_NOT_FOUND, ErrorMessages.INCIDENT_NOT_FOUND
        )

    # Training events run the full flow but never reach Divera — recipients are
    # still resolved so the simulated result can report how many WOULD be alarmed,
    # but no external request is made (see the `is_training` short-circuit below).
    event = await events_crud.get_event_by_id(db, incident.event_id)
    is_training = event is not None and event.training_flag

    # Valid recipients = personnel assigned to this incident, plus the drivers of
    # the incident's assigned vehicles (drivers are event-scoped special functions,
    # not personnel assignments).
    assignments = await assignments_crud.get_incident_assignments(db, incident_id)
    assigned_personnel_ids = {a.resource_id for a in assignments if a.resource_type == "personnel"}
    assigned_vehicle_ids = {a.resource_id for a in assignments if a.resource_type == "vehicle"}
    if assigned_vehicle_ids:
        functions = await special_functions_crud.get_event_special_functions(db, incident.event_id)
        for fn in functions:
            if fn.function_type == "driver" and fn.vehicle_id in assigned_vehicle_ids:
                assigned_personnel_ids.add(fn.personnel_id)

    # Provider-side ids come from the neutral identity table — the only place
    # a person's id at a provider lives.
    identity_map = await _external_ids(db, provider, list(request_data.personnel_ids))

    sent: list[schemas.DiveraAlarmRecipient] = []
    skipped: list[schemas.DiveraAlarmRecipient] = []
    external_ids: dict[UUID, str] = {}
    for pid in request_data.personnel_ids:
        person = await personnel_crud.get_personnel(db, pid)
        if person is None:
            continue
        if pid not in assigned_personnel_ids:
            skipped.append(
                schemas.DiveraAlarmRecipient(
                    personnel_id=pid, name=person.name, reason="nicht diesem Einsatz zugewiesen"
                )
            )
            continue
        known_as = identity_map.get(pid)
        if not known_as:
            skipped.append(
                schemas.DiveraAlarmRecipient(
                    personnel_id=pid,
                    name=person.name,
                    reason=f"nicht mit {provider.display_name} verknüpft",
                )
            )
            continue
        external_ids[pid] = known_as
        sent.append(
            schemas.DiveraAlarmRecipient(
                personnel_id=pid,
                name=person.name,
                divera_user_id=int(known_as) if known_as.isdigit() else None,
            )
        )

    foreign_id = f"kprueck-{incident_id}"

    if not sent:
        return schemas.DiveraAlarmResponse(
            success=False,
            foreign_id=foreign_id,
            sent=[],
            skipped=skipped,
            error=f"Keine mit {provider.display_name} verknüpften Empfänger – nichts gesendet",
        )

    # Prefer the client-rendered override (it can fill crew/vehicle/material names
    # the backend can't), but never let an empty body reach Divera: if the override
    # is blank/whitespace, render the configured template; if that's empty too,
    # fall back to the built-in default so the alarm always has a title and text.
    title = (request_data.title or "").strip()
    if not title:
        title = _render_alarm_template(
            await settings_service.read(db, settings_service.ALERTING_TITLE_TEMPLATE),
            incident,
        ).strip()
    if not title:
        title = _render_alarm_template(DEFAULT_ALARM_TITLE, incident).strip() or "KP-Rück Alarm"

    text = (request_data.text or "").strip()
    if not text:
        text = _render_alarm_template(
            await settings_service.read(db, settings_service.ALERTING_TEXT_TEMPLATE),
            incident,
        ).strip()
    if not text:
        text = _render_alarm_template(DEFAULT_ALARM_TEXT, incident).strip() or (incident.title or "Alarm")

    # Training: simulate the send end-to-end but make NO external request.
    if is_training:
        logger.info(
            "Training: simulating %s alarm for incident %s (%d recipient(s), no external call)",
            provider.slug,
            incident_id,
            len(sent),
        )
        return schemas.DiveraAlarmResponse(
            success=True,
            foreign_id=foreign_id,
            sent=sent,
            skipped=skipped,
            count_recipients=len(sent),
            simulated=True,
        )

    # Everything the outbound call needs, read off the ORM instance while the session is still
    # open, so the call below argues only with plain values.
    # Every recipient appended to `sent` above carries a non-None personnel_id and a matching
    # external_ids entry; the schema type (UUID | None) is wider.
    alarm_external_ids = [external_ids[r.personnel_id] for r in sent]  # type: ignore[index]
    alarm_address = incident.location_address
    alarm_lat = float(incident.location_lat) if incident.location_lat is not None else None
    alarm_lng = float(incident.location_lng) if incident.location_lng is not None else None

    # Divera updates one alarm per Einsatz. At KP Alarm each order is an alarm of its own.
    order: UUID | None = None
    if provider.slug == alerting.KpAlarmProvider.slug:
        key = alarm_orders.fingerprint(external_ids, title, text, alarm_address or "")
        order = await alarm_orders.reference(db, incident_id, key)
        foreign_id = f"{foreign_id}-{order}"
    elif not request_data.despite_earlier and (earlier := await alarm_orders.earlier(db, incident_id)):
        code, went = {
            "rang": (ErrorCode.ALERTING_RANG, "Vor Kurzem ging ein Aufgebot über KP Alarm hinaus"),
            "perhaps": (ErrorCode.ALERTING_UNANSWERED, "Vielleicht ging schon ein Aufgebot über KP Alarm hinaus"),
        }[earlier]
        raise CodedHTTPException(
            status.HTTP_409_CONFLICT, code, f"{went}. Über {provider.display_name} klingelt es dann nochmals"
        )

    # Hand the pooled connection back before talking to the provider. `send_alarm` looks for an
    # earlier alarm and then tries three times against a 15 s timeout, so the worst case is
    # ~60 s. Holding a database connection that long — on the one request an operator makes when
    # something is actually on fire — is how a slow Divera turns into a board that no longer
    # answers for anybody.
    #
    # `commit()` and not `rollback()`, and the difference is not cosmetic: the session is built
    # with `expire_on_commit=False`, so committing ends the transaction and returns the
    # connection while leaving every loaded instance usable. A rollback expires them instead, and
    # the next attribute touch — `current_user` inside `log_action` below — becomes a lazy load
    # from async context, i.e. `MissingGreenlet`. Nothing is pending here in any case: the
    # handler has only read, and the sole write is the audit entry afterwards.
    await db.commit()

    try:
        result = await provider.send_alarm(
            external_ids=alarm_external_ids,
            title=title,
            text=text,
            foreign_id=foreign_id,
            priority=request_data.priority,
            address=alarm_address,
            lat=alarm_lat,
            lng=alarm_lng,
            channels=alerting.AlarmChannels(
                push=request_data.send_push,
                sms=request_data.send_sms,
                call=request_data.send_call,
                mail=request_data.send_mail,
            ),
        )
    except alerting.AlarmSendError as e:
        logger.error("%s alarm failed for incident %s: %s", provider.slug, incident_id, e)
        # «Taken» says that it went out, not that a phone rang (a trial run): it stays open.
        went_out = isinstance(e, alerting.AlarmNoAnswerError | alerting.AlarmTakenError)
        if order and not went_out and await alarm_orders.not_sent(db, order):
            # ⚠️ This try sent nothing, but an earlier one has no answer yet: only a confirmed order clears that.
            e = alerting.AlarmNoAnswerError(str(e))
        await db.commit()
        raise _send_failed(e) from e

    if order:
        outcome = alarm_orders.rang if result.mode == "live" and result.phones else alarm_orders.forget
        await _record_accepted_send("alarm", lambda record_db: outcome(record_db, order))

    missed = [r for r in sent if r.personnel_id and external_ids[r.personnel_id] in result.unknown_ids]
    sent = [r for r in sent if r not in missed]
    skipped += [r.model_copy(update={"reason": f"bei {provider.display_name} nicht bekannt"}) for r in missed]

    await _record_accepted_send(
        "alarm",
        lambda record_db: log_action(
            db=record_db,
            action_type="divera_alarm",
            resource_type="incident",
            resource_id=incident_id,
            user=current_user,
            changes={
                "provider": provider.slug,
                "recipients": [str(r.personnel_id) for r in sent],
                "channels": {
                    "push": request_data.send_push,
                    "sms": request_data.send_sms,
                    "call": request_data.send_call,
                    "mail": request_data.send_mail,
                },
                "divera_alarm_id": result.provider_alarm_id,
            },
            request=request,
        ),
    )

    return schemas.DiveraAlarmResponse(
        success=True,
        foreign_id=foreign_id,
        divera_alarm_id=result.provider_alarm_id if isinstance(result.provider_alarm_id, int) else None,
        sent=sent,
        skipped=skipped,
        count_recipients=result.count_recipients,
        provider=provider.slug,
        mode=result.mode,
        phones=result.phones,
        without_phone=result.without_phone,
        repeated=result.repeated,
    )


@router.get("/alarm-target", response_model=schemas.AlarmTarget)
async def get_alarm_target(current_user: CurrentEditor, db: AsyncSession = Depends(get_db)) -> schemas.AlarmTarget:
    """Who alarms the people of an Einsatz now, whether phones ring, and whom it can reach."""
    await db.commit()  # nothing is pending; no connection is held while KP Alarm is asked for its mode
    target = await alerting.get_incident_provider()
    if target is None:
        return schemas.AlarmTarget()
    provider, mode = target
    return schemas.AlarmTarget(
        provider=provider.slug,
        display_name=provider.display_name,
        mode=mode,
        linked_personnel_ids=list(await _external_ids(db, provider)),
    )


@router.get(
    "/members",
    response_model=list[schemas.DiveraMemberPreview],
    responses=refusals({400: "Divera is not configured.", 502: "Divera does not answer."}),
)
async def list_divera_members(
    current_user: CurrentEditor,
) -> list[schemas.DiveraMemberPreview]:
    """List Divera members (id + name) — used to pick a test-alarm recipient.

    Reads live from Divera (pull/all); independent of local personnel linking.
    """
    if not settings.divera_access_key:
        raise CodedHTTPException(
            status.HTTP_400_BAD_REQUEST, ErrorCode.DIVERA_NOT_CONFIGURED, ErrorMessages.DIVERA_NOT_CONFIGURED
        )
    try:
        members = await fetch_divera_members()
    except Exception as e:
        logger.error("Failed to fetch Divera members: %s", _upstream_error(e))
        raise CodedHTTPException(
            status.HTTP_502_BAD_GATEWAY, ErrorCode.DIVERA_MEMBERS_UNAVAILABLE, DIVERA_MEMBERS_UNAVAILABLE
        ) from e
    members.sort(key=lambda m: m["name"].lower())
    return [schemas.DiveraMemberPreview(**m) for m in members]


@router.get(
    "/groups",
    response_model=list[schemas.DiveraGroupPreview],
    responses=refusals({400: "Divera is not configured.", 502: "Divera does not answer."}),
)
async def list_divera_groups(
    current_user: CurrentEditor,
) -> list[schemas.DiveraGroupPreview]:
    """List the unit's Divera groups — the recipient choices for a Mitteilung.

    Read live from Divera (pull/all), like the member list next door.
    """
    if not settings.divera_access_key:
        raise CodedHTTPException(
            status.HTTP_400_BAD_REQUEST, ErrorCode.DIVERA_NOT_CONFIGURED, ErrorMessages.DIVERA_NOT_CONFIGURED
        )
    try:
        groups = await fetch_divera_groups()
    except Exception as e:
        logger.error("Failed to fetch groups from Divera: %s", _upstream_error(e))
        raise CodedHTTPException(
            status.HTTP_502_BAD_GATEWAY, ErrorCode.DIVERA_GROUPS_UNAVAILABLE, DIVERA_GROUPS_UNAVAILABLE
        ) from e
    return [schemas.DiveraGroupPreview(**g) for g in groups]


@router.post(
    "/message",
    response_model=schemas.DiveraMessageResponse,
    responses=refusals(
        {
            400: "No alerting provider is configured, or a Divera group is unknown.",
            403: "Alerting is off, or this deployment does not send.",
            502: "The provider did not take the message, or did not name its groups.",
        }
    ),
)
async def send_divera_message(
    request_data: schemas.DiveraMessageRequest,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.DiveraMessageResponse:
    """Post an informational Mitteilung (not an alarm) to the unit.

    This is the setup checklist's standby message — "KP-Rück ist aktiv, Telefon
    mitnehmen" — which used to be a WhatsApp text pasted by hand. It is
    deliberately NOT an alarm: everybody should read it, nobody should be woken
    by a siren, and no pager is touched.

    Same gating as an alarm (provider configured, ``alerting.enabled``, not
    demo, editor role), because it still lands on every addressed phone. Who
    receives it is explicit: named groups, or a deliberate «alle» — the request
    schema has no default.
    """
    provider = await _require_alerting(db)

    # Group NAMES for the confirmation toast — resolved before the send so a
    # stale id (a group deleted in Divera since the sheet was opened) is caught
    # here rather than reported as "sent to 3 groups" that do not exist.
    group_names: list[str] = []
    if request_data.target == "groups":
        try:
            known = {g["divera_id"]: g["name"] for g in await fetch_divera_groups()}
        except Exception as e:
            logger.error("Failed to resolve Divera groups: %s", _upstream_error(e))
            raise CodedHTTPException(
                status.HTTP_502_BAD_GATEWAY, ErrorCode.DIVERA_GROUPS_UNAVAILABLE, DIVERA_GROUPS_UNAVAILABLE
            ) from e
        unknown = [gid for gid in request_data.group_ids if gid not in known]
        if unknown:
            groups = ", ".join(str(g) for g in unknown)
            raise CodedHTTPException(
                status.HTTP_400_BAD_REQUEST,
                ErrorCode.DIVERA_GROUP_UNKNOWN,
                f"Unbekannte Divera-Gruppe(n): {groups}",
                params={"groups": groups},
            )
        group_names = [known[gid] for gid in request_data.group_ids]

    title = (request_data.title or "").strip() or "KP-Rück"
    text = request_data.text.strip()
    foreign_id = f"kprueck-info-{uuid4().hex[:12]}"

    # Training: run the flow, send nothing — same contract as the incident alarm.
    if request_data.event_id is not None:
        event = await events_crud.get_event_by_id(db, request_data.event_id)
        if event is not None and event.training_flag:
            logger.info("Training: simulating Divera Mitteilung (no external call)")
            return schemas.DiveraMessageResponse(
                success=True,
                foreign_id=foreign_id,
                target=request_data.target,
                group_names=group_names,
                simulated=True,
            )

    # Hand the pooled connection back before the provider call — same reasoning as
    # the incident alarm above (retries against a 15 s timeout).
    await db.commit()

    try:
        result = await provider.send_message(
            title=title,
            text=text,
            foreign_id=foreign_id,
            channels=alerting.AlarmChannels(push=True),
            group_ids=request_data.group_ids if request_data.target == "groups" else None,
            to_everyone=request_data.target == "all",
        )
    except alerting.AlarmSendError as e:
        logger.error("Divera Mitteilung failed: %s", e)
        raise _send_failed(e) from e

    await _record_accepted_send(
        "Mitteilung",
        lambda record_db: log_action(
            db=record_db,
            action_type="divera_message",
            resource_type="settings",
            resource_id=None,
            user=current_user,
            changes={
                "provider": provider.slug,
                "target": request_data.target,
                "groups": group_names,
                "divera_message_id": result.provider_message_id,
            },
            request=request,
        ),
    )

    return schemas.DiveraMessageResponse(
        success=True,
        foreign_id=foreign_id,
        divera_message_id=result.provider_message_id,
        target=request_data.target,
        group_names=group_names,
    )


@router.post(
    "/test-alarm",
    response_model=schemas.DiveraAlarmResponse,
    responses=refusals(
        {
            400: "No alerting provider is configured.",
            403: "Alerting is off, or this deployment does not send.",
            502: "The provider did not take the alarm, or gave no answer: then it can have arrived.",
        }
    ),
)
async def send_test_alarm(
    request_data: schemas.DiveraTestAlarmRequest,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.DiveraAlarmResponse:
    """Send a setup test alarm (push only) to a single Divera member.

    Used from Settings to verify the Divera connection. Same gating as a real
    alarm minus the incident/training checks. Targets the chosen Divera user
    directly, so it works before any local personnel are linked.

    Goes through the AlarmProvider seam rather than calling the Divera client
    directly, so the one place that can refuse to alert (deployment role) covers
    the test button too — a test alarm is a real push to a real phone.
    """
    # The test button lives next to the access key, so say which key is missing.
    provider = await _require_alerting(db, (ErrorCode.DIVERA_NOT_CONFIGURED, ErrorMessages.DIVERA_NOT_CONFIGURED))

    name = request_data.name or "Testperson"
    foreign_id = f"kprueck-test-{request_data.divera_user_id}"

    # Same reason as the incident alarm above, including why it is `commit` and not `rollback`:
    # give the pooled connection back before a call that can take ~60 s to fail. Rarer than the
    # real thing — one operator pressing a button in Einstellungen rather than every board at
    # once — but the same shape, and a test alarm is precisely what somebody runs when Divera is
    # already misbehaving.
    await db.commit()

    try:
        result = await provider.send_alarm(
            external_ids=[str(request_data.divera_user_id)],
            title="KP-Rück Test",
            text="Testalarm – bitte ignorieren. Verifiziert die Divera-Anbindung.",
            foreign_id=foreign_id,
            channels=alerting.AlarmChannels(push=True),
        )
    except alerting.AlarmSendError as e:
        logger.error("Divera test alarm failed: %s", e)
        raise _send_failed(e) from e

    await _record_accepted_send(
        "test alarm",
        lambda record_db: log_action(
            db=record_db,
            action_type="divera_test_alarm",
            resource_type="settings",
            resource_id=None,
            user=current_user,
            changes={"divera_user_id": request_data.divera_user_id, "divera_alarm_id": result.provider_alarm_id},
            request=request,
        ),
    )

    return schemas.DiveraAlarmResponse(
        success=True,
        foreign_id=foreign_id,
        divera_alarm_id=result.provider_alarm_id if isinstance(result.provider_alarm_id, int) else None,
        sent=[
            schemas.DiveraAlarmRecipient(
                personnel_id=None,  # no local person — direct Divera target
                name=name,
                divera_user_id=request_data.divera_user_id,
            )
        ],
        count_recipients=result.count_recipients,
    )


async def _responses_summary(
    db: AsyncSession, emergencies: list[models.DiveraEmergency], event_id: UUID | None
) -> schemas.DiveraResponsesSummary:
    return schemas.DiveraResponsesSummary.model_validate(
        await divera_responses.summary_for(db, emergencies, event_id=event_id)
    )


@router.get(
    "/events/{event_id}/responses", response_model=schemas.DiveraResponsesSummary, responses=refusals({404: NO_EVENT})
)
async def get_event_divera_responses(
    event_id: UUID,
    current_user: CurrentEditor,
    db: AsyncSession = Depends(get_db),
) -> schemas.DiveraResponsesSummary:
    """Who answered «kommt» / «kommt nicht» on the alarms of this Ereignis, in Divera or KP Alarm, merged.

    What the Appell and the Personen-Leiste show as «Anrückend». Readable by every role that
    may check people in (editor, admin) – same as KP Front; a viewer gets 403. Read-only: an
    answer never checks anybody in. `available: false` when
    neither is configured or no alarm of this Ereignis has answers.
    """
    if await events_crud.get_event_by_id(db, event_id) is None:
        raise CodedHTTPException(404, ErrorCode.EVENT_NOT_FOUND, ErrorMessages.EVENT_NOT_FOUND)
    emergencies = await divera_responses.emergencies_for_event(db, event_id)
    return await _responses_summary(db, emergencies, event_id)


@router.get("/polling/status", response_model=schemas.DiveraPollingStatus)
async def get_polling_status(
    current_user: CurrentUser,
) -> schemas.DiveraPollingStatus:
    """
    Get Divera polling status.

    Returns information about the polling fallback mechanism:
    - Whether polling is configured (access key set)
    - Whether polling is currently active (it runs from boot whenever it is configured)
    - Last poll time
    - Poll and error counts
    """
    return schemas.DiveraPollingStatus.model_validate(divera_poller.stats)
