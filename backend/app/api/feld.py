"""`/feld` — the login-less field surface (plan 25).

One global QR per Ereignis; everyone in the field finds themselves in a list and
sees exactly their own Schadenplätze. Phase 0 is the door only: the picker, the
list, and the Einsatzleiter briefing on every row. Nothing here writes.

**Authorization is two-step on every single endpoint** and neither step is
optional:

1. ``validate_feld_token`` turns the link's token into its claims, else 401.
   A ``checkin`` / ``viewer`` / ``alarm`` token does not open this door.
2. The event must hold something for the caller's personnel row, else 403. This
   is decision 4 ("visibility is only mine") and it lives in
   ``crud/feld/visibility.py``, not in the UI.

   Since plan 26 that is a **union of four sources** — an own assignment (active
   or already released), a Reko auftrag, a vehicle they drive while it is
   assigned, or the Magazin function where material is still out. A driver holds
   no personnel row at all, which is exactly why the old single-source rule
   could not see them.

   Some writes narrow it further: only a ``crew`` claim may file a
   Schadenplatz-Rapport, and only a ``crew`` claim may end the Einsatz or ask
   for an Abholung. That is enforced at the door via ``sources=``, not by
   hiding a section in the UI.

**Step 0, since plan 26: the Feld-Code.** The poster QR and the Einsatzzettel
carry a *link* token, which opens nothing at all. `POST /unlock` trades it plus
the Feld-Code for an *unlocked* token (good only for the picker), and
`POST /claim` trades that for a *bound* one when somebody names themselves. From
there the token carries a ``personnel_id`` the server enforces, so a device
cannot act as a colleague, and a ``claim_id`` so it can be logged out again —
a JWT is otherwise impossible to recall.

What none of this is: proof of identity. Somebody may still pick the wrong name
off the picker, and the accepted answer is that the brigade is trusted
(decision 2). What it *does* buy is that holding the link is no longer enough —
a forwarded URL, or a slip left in a vehicle for three weeks, is inert.

Privacy (§9): neither a token nor any owner field may be interpolated into a log
line here. The field surface is the first place kp-rueck touches citizen PII.
"""

import logging
import math
import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, Security, UploadFile
from fastapi.responses import FileResponse, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import schemas
from ..archive_scope import open_archive
from ..auth.dependencies import CurrentEditor, OptionalUser
from ..auth.schemes import link_token
from ..crud import events as events_crud
from ..crud import feld as crud
from ..crud import personnel_checkin as personnel_checkin_crud
from ..crud import planned_assignments as planned_crud
from ..crud.feld.melden import never_left_the_window
from ..crud.locking import lock_incident
from ..crud.repeats import already_sent
from ..database import after_commit, get_db
from ..demo_activity import visitor_seen
from ..demo_scope import release_scope
from ..middleware.rate_limit import RateLimits, get_client_identifier, limiter
from ..models import Event, Incident, IncidentGroup, Personnel, SchadenplatzReport
from ..services import duplicates, incident_display, incident_notes, notification_service
from ..services.audit import log_action
from ..services.board_cards import board_response
from ..services.duplicates import MergeRefusedError
from ..services.photo_storage import enforce_demo_photo_limits, photo_storage, uploaded_photo_prefix
from ..services.settings import (
    FELD_DRIVER_MESSAGE_CHIPS,
    FELD_MESSAGE_CHIPS,
    FIRESTATION_NAME,
    read,
    without_structured_chips,
)
from ..services.tokens import (
    FeldTokenClaims,
    generate_feld_token,
    generate_form_token,
    validate_feld_token,
)
from ..storable_body import StorableRoute
from ..utils.answers import EVENT_ARCHIVED, NO_EVENT, NO_INCIDENT, FeldDoorRefusal, photo_file, refusals
from ..utils.error_codes import CodedHTTPException, ErrorCode
from ..websocket_manager import broadcast_incident_update, broadcast_personnel_update

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/feld", tags=["feld"], route_class=StorableRoute)

# The reasons of these routes, for the API description.
_OTHER_PERSON = "The link is not of this person, or the person has nothing in this Ereignis."
_NOT_YOURS = "The link is not of this person, or the Einsatz is not theirs."

#: How long the poster link is good for. Named here rather than left to the
#: token default because the same number is printed on the paper — the date and
#: the token have to expire on the same day or the slip lies.
FELD_LINK_VALID_HOURS = 720  # 30 days


async def require_feld_token(
    token: str = Query(..., description="Access token from the generated /feld link"),
    db: AsyncSession = Depends(get_db),
    _scheme: Annotated[str | None, Security(link_token)] = None,
) -> FeldTokenClaims:
    """Step 1: the token must be a valid, unexpired `feld` token.

    Validate stored grants even on context/picker/exchange endpoints. Revoked
    credentials must not regain access through a weaker stage of the door. On its own only for
    signing out, which works after the end too; every other route asks `require_feld_claims`.
    """
    claims = validate_feld_token(token)
    if claims is None:
        raise CodedHTTPException(401, ErrorCode.FELD_TOKEN_INVALID, "Ungültiger oder abgelaufener Zugriffscode")
    if claims.personnel_id is not None and (
        claims.claim_id is None
        or not await crud.claim_is_live(db, claims.claim_id, claims.event_id, claims.personnel_id)
    ):
        raise CodedHTTPException(
            401, ErrorCode.FELD_DEVICE_SIGNED_OUT, "Dieses Gerät wurde abgemeldet. Bitte den Code neu eingeben."
        )
    if claims.unlock_id is not None and not await crud.unlock_is_live(db, claims.unlock_id, claims.event_id):
        raise CodedHTTPException(401, ErrorCode.FELD_CODE_REENTER, "Bitte den Code neu eingeben.")
    # The public demo: a phone on /feld is its visitor being here (app/demo_activity.py).
    visitor_seen(claims.event_id)
    return claims


async def require_feld_claims(
    claims: Annotated[FeldTokenClaims, Depends(require_feld_token)],
    db: AsyncSession = Depends(get_db),
) -> FeldTokenClaims:
    """Step 1, second half: the Ereignis still lets phones in (`crud/feld/access.py`)."""
    await crud.refuse_after_end(db, claims.event_id)
    return claims


FeldClaims = Annotated[FeldTokenClaims, Depends(require_feld_claims)]


async def _load_event(db: AsyncSession, event_id: uuid.UUID, *, lock: bool = False) -> Event:
    """The event the token names, or 404."""
    event = await crud.lock_event(db, event_id) if lock else await events_crud.get_event_by_id(db, event_id)
    if event is None:
        raise CodedHTTPException(404, ErrorCode.FELD_EVENT_NOT_FOUND, "Ereignis nicht gefunden")
    return event


