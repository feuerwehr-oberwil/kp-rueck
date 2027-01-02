"""Event API endpoints."""

import logging
import uuid
from collections.abc import Sequence
from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import schemas
from ..auth.dependencies import CurrentAdmin, CurrentEditor, CurrentUser
from ..config import settings
from ..crud import events as crud
from ..crud import feld as feld_crud
from ..crud import personnel_checkin as checkin_crud
from ..database import after_commit, get_db
from ..demo_scope import refuse_past_login_cap
from ..environment import ROLE_STANDBY, deployment_role
from ..middleware.rate_limit import RateLimits, limiter
from ..models import Event, EventLead, User
from ..services import alarm_event, kp_front_link, share_links
from ..services.audit import log_action
from ..services.tokens import LinkKind
from ..utils.answers import NO_EVENT, refusals
from ..utils.error_codes import CodedHTTPException, ErrorCode
from ..utils.errors import ErrorMessages
from ..websocket_manager import broadcast_event_update, broadcast_personnel_update

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/events", tags=["events"])


@router.get("/", response_model=schemas.EventListResponse)
async def list_events(
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentUser,
    include_archived: bool = False,
    skip: int = Query(default=0, ge=0),
    limit: int = Query(default=100, ge=1, le=500),
) -> schemas.EventListResponse:
    """
    List all events (excluding archived by default), the most recently active first.

    ``total`` counts every event the filter matches, not only this page: the Ereignis list
    asks for the 500 most recent in one request and says when there are more.

    Args:
        include_archived: Include archived events in results
        skip: Pagination offset
        limit: Max number of results (max 500)
    """
    events = await crud.get_events(db, include_archived=include_archived, skip=skip, limit=limit)
    total = await crud.count_events(db, include_archived=include_archived)

    return schemas.EventListResponse(events=await _event_responses(db, events, current_user), total=total)


async def _event_responses(db: AsyncSession, events: Sequence[Event], user: User) -> list[schemas.EventResponse]:
    """The Ereignisse as this login reads them, with the counts of their boards and their last activity (three queries in all)."""
    ids = [event.id for event in events]
    incident_counts = await crud.get_event_incident_counts_batch(db, ids)
    alarm_counts = await crud.get_event_alarm_counts_batch(db, ids)
    active_at = await crud.get_event_active_at_batch(db, ids)
    return [
        schemas.EventResponse.model_validate(event)
        .model_copy(
            update={
                "incident_count": incident_counts.get(event.id, 0),
                "alarm_count": alarm_counts.get(event.id, 0),
                "last_activity_at": active_at.get(event.id, event.last_activity_at),
            }
        )
        # A viewer (the signed-in wall) reads only that it is archived, as a share link does.
        .for_reader(staff=user.role in ("editor", "admin"))
        for event in events
    ]


@router.get("/takeable-alarms", response_model=list[schemas.TakeableAlarms])
async def list_takeable_alarms(
    db: Annotated[AsyncSession, Depends(get_db)], current_user: CurrentEditor
) -> list[schemas.TakeableAlarms]:
    """The fresh alarms a new Ereignis may take along (`take_alarms` of the create), per Ereignis
    they stand on. Only alarms whose Einsatz nobody has worked on."""
    return await alarm_event.takeable_alarms(db)


@router.get("/{event_id}", response_model=schemas.EventResponse, responses=refusals({404: NO_EVENT}))
async def get_event(
    event_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentUser,
) -> schemas.EventResponse:
    """Get a single event by ID."""
    event = await crud.get_event_by_id(db, event_id)
    if not event:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ErrorMessages.EVENT_NOT_FOUND)

    return (await _event_responses(db, [event], current_user))[0]


@router.get("/{event_id}/restliste", response_model=schemas.EventRestliste, responses=refusals({404: NO_EVENT}))
async def get_event_restliste(
    event_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentUser,
) -> schemas.EventRestliste:
    """What is still open in this Ereignis (§6, V-8).

    Three counts — Schadenplätze without a rapport, units still on site, Trupps
    waiting for a pickup — each carrying the incidents behind it, because the
    count is only the way in. This is where somebody at 02:00 finds the gaps;
    nobody clicks twenty-three cards individually. It is the operational
    counterpart of there being no acceptance step (decision 10).
    """
    event = await crud.get_event_by_id(db, event_id)
    if not event:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ErrorMessages.EVENT_NOT_FOUND)
    return schemas.EventRestliste(**await feld_crud.event_restliste(db, event_id))


