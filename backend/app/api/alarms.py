"""Generic (provider-neutral) alarm intake API.

``POST /api/alarms`` lets any dispatch system deliver alarms into the intake
pool with a single HTTP call — no vendor SDK, no Divera account. Delivered
alarms behave exactly like Divera alarms: they land in the pool, auto-attach
to the active event when enabled, and are broadcast to all connected clients.

Authentication uses the same shared secret as the Divera webhook — the
``ALARM_WEBHOOK_SECRET`` env var, else the ``alarm_webhook_secret`` setting —
passed as ``?secret=`` or via the ``X-Webhook-Secret`` header. Both endpoints fail
closed through the same check (``divera_intake.check_webhook_secret``): no configured
secret means no access. The Divera adapter used to stay permissive there, which made an
empty secret an open board-write endpoint.

See docs/ALARM-INTEGRATIONS.md for the integration guide.
"""

import logging
import time
import uuid
from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, Security, status
from fastapi.responses import FileResponse
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from .. import live_link, schemas
from ..auth.schemes import webhook_header, webhook_query
from ..crud import divera as divera_crud
from ..database import get_db
from ..middleware.rate_limit import RateLimits, limiter
from ..models import DiveraEmergency
from ..schemas.alarms import RESERVED_ALARM_SOURCES
from ..services import kp_front_link, kp_front_link_fields
from ..services.alarm_attach import try_auto_attach
from ..services.alarm_pin import look_up_after_commit
from ..services.divera_intake import broadcast_emergency_received, check_link_secret, check_webhook_secret
from ..services.kp_front_link_view import enabled
from ..services.new_address import take_version
from ..services.photo_storage import photo_storage
from ..storable_body import StorableRoute
from ..utils.answers import photo_file, refusals
from ..utils.errors import ErrorMessages
from ..value_refusal import refusal_for

logger = logging.getLogger(__name__)

#: KP Front's ``source`` for an Einsatz opened there by hand (its app/kp_rueck_send.py). Only its
#: repeats can bring a new address; another sender's repeat changes nothing.
KP_FRONT = "kp-front"

router = APIRouter(prefix="/alarms", tags=["alarms"])
#: The live link carries texts people wrote; `AlarmPayload` above cleans its own.
link_router = APIRouter(route_class=StorableRoute)


async def _check_webhook_secret(db: AsyncSession, request: Request) -> None:
    """Validate the shared webhook secret; fail closed when none is configured."""
    await check_webhook_secret(db, request, label="Generic alarm")


def _known(emergency: DiveraEmergency) -> schemas.AlarmAck:
    return schemas.AlarmAck(
        created=False, emergency_id=emergency.id, auto_attached_incident_id=emergency.created_incident_id
    )


