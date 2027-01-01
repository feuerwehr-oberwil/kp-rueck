"""Personnel check-in API endpoints.

Every write here has **two doors** (plan 26 decision 11): the check-in link's token, which
is what a crew member's phone carries, and an editor session, which is what the board
carries. One handler, one CRUD call, one row — not a ``…-by-editor`` twin per route that
would have to be kept in step forever. The price is that an auth change can break the
phone, which is why the parity suite asserts the token door first.

``token`` and ``event_id`` are both optional and **exactly one** must be given. Both at
once is refused rather than resolved: that is the request shape where a stale token could
silently outvote the event the operator is looking at.
"""

import logging
import uuid
from datetime import datetime

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request, Security
from sqlalchemy.ext.asyncio import AsyncSession

from .. import schemas
from ..auth.dependencies import CurrentEditor, get_current_user
from ..auth.schemes import SessionToken, link_token
from ..crud import personnel_checkin as crud
from ..database import get_db
from ..middleware.rate_limit import RateLimits, limiter
from ..models import User
from ..services import share_links
from ..services.tokens import link_claims
from ..utils.answers import LINK_ENDED, NO_EVENT, refusals
from ..utils.error_codes import CodedHTTPException, DomainError, ErrorCode
from ..utils.errors import ErrorMessages
from ..websocket_manager import broadcast_personnel_update

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/personnel/check-in", tags=["personnel-checkin"])

# The reasons of these routes, for the API description.
_DOOR_SHUT = "The link is not valid any more, or nobody is signed in."
_READ_ONLY = "The account may only read."
_ONE_DOOR = "Send `token` or `event_id`, not both."
# What a guarded write answers when the record is not the one its surface showed (409).
_CHANGED = "Jemand hat diese Anwesenheit inzwischen geändert – nichts gespeichert."


def _changed() -> DomainError:
    """409 with the code a surface tells from every other refusal: it then shows the record as it is."""
    return DomainError(ErrorCode.ATTENDANCE_CHANGED, _CHANGED)


def _expected(guard: schemas.AttendanceGuard | None) -> list[tuple[datetime, datetime | None]] | None:
    """The guard's stints as the CRUD compares them; none without a guard."""
    return None if guard is None else [(stint.checked_in_at, stint.checked_out_at) for stint in guard.expected]


async def _resolve_event_and_actor(
    *,
    request: Request,
    token: str | None,
    event_id: uuid.UUID | None,
    access_token: str | None,
    db: AsyncSession,
    require_editor: bool = True,
) -> tuple[uuid.UUID, User | None]:
    """Open one of the two doors and return (event, who walked through it).

    A ``None`` user is the field door — the check-in link is anonymous by design, so a
    write through it genuinely has no identity to record. A user is the board.
    """
    if (token is None) == (event_id is None):
        raise HTTPException(
            status_code=422,
            detail="Entweder 'token' oder 'event_id' angeben, nicht beides.",
        )

    if token is not None or event_id is None:
        # `event_id is None` is unreachable — the XOR above already refused it — but it is
        # what narrows `event_id` for the type checker on the way out.
        resolved = await share_links.event_of(db, "checkin", token or "")
        if not resolved:
            raise HTTPException(status_code=401, detail=ErrorMessages.LINK_INVALID)
        return resolved, None

    user = await get_current_user(request, access_token, db)
    if require_editor and user.role not in ("editor", "admin"):
        raise HTTPException(status_code=403, detail="Bearbeiter-Berechtigung erforderlich")
    return event_id, user