async def require_feld_person(
    db: AsyncSession,
    claims: FeldTokenClaims,
    personnel_id: uuid.UUID,
    *,
    require_access: bool = True,
) -> Personnel:
    """Step 2, person-scoped: this event must hold something for this person.

    "Something" is the union of the four sources (`crud/feld/visibility.py`), not
    just a personal assignment — a driver and a Magazin person hold none and
    still belong here.

    A person-bound token may only ever act as its own person — same 403, so a
    personal link cannot be turned into an event-wide one by editing the id in
    the URL. An unknown personnel id gets that same 403 as a known-but-unassigned
    one: a public token must not become a way to probe which UUIDs exist.
    """
    # Since decision 18 the binding is mandatory, not optional: a token that
    # names no person may not act as one. An unbound token used to be able to
    # write as any crew in the event — that was the whole hole this closes.
    if not claims.unlocked or claims.personnel_id is None or claims.personnel_id != personnel_id:
        raise CodedHTTPException(
            403, ErrorCode.FELD_PERSON_NO_ACCESS, "Für diese Person ist in diesem Ereignis keine Einsatzstelle erfasst."
        )
    # The claim is the recall a JWT cannot do by itself: once the KP has pressed
    # "alle Geräte abmelden", this is where the revoked device finds out.
    if claims.claim_id is None or not await crud.claim_is_live(db, claims.claim_id, claims.event_id, personnel_id):
        raise CodedHTTPException(
            401, ErrorCode.FELD_DEVICE_SIGNED_OUT, "Dieses Gerät wurde abgemeldet. Bitte den Code neu eingeben."
        )
    # `require_access=False` for reading your OWN list. Since the binding became
    # mandatory this check adds nothing there — a bound token can only ask about
    # itself — and refusing it was actively harmful: a crew whose last
    # Schadenplatz was released got a 403 instead of an empty list, and the
    # phone's silent poll (which keeps its rows when a request fails, so a
    # cellar does not blank the page) then showed them a Schadenplatz they no
    # longer had any access to, indefinitely.
    if require_access and not await crud.person_has_event_access(db, claims.event_id, personnel_id):
        raise CodedHTTPException(
            403, ErrorCode.FELD_PERSON_NO_ACCESS, "Für diese Person ist in diesem Ereignis keine Einsatzstelle erfasst."
        )
    result = await db.execute(select(Personnel).where(Personnel.id == personnel_id))
    person = result.scalar_one_or_none()
    if person is None:
        # Only reachable if the personnel row vanished between the two queries.
        raise CodedHTTPException(
            403, ErrorCode.FELD_PERSON_NO_ACCESS, "Für diese Person ist in diesem Ereignis keine Einsatzstelle erfasst."
        )
    return person


@router.post("/generate-link", response_model=schemas.ShareLinkResponse)
async def generate_feld_link(
    current_user: CurrentEditor,  # Editor only
    event_id: uuid.UUID = Query(..., description="Event ID for the field surface"),
) -> schemas.ShareLinkResponse:
    """
    Generate the `/feld` link with QR code (editor only).

    One global link per Ereignis — no per-incident and no per-vehicle links.
    Long-lived (30 days), because it goes on a printed poster.

    ``valid_until`` rides along so the poster can print its own expiry date: a
    slip that stopped working looks exactly like one that still does, and the
    only place that difference can be shown is on the paper itself.
    """
    valid_until = datetime.now(UTC) + timedelta(hours=FELD_LINK_VALID_HOURS)
    token = generate_feld_token(event_id, expires_hours=FELD_LINK_VALID_HOURS)
    return schemas.ShareLinkResponse.for_link(token, f"/feld?token={token}", valid_until)


@router.get("/access", response_model=schemas.FeldAccessState, responses=refusals({404: NO_EVENT}))
async def get_feld_access(
    current_user: CurrentEditor,  # Editor only — the code is a credential
    event_id: uuid.UUID = Query(..., description="Event ID"),
    db: AsyncSession = Depends(get_db),
) -> schemas.FeldAccessState:
    """The Feld-Code and how many devices are using it (editor only)."""
    event = await _load_event(db, event_id)
    return schemas.FeldAccessState(
        code=event.feld_code,
        device_count=await crud.live_device_count(db, event.id),
    )


@router.post("/access/regenerate", response_model=schemas.FeldAccessState, responses=refusals({404: NO_EVENT}))
async def regenerate_feld_code(
    current_user: CurrentEditor,  # Editor only
    event_id: uuid.UUID = Query(..., description="Event ID"),
    db: AsyncSession = Depends(get_db),
) -> schemas.FeldAccessState:
    """A new code, for one that got around.

    **Nobody is logged out.** Devices already bound keep their token until the
    Ereignis ends; only new unlocks need the new digits. That is what makes this
    a cheap action — the expensive one is `/access/revoke-devices` below, and
    the two are kept apart precisely so the cheap one is not feared and the
    expensive one is not pressed by mistake (decision 30).
    """
    event = await _load_event(db, event_id)
    code = await crud.regenerate_code(db, event)
    return schemas.FeldAccessState(
        code=code,
        device_count=await crud.live_device_count(db, event.id),
    )


@router.post("/access/revoke-devices", response_model=schemas.FeldAccessState, responses=refusals({404: NO_EVENT}))
async def revoke_feld_devices(
    current_user: CurrentEditor,  # Editor only
    event_id: uuid.UUID = Query(..., description="Event ID"),
    db: AsyncSession = Depends(get_db),
) -> schemas.FeldAccessState:
    """The emergency brake: every bound device for this Ereignis is logged out.

    For a lost phone or a code that ended up somewhere public. Everyone in the
    field types the code again — including the crews currently standing at a
    Schadenplatz — so the UI states the device count before asking.
    """
    event = await _load_event(db, event_id)
    await crud.revoke_all_claims(db, event.id)
    return schemas.FeldAccessState(
        code=event.feld_code,
        device_count=await crud.live_device_count(db, event.id),
    )


@router.get("/context", response_model=schemas.FeldContextResponse, responses=refusals({404: NO_EVENT}))
@limiter.limit(RateLimits.FELD)
async def get_feld_context(
    request: Request,
    claims: FeldClaims,
    db: AsyncSession = Depends(get_db),
) -> schemas.FeldContextResponse:
    """The door's proof of place: station + Ereignis, with the LINK token alone.

    Rendered ABOVE the code prompt, so whoever scanned a poster in the rain can
    tell they reached the right brigade before typing anything. Deliberately
    thin — the roster and the work stay behind the code exchange below.
    """
    event = await _load_event(db, claims.event_id)
    return schemas.FeldContextResponse(
        event_name=event.name,
        training_flag=event.training_flag,
        station_name=await read(db, FIRESTATION_NAME),
        code_length=len(event.feld_code),
    )