@router.post(
    "/",
    response_model=schemas.EventResponse,
    status_code=status.HTTP_201_CREATED,
    responses=refusals({409: "A visitor of the public demo has their number of Ereignisse."}),
)
@limiter.limit(RateLimits.DEMO_EVENT, exempt_when=lambda: not settings.demo_mode)
async def create_event(
    request: Request,
    event_data: schemas.EventCreate,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,  # Only editors can create
) -> schemas.EventResponse:
    """Create a new event (editor only), including the automatic Standard-Aufträge.

    In the public demo a visitor owns a few Ereignisse at most (409, `demo_scope`), and an
    address makes only so many per hour: every login is a new visitor, so the count per login
    alone would let one caller fill the demo.

    `take_alarms` moves alarms here with their Einsatz. One that somebody has started on or moved
    meanwhile stays where it is: `alarm_count` of the answer says how many came."""
    await refuse_past_login_cap(db)
    # Their locks come before the ones of a new Ereignis (crud/locking.py).
    alarm_ids = [] if event_data.training_flag else await alarm_event.lock_takeable(db, event_data.take_alarms)
    event = await crud.create_event(db, event_data, created_by=current_user.id)
    await alarm_event.take_alarms(db, event, alarm_ids, user=current_user, request=request)
    after_commit(db, broadcast_event_update, event.id)

    return (await _event_responses(db, [event], current_user))[0]


@router.put(
    "/{event_id}",
    response_model=schemas.EventResponse,
    responses=refusals({404: NO_EVENT, 422: "The Einsatzende is earlier than the Ereignis began."}),
)
async def update_event(
    event_id: uuid.UUID,
    event_data: schemas.EventUpdate,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.EventResponse:
    """Update an event (editor only). An Einsatzende before the Ereignis began is refused (422)."""
    current = await crud.get_event_by_id(db, event_id)
    if not current:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ErrorMessages.EVENT_NOT_FOUND)
    if event_data.einsatzende is not None and event_data.einsatzende < current.created_at:
        raise CodedHTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            ErrorCode.EINSATZENDE_BEFORE_BEGIN,
            "Das Einsatzende liegt vor dem Beginn des Ereignisses",
        )
    if event_data.training_flag:
        await kp_front_link.becomes_exercise(db, event_id)
    event = await crud.update_event(db, event_id, event_data)
    if not event:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ErrorMessages.EVENT_NOT_FOUND)
    # Also what keeps an Ereignis that an alarm opened: somebody was here (services/alarm_event.py).
    await log_action(
        db=db,
        action_type="update",
        resource_type="event",
        resource_id=event_id,
        user=current_user,
        changes=event_data.model_dump(mode="json", exclude_unset=True),
        request=request,
    )
    # A new name and a closed start panel show on the other screens.
    after_commit(db, broadcast_event_update, event.id)

    return (await _event_responses(db, [event], current_user))[0]


@router.post(
    "/{event_id}/archive",
    response_model=schemas.EventResponse,
    responses=refusals({404: NO_EVENT, 409: "The Ereignis changed after the check that was sent."}),
)
async def archive_event(
    event_id: uuid.UUID,
    request: Request,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
    checkout_attendees: bool = Query(
        False,
        description="Also check out everyone still present; Abmeldezeit = archived_at (Ereignisende).",
    ),
    revision: str | None = Query(
        None,
        description="The Restliste `revision` the archive dialog showed. Changed since: 409 "
        "`event_archive_check_changed`, nothing archived.",
    ),
) -> schemas.EventResponse:
    """Archive an event (soft delete, editor only).

    ``checkout_attendees`` is the archive dialog's «automatisch abmelden»
    checkbox (field test 07.09.): a closed Ereignis with 19 people still
    «angemeldet» counts them as present forever. Idempotent like the archive
    itself — a re-archive finds nobody left to check out.
    """
    by = current_user.display_name.strip() or current_user.username
    event = await crud.archive_event(db, event_id, revision=revision, by=by)
    if not event:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ErrorMessages.EVENT_NOT_FOUND)
    # Every desk and phone still on it shows the archived strip at once (mock pick 14).
    after_commit(db, broadcast_event_update, event.id)

    if checkout_attendees:
        checked_out = await checkin_crud.check_out_all_personnel(
            db=db, event_id=event_id, current_user=current_user, request=request, at=event.archived_at
        )
        if checked_out:
            # One broadcast for the sweep, same as POST /event/{id}/out-all.
            background_tasks.add_task(
                broadcast_personnel_update,
                {"event_id": str(event_id), "checked_out": len(checked_out)},
                "update",
            )

    return (await _event_responses(db, [event], current_user))[0]


