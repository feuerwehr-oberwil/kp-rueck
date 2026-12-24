"""Diagnostics: the station's own error sink, and the bundle an operator can hand over.

The sink came first and is still the primary thing this module does — a crash on the board is
invisible to whoever runs the server, so the browser posts uncaught errors here and they
surface in the SERVER log, on the station's own machine, where the deployer already looks.
That path needs no consent and no network: it is the app telling its own operator what
happened.

* ``POST /diag/client-error`` — the sink. Always logged and always buffered locally
  (``telemetry/recent.py``); additionally queued for an upstream ingest only when an admin
  has switched telemetry on AND the deployer configured a DSN. Unauthenticated (a crash can
  happen on the login screen), so it is capped per hour on top of the client's own cap.
* ``GET /diag/export`` — the bundle an operator downloads and attaches to a mail or a GitHub
  issue. Any logged-in user, no consent involved: it hands them their own instance's
  sanitised error traces so a Rückmeldung can say more than "es ist abgestürzt". Nothing is
  transmitted by this route — the operator is, quite literally, the transport.
* ``GET /diag/client-address`` — admin only: the caller's address as the backend sees it, for
  checking a proxy chain (``middleware/rate_limit.client_ip_and_source``).

There used to be a third, ``POST /diag/report``: the Fehlerberichte form posted the operator's
text here and the forwarder carried it upstream. It went when the maintainer's ingest did. A
queued report with no destination is worse than no route at all, because the form says
«gesendet» and nothing ever arrives — so the form now opens a mail or an issue directly, and
the only thing this module owes it is the export above.

The contract for all of it: never 500, never trust the payload. A diagnostics sink that
becomes a source of errors is worse than no sink.
"""

from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..auth.dependencies import CurrentAdmin, CurrentUser
from ..config import settings
from ..database import get_db
from ..logging_config import get_logger
from ..middleware.rate_limit import RateLimits, client_ip_and_source, limiter
from ..models import TelemetryOutbox
from ..schemas.system import (
    ClientAddressResponse,
    DiagnosticsExport,
    InstallIdResult,
    TelemetryConsentResult,
    TelemetryStatus,
)
from ..telemetry import consent as consent_mod
from ..telemetry import outbox, recent, scrub
from ..telemetry.envelope import build_event
from ..utils.answers import refusals

logger = get_logger("kprueck.clienterror")

router = APIRouter(prefix="/diag", tags=["diag"])

# Ceiling on background payloads queued per hour, per instance. The client caps itself too,
# but that cap lives in code an attacker controls — this one is ours.
MAX_QUEUED_PER_HOUR = 60

APP_NAME = "kp-rueck"


class ClientError(BaseModel):
    """A bounded report of a frontend error. All fields optional/length-capped."""

    message: str = Field(default="", max_length=2000)
    stack: str | None = Field(default=None, max_length=8000)
    component_stack: str | None = Field(default=None, max_length=8000, alias="componentStack")
    # 'render' | 'error' | 'unhandledrejection'
    kind: str = Field(default="error", max_length=40)
    path: str | None = Field(default=None, max_length=400)
    build: str | None = Field(default=None, max_length=120)


async def _queued_last_hour(db: AsyncSession) -> int:
    since = datetime.now(UTC) - timedelta(hours=1)
    return int(
        (
            await db.execute(
                select(func.count()).select_from(TelemetryOutbox).where(TelemetryOutbox.created_at >= since)
            )
        ).scalar()
        or 0
    )


@router.post("/client-error", status_code=204)
@limiter.limit(RateLimits.CLIENT_ERROR)
async def report_client_error(payload: ClientError, request: Request, db: AsyncSession = Depends(get_db)) -> None:
    """Log a client-reported error at WARNING (visible without DEBUG). Never raises."""
    ua = request.headers.get("user-agent", "?")[:300]
    try:  # noqa: SIM105 — suppress() would hide which call is the fragile one
        logger.warning(
            "client-error kind=%s build=%s path=%s ua=%s :: %s%s",
            payload.kind,
            payload.build,
            payload.path,
            ua,
            # One physical line per report: a line break would let a caller forge log lines,
            # and a stack of 8000 newlines would be 8000 of them. Frames are joined with « | ».
            " ".join(payload.message.splitlines()),
            " :: " + " | ".join(line.strip() for line in payload.stack.splitlines()) if payload.stack else "",
        )
    except Exception:  # noqa: S110 — a diagnostics sink must never raise
        pass

    # Sanitised once, read twice. The local buffer below and the upstream envelope further
    # down share this object, so there is no path by which one of them carries a field the
    # other scrubbed away.
    error = scrub.build_error(
        kind=payload.kind,
        message=payload.message,
        stack=payload.stack,
        component_stack=payload.component_stack,
        path=payload.path,
    )

    # The local buffer, filled BEFORE and REGARDLESS of consent — it is what an operator's
    # diagnostics export attaches to a mail, and it never leaves this machine on its own.
    # Consent gates transmission; this is not transmission. See telemetry/recent.py.
    recent.record(error=error, release=payload.build or settings.version, device=scrub.device_class(ua))

    # Second hop: only with consent, and only if we haven't already queued enough this hour.
    try:
        if await consent_mod.get_consent(db) != consent_mod.CONSENT_ERRORS:
            return
        if await _queued_last_hour(db) >= MAX_QUEUED_PER_HOUR:
            logger.debug("telemetry: hourly queue cap reached, dropping")
            return
        install_id = await consent_mod.get_install_id(db, mint=True)
        event = build_event(
            channel="error",
            context=scrub.build_context(
                install_id=install_id or "unknown",
                app=APP_NAME,
                release=payload.build or "unknown",
                user_agent=ua,
            ),
            error=error,
        )
        await outbox.enqueue(db, channel="error", payload=event)
        await db.commit()
    except Exception:  # telemetry must never break the sink it hangs off
        await db.rollback()
        logger.debug("telemetry: could not queue client error", exc_info=True)