@router.post("/generate-link", response_model=schemas.ShareLinkResponse, responses=refusals({404: NO_EVENT}))
async def generate_checkin_link(
    current_user: CurrentEditor,  # Editor only
    event_id: uuid.UUID = Query(..., description="Event ID for check-in"),
    db: AsyncSession = Depends(get_db),
) -> schemas.ShareLinkResponse:
    """
    Generate check-in link with QR code (editor only).

    Returns shareable link and QR code data scoped to a specific event.
    Place this button next to "Neuer Einsatz" in the UI.
    """
    token = await share_links.issue(db, "checkin", event_id)
    if token is None:
        raise HTTPException(status_code=404, detail=ErrorMessages.EVENT_NOT_FOUND)
    return schemas.ShareLinkResponse.for_link(token, f"/check-in?token={token}")


@router.get(
    "/list",
    response_model=schemas.CheckInListResponse,
    dependencies=[Security(link_token)],
    responses=refusals({401: _DOOR_SHUT, 403: _READ_ONLY, 404: NO_EVENT, 422: _ONE_DOOR}),
)
async def list_personnel_for_checkin(
    request: Request,
    token: str | None = Query(default=None, description="Access token from QR code"),
    event_id: uuid.UUID | None = Query(default=None, description="Event ID (board, requires a session)"),
    checked_in_only: bool = Query(default=False, description="Only show checked-in personnel"),
    include_unavailable: bool = Query(
        default=False, description="List unavailable personnel too (board roll-call shows them disabled)"
    ),
    access_token: SessionToken = None,
    db: AsyncSession = Depends(get_db),
) -> schemas.CheckInListResponse:
    """
    Get list of personnel for check-in interface with event information.

    Two doors: the check-in token (phone) or a logged-in session with an explicit
    `event_id` (board). Reading the roll-call is not an edit, so a viewer may do it.
    Unavailable personnel are hidden unless asked for.
    """
    resolved_event_id, actor = await _resolve_event_and_actor(
        request=request,
        token=token,
        event_id=event_id,
        access_token=access_token,
        db=db,
        require_editor=False,
    )

    # Get event information
    from ..crud import events as events_crud

    event = await events_crud.get_event_by_id(db, resolved_event_id)
    if not event:
        raise HTTPException(status_code=404, detail=ErrorMessages.EVENT_NOT_FOUND)

    personnel = await crud.get_available_personnel(
        db=db,
        event_id=resolved_event_id,
        include_checked_out=not checked_in_only,
        include_unavailable=include_unavailable,
    )

    response = schemas.CheckInListResponse(
        # Pydantic validates each PersonnelCheckInResponse into the narrower PersonnelListItem
        # by attribute (from_attributes=True); mypy cannot express that model-to-model coercion.
        personnel=personnel,  # type: ignore[arg-type]
        event_id=event.id,
        event_name=event.name,
    )
    if actor is None:
        # The check-in link shows nobody's earlier hours: those are the signed-in Appell's.
        for item in response.personnel:
            item.earlier_stints = []
    return response


def _origin(request: Request) -> str | None:
    """The tab that sent this write, as it named itself (`X-KP-Origin`): the push carries it, so
    that tab knows its own echo and reads nothing again. Any other screen reloads as for every
    push. Not an identity and never trusted: a wrong value only costs its sender a reload."""
    origin = request.headers.get("x-kp-origin")
    return origin[:64] if origin else None


def _push(
    background_tasks: BackgroundTasks, request: Request, person: schemas.PersonnelCheckInResponse, event_id: uuid.UUID
) -> None:
    """Tell every board, after the commit, that this person's attendance changed."""
    background_tasks.add_task(
        broadcast_personnel_update,
        {
            "id": str(person.id),
            "name": person.name,
            "role": person.role,
            "status": person.status,
            "checked_in": person.checked_in,
            "event_id": str(event_id),
            "origin": _origin(request),
        },
        "update",
    )


def _door_view(person: schemas.PersonnelCheckInResponse, actor: User | None) -> schemas.PersonnelCheckInResponse:
    """The answer as the door may see it: the check-in link (no actor) gets nobody's earlier
    hours – those are the signed-in Appell's (mock pick 16B)."""
    if actor is None and person.earlier_stints:
        return person.model_copy(update={"earlier_stints": []})
    return person