@router.post(
    "/unlock",
    response_model=schemas.FeldUnlockResponse,
    responses=refusals({404: NO_EVENT})
    | refusals(
        {
            403: "The code is needed (`code_required`) or wrong (`wrong_code`), or the link was used already.",
            409: "The code has another number of digits (`code_length`).",
            429: "Too many wrong codes on this phone (`locked`) or in this Ereignis (`event_locked`).",
        },
        FeldDoorRefusal,
    ),
)
@limiter.limit(RateLimits.FELD_UNLOCK)
async def unlock_feld(
    request: Request,
    payload: schemas.FeldUnlockRequest,
    claims: FeldClaims,
    user: OptionalUser,
    db: AsyncSession = Depends(get_db),
) -> schemas.FeldUnlockResponse:
    """Step 2 of the door: trade the link token for an unlocked one.

    **An editor's Rück login counts instead of the code** (owner, 03.10.): a body without
    ``code`` is let in on the caller's session when that account is an editor or admin – the
    people who could read the code off the board anyway. The picker grant lets its holder
    write Meldungen into the Ereignis, which a viewer may not do, so a viewer session is
    treated like no session. No qualifying session (anonymous, expired, logged out, viewer) →
    403 ``code_required``, which is not a failed attempt: the phone then shows the code screen
    and a viewer can still type the code like anyone else. A body WITH a code always takes the
    code path, session or not.

    The exchange is server-side on purpose (decision 13). A screen that merely
    asked for the code before rendering would be bypassed by anyone who kept the
    URL — the point is that the *link* stops being sufficient.

    Returns a single-use, five-minute picker grant in the same response, because the only thing the caller
    can do next is find their own name, and a second round trip on a phone in
    the rain buys nothing.

    Rate limited hard: the limit counts every attempt, but a device unlocks once
    per Ereignis, so the ceiling only ever bites on repeated guessing.

    **The refusals are told apart in the body**, because the phone screen has to
    say something different for each: 409 ``code_length`` carries how many digits the code
    has (a code of another length is no try), 403 carries how many tries are left, 429
    carries the seconds to wait (`Retry-After` says the same, but a browser is
    only allowed to read that header cross-origin when CORS exposes it, and the
    split-origin deployments do not). A 429 with ``error: event_locked`` is the
    Ereignis-wide budget: every phone and address together guessed too often, so
    no new phone gets in with a code until the hour is over or the KP makes a new
    code – bound phones and the editor-session door above are untouched. An expired
    link token never reaches here — it is the 401 from ``require_feld_claims``.
    """
    if claims.unlocked or claims.personnel_id is not None or claims.claim_id is not None:
        raise CodedHTTPException(403, ErrorCode.FELD_REOPEN_QR, "Bitte den QR-Code erneut öffnen")
    # The link and the code are the door here, not a demo visitor's login (app/demo_scope.py):
    # the login only stands in for the code on an Ereignis of its own. Nor is a viewer's login.
    demo_login = release_scope(db)
    open_archive(db)
    event = await _load_event(db, claims.event_id, lock=True)

    def locked(wait: int) -> HTTPException:
        minutes = math.ceil(wait / 60)
        return HTTPException(
            status_code=429,
            detail={
                "error": "locked",
                "retry_after": wait,
                "message": f"Zu viele Fehlversuche. Bitte {minutes} {'Minute' if minutes == 1 else 'Minuten'} warten.",
            },
            headers={"Retry-After": str(wait)},
        )

    def event_locked(wait: int) -> HTTPException:
        return HTTPException(
            status_code=429,
            detail={
                "error": "event_locked",
                "retry_after": wait,
                "message": "Zu viele Fehlversuche bei diesem Ereignis. Neue Telefone sind gesperrt – bitte beim KP melden.",
            },
            headers={"Retry-After": str(wait)},
        )

    if payload.code is None:
        foreign = demo_login is not None and event.demo_session != demo_login
        if user is None or user.role not in ("editor", "admin") or foreign:
            raise HTTPException(
                status_code=403,
                detail={"error": "code_required", "message": "Bitte den Feld-Code eingeben"},
            )
        logger.info("Feld door for event %s opened on the session of %s (no code)", event.id, user.username)
        return await _unlocked_response(db, event, claims)

    # Counted per phone AND per address (crud/feld/access.py has the rule). The address is
    # whatever the rate limiter takes for the caller, so both agree on who is asking.
    subjects = crud.code_subjects(get_client_identifier(request), payload.device)
    # The Ereignis first: it is the lock the crew must hear about («bitte beim KP melden»), even
    # on a phone that is also waiting out its own. Before the code is compared, so the right code
    # is refused too – otherwise the guesser would still learn which one it was.
    closed = await crud.event_budget_wait_seconds(db, event)
    if closed:
        raise event_locked(closed)
    wait = await crud.code_wait_seconds(db, event.id, subjects)
    if wait:
        raise locked(wait)

    # A code of another length is no guess: it cannot match, and the length is no secret (GET
    # /context says it). It is a phone that waited at the door while the KP made a new code
    # («Neu» turns an older four into six). Answered with the length and not counted, so the
    # door redraws its boxes and the crew loses no try.
    if len(payload.code.strip()) != len(event.feld_code):
        raise HTTPException(
            status_code=409,
            detail={
                "error": "code_length",
                "code_length": len(event.feld_code),
                "message": f"Der Feld-Code hat {len(event.feld_code)} Ziffern",
            },
        )

    if not crud.code_matches(event, payload.code):
        wait, left = await crud.record_code_failure(db, event.id, subjects)
        closed = await crud.record_event_failure(db, event)
        if closed:
            logger.warning("Feld door for event %s refuses new phones: Ereignis-wide code budget spent", event.id)
            await notification_service.create_feld_code_budget_notification(db, event)
        # Committed here, not with the request: the counts (and the KP's notice) must survive
        # the 403/429 below, which rolls the request back.
        await db.commit()
        if closed:
            raise event_locked(closed)
        # The failure that fills the count answers "wait", not "wrong": the code the crew
        # types next is refused whatever it says, and telling them it was wrong would send
        # them looking for a better one.
        if wait:
            raise locked(wait)
        # No hint about length, no "close" — and deliberately the same shape of
        # answer whether the code was wrong or malformed.
        raise HTTPException(
            status_code=403,
            detail={"error": "wrong_code", "attempts_left": left, "message": "Falscher Code"},
        )

    # A correct code clears that phone's and that address's count: the crew that just fumbled
    # it twice must not be carrying that against the next phone on the same Wi-Fi.
    await crud.clear_code_failures(db, event.id, subjects)
    return await _unlocked_response(db, event, claims)


async def _unlocked_response(db: AsyncSession, event: Event, claims: FeldTokenClaims) -> schemas.FeldUnlockResponse:
    """The picker grant both doors of ``/unlock`` end in — code or session, the same thing."""
    personnel = await crud.get_feld_personnel_for_event(db, claims.event_id)
    unlock = await crud.create_unlock(db, event.id)
    return schemas.FeldUnlockResponse(
        token=generate_feld_token(
            claims.event_id, unlocked=True, unlock_id=unlock.id, expires_minutes=crud.FELD_UNLOCK_MINUTES
        ),
        personnel=[schemas.FeldPersonnel(**p) for p in personnel],
        event_id=event.id,
        event_name=event.name,
    )


@router.post(
    "/claim",
    response_model=schemas.FeldClaimResponse,
    responses=refusals({403: "The code comes first, or this person has nothing in this Ereignis.", 404: NO_EVENT}),
)
@limiter.limit(RateLimits.FELD)
async def claim_feld_person(
    request: Request,
    payload: schemas.FeldClaimRequest,
    claims: FeldClaims,
    db: AsyncSession = Depends(get_db),
) -> schemas.FeldClaimResponse:
    """Step 3: the device says who it is, and gets a token bound to that person.

    This is where decision 18 actually happens. From here the token carries a
    ``personnel_id`` the server enforces, so the device cannot act as a
    colleague — no delivery channel, no Divera, no phone numbers needed.

    The person must be someone this event holds something for; claiming an
    arbitrary UUID gets the same 403 as claiming a stranger, so the endpoint is
    not an oracle for which personnel ids exist.
    """
    if (
        not claims.unlocked
        or claims.personnel_id is not None
        or claims.claim_id is not None
        or claims.unlock_id is None
    ):
        raise CodedHTTPException(403, ErrorCode.FELD_CODE_FIRST, "Zuerst den Code eingeben")
    event = await _load_event(db, claims.event_id, lock=True)

    # Anybody on the roster may name themselves. Requiring work first refused
    # exactly the people the page now exists for — somebody who has just
    # arrived and wants to check in, and a Telefondienst who is assigned to
    # nothing by definition — and it did it with "Zugriff erforderlich", which
    # reads as a fault rather than as "nothing here yet". The person must exist;
    # the binding does the rest.
    person = await db.get(Personnel, payload.personnel_id)
    if person is None:
        raise CodedHTTPException(
            403, ErrorCode.FELD_PERSON_NO_ACCESS, "Für diese Person ist in diesem Ereignis keine Einsatzstelle erfasst."
        )

    if not await crud.consume_unlock(db, claims.unlock_id, event.id):
        raise CodedHTTPException(401, ErrorCode.FELD_CODE_REENTER, "Bitte den Code neu eingeben.")
    claim = await crud.create_claim(db, event.id, payload.personnel_id)
    return schemas.FeldClaimResponse(
        token=generate_feld_token(
            event.id,
            personnel_id=payload.personnel_id,
            unlocked=True,
            claim_id=claim.id,
        ),
        personnel_id=payload.personnel_id,
    )


