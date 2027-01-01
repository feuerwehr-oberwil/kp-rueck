"""The fixed check-in poster: an admin makes it, a phone that scans it checks one person in.

What the link may do and why it shows no names: `services/checkin_poster.py`.
"""

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request, Security
from sqlalchemy.ext.asyncio import AsyncSession

from .. import schemas
from ..auth.dependencies import CurrentAdmin
from ..auth.schemes import link_token
from ..config import settings
from ..database import get_db
from ..middleware.rate_limit import RateLimits, limiter
from ..services import checkin_poster
from ..services.audit import log_action
from ..services.tokens import poster_id_of
from ..utils.answers import DEMO_OFF, LINK_ENDED, refusals
from ..utils.errors import ErrorMessages
from ..websocket_manager import broadcast_personnel_update

router = APIRouter(prefix="/check-in-poster", tags=["personnel-checkin"])


def _poster_key(request: Request) -> str:
    """The rate-limit bucket of one poster, from the verified id: slowapi logs the key, and junk
    tokens must not mint buckets."""
    token = request.query_params.get("token", "")
    return f"checkin-poster:{poster_id_of(token) if len(token) <= 2048 else None}"


@router.get("", response_model=schemas.CheckInPoster | None)
async def get_poster(current_user: CurrentAdmin, db: AsyncSession = Depends(get_db)) -> schemas.CheckInPoster | None:
    """The poster that is valid now, or null (admin only)."""
    poster = await checkin_poster.current(db)
    if poster is None or settings.demo_mode:
        return None
    return schemas.CheckInPoster(link=checkin_poster.link_of(poster), created_at=poster.updated_at)


@router.post("", response_model=schemas.CheckInPoster, responses=refusals({403: DEMO_OFF}))
async def replace_poster(
    request: Request, current_user: CurrentAdmin, db: AsyncSession = Depends(get_db)
) -> schemas.CheckInPoster:
    """Make the poster, or a new one in its place: the old QR ends with this request (admin only)."""
    if settings.demo_mode:
        raise HTTPException(status_code=403, detail="Der Check-in-Aushang ist im Demo-Modus nicht verfügbar")
    replaced = await checkin_poster.current(db) is not None
    poster = await checkin_poster.replace(db, current_user.id)
    await log_action(
        db=db,
        action_type="update" if replaced else "create",
        resource_type="checkin_poster",
        resource_id=None,
        user=current_user,
        changes={"replaced": replaced},
        request=request,
    )
    return schemas.CheckInPoster(link=checkin_poster.link_of(poster), created_at=poster.updated_at)


@router.get(
    "/open",
    response_model=schemas.CheckInPosterState,
    dependencies=[Security(link_token)],
    responses=refusals({401: LINK_ENDED}),
)
@limiter.limit(RateLimits.CHECKIN_POSTER_STATE)
async def poster_state(
    request: Request,
    token: str = Query(..., max_length=2048, description="The poster's token"),
    db: AsyncSession = Depends(get_db),
) -> schemas.CheckInPosterState:
    """Is a real Ereignis open? Names them only where the person has to choose between several."""
    if not await checkin_poster.is_valid(db, token):
        raise HTTPException(status_code=401, detail=ErrorMessages.LINK_INVALID)
    events = await checkin_poster.open_events(db)
    return schemas.CheckInPosterState(
        open=bool(events),
        choices=[schemas.CheckInPosterChoice(id=e.id, name=e.name) for e in events] if len(events) > 1 else [],
    )


@router.post(
    "/in",
    response_model=schemas.CheckInPosterDone,
    dependencies=[Security(link_token)],
    responses=refusals(
        {401: LINK_ENDED, 409: "No real Ereignis is open, one must be chosen, or the KP must answer for this name."}
    ),
)
# slowapi checks the innermost decorator first: the address, then the poster.
@limiter.limit(RateLimits.CHECKIN_POSTER_PER_POSTER, key_func=_poster_key)
@limiter.limit(RateLimits.CHECKIN_POSTER_PER_ADDRESS)
async def poster_check_in(
    body: schemas.CheckInPosterName,
    background_tasks: BackgroundTasks,
    request: Request,
    token: str = Query(..., max_length=2048, description="The poster's token"),
    db: AsyncSession = Depends(get_db),
) -> schemas.CheckInPosterDone:
    """Check in the person who typed their own full name. Somebody who already is gets the same answer."""
    if not await checkin_poster.is_valid(db, token, lock=True):
        raise HTTPException(status_code=401, detail=ErrorMessages.LINK_INVALID)
    person, event = await checkin_poster.check_in(db, name=body.name, event_id=body.event_id, request=request)
    background_tasks.add_task(
        broadcast_personnel_update,
        {"id": str(person.id), "name": person.name, "checked_in": True, "event_id": str(event.id)},
        "update",
    )
    return schemas.CheckInPosterDone(name=person.name, event_name=event.name)
