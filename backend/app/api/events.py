"""Event API endpoints."""

import logging
import uuid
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
from ..services import share_links
from ..services.audit import log_action
from ..services.tokens import LinkKind
from ..utils.answers import NO_EVENT, refusals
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

    # Batch load incident counts for all events in one query
    event_ids = [event.id for event in events]
    incident_counts = await crud.get_event_incident_counts_batch(db, event_ids)

    # Build event responses with incident counts
    event_responses = []
    for event in events:
        event_dict = {
            "id": event.id,
            "name": event.name,
            "training_flag": event.training_flag,
            "auto_attach_divera": event.auto_attach_divera,
            "created_at": event.created_at,
            "updated_at": event.updated_at,
            "archived_at": event.archived_at,
            "archived_by": _archived_by_for(event, current_user),
            "last_activity_at": event.last_activity_at,
            "incident_count": incident_counts.get(event.id, 0),
        }
        event_responses.append(schemas.EventResponse.model_validate(event_dict))

    return schemas.EventListResponse(events=event_responses, total=total)


def _archived_by_for(event: Event, user: User) -> str | None:
    """Who archived the Ereignis, for an editor or admin; a viewer (the signed-in wall) reads only
    that it is archived – the share links get the same (`api/viewer.py`)."""
    return event.archived_by if user.role in ("editor", "admin") else None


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

    incident_count = await crud.get_event_incident_count(db, event.id)
    event_dict = {
        "id": event.id,
        "name": event.name,
        "training_flag": event.training_flag,
        "auto_attach_divera": event.auto_attach_divera,
        "created_at": event.created_at,
        "updated_at": event.updated_at,
        "archived_at": event.archived_at,
        "archived_by": _archived_by_for(event, current_user),
        "last_activity_at": event.last_activity_at,
        "incident_count": incident_count,
    }

    return schemas.EventResponse.model_validate(event_dict)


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
    alone would let one caller fill the demo."""
    await refuse_past_login_cap(db)
    event = await crud.create_event(db, event_data, created_by=current_user.id)

    event_dict = {
        "id": event.id,
        "name": event.name,
        "training_flag": event.training_flag,
        "auto_attach_divera": event.auto_attach_divera,
        "created_at": event.created_at,
        "updated_at": event.updated_at,
        "archived_at": event.archived_at,
        "archived_by": event.archived_by,
        "last_activity_at": event.last_activity_at,
        "incident_count": 0,
    }

    return schemas.EventResponse.model_validate(event_dict)


@router.put("/{event_id}", response_model=schemas.EventResponse, responses=refusals({404: NO_EVENT}))
async def update_event(
    event_id: uuid.UUID,
    event_data: schemas.EventUpdate,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: CurrentEditor,
) -> schemas.EventResponse:
    """Update an event (editor only)."""
    event = await crud.update_event(db, event_id, event_data)
    if not event:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=ErrorMessages.EVENT_NOT_FOUND)

    incident_count = await crud.get_event_incident_count(db, event.id)
    event_dict = {
        "id": event.id,
        "name": event.name,
        "training_flag": event.training_flag,
        "auto_attach_divera": event.auto_attach_divera,
        "created_at": event.created_at,
        "updated_at": event.updated_at,
        "archived_at": event.archived_at,
        "archived_by": event.archived_by,
        "last_activity_at": event.last_activity_at,
        "incident_count": incident_count,
    }

    return schemas.EventResponse.model_validate(event_dict)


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

    incident_count = await crud.get_event_incident_count(db, event.id)
    event_dict = {
        "id": event.id,
        "name": event.name,
        "training_flag": event.training_flag,
        "auto_attach_divera": event.auto_attach_divera,
        "created_at": event.created_at,
        "updated_at": event.updated_at,
        "archived_at": event.archived_at,
        "archived_by": event.archived_by,
        "last_activity_at": event.last_activity_at,
        "incident_count": incident_count,
    }

    return schemas.EventResponse.model_validate(event_dict)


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

    incident_count = await crud.get_event_incident_count(db, event.id)
    event_dict = {
        "id": event.id,
        "name": event.name,
        "training_flag": event.training_flag,
        "auto_attach_divera": event.auto_attach_divera,
        "created_at": event.created_at,
        "updated_at": event.updated_at,
        "archived_at": event.archived_at,
        "archived_by": event.archived_by,
        "last_activity_at": event.last_activity_at,
        "incident_count": incident_count,
    }

    return schemas.EventResponse.model_validate(event_dict)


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