@router.post("/{event_id}/unarchive", response_model=schemas.EventResponse, responses=refusals({404: NO_EVENT}))
async def unarchive_event(
    event_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.EventResponse:
    """Unarchive an event (restore from archive, editor only)."""
    event = await crud.unarchive_event(db, event_id)
    if not event:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ErrorMessages.EVENT_NOT_FOUND)
    # The strip goes again wherever it stood.
    after_commit(db, broadcast_event_update, event.id)

    return (await _event_responses(db, [event], current_user))[0]


@router.post(
    "/{event_id}/share-links/{kind}/revoke",
    status_code=status.HTTP_204_NO_CONTENT,
    responses=refusals({404: NO_EVENT, 409: "The other system leads this Ereignis."}),
)
async def revoke_share_links(
    event_id: uuid.UUID,
    kind: LinkKind,
    request: Request,
    current_user: CurrentEditor,
    db: AsyncSession = Depends(get_db),
) -> None:
    """First half of «Link neu erzeugen»: end every link of one kind issued so far for this Ereignis.

    `kind` is `checkin`, `viewer` or `alarm`. Every such link stops working at once – a phone
    or a wall display that holds it gets «Link ungültig» on its next request. Generate a new
    link afterwards for the people who should keep their access. The other two kinds, the
    Feld poster and the Reko forms are untouched.

    With a standby box (docs/STANDBY.md): revoke on the system that leads the Ereignis. The
    other system follows with the next sync, and the higher generation always stands.
    """
    if deployment_role() == ROLE_STANDBY:
        # A mirrored Ereignis is not synced back from the box: a revoke here would answer 204
        # and never reach the hosted board, which is where its links are honoured.
        holder = await db.scalar(select(EventLead.holder).where(EventLead.event_id == event_id))
        if holder != "standby":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Dieses Ereignis wird auf KP Rück Online geführt. Den Link dort neu erzeugen.",
            )
    if not await share_links.revoke(db, kind, event_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ErrorMessages.EVENT_NOT_FOUND)
    await log_action(
        db=db,
        action_type="update",
        resource_type="event",
        resource_id=event_id,
        user=current_user,
        changes={"share_links_revoked": kind},
        request=request,
    )


@router.delete(
    "/{event_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    responses=refusals({404: NO_EVENT, 409: "The Ereignis is not archived, or the other system leads it."}),
)
async def delete_event(
    event_id: uuid.UUID,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentAdmin,
    request: Request,
) -> None:
    """
    Permanently delete an event (admin only – archiving stays with editors).

    Event must be archived first before it can be deleted. Not on the hosted board while a
    standby box leads it (docs/STANDBY.md): the box keeps working on it and would sync into an
    Ereignis that no longer exists. Archiving stays allowed – it removes nothing from the sync.
    """
    if deployment_role() != ROLE_STANDBY:
        holder = await db.scalar(select(EventLead.holder).where(EventLead.event_id == event_id))
        if holder == "standby":
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=ErrorMessages.EVENT_LED_OFFLINE)
    # On the demo the push goes to the Ereignis's visitor, read now: after the delete nobody owns it.
    owner = await db.scalar(select(Event.demo_session).where(Event.id == event_id)) if settings.demo_mode else None
    if not await crud.delete_event(db, event_id, current_user, request):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ErrorMessages.EVENT_NOT_FOUND)
    # A desk that still shows it reads it again, gets the 404 and lets the selection go.
    after_commit(db, broadcast_event_update, event_id, owner)

    return None