def _guest_link_key(request: Request) -> str:
    """The guest door's rate-limit bucket per LINK (Ereignis + generation), not per address: a
    station NATs every phone behind one address. Read from the verified claims, never the raw
    token – slowapi logs the key, and a raw key would let junk tokens mint buckets. Every
    unreadable token shares one bucket."""
    token = request.query_params.get("token", "")
    claims = link_claims(token, "checkin") if len(token) <= 2048 else None
    return f"checkin-guest:{claims.event_id}:{claims.generation}" if claims else "checkin-guest:invalid"


@router.post(
    "/guest",
    response_model=schemas.PersonnelCheckInResponse,
    dependencies=[Security(link_token)],
    responses=refusals(
        {401: LINK_ENDED, 404: NO_EVENT, 409: "The KP must answer for this person, or the Ereignis is archived."}
    ),
)
# slowapi checks the innermost decorator first: the address backstop, then the link.
@limiter.limit(RateLimits.CHECKIN_GUEST_PER_LINK, key_func=_guest_link_key)
@limiter.limit(RateLimits.CHECKIN_GUEST_PER_ADDRESS)
async def check_in_guest(
    guest: schemas.CheckInGuest,
    background_tasks: BackgroundTasks,
    request: Request,
    token: str = Query(..., description="Access token from the check-in link"),
    db: AsyncSession = Depends(get_db),
) -> schemas.PersonnelCheckInResponse:
    """«‹Name› als Gast einchecken» – somebody at the door who is not on the list.

    The link's door only (no editor twin on this route: the board adds a guest with
    `POST /api/personnel/` + `guest_event_id`, then checks them in). A name that is
    already listed at this Ereignis checks that person in instead of making a second one;
    a name the door cannot settle (two people of that name, somebody unavailable, the
    Ereignis's guest limit) is a 409 `checkin_guest_ask_kp`. Rate-limited per link, with a
    looser per-address backstop. The link is checked under a share lock on the Ereignis row
    (`share_links.event_of(lock=True)`), so a revoke or a delete cannot slip in before the write.
    """
    event_id = await share_links.event_of(db, "checkin", token, lock=True)
    if not event_id:
        raise HTTPException(status_code=401, detail=ErrorMessages.LINK_INVALID)

    try:
        person, created = await crud.check_in_guest(db=db, event_id=event_id, name=guest.name, request=request)
    except crud.GuestCheckInRefusedError as e:
        logger.info("Guest check-in refused: %s", e.reason)
        raise CodedHTTPException(
            status_code=409, code=ErrorCode.CHECKIN_GUEST_ASK_KP, detail="Bitte beim KP melden."
        ) from None

    background_tasks.add_task(
        broadcast_personnel_update,
        {
            "id": str(person.id),
            "name": person.name,
            "role": person.role,
            "status": person.status,
            "checked_in": person.checked_in,
            "event_id": str(event_id),
        },
        "create" if created else "update",
    )

    return _door_view(person, None)