@router.get("/export", response_model=DiagnosticsExport, response_model_exclude_unset=True)
async def export_diagnostics(
    request: Request,
    current_user: CurrentUser,
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """The diagnostics bundle an operator attaches to a Rückmeldung.

    This is the answer to "pls fix". A mailed report carries a sentence and a build number;
    what makes a bug findable is the stack trace, and until this endpoint existed there was
    no way for the person who hit it to get one out of the app — the traces were in the
    server log, which needs a shell and is not something you attach to an e-mail.

    Logged-in user, not admin, deliberately: the person who hit the bug is whoever was
    holding the device, and a report they cannot complete is a report that does not arrive.
    Nothing here is new exposure — every field is the same sanitised text the app already
    shows that user verbatim in the Fehlerberichte form before they send anything.

    Returns JSON rather than a file download so the caller keeps its session headers; the
    frontend turns it into the ``.json`` the operator attaches.
    """
    return {
        "generatedAt": datetime.now(UTC).isoformat(timespec="seconds").replace("+00:00", "Z"),
        "app": APP_NAME,
        "release": settings.version,
        # Same random per-instance id the reports carry, so a mailed bundle and a report that
        # arrived some other way can be recognised as the same station without naming it.
        "install": await consent_mod.get_install_id(db),
        "device": scrub.device_class(request.headers.get("user-agent")),
        "errors": recent.snapshot(),
        # Stated so the absence of a trace is readable as "the process restarted" rather than
        # "the app has no errors" — the two look identical in an empty list.
        "errorsKept": recent.MAX_RECENT,
        "note": (
            "Bereinigte Fehlerprotokolle dieser Installation, seit dem letzten Neustart des "
            "Servers. Keine Einsatzdaten, keine Adressen, keine Namen, keine Zugangsdaten – "
            "siehe PRIVACY.md."
        ),
    }


# --- Admin surface --------------------------------------------------------------------


class ConsentUpdate(BaseModel):
    consent: str = Field(max_length=16)


@router.get("/telemetry", response_model=TelemetryStatus)
async def telemetry_status(current_user: CurrentAdmin, db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """Everything the admin screen needs to answer "what is this instance sending".

    Includes the last few payloads verbatim. The queue is the honest answer to that question
    and there is no reason to summarise it — a fire station should be able to read the actual
    JSON without opening psql.
    """
    rows = list(
        (await db.execute(select(TelemetryOutbox).order_by(TelemetryOutbox.created_at.desc()).limit(10)))
        .scalars()
        .all()
    )
    return {
        "consent": await consent_mod.get_consent(db),
        # A missing row is off, but it is not an ANSWER — the UI asks once rather than letting
        # "nobody looked at it yet" read as a decision.
        "decided": await consent_mod.is_decided(db),
        "installId": await consent_mod.get_install_id(db),
        # False when the DEPLOYER disabled it in env — the UI must then explain that the
        # switch it is showing cannot do anything, rather than pretend it can.
        "outboundAllowed": consent_mod.env_allows_outbound(),
        "ingestConfigured": bool(settings.telemetry_dsn),
        "pending": sum(1 for r in rows if r.sent_at is None),
        "recent": [
            {
                "id": str(r.id),
                "channel": r.channel,
                "createdAt": r.created_at.isoformat() if r.created_at else None,
                "sentAt": r.sent_at.isoformat() if r.sent_at else None,
                "attempts": r.attempts,
                "lastError": r.last_error,
                "payload": r.payload_json,
            }
            for r in rows
        ],
    }


@router.put(
    "/telemetry/consent",
    response_model=TelemetryConsentResult,
    responses=refusals({400: "The consent cannot be changed here."}),
)
async def update_consent(
    body: ConsentUpdate, current_user: CurrentAdmin, db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    """Turn the background channel on or off. Off also discards whatever is still queued."""
    try:
        value = await consent_mod.set_consent(db, body.consent)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from None
    discarded = 0
    if value == consent_mod.CONSENT_OFF:
        discarded = await outbox.drop_unsent(db, channel="error")
    return {"consent": value, "discarded": discarded}


@router.post("/telemetry/install-id", response_model=InstallIdResult)
async def rotate_install_id(current_user: CurrentAdmin, db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """Mint a fresh install id, cutting the link to everything sent so far."""
    new_id = await consent_mod.regenerate_install_id(db)
    return {"installId": new_id}


@router.get("/client-address", response_model=ClientAddressResponse)
async def client_address(request: Request, current_user: CurrentAdmin) -> dict[str, Any]:
    """Which address the backend takes for the caller, and where it read it – admin only.

    For checking a deployment's proxy chain: open it once through the app
    (`/backend-api/api/diag/client-address`) and once on the backend's own domain, and both
    `address` values should be your own public address. The same address on every device
    means every caller shares one rate-limit and Feld-Code bucket (docs/RAILWAY.md).
    """
    address, source = client_ip_and_source(request)
    return {
        "address": address,
        "source": source,
        "x_forwarded_for": request.headers.get("X-Forwarded-For"),
        "x_real_ip": request.headers.get("X-Real-IP"),
        "socket": request.client.host if request.client else None,
    }