@router.post(
    "/logout",
    status_code=204,
    response_class=Response,
    responses=refusals({403: "This device is not signed in."}),
)
@limiter.limit(RateLimits.FELD)
async def logout_feld(
    request: Request,
    claims: Annotated[FeldTokenClaims, Depends(require_feld_token)],
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Revoke this phone's credential before the browser forgets it."""
    if claims.personnel_id is None or claims.claim_id is None:
        raise CodedHTTPException(403, ErrorCode.FELD_DEVICE_NOT_SIGNED_IN, "Dieses Gerät ist nicht angemeldet")
    await crud.revoke_claim(db, claims.claim_id, claims.event_id, claims.personnel_id)
    return Response(status_code=204)


@router.get(
    "/personnel",
    response_model=schemas.FeldPersonnelListResponse,
    responses=refusals({403: "The code comes first.", 404: NO_EVENT}),
)
@limiter.limit(RateLimits.FELD)
async def list_feld_personnel(
    request: Request,
    claims: FeldClaims,
    db: AsyncSession = Depends(get_db),
) -> schemas.FeldPersonnelListResponse:
    """
    The person picker: everyone this event holds something for.

    Needs an **unlocked** token — the picker is the one thing the code buys you
    before you have named yourself, and handing it to a bare link token would
    give the whole roster back to anyone holding a forwarded URL.

    Deliberately not the roster of the brigade: a person the event holds nothing
    for has nothing to do here, and listing them would produce an empty page
    with no explanation instead of the "melde dich beim KP" sentence.

    Since plan 26 this includes drivers and Magazin people, who hold no
    assignment of their own and were therefore invisible to the old query.
    """
    if (
        not claims.unlocked
        or claims.personnel_id is not None
        or claims.claim_id is not None
        or claims.unlock_id is None
    ):
        raise CodedHTTPException(403, ErrorCode.FELD_CODE_FIRST, "Zuerst den Code eingeben")
    event = await _load_event(db, claims.event_id)
    personnel = await crud.get_feld_personnel_for_event(db, claims.event_id)

    return schemas.FeldPersonnelListResponse(
        personnel=[schemas.FeldPersonnel(**p) for p in personnel],
        event_id=event.id,
        event_name=event.name,
    )


async def _feld_planned(
    db: AsyncSession, event_id: uuid.UUID, personnel_id: uuid.UUID, home_city: str
) -> list[schemas.FeldPlanned]:
    """This person's Danach (owner pick 5C), in queue order, named the way the board names them."""
    views = [
        v
        for v in await planned_crud.list_for_event(db, event_id)
        if v.row.resource_type == "personnel" and v.row.resource_id == personnel_id
    ]
    out: list[schemas.FeldPlanned] = []
    for view in views:
        row = view.row
        if row.incident_id is not None:
            incident = await db.get(Incident, row.incident_id)
            if incident is None:
                continue
            place = incident_display.location_display(incident.location_address, home_city) or incident.title
            description = incident.description
        else:
            group = await db.get(IncidentGroup, row.incident_group_id)
            if group is None:
                continue
            place, description = group.name, None
        out.append(
            schemas.FeldPlanned(
                id=row.id,
                incident_id=row.incident_id,
                incident_group_id=row.incident_group_id,
                place=place,
                description=description,
                position=view.position,
                ready=view.ready,
            )
        )
    return out


@router.get(
    "/assignments/{personnel_id}",
    response_model=schemas.FeldAssignmentsResponse,
    responses=refusals({403: _OTHER_PERSON, 404: NO_EVENT}),
)
@limiter.limit(RateLimits.FELD)
async def get_feld_assignments(
    request: Request,
    personnel_id: uuid.UUID,
    claims: FeldClaims,
    db: AsyncSession = Depends(get_db),
) -> schemas.FeldAssignmentsResponse:
    """
    "Meine Einsatzstellen" — this person's Schadenplätze in this event.

    Each row carries the rapport state, the two field timestamps, and the
    Einsatzleiter of that incident (decision 22): the EL is briefed before any
    form opens, never enforced.
    """
    event = await _load_event(db, claims.event_id)
    person = await require_feld_person(db, claims, personnel_id, require_access=False)

    assignments = await crud.get_feld_assignments_for_personnel(db, claims.event_id, personnel_id)
    # «Material nötig» / «Verstärkung nötig» are structured buttons now (R13); a
    # station that still has them as chips would show each twice.
    chips = without_structured_chips(await read(db, FELD_MESSAGE_CHIPS))
    driver_chips = without_structured_chips(await read(db, FELD_DRIVER_MESSAGE_CHIPS))
    request_materials = await crud.request_material_names(db)
    attendance = await crud.own_attendance(db, event.id, personnel_id)
    functions = await crud.functions_for_personnel(db, event.id, personnel_id)
    # Only for somebody who actually drives — one extra query for a role most
    # people at an Ereignis do not hold.
    driver_vehicles = await crud.driver_vehicle_names(db, event.id, personnel_id) if "driver" in functions else []
    # One read for the whole list, next to the chips read that is already here.
    home_city = await incident_display.get_home_city(db)

    reports = await crud.own_reports(db, event.id, personnel_id)
    planned = await _feld_planned(db, event.id, personnel_id, home_city)
    notes = await incident_notes.notes_for_incidents(db, {a["incident_id"] for a in assignments})

    return schemas.FeldAssignmentsResponse(
        personnel_id=person.id,
        personnel_name=person.name,
        personnel_role=person.role,
        checked_in=bool(attendance and attendance.checked_in),
        planned_from=attendance.planned_from if attendance else None,
        planned_until=attendance.planned_until if attendance else None,
        functions=functions,
        driver_vehicles=driver_vehicles,
        event_id=event.id,
        event_name=event.name,
        event_started_at=event.created_at,
        assignments=[
            schemas.FeldAssignment(
                **a,
                notes=notes.get(a["incident_id"], []),
                location_display=incident_display.location_display(a.get("location_address"), home_city),
            )
            for a in assignments
        ],
        planned=planned,
        message_chips=chips,
        driver_message_chips=driver_chips,
        request_materials=request_materials,
        reports=[
            schemas.FeldOwnReport(
                **{k: v for k, v in report.items() if k != "merged_into_address"},
                location_display=incident_display.location_display(report.get("location_address"), home_city),
                merged_into_label=incident_display.location_display(report.get("merged_into_address"), home_city),
            )
            for report in reports
        ],
    )


@router.get(
    "/material",
    response_model=schemas.FeldMaterialResponse,
    responses=refusals({403: "The link is not of this person, or the person does not run the Magazin.", 404: NO_EVENT}),
)
@limiter.limit(RateLimits.FELD)
async def get_feld_material(
    request: Request,
    personnel_id: uuid.UUID,
    claims: FeldClaims,
    db: AsyncSession = Depends(get_db),
) -> schemas.FeldMaterialResponse:
    """Every material in the station and where it is — the Magazin's own view.

    **Gated on the role, not on an assignment.** Every other read on this door
    is "only what is yours"; this one is deliberately the whole inventory,
    because that is the job — a Materialwart who can only see the units that
    happen to hang off their own Schadenplätze cannot answer "wo ist die zweite
    Tauchpumpe?", which is the question they are actually asked. So the check is
    that the person holds `magazin` in this Ereignis; anyone else gets 403 and
    the phone never offers them the section.

    Nothing here names a person or a Melder — it is equipment and addresses the
    same crew can already read off their own rows.
    """
    event = await _load_event(db, claims.event_id)
    await require_feld_person(db, claims, personnel_id, require_access=False)

    functions = await crud.functions_for_personnel(db, event.id, personnel_id)
    if "magazin" not in functions:
        raise CodedHTTPException(
            403, ErrorCode.FELD_NOT_MAGAZIN, "Diese Person führt in diesem Ereignis nicht das Magazin."
        )

    items = await crud.material_overview(db, event.id)
    return schemas.FeldMaterialResponse(materials=[schemas.FeldMaterialItem(**item) for item in items])


# ============================================
# The four field actions (phase 1)
# ============================================
#
# All four run BOTH authorization steps and all four take `request: Request` —
# without that parameter slowapi's decorator silently does nothing, which on a
# public token-gated write path is the failure you never notice.
#
# None of them writes `incident_assignments`. That is asserted in the tests, not
# left to review: it is the boundary that keeps `/feld` out of the board's
# conflict model.


async def _authorized_incident(
    db: AsyncSession,
    claims: FeldTokenClaims,
    personnel_id: uuid.UUID,
    incident_id: uuid.UUID,
    *,
    sources: tuple[str, ...] | None = None,
) -> tuple[Incident, Personnel]:
    """Both steps at once, for the incident-scoped writes.

    The person check runs first so an unassigned caller gets the same 403
    whether or not the incident exists — a public token must not become a way to
    probe the board.

    ``sources`` restricts *which kind of claim* is good enough for this write.
    The Schadenplatz-Rapport passes ``RAPPORT_SOURCES``, so a driver or a Reko
    trupp is refused here and not merely shown a page without the form.
    """
    person = await require_feld_person(db, claims, personnel_id)
    incident = await crud.get_authorized_incident(db, claims.event_id, personnel_id, incident_id, sources=sources)
    if incident is None:
        raise CodedHTTPException(
            403, ErrorCode.FELD_INCIDENT_NOT_ASSIGNED, "Diese Einsatzstelle ist dir nicht zugewiesen."
        )
    return incident, person


def _actor(person: Personnel) -> crud.FieldActor:
    """A `/feld` write is always a field write — never a user (decision 28)."""
    return crud.FieldActor(personnel_id=person.id, personnel_name=person.name)


@router.post(
    "/incidents/{incident_id}/arrived",
    response_model=schemas.FieldReportState,
    responses=refusals({403: _NOT_YOURS, 409: EVENT_ARCHIVED}),
)
@limiter.limit(RateLimits.FELD)
async def report_arrived(
    request: Request,
    incident_id: uuid.UUID,
    claims: FeldClaims,
    personnel_id: uuid.UUID = Query(..., description="Who is reporting"),
    db: AsyncSession = Depends(get_db),
) -> schemas.FieldReportState:
    """
    "Angekommen" — the crew is at the Schadenplatz.

    Upserts the Schadenplatz-Rapport row (that is why `is_draft` defaults to
    True: a row exists long before any form does), stamps `arrived_at`, and
    **moves the card to EINSATZ** (sweep 27 §P3.3 — the board follows the field
    instead of asking; strictly forward, see `crud/feld/reports._auto_move`).

    **Idempotent.** A second tap does nothing — a crew re-opening the page and
    hitting the big button again must not move a timestamp the KP has acted on.
    """
    incident, person = await _authorized_incident(db, claims, personnel_id, incident_id, sources=crud.ARRIVAL_SOURCES)
    await crud.record_arrival(
        db,
        incident,
        actor=_actor(person),
        at=datetime.now(UTC),
        only_if_unset=True,
        request=request,
    )
    return schemas.FieldReportState(**await crud.field_report_state(db, incident))


@router.post(
    "/incidents/{incident_id}/complete",
    response_model=schemas.FieldReportState,
    responses=refusals({403: _NOT_YOURS, 409: EVENT_ARCHIVED}),
)
@limiter.limit(RateLimits.FELD)
async def report_field_complete(
    request: Request,
    incident_id: uuid.UUID,
    claims: FeldClaims,
    personnel_id: uuid.UUID = Query(..., description="Who is reporting"),
    db: AsyncSession = Depends(get_db),
) -> schemas.FieldReportState:
    """
    "Einsatz beendet" — the crew has finished here.

    Stamps `field_complete_reported_at` + `field_complete_reported_by` and
    **moves the card to BEENDET / RÜCKFAHRT** (sweep 27 §P3.3) — that column IS
    the state the crew just described. `complete` stays the operator's alone:
    closing a Schadenplatz runs the release cascade and the material gate.

    The client asks the Abholung follow-up ("Kommt ihr selbst zurück?")
    immediately afterwards and sends the answer to `/pickup` — deliberately a
    second call, so the *beendet* report reaches the KP even if the crew walks
    away from the question.
    """
    incident, person = await _authorized_incident(db, claims, personnel_id, incident_id, sources=crud.WORK_SOURCES)
    await crud.record_field_complete(
        db,
        incident,
        actor=_actor(person),
        at=datetime.now(UTC),
        only_if_unset=True,
        request=request,
    )
    return schemas.FieldReportState(**await crud.field_report_state(db, incident))


@router.post(
    "/incidents/{incident_id}/pickup",
    response_model=schemas.FieldReportState,
    responses=refusals({403: _NOT_YOURS, 409: EVENT_ARCHIVED}),
)
@limiter.limit(RateLimits.FELD)
async def report_pickup(
    request: Request,
    incident_id: uuid.UUID,
    payload: schemas.FeldPickupRequest,
    claims: FeldClaims,
    personnel_id: uuid.UUID = Query(..., description="Who is reporting"),
    db: AsyncSession = Depends(get_db),
) -> schemas.FieldReportState:
    """
    "Abholung nötig" / "abgeholt" (decision 24).

    `needed=true` is the *"Wir müssen abgeholt werden"* half of the follow-up
    that "Einsatz beendet" asks; `needed=false` is *"Wir fahren selbst"* and,
    later, the crew tapping *abgeholt*.

    Not a status: a Schadenplatz can be finished and still have three people
    standing in the rain, which is precisely why the flag outlives the card
    moving to `complete`.
    """
    incident, person = await _authorized_incident(db, claims, personnel_id, incident_id, sources=crud.WORK_SOURCES)
    await crud.record_pickup(
        db,
        incident,
        actor=_actor(person),
        needed=payload.needed,
        note=payload.note,
        request=request,
    )
    return schemas.FieldReportState(**await crud.field_report_state(db, incident))


# Both attendance answers leave out `earlier_stints`: a device names itself from the roster with the
# shared code, so the earlier «von – bis» stay with the signed-in Appell (Sol review, #502).
@router.post(
    "/attendance/{personnel_id}",
    response_model=schemas.PersonnelCheckInResponse,
    response_model_exclude={"earlier_stints"},
    responses=refusals(
        {
            403: _OTHER_PERSON,
            404: "The Ereignis or the person does not exist.",
            409: "The person is still assigned or not available, or the Ereignis is archived.",
        }
    ),
)
@limiter.limit(RateLimits.FELD)
async def set_own_attendance(
    request: Request,
    personnel_id: uuid.UUID,
    claims: FeldClaims,
    present: bool = Query(..., description="true = eingecheckt, false = abgerückt"),
    db: AsyncSession = Depends(get_db),
) -> schemas.PersonnelCheckInResponse:
    """Check yourself in or out of the Ereignis (plan 26, decision 10).

    The individual half of `/check-in`, which stays a page in its own right for
    the shared tablet at the door — one device for many people is a different
    product from a page built around a per-device "this phone is Marco" cookie.

    `require_access=False`: checking in is what somebody does *before* the KP
    has given them anything, so requiring an assignment first would refuse
    exactly the people this exists for. The binding still means a device can
    only check ITSELF in.

    Reuses the board's own CRUD, so the roll call is one list however it was
    written — the field surface is not a second attendance record.
    """
    person = await require_feld_person(db, claims, personnel_id, require_access=False)
    event = await _load_event(db, claims.event_id)

    result = (
        await personnel_checkin_crud.check_in_personnel(db, event.id, person.id, None, request)
        if present
        # `allow_assigned`: a crew that is still on a Schadenplatz can still say
        # it has gone home. The board clears the assignment, not the person.
        else await personnel_checkin_crud.check_out_personnel(
            db, event.id, person.id, None, request, allow_assigned=True
        )
    )
    if result is None:
        raise CodedHTTPException(404, ErrorCode.FELD_PERSON_NOT_FOUND, "Person nicht gefunden")
    # The desk's card and Appell follow at once: a return clears «ausgecheckt · Noch zugewiesen»,
    # a departure shows it – with the socket up, nothing else would tell them.
    after_commit(
        db,
        broadcast_personnel_update,
        {"id": str(result.id), "name": result.name, "checked_in": result.checked_in, "event_id": str(event.id)},
        "update",
    )
    return result


@router.put(
    "/attendance/{personnel_id}/plan",
    response_model=schemas.PersonnelCheckInResponse,
    response_model_exclude={"earlier_stints"},
    responses=refusals(
        {
            400: "The time is not possible.",
            403: _OTHER_PERSON,
            404: "The Ereignis or the person does not exist.",
            409: "The person is not available.",
        }
    ),
)
@limiter.limit(RateLimits.FELD)
async def set_own_attendance_plan(
    request: Request,
    personnel_id: uuid.UUID,
    plan: schemas.AttendancePlanUpdate,
    claims: FeldClaims,
    db: AsyncSession = Depends(get_db),
) -> schemas.PersonnelCheckInResponse:
    """«Ich komme um …» / «Ich bin da bis …» – the person's own plan (feedback 19.11., #3).

    The same CRUD as the Appell's time chip (one plan per person, however it was written),
    bound like `set_own_attendance`: a device only ever plans ITSELF, before any assignment.
    """
    person = await require_feld_person(db, claims, personnel_id, require_access=False)
    event = await _load_event(db, claims.event_id)
    result = await personnel_checkin_crud.set_attendance_plan(db, event.id, person.id, plan, None, request)
    if result is None:
        raise CodedHTTPException(404, ErrorCode.FELD_PERSON_NOT_FOUND, "Person nicht gefunden")
    after_commit(
        db,
        broadcast_personnel_update,
        {"id": str(result.id), "name": result.name, "checked_in": result.checked_in, "event_id": str(event.id)},
        "update",
    )
    return result


#: An address match only counts from `/feld` when that card is also this close
#: to the reporter's pin — «same street + number, pin a bit off», never «tell me
#: what is at Hauptstrasse 6» from across town.
FELD_ADDRESS_MATCH_RADIUS_M = 150


@router.get(
    "/duplicates", response_model=schemas.FeldDuplicateCandidatesResponse, responses=refusals({403: _OTHER_PERSON})
)
@limiter.limit(RateLimits.FELD)
async def feld_duplicate_candidates(
    request: Request,
    claims: FeldClaims,
    personnel_id: uuid.UUID = Query(..., description="Who is reporting"),
    lat: Decimal = Query(..., ge=-90, le=90),
    lng: Decimal = Query(..., ge=-180, le=180),
    address: str | None = Query(None, max_length=500),
    db: AsyncSession = Depends(get_db),
) -> schemas.FeldDuplicateCandidatesResponse:
    """«Möglicherweise dasselbe wie …» before a Meldung is sent.

    Narrower than the board's lookup, because this is a login-less door (an
    unlocked, bound device token, but still a phone anybody could be holding):

    - a pin is REQUIRED — only cards within 50 m of it are offered, plus a
      same-address card no further than 150 m away. No address-only lookup,
      so the endpoint cannot be asked "what is at Hauptstrasse 6".
    - the answer is the minimum to decide: short label, distance, age, id.
      No coordinates, status, Einsatzart or full address.
    - at most three cards, rate-limited like the rest of `/feld`.

    A Meldung sent without a pin (or «Trotzdem neu») is flagged on the board
    instead, so the KP still sees the possible duplicate.
    """
    await require_feld_person(db, claims, personnel_id, require_access=False)
    candidates = await duplicates.find_duplicate_candidates(db, claims.event_id, lat=lat, lng=lng, address=address)
    home_city = await incident_display.get_home_city(db)
    return schemas.FeldDuplicateCandidatesResponse(
        candidates=[
            schemas.FeldDuplicateCandidate(
                id=c.incident.id,
                title=c.incident.title,
                location_display=incident_display.location_display(c.incident.location_address, home_city),
                distance_m=c.distance_m,
                match=c.match,
                created_at=c.incident.created_at,
            )
            for c in candidates
            # An address match whose card is far from (or has no) pin is not "at the spot".
            if c.distance_m is not None and (c.match != "address" or c.distance_m <= FELD_ADDRESS_MATCH_RADIUS_M)
        ]
    )


@router.post(
    "/incidents",
    response_model=schemas.FeldIncidentCreated,
    status_code=201,
    responses=refusals(
        {
            400: "The report cannot be merged into this Einsatz.",
            403: _OTHER_PERSON,
            404: NO_EVENT,
            409: "The Einsatz to merge into is closed, the Ereignis is archived, or the person cannot be assigned.",
        }
    ),
)
@limiter.limit(RateLimits.INTAKE)
async def report_new_incident(
    request: Request,
    payload: schemas.FeldIncidentCreate,
    claims: FeldClaims,
    personnel_id: uuid.UUID = Query(..., description="Who is reporting"),
    db: AsyncSession = Depends(get_db),
) -> schemas.FeldIncidentCreated:
    """«Neue Meldung» — a Schadenplatz reported from the field (decision 14).

    The reporter is a **known person standing in front of it**, which is the
    whole difference from `/intake/alarm`: no Melder fields to fill in, the
    board gets `source='feld'` with their name on the audit row, and the crew
    can take the job on in the same tap.

    Rate limited with INTAKE rather than FELD: this creates board state from a
    login-less door, and it is the one write here that a bored link-holder
    could use to make a mess.
    """
    # `require_access=False`, like checking in: reporting something is what
    # somebody does BEFORE the Ereignis has given them anything. A Telefondienst
    # holds a role and is assigned to nothing at all — refusing them here would
    # refuse the one person whose entire job this is.
    person = await require_feld_person(db, claims, personnel_id, require_access=False)
    sent = await already_sent(
        db,
        Incident,
        payload.client_request_id,
        Incident.reported_by_personnel_id == person.id,
        Incident.event_id == claims.event_id,
    )
    if sent is not None:
        return schemas.FeldIncidentCreated(
            incident_id=sent.id, takeover=await crud.takeover_of(db, sent), merged_into=sent.merged_into_id
        )

    event = await _load_event(db, claims.event_id)

    # «Zusammenführen»: only into an OPEN card of this Ereignis — the same set
    # the candidate lookup below offered. Anything else is the same 409, so the
    # door does not tell a probe whether an id exists.
    merge_target: Incident | None = None
    if payload.merge_into_incident_id is not None:
        merge_target = await lock_incident(db, payload.merge_into_incident_id)
        if (
            merge_target is None
            or merge_target.event_id != event.id
            or merge_target.deleted_at is not None
            or merge_target.merged_into_id is not None
            or merge_target.status == "complete"
        ):
            raise CodedHTTPException(
                409, ErrorCode.FELD_MERGE_TARGET_CLOSED, "Dieser Einsatz ist nicht mehr offen. Bitte neu melden."
            )

    try:
        incident, mode = await crud.create_field_report(
            db, event.id, person, payload, request, merge_target=merge_target
        )
    except MergeRefusedError as e:
        await db.rollback()
        raise CodedHTTPException(e.status_code, ErrorCode.FELD_MERGE_REFUSED, e.reason) from None

    if merge_target is not None:
        target_response = await board_response(db, merge_target)
        after_commit(db, broadcast_incident_update, target_response.model_dump(mode="json"), "update")
        return schemas.FeldIncidentCreated(incident_id=incident.id, takeover="none", merged_into=merge_target.id)

    # Sent as a new card — with «Trotzdem neu», without a pin, or from an older
    # page that never asked: the KP still gets told it may be the same
    # Schadenplatz, and decides on the board.
    await duplicates.flag_possible_duplicate(db, incident)

    # Same broadcast + sync path as every other create, so the board moves
    # without a refresh and the card is not a ghost until somebody polls. The
    # payload is a dict and the action is «create», like every other sender:
    # this one used to pass the bare id string under «created», which no
    # listener could have read as an incident.
    after_commit(db, broadcast_incident_update, {"id": str(incident.id), "status": incident.status}, "create")

    return schemas.FeldIncidentCreated(incident_id=incident.id, takeover=mode)


@router.put(
    "/incidents/{incident_id}/report",
    response_model=schemas.FeldOwnReport,
    responses=refusals(
        {403: "The link is not of this person, or the report is not theirs.", 409: "The KP has taken the report over."}
    ),
)
@limiter.limit(RateLimits.FELD)
async def correct_own_report(
    request: Request,
    incident_id: uuid.UUID,
    payload: schemas.FeldIncidentUpdate,
    claims: FeldClaims,
    personnel_id: uuid.UUID = Query(..., description="Who reported it"),
    db: AsyncSession = Depends(get_db),
) -> schemas.FeldOwnReport:
    """Fix a Meldung you sent in yourself, before the KP disponiert it.

    **Not `_authorized_incident`.** That helper asks the visibility union "is
    this Schadenplatz yours to work on", and the answer for a reported tree the
    KP has not dispatched is no — the reporter holds no assignment on it and
    should not. The authorization here is a different, narrower sentence: *you
    are the person this row says reported it*, which is one column comparison
    and cannot be widened by anything the union later decides.

    Two more walls behind it: the card must still be inside the reporter's
    window (once a crew is driving to an address, that address is not the
    reporter's to change from a phone), and the incident must belong to the
    token's Ereignis.

    The window shuts **for good**: an un-dispatch does not reopen it
    (`never_left_the_window`), because by then the Meldung may carry operator
    edits and «Meldung» is assign-semantics — the phone sends its whole cached
    form back. Same guard, same reason as the `/alarm` receipt.
    """
    person = await require_feld_person(db, claims, personnel_id, require_access=False)
    incident = await db.get(Incident, incident_id)
    if (
        incident is None
        or incident.event_id != claims.event_id
        or incident.deleted_at is not None
        or incident.reported_by_personnel_id != person.id
    ):
        # The same 403 whether it exists, belongs to another Ereignis or was
        # somebody else's — a public token must not become a way to probe the
        # board.
        raise CodedHTTPException(403, ErrorCode.FELD_REPORT_NOT_YOURS, "Diese Meldung ist nicht deine.")
    if not crud.report_is_editable(incident) or not await never_left_the_window(db, incident):
        raise CodedHTTPException(
            409,
            ErrorCode.FELD_REPORT_TAKEN_OVER,
            "Der KP hat diese Meldung bereits übernommen. Änderungen bitte per Funk.",
        )

    updated = await crud.update_field_report(db, incident, person, payload, request)
    # The board is looking at this card right now — a correction that only lands
    # on the next poll is a correction the operator reads too late.
    after_commit(db, broadcast_incident_update, {"id": str(updated.id), "status": updated.status}, "update")

    home_city = await incident_display.get_home_city(db)
    return schemas.FeldOwnReport(
        incident_id=updated.id,
        title=updated.title,
        type=updated.type,
        priority=updated.priority,
        description=updated.description,
        # **Deliberately withheld**, unlike every other field here. Since the
        # correction appends to «Notizen» instead of assigning it, that column
        # now holds the operator's words as well as the reporter's — handing it
        # back would show the phone what the KP typed, and the next correction
        # would post the whole blob straight back as a fresh Nachtrag. The
        # reporter's own list does not carry it either (`own_reports`), so the
        # form prefills empty and a Nachtrag stays a Nachtrag.
        internal_notes=None,
        location_address=updated.location_address,
        location_display=incident_display.location_display(updated.location_address, home_city),
        location_lat=updated.location_lat,
        location_lng=updated.location_lng,
        contact=updated.contact,
        contact_phone=updated.contact_phone,
        status=updated.status,
        created_at=updated.created_at,
        # Both halves, like the list — the button on the page and the 409 above
        # must never disagree about whether another correction is possible.
        editable=crud.report_is_editable(updated) and await never_left_the_window(db, updated),
        vehicles=[],
    )


@router.post(
    "/incidents/{incident_id}/reko-link",
    response_model=schemas.ShareLinkResponse,
    responses=refusals({403: _NOT_YOURS}),
)
@limiter.limit(RateLimits.FELD)
async def mint_reko_link(
    request: Request,
    incident_id: uuid.UUID,
    claims: FeldClaims,
    personnel_id: uuid.UUID = Query(..., description="The person filing"),
    db: AsyncSession = Depends(get_db),
) -> schemas.ShareLinkResponse:
    """A short-lived form token so the Reko form can mount inside `/feld`.

    The alternative was to widen ``validate_form_token`` to accept feld tokens,
    and that is exactly how a token type stops meaning anything (see the photo
    handler below, which makes the same argument). Instead `/feld` runs its own
    two-step and then mints the *existing* per-incident form token — the same
    one `/reko-dashboard` handed out — so neither token type learns about the
    other and the Reko form component is reused unchanged.

    Gated on ``SOURCE_REKO``: only somebody the KP actually gave a Reko auftrag
    may file one. A crew working the Schadenplatz reads the Reko as briefing and
    files a Schadenplatz-Rapport instead.
    """
    incident, person = await _authorized_incident(db, claims, personnel_id, incident_id, sources=(crud.SOURCE_REKO,))
    from ..services.tokens import FormTokenBinding

    # _authorized_incident already requires this live device claim. Keep its
    # provenance in the child credential so device logout also closes the form.
    if claims.claim_id is None:
        raise CodedHTTPException(401, ErrorCode.FELD_FORM_TOKEN_INVALID, "Ungültiger Zugriffscode")
    token = generate_form_token(
        str(incident.id),
        "reko",
        field_binding=FormTokenBinding(claims.claim_id, claims.event_id, person.id),
    )
    return schemas.ShareLinkResponse.for_link(
        token, f"/reko?incident_id={incident.id}&token={token}&personnel_id={person.id}"
    )


@router.get(
    "/incidents/{incident_id}/rapport",
    response_model=schemas.SchadenplatzRapport,
    responses=refusals({403: _NOT_YOURS}),
)
@limiter.limit(RateLimits.FELD)
async def get_rapport(
    request: Request,
    incident_id: uuid.UUID,
    claims: FeldClaims,
    personnel_id: uuid.UUID = Query(..., description="Who is filing"),
    db: AsyncSession = Depends(get_db),
) -> schemas.SchadenplatzRapport:
    """
    The Schadenplatz-Rapport, **prefilled if it does not exist yet** (§4).

    A GET that computes and does not write: opening the form must not create a
    row, or "kein Rapport" would stop meaning anything the moment somebody
    looked. The material checklist is re-reconciled against the board on every
    call — a unit assigned after the draft started appears unticked, one the
    board took away keeps its row only if the crew already answered for it.
    """
    incident, person = await _authorized_incident(db, claims, personnel_id, incident_id, sources=crud.RAPPORT_SOURCES)
    return schemas.SchadenplatzRapport(**await crud.get_rapport(db, incident, actor=_actor(person)))


@router.put(
    "/incidents/{incident_id}/rapport",
    response_model=schemas.SchadenplatzRapport,
    responses=refusals({403: _NOT_YOURS, 404: NO_INCIDENT}),
)
@limiter.limit(RateLimits.FELD)
async def save_rapport(
    request: Request,
    incident_id: uuid.UUID,
    payload: schemas.RapportUpdate,
    claims: FeldClaims,
    personnel_id: uuid.UUID = Query(..., description="Who is filing"),
    db: AsyncSession = Depends(get_db),
) -> schemas.SchadenplatzRapport:
    """
    Upsert the Rapport. `is_draft: true` is the 30 s autosave, `false` files it.

    One row per Schadenplatz (decision 3): whoever files first creates it,
    anyone else assigned amends the same row, and the form shows "zuletzt
    bearbeitet von X" so the next person knows. Filing freezes
    `cost_snapshot_json` — a later board edit cannot change a filed rapport.

    Still writes no assignment. The material checklist records two ticks against
    the board's units; releasing what came back is the board's own one-click
    action (decision 17).
    """
    incident, person = await _authorized_incident(db, claims, personnel_id, incident_id, sources=crud.RAPPORT_SOURCES)
    return schemas.SchadenplatzRapport(
        **await crud.save_rapport(db, incident, actor=_actor(person), payload=payload, request=request)
    )


@router.post(
    "/incidents/{incident_id}/photos",
    response_model=schemas.RapportPhotosResponse,
    responses=refusals(
        {
            400: "The Rapport has its number of photos.",
            403: "The link is not of this person, the Einsatz is not theirs, or the photo is too much for the public demo.",
            404: NO_INCIDENT,
            413: "The photo is larger than the station allows.",
        }
    ),
)
@limiter.limit(RateLimits.PHOTO_UPLOAD)
async def upload_photo(
    request: Request,
    incident_id: uuid.UUID,
    claims: FeldClaims,
    personnel_id: uuid.UUID = Query(..., description="Who is uploading"),
    file: UploadFile = File(...),
    client_photo_id: uuid.UUID | None = Form(None, description="The phone's own id for this photo, for a repeat"),
    db: AsyncSession = Depends(get_db),
) -> schemas.RapportPhotosResponse:
    """
    A photo of the Schadenplatz, onto the Schadenplatz-Rapport.

    Same storage as the Reko form (`services/photo_storage.py`), same files —
    but **the two doors stay separate**, reading included: `GET /api/photos/...`
    is session-authenticated and `/feld` has no session, so the read-back lives
    next to this handler (``serve_feld_photo`` below) behind the same two-step.
    `validate_form_token` is deliberately not widened to accept feld tokens:
    coupling two doors for the sake of one handler is how a token type stops
    meaning anything. This handler runs the ordinary feld two-step like every
    other endpoint here.

    Keeps ``PHOTO_UPLOAD`` rather than the looser ``FELD`` limit — an upload is
    orders of magnitude more expensive than a poll.
    """
    incident, person = await _authorized_incident(db, claims, personnel_id, incident_id, sources=crud.RAPPORT_SOURCES)
    await enforce_demo_photo_limits(
        db, file, SchadenplatzReport.photos_json, uploaded_photo_prefix("rapport", incident.id, client_photo_id)
    )
    photos, filename = await crud.add_photo(
        db, incident, actor=_actor(person), file=file, client_photo_id=client_photo_id, request=request
    )
    return schemas.RapportPhotosResponse(incident_id=incident.id, photos=photos, filename=filename)


@router.delete(
    "/incidents/{incident_id}/photos/{filename}",
    response_model=schemas.RapportPhotosResponse,
    responses=refusals({403: _NOT_YOURS, 404: "The Einsatz or the photo does not exist."}),
)
@limiter.limit(RateLimits.PHOTO_UPLOAD)
async def delete_photo(
    request: Request,
    incident_id: uuid.UUID,
    filename: str,
    claims: FeldClaims,
    personnel_id: uuid.UUID = Query(..., description="Who is deleting"),
    db: AsyncSession = Depends(get_db),
) -> schemas.RapportPhotosResponse:
    """Remove a photo again — the mis-tapped shutter, from the phone that took it."""
    incident, person = await _authorized_incident(db, claims, personnel_id, incident_id, sources=crud.RAPPORT_SOURCES)
    photos = await crud.remove_photo(db, incident, actor=_actor(person), filename=filename, request=request)
    return schemas.RapportPhotosResponse(incident_id=incident.id, photos=photos)


@router.get(
    "/incidents/{incident_id}/photos/{filename}",
    response_class=FileResponse,
    responses=photo_file({400: "The file name is not valid.", 403: _NOT_YOURS, 404: "The photo does not exist."}),
)
@limiter.limit(RateLimits.FELD)
async def serve_feld_photo(
    request: Request,
    incident_id: uuid.UUID,
    filename: str,
    claims: FeldClaims,
    personnel_id: uuid.UUID = Query(..., description="Who is looking"),
    view: Literal["full"] | None = Query(
        None, description="`full`: the in-app viewer – never cached, so every open is a logged view"
    ),
    db: AsyncSession = Depends(get_db),
) -> FileResponse:
    """Read a rapport photo back on `/feld` — the crew looking at what it shot.

    `GET /api/photos/{incident}/{file}` (`api/reko.py`) is the board's read path
    and requires a session; `/feld` has none, which is why the phone got a
    broken image where its own photo should be. The answer is NOT to drop the
    credential from that endpoint — a rapport photo can be a citizen's cellar.
    It is the same two-step every other handler in this module runs, so a photo
    is readable exactly by someone who holds the event's link AND is assigned to
    that Schadenplatz.

    ``photos_json`` is checked as well as the disk: the assignment says which
    incident you may look at, the report says which files belong to it. Neither
    alone is enough — `get_photo_path` only proves a file exists on disk under
    that incident's directory.

    The thumbnail may come from the phone's cache; the viewer asks with ``?view=full``,
    answered ``no-store`` and logged as ``view_photo`` like the board's route (Sol review G
    round 2, S3).
    """
    incident, person = await _authorized_incident(db, claims, personnel_id, incident_id, sources=crud.RAPPORT_SOURCES)

    result = await db.execute(select(SchadenplatzReport).where(SchadenplatzReport.incident_id == incident.id))
    report = result.scalar_one_or_none()
    if report is None or filename not in (report.photos_json or []):
        raise CodedHTTPException(404, ErrorCode.PHOTO_NOT_FOUND, "Foto nicht gefunden")

    file_path = photo_storage.get_photo_path(incident.id, filename)
    if file_path is None:
        raise CodedHTTPException(404, ErrorCode.PHOTO_NOT_FOUND, "Foto nicht gefunden")

    if view:
        await log_action(
            db=db,
            action_type="view_photo",
            resource_type="reko_photo",
            resource_id=incident.id,
            changes={"filename": filename, "via": "feld", "personnel_id": str(person.id), "view": view},
            request=request,
        )
    return FileResponse(
        file_path,
        media_type="image/jpeg",
        # The URL carries a token that can end: every look asks again.
        headers={"Cache-Control": "private, no-store"},
    )


@router.post("/incidents/{incident_id}/message", status_code=204, responses=refusals({403: _NOT_YOURS}))
@limiter.limit(RateLimits.FELD)
async def report_message(
    request: Request,
    incident_id: uuid.UUID,
    payload: schemas.FeldMessageRequest,
    claims: FeldClaims,
    personnel_id: uuid.UUID = Query(..., description="Who is reporting"),
    db: AsyncSession = Depends(get_db),
) -> None:
    """
    Meldung an den KP — a configurable chip, a typed sentence, or a structured
    «Material nötig» / «Verstärkung nötig» (``kind`` + ``item`` × ``quantity``).

    Becomes a workable ``FieldRequest`` (card, detail, sidebar — R13), a
    `field_message` notification (how the KP hears of it now) **and** an
    audit-log entry (how it survives into the Journal). The chips themselves are
    station config, not translation — see `feld.message_chips` in
    `services/settings.py`; the two structured requests are fixed buttons.
    """
    incident, person = await _authorized_incident(db, claims, personnel_id, incident_id)
    await crud.record_field_message(
        db,
        incident,
        actor=_actor(person),
        message=payload.message,
        kind=payload.kind,
        item=payload.item,
        quantity=payload.quantity,
        client_request_id=payload.client_request_id,
        request=request,
    )