@router.post(
    "/{personnel_id}/in",
    response_model=schemas.PersonnelCheckInResponse,
    dependencies=[Security(link_token)],
    responses=refusals(
        {
            401: _DOOR_SHUT,
            403: _READ_ONLY,
            404: "The Ereignis or the person does not exist.",
            409: "The person is not available, the attendance changed meanwhile, or the Ereignis is archived.",
            422: _ONE_DOOR,
        }
    ),
)
async def check_in(
    personnel_id: uuid.UUID,
    background_tasks: BackgroundTasks,
    request: Request,
    token: str | None = Query(default=None, description="Access token from the check-in link"),
    event_id: uuid.UUID | None = Query(default=None, description="Event ID (board, requires an editor session)"),
    resume: datetime | None = Query(
        default=None,
        description=(
            "Board only: undo the check-out that answered this `checked_out_at` – the same stint"
            " continues (check-in time and plan kept). 409 when that departure is no longer there."
        ),
    ),
    from_start: bool = Query(
        default=False,
        description=(
            "Board only, the Appell's tick: a first arrival starts at the Ereignisbeginn, not at"
            " the clock. A return starts at the clock."
        ),
    ),
    guard: schemas.AttendanceGuard | None = None,
    access_token: SessionToken = None,
    db: AsyncSession = Depends(get_db),
) -> schemas.PersonnelCheckInResponse:
    """
    Check in a person (mark as present for the event).

    Either a valid check-in token or an editor session with `event_id`.
    `resume` (editor session only) takes back exactly that check-out instead of starting a
    new stint, or answers 409 when the person was checked in or out again meanwhile.
    `from_start` (editor session only) is the Appell's tick; every other door keeps its clock.
    A body with `expected` (editor session only) is the Appell's guard: 409 when the person's
    stints are not those any more.
    Broadcasts real-time update via WebSocket.
    """
    event_id, current_user = await _resolve_event_and_actor(
        request=request,
        token=token,
        event_id=event_id,
        access_token=access_token,
        db=db,
    )

    try:
        person = await crud.check_in_personnel(
            db=db,
            event_id=event_id,
            personnel_id=personnel_id,
            current_user=current_user,
            request=request,
            # The link has no «Auschecken» to take back; only the board resumes a stint.
            resume=resume if current_user is not None else None,
            from_event_start=from_start and current_user is not None,
            expected=_expected(guard) if current_user is not None else None,
        )
    except crud.CheckOutChangedError as e:
        raise _changed() from e

    if not person:
        raise HTTPException(status_code=404, detail=ErrorMessages.PERSONNEL_NOT_FOUND)

    _push(background_tasks, request, person, event_id)

    return _door_view(person, current_user)


@router.post(
    "/{personnel_id}/out",
    response_model=schemas.PersonnelCheckInResponse,
    dependencies=[Security(link_token)],
    responses=refusals(
        {
            401: _DOOR_SHUT,
            403: _READ_ONLY,
            404: "The Ereignis or the person does not exist.",
            409: "The person is still assigned, or the attendance changed meanwhile.",
            422: _ONE_DOOR,
        }
    ),
)
async def check_out(
    personnel_id: uuid.UUID,
    background_tasks: BackgroundTasks,
    request: Request,
    token: str | None = Query(default=None, description="Access token from the check-in link"),
    event_id: uuid.UUID | None = Query(default=None, description="Event ID (board, requires an editor session)"),
    only_if_free: bool = Query(
        default=False,
        description="Board: refuse (409) when an assignment or a function still binds the person",
    ),
    guard: schemas.AttendanceGuard | None = None,
    access_token: SessionToken = None,
    db: AsyncSession = Depends(get_db),
) -> schemas.PersonnelCheckInResponse:
    """
    Check out a person from the event (mark as left).

    Either a valid check-in token or an editor session with `event_id`.
    An assigned person is refused through the phone (it has no way to release the
    assignment) and allowed through the board, which warns first and leaves the
    assignment standing.
    `only_if_free` is the board's check-out without a question: 409 when the person is
    bound after all (its view was stale), so it can ask first.
    A body with `expected` (editor session only) is the Appell's guard: 409 when the person's
    stints are not those any more.
    Broadcasts real-time update via WebSocket.
    """
    event_id, current_user = await _resolve_event_and_actor(
        request=request,
        token=token,
        event_id=event_id,
        access_token=access_token,
        db=db,
    )

    try:
        person = await crud.check_out_personnel(
            db=db,
            event_id=event_id,
            personnel_id=personnel_id,
            current_user=current_user,
            request=request,
            allow_assigned=current_user is not None,
            refuse_bound=only_if_free,
            expected=_expected(guard) if current_user is not None else None,
        )
    except crud.CheckOutChangedError as e:
        raise _changed() from e

    if not person:
        raise HTTPException(status_code=404, detail=ErrorMessages.PERSONNEL_NOT_FOUND)

    _push(background_tasks, request, person, event_id)

    return _door_view(person, current_user)