@router.post(
    "",
    response_model=schemas.AlarmAck,
    status_code=status.HTTP_200_OK,
    dependencies=[Security(webhook_header), Security(webhook_query)],
    responses=refusals(
        {
            403: "The alarm secret is missing or wrong.",
            409: "Two deliveries of one alarm met, or the Ereignis was archived meanwhile.",
            422: "The source name is reserved.",
            500: "The alarm could not be stored.",
        }
    ),
)
@limiter.limit(RateLimits.WEBHOOK)
async def receive_alarm(
    alarm: schemas.AlarmIn,
    background_tasks: BackgroundTasks,
    db: Annotated[AsyncSession, Depends(get_db)],
    request: Request,
) -> schemas.AlarmAck:
    """
    Receive a provider-neutral alarm and store it in the intake pool.

    1. Validates the shared webhook secret (query param or X-Webhook-Secret header)
    2. Deduplicates redeliveries by (source, source_id) when source_id is given, and answers with
       the pool's alarm when KP Front names it (upstream_source + upstream_id). A repeat from
       KP Front with another address offers it on the card (``services/new_address.py``)
    3. Stores the alarm in the pool
    4. Auto-attaches it (as a new incident) to the newest active event that has
       auto-attach enabled — otherwise it stays in the pool for manual attachment
    5. Broadcasts a WebSocket notification to all connected clients
    6. After the answer: an alarm with an address and no position gets its pin from the
       address lookup (``services/alarm_pin.py``)
    """
    await _check_webhook_secret(db, request)

    if alarm.source in RESERVED_ALARM_SOURCES:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"Quelle '{alarm.source}' ist reserviert – bitte eine eigene Kennung für diesen Absender wählen",
        )

    try:
        # Redelivery of a known alarm acks the existing pool entry (idempotency)
        if alarm.source_id is not None:
            existing = await divera_crud.get_emergency_by_source(db, alarm.source, alarm.source_id)
            if existing:
                logger.info("Known alarm delivered again: %s:%s", alarm.source, alarm.source_id)
                ack = _known(existing)
                if alarm.source == KP_FRONT:
                    # One sender, one delivery at a time: the time of receipt puts them in order.
                    await take_version(db, existing.id, alarm, int(time.time()))
                return ack

        # KP Front says which alarm its Einsatz already holds: that one is in the pool. Another
        # sender's pair is ignored, so its alarm always comes in.
        if alarm.source == KP_FRONT and alarm.upstream_source is not None and alarm.upstream_id is not None:
            upstream = await divera_crud.get_emergency_by_source(db, alarm.upstream_source, alarm.upstream_id)
            # Hidden from the pool without a card, nobody would see it.
            if upstream and not (upstream.is_archived and upstream.created_incident_id is None):
                logger.info("Alarm %s:%s is a known one of %s", alarm.source, alarm.source_id, upstream.source)
                return _known(upstream)

        emergency = await divera_crud.create_alarm_emergency(db, alarm)

        logger.info(
            "New alarm received via generic webhook: %s:%s",
            emergency.source,
            emergency.source_id,
        )

        incident = await try_auto_attach(db, emergency)
        look_up_after_commit(db, emergency)

        background_tasks.add_task(
            broadcast_emergency_received,
            schemas.DiveraEmergencyResponse.model_validate(emergency).model_dump(mode="json"),
            auto_attached=incident is not None,
            source=emergency.source,
        )

        return schemas.AlarmAck(
            created=True,
            emergency_id=emergency.id,
            auto_attached_incident_id=incident.id if incident else None,
        )

    except IntegrityError:
        # Concurrent redelivery raced past the dedupe check; ack the winner.
        await db.rollback()
        existing = (
            await divera_crud.get_emergency_by_source(db, alarm.source, alarm.source_id)
            if alarm.source_id is not None
            else None
        )
        if existing:
            return _known(existing)
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=ErrorMessages.ALARM_EXISTS) from None
    except HTTPException:
        raise
    except Exception as error:
        logger.exception("Error processing generic alarm")
        # A value that cannot be stored is the sender's to correct: the refusal of each route
        # answers, with its reason (`value_refusal.py`).
        if isinstance(error, DBAPIError) and refusal_for(error) is not None:
            raise
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="Alarm konnte nicht verarbeitet werden"
        ) from None


@link_router.post(
    "/link",
    response_model=live_link.Answer,
    dependencies=[Security(webhook_header)],
    responses=refusals({403: "The link's secret is missing or wrong.", 404: "The live link is off here."}),
)
@limiter.limit(RateLimits.LINK)
async def follow_kp_front(
    envelope: live_link.Envelope,
    db: Annotated[AsyncSession, Depends(get_db)],
    request: Request,
) -> live_link.Answer:
    """The live link (docs/LIVE-LINK.md): KP Front says what one of its Einsätze holds now.

    A repeat or a late envelope changes nothing. 404 while `KP_FRONT_LINK` is off, as from a version
    without the link, so KP Front asks again much later. The secret is the link's own, in the header
    only: the alarm secret makes alarms and never changes an Einsatz.
    """
    if envelope.sender != live_link.FRONT or not enabled():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Nicht verbunden")
    await check_link_secret(db, request)
    return await kp_front_link.receive(db, envelope)


router.include_router(link_router)


@router.get(
    "/link/{incident_id}/photos/{photo_id}",
    response_class=FileResponse,
    dependencies=[Security(webhook_header)],
    responses=photo_file(
        {
            400: "An id is not valid.",
            403: "The link's secret is missing or wrong.",
            404: "The link is off, or the card does not name this photo.",
        }
    ),
)
@limiter.limit(RateLimits.LINK)
async def read_link_photo(
    incident_id: uuid.UUID, photo_id: uuid.UUID, db: Annotated[AsyncSession, Depends(get_db)], request: Request
) -> FileResponse:
    """One photo a connected card names in its state, for KP Front. Any other one is a 404."""
    if not enabled():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Nicht verbunden")
    await check_link_secret(db, request)
    where = await kp_front_link_fields.photo_for_front(db, incident_id, photo_id)
    path = photo_storage.get_photo_path(*where) if where else None
    if path is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Nicht verbunden")
    return FileResponse(path, media_type="image/jpeg", headers={"Cache-Control": "private, no-store"})