@router.put(
    "/{personnel_id}/plan",
    response_model=schemas.PersonnelCheckInResponse,
    dependencies=[Security(link_token)],
    responses=refusals(
        {
            400: "The time is not possible.",
            401: _DOOR_SHUT,
            403: _READ_ONLY,
            404: "The Ereignis or the person does not exist.",
            409: "The person is not available, or the plan changed meanwhile.",
            422: _ONE_DOOR,
        }
    ),
)
async def set_plan(
    personnel_id: uuid.UUID,
    plan: schemas.AttendancePlanUpdate,
    background_tasks: BackgroundTasks,
    request: Request,
    token: str | None = Query(default=None, description="Access token from the check-in link"),
    event_id: uuid.UUID | None = Query(default=None, description="Event ID (board, requires an editor session)"),
    access_token: SessionToken = None,
    db: AsyncSession = Depends(get_db),
) -> schemas.PersonnelCheckInResponse:
    """«kommt um» / «geht um» – the Appell's time chip, or the person on the check-in link.

    Two doors like check-in: the link's token (somebody giving their own «bis 22:00» at the
    door) or an editor session with `event_id` (the KP, from a radio message). Only the
    fields sent change; null clears one. `expected` is the Appell's guard: 409 when the plan is
    not that one any more. Broadcasts the same `personnel_update` as a tick,
    so the Appell and the pickers show the new time without a reload.
    """
    event_id, current_user = await _resolve_event_and_actor(
        request=request,
        token=token,
        event_id=event_id,
        access_token=access_token,
        db=db,
    )

    try:
        person = await crud.set_attendance_plan(
            db=db,
            event_id=event_id,
            personnel_id=personnel_id,
            plan=plan,
            current_user=current_user,
            request=request,
        )
    except crud.CheckOutChangedError as e:
        raise _changed() from e

    if not person:
        raise HTTPException(status_code=404, detail=ErrorMessages.PERSONNEL_NOT_FOUND)

    _push(background_tasks, request, person, event_id)

    return _door_view(person, current_user)


@router.put(
    "/{personnel_id}/times",
    response_model=schemas.PersonnelCheckInResponse,
    responses=refusals(
        {
            400: "The times overlap, run backwards, lie in the future or after the Ereignisende.",
            404: "The Ereignis or the person does not exist.",
            409: "The attendance changed meanwhile, the person is not available, or the Ereignis is archived.",
        }
    ),
)
async def correct_times(
    personnel_id: uuid.UUID,
    update: schemas.AttendanceTimesUpdate,
    current_user: CurrentEditor,  # Board only – the record belongs to whoever keeps it
    background_tasks: BackgroundTasks,
    request: Request,
    event_id: uuid.UUID = Query(..., description="Event whose attendance is corrected"),
    db: AsyncSession = Depends(get_db),
) -> schemas.PersonnelCheckInResponse:
    """Write when a person came and went – the Appell's sheet, its undo and its redo.

    Takes every stint, oldest first: a corrected time, a «Bis» on the stint that still runs (the
    person is «gegangen» at it), an end opened again, a stint added or taken away, or none at
    all. Lands only while the record is still `expected`. Broadcasts the same `personnel_update`
    as a tick.
    """
    try:
        person = await crud.correct_attendance_times(
            db=db,
            event_id=event_id,
            personnel_id=personnel_id,
            update=update,
            current_user=current_user,
            request=request,
        )
    except crud.CheckOutChangedError as e:
        raise _changed() from e
    if not person:
        raise HTTPException(status_code=404, detail=ErrorMessages.PERSONNEL_NOT_FOUND)

    _push(background_tasks, request, person, event_id)
    return person


@router.put(
    "/event/{event_id}/times",
    response_model=schemas.AttendanceTimesBulkResult,
    responses=refusals({409: "The Ereignis is archived and a stint would be opened."}),
)
async def correct_times_of_many(
    event_id: uuid.UUID,
    update: schemas.AttendanceTimesBulk,
    current_user: CurrentEditor,
    background_tasks: BackgroundTasks,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> schemas.AttendanceTimesBulkResult:
    """The stints of several people in one step – the Appell takes «Alle auschecken» back with it.

    Each person's write lands only while their record is still their `expected`; the others are
    left alone and come back in `skipped`. One broadcast for the whole step.
    """
    result = await crud.correct_attendance_times_of_many(
        db, event_id=event_id, people=update.people, current_user=current_user, request=request
    )
    if result.written:
        background_tasks.add_task(
            broadcast_personnel_update,
            {"event_id": str(event_id), "corrected": len(result.written), "origin": _origin(request)},
            "update",
        )
    return result


@router.post("/event/{event_id}/out-all", response_model=list[schemas.PersonnelCheckInResponse])
async def check_out_all(
    event_id: uuid.UUID,
    current_user: CurrentEditor,
    request: Request,
    background_tasks: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
) -> list[schemas.PersonnelCheckInResponse]:
    """
    Send everyone still present at this Ereignis home ("Alle abmelden").

    Board only, deliberately: the phone is a self-report and nobody checks thirty-four
    other people out from it. That asymmetry is the direction the parity rule does not
    police — a route with no field twin is fine, a *field* route with no board twin is
    the hole this plan closes.

    Already-departed rows keep their own departure time, nobody gains a row they never
    had, and no assignment is released.

    Answers exactly the people it checked out, as they are now. Before the sweep each had the
    same stints with the last one still open – the Appell builds its undo from this answer,
    not from the list it shows.
    """
    checked_out = await crud.check_out_all_personnel(
        db=db,
        event_id=event_id,
        current_user=current_user,
        request=request,
    )

    if checked_out:
        # One broadcast for the whole sweep rather than 34 — every listener reacts by
        # refetching anyway, and a burst would just make them do it 34 times.
        background_tasks.add_task(
            broadcast_personnel_update,
            {"event_id": str(event_id), "checked_out": len(checked_out), "origin": _origin(request)},
            "update",
        )

    return checked_out


@router.get(
    "/stats",
    response_model=schemas.CheckInStats,
    dependencies=[Security(link_token)],
    responses=refusals({401: _DOOR_SHUT, 403: _READ_ONLY, 422: _ONE_DOOR}),
)
async def get_checkin_stats(
    request: Request,
    token: str | None = Query(default=None, description="Access token from the check-in link"),
    event_id: uuid.UUID | None = Query(default=None, description="Event ID (board, requires a session)"),
    access_token: SessionToken = None,
    db: AsyncSession = Depends(get_db),
) -> dict[str, int]:
    """
    Get check-in statistics for the event.

    Either a valid check-in token or a session with `event_id`.

    `left` is the third number the board's roll-call header needs: people who came and
    then went, which is not the same fact as never having come. `checked_out` is kept
    as it was — "not currently present" — so the phone's reading of it does not move.
    """
    resolved_event_id, _user = await _resolve_event_and_actor(
        request=request,
        token=token,
        event_id=event_id,
        access_token=access_token,
        db=db,
        require_editor=False,
    )

    all_personnel = await crud.get_available_personnel(db, event_id=resolved_event_id, include_checked_out=True)
    checked_in = [p for p in all_personnel if p.checked_in]
    left = [p for p in all_personnel if not p.checked_in and p.checked_out_at is not None]

    return {
        "total_available": len(all_personnel),
        "checked_in": len(checked_in),
        "checked_out": len(all_personnel) - len(checked_in),
        "left": len(left),
    }
