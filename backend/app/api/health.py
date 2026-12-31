"""Health check and demo status endpoints."""

import logging
import os
import secrets
import shutil
import uuid
from collections.abc import Sequence
from datetime import datetime
from typing import Annotated, Any, cast

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import delete, func, select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession
from sqlalchemy.pool import QueuePool

from .. import schemas
from ..auth.dependencies import CurrentAdmin, CurrentUser
from ..config import settings
from ..crud import events as events_crud
from ..crud.locking import lock_events_for_delete
from ..database import after_commit, after_rollback, audit_engine, engine, get_db
from ..demo_activity import away_since, session_end, visitor_here
from ..demo_scope import refuse_past_login_cap, unscoped
from ..environment import blocked_domains, deployment_role, deployment_role_label
from ..middleware.rate_limit import RateLimits, limiter
from ..models import DiveraEmergency, Event, Incident, Vehicle
from ..services.photo_storage import photo_storage
from ..services.traccar_poller import traccar_poller
from ..utils.answers import refusals
from ..utils.error_codes import CodedHTTPException, ErrorCode
from ..websocket_manager import ws_manager
from .integrations import DeploymentRole

DEMO_SANDBOX_PREFIX = "Demo-Lage #"
DEMO_SANDBOX_MAX = 30

logger = logging.getLogger(__name__)

router = APIRouter(tags=["health"])


def _get_pool_stats(eng: AsyncEngine) -> dict[str, Any]:
    """Get connection pool statistics for an engine."""
    try:
        # SQLAlchemy types ``.pool`` as the base ``Pool``; size/checkedin/checkedout/
        # overflow only exist on QueuePool, which is what both engines get (they are
        # created with pool_size/max_overflow). The except below is the safety net.
        pool = cast(QueuePool, eng.pool)
        return {
            "size": pool.size(),
            "checked_in": pool.checkedin(),
            "checked_out": pool.checkedout(),
            "overflow": pool.overflow(),
        }
    except Exception:
        return {"error": "unable to retrieve pool stats"}


#: Below this share of free disk, /health starts reporting a disk warning. Chosen so there is
#: room to act — Postgres write-stops when the volume actually fills, and on a station box the
#: database, the photos and the pre-migration dumps all share one disk.
DISK_WARN_FREE_RATIO = 0.10


def _disk_status() -> dict[str, Any]:
    """
    Free space on the volume holding uploaded photos (the same disk as the database on a
    single-box deployment).

    Deliberately advisory: it never changes the HTTP status. A nearly-full disk is a problem
    that has not happened yet, and failing the health check over it would take the board down
    during an operation to warn about a disk that still works. Monitoring can alert on the
    payload; the operator keeps their board either way.

    Ported from kp-front's api/system.py, which already had this probe while kp-rueck had none.
    """
    probe = os.path.abspath(settings.photos_dir)
    # disk_usage needs an existing path; climb to the nearest existing ancestor.
    while probe and not os.path.exists(probe):
        parent = os.path.dirname(probe)
        if parent == probe:
            break
        probe = parent
    try:
        usage = shutil.disk_usage(probe or os.sep)
    except OSError:
        logger.warning("health: disk_usage failed for %s", probe, exc_info=True)
        return {"status": "unknown"}

    free_ratio = usage.free / usage.total if usage.total else 0.0
    return {
        "status": "low" if free_ratio < DISK_WARN_FREE_RATIO else "ok",
        "free_bytes": usage.free,
        "total_bytes": usage.total,
        "free_percent": round(free_ratio * 100, 1),
    }


async def _vehicles_with_tracker(db: AsyncSession) -> int | None:
    """How many vehicles of the board find their GPS tracker by name; None without a recent answer
    from Traccar.

    The two are joined by name alone (services/gps_automation.py), so a rename on either side, or a
    tracker never shared with this app's Traccar user, takes a vehicle off the map without an error.
    A monitor compares the number with what the station expects. Public, so a bare number, and
    advisory like the disk report. Reads the poller's last answer, never Traccar itself.
    """
    trackers = {p.device_name.lower() for p in traccar_poller.cached_positions()}
    if not trackers:
        return None
    try:
        names = (await db.execute(select(Vehicle.name).where(Vehicle.archived_at.is_(None)))).scalars()
        return sum(name.lower() in trackers for name in names)
    except Exception:
        logger.warning("health: vehicles not read", exc_info=True)
        return None


def _component_error(component: str, exc: Exception) -> str:
    """What /health/detailed says about a failed component: the exception's CLASS, not its text.

    The endpoint is unauthenticated (it only refuses production), and an exception's message
    can carry a connection string, a host name or a file path. The full error goes to the log,
    where the operator who needs it can read it.
    """
    logger.warning("health: %s check failed", component, exc_info=exc)
    return type(exc).__name__


@router.get(
    "/health", response_model=schemas.HealthResponse, responses=refusals({503: "The database does not answer."})
)
async def health_check(db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """
    Simple health check endpoint for load balancers and external uptime monitoring.

    Returns:
        - status: "healthy" if database is reachable
        - commit: the commit this build came from, 'dev' when unknown (`Settings.commit`)
        - disk: advisory free-space report (never affects the status code)
        - vehicles_with_tracker: vehicles that find their GPS tracker by name, null when not known
          (never affects the status code)

    Raises:
        503: If database is unreachable
    """
    try:
        # Test database connection
        await db.execute(text("SELECT 1"))
        return {
            "status": "healthy",
            "commit": settings.commit,
            "disk": _disk_status(),
            "vehicles_with_tracker": await _vehicles_with_tracker(db),
        }
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Datenbankverbindung fehlgeschlagen",
        ) from None


@router.get(
    "/health/detailed",
    response_model=schemas.DetailedHealthResponse,
    responses=refusals({404: "Not available in production."}),
)
async def detailed_health_check(db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """
    Detailed health check with component status.

    Returns comprehensive health information for monitoring.
    Only available in non-production environments.
    """
    if settings.is_production:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND)
    health_status: dict[str, Any] = {
        "status": "healthy",
        "components": {},
    }

    # Check database
    try:
        await db.execute(text("SELECT 1"))
        health_status["components"]["database"] = {
            "status": "healthy",
            "pool": _get_pool_stats(engine),
        }
    except Exception as e:
        health_status["status"] = "degraded"
        health_status["components"]["database"] = {
            "status": "unhealthy",
            "error": _component_error("database", e),
        }

    # Check audit database pool
    health_status["components"]["audit_pool"] = {
        "status": "healthy",
        "pool": _get_pool_stats(audit_engine),
    }

    # Check WebSocket manager
    try:
        ws_status = {
            "status": "healthy",
            "connections": ws_manager.get_connection_count(),
            "rooms": {room: ws_manager.get_room_count(room) for room in ws_manager.active_connections},
        }
        health_status["components"]["websocket"] = ws_status
    except Exception as e:
        health_status["components"]["websocket"] = {
            "status": "unhealthy",
            "error": _component_error("websocket", e),
        }

    # Check audit cleanup scheduler
    try:
        from ..background.audit_cleanup import get_effective_retention_days
        from ..background.jobs import scheduled_job_running

        running = scheduled_job_running("audit_cleanup")
        if running is not None:
            health_status["components"]["audit_cleanup"] = {
                "status": "healthy" if running else "stopped",
                "running": running,
                "retention_days": get_effective_retention_days(),
            }
        else:
            health_status["components"]["audit_cleanup"] = {
                "status": "not_initialized",
                "running": False,
                "retention_days": get_effective_retention_days(),
            }
    except Exception as e:
        health_status["components"]["audit_cleanup"] = {
            "status": "unknown",
            "error": _component_error("audit_cleanup", e),
        }

    return health_status


@router.get("/api/deployment", response_model=DeploymentRole)
async def deployment_info() -> DeploymentRole:
    """What this instance is allowed to do to the outside world (see app/environment.py).

    Unauthenticated on purpose. The band that says *Staging – Übungssystem* has to be on the
    login screen and on the public phone forms too — the tab you mistake at 02:00 is usually
    the one you have not logged into yet. It exposes a role name and nothing else.

    The same answer is embedded in ``/api/integrations`` per domain; this is the small public
    version the frontend shell asks for on every page.
    """
    return DeploymentRole(
        role=deployment_role(), label=deployment_role_label(), blocked_domains=list(blocked_domains())
    )


@router.get("/api/demo/status", response_model=schemas.DemoStatus)
async def demo_status() -> schemas.DemoOff | schemas.DemoOn:
    """
    Get demo mode status and next reset time.

    Returns demo: false if not in demo mode.
    """
    if not settings.demo_mode:
        return schemas.DemoOff(demo=False)

    from ..background.demo_reset import get_next_reset_time

    next_reset = get_next_reset_time()
    now = datetime.now()

    seconds_until_reset = max(0, int((next_reset - now).total_seconds())) if next_reset else 0

    return schemas.DemoOn(
        demo=True,
        next_reset=next_reset.isoformat() if next_reset else None,
        seconds_until_reset=seconds_until_reset,
        reset_interval_hours=settings.demo_reset_hours,
    )


def _demo_full() -> CodedHTTPException:
    """The coded 503 of a demo with no room. The login page shows its sentence."""
    return CodedHTTPException(
        status.HTTP_503_SERVICE_UNAVAILABLE,
        ErrorCode.DEMO_FULL,
        "Die Demo ist gerade voll. Bitte später nochmals versuchen.",
    )


async def _owned(db: AsyncSession) -> int:
    """How many Ereignisse the demo's visitors own. Renamed or archived ones count too: the
    owner is the marker."""
    with unscoped(db):
        return await db.scalar(select(func.count(Event.id)).where(Event.demo_session.is_not(None))) or 0


async def _visits_away(db: AsyncSession) -> list[tuple[str, Sequence[uuid.UUID]]]:
    """Each visitor who is away – their login and their Ereignisse –, the oldest login first.

    A visitor is away when no board of theirs is connected, nothing was seen of them for
    `AWAY_GRACE` – no request of their login, none through a link of their Ereignisse
    (app/demo_activity.py) – and none of their Ereignisse changed in that time. The oldest
    login is the one whose session ends first (`demo_activity.session_end`): `created_at`
    does not say who came first, the seed dates a Demo-Lage hours back.
    """
    quiet = (
        select(Event.demo_session, func.array_agg(Event.id))
        .where(Event.demo_session.is_not(None))
        .group_by(Event.demo_session)
        .having(func.max(Event.last_activity_at) <= away_since())
    )
    with unscoped(db):
        visits = (await db.execute(quiet)).tuples().all()
    away = [(login, events) for login, events in visits if login is not None and not visitor_here(login, *events)]
    return sorted(away, key=lambda visit: session_end(visit[0]))


async def _make_room(db: AsyncSession) -> None:
    """Bring the demo back to `DEMO_SANDBOX_MAX` Ereignisse: free those of visitors who are away
    (`_visits_away`), or answer the coded 503 when that makes no room. The 503 rolls back
    every delete and the new Demo-Lage, so nobody loses a Lage for nothing.

    Their Ereignisse go the way an admin's delete goes (`crud.events.purge_events`), under the
    row locks of `lock_events_for_delete`; a visit whose rows somebody holds right now is
    skipped. The alarms attached to them go too: the delete alone would empty their links, and
    an alarm without an Ereignis is in every visitor's Alarmeingang.

    Call it after the seed of the new Demo-Lage, as the last thing before the commit. The seed
    key-shares the roster rows it assigns, and resource rows come before Ereignis rows
    (crud/locking.py): under the rows of a visit this request must only delete. It also
    judges «away» as late as it can: once more for each visit, as the last thing before its
    delete. Somebody who comes back between that question and the commit is as late as somebody
    who comes back after it – both find their Lage gone. A board of theirs that connected in
    between has loaded the old cards, so it is told once the delete stands (`demo_reset`, as
    after the demo's own reset) and loads anew.
    """
    freed: list[uuid.UUID] = []
    for login, event_ids in await _visits_away(db):
        with unscoped(db):
            if not await lock_events_for_delete(db, event_ids):
                continue
            incident_ids = (await db.scalars(select(Incident.id).where(Incident.event_id.in_(event_ids)))).all()
            # Asked again, with nothing left to read before the delete: a board may have connected.
            if visitor_here(login, *event_ids):
                continue
            await db.execute(delete(DiveraEmergency).where(DiveraEmergency.attached_to_event_id.in_(event_ids)))
            await events_crud.purge_events(db, event_ids)
        freed += incident_ids
        after_commit(db, ws_manager.broadcast_update, "demo_reset", {}, login=login)
        logger.info("Demo at its cap: freed %d Ereignisse of a visitor who is away", len(event_ids))
        if await _owned(db) <= DEMO_SANDBOX_MAX:
            break
    else:
        raise _demo_full()
    # Their photo files, once the delete stands.
    after_commit(db, photo_storage.delete_incident_photos, freed)


@router.post(
    "/api/demo/sandbox",
    response_model=schemas.DemoSandboxResponse,
    responses=refusals(
        {404: "Not a public demo.", 409: "This visit has its number of Ereignisse.", 503: "The demo is full."}
    ),
)
@limiter.limit(RateLimits.DEMO_SANDBOX)
async def create_demo_sandbox(
    request: Request,
    current_user: CurrentUser,
    db: AsyncSession = Depends(get_db),
) -> schemas.DemoSandboxResponse:
    """Create a fresh per-visitor sandbox event with the demo scenario.

    Each demo visitor gets their own board, owned by their login session: they see and touch
    only that one (app/demo_scope.py). Master resources (personnel/vehicles/materials) stay
    shared. At the cap a visitor who is away makes room (`_make_room`); when nobody is, the
    answer is 503 and the login page says so. A login that owns its few Ereignisse already gets
    409 (`demo_scope.EVENTS_PER_LOGIN`). The periodic demo reset removes every sandbox.

    Any authenticated demo user may call this — viewers too — so viewers land
    on their own Demo-Lage instead of a shared base event. This is safe because
    the endpoint 404s outside demo mode.
    """
    if not settings.demo_mode:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND)

    # The same login asking again is no new visitor: its own cap holds here too, and says so first.
    await refuse_past_login_cap(db)
    # One sandbox request at a time, from this count to the commit, so two cannot pass the cap.
    await db.execute(text("SELECT pg_advisory_xact_lock(hashtext('demo_sandbox_cap'))"))
    full = await _owned(db) >= DEMO_SANDBOX_MAX
    if full and not await _visits_away(db):
        # Nobody can make room: say so before the seed writes a Lage that nobody gets.
        raise _demo_full()

    from ..seeds.demo import seed_demo_event_content

    # Demo sandboxes are training events so the /training dispatching tools
    # (autogen, simulation, GPS sim) work out of the box for demo visitors.
    event = Event(name=f"{DEMO_SANDBOX_PREFIX}{secrets.token_hex(2)}", training_flag=True)
    db.add(event)
    await db.flush()
    await seed_demo_event_content(db, event)
    # The seed wrote photo files. They go again when this Lage does not commit – no room made.
    seeded = (await db.scalars(select(Incident.id).where(Incident.event_id == event.id))).all()
    after_rollback(db, photo_storage.delete_incident_photos, seeded)
    if full:
        await _make_room(db)

    logger.info(f"Created demo sandbox event {event.id} ({event.name})")
    return schemas.DemoSandboxResponse(event_id=event.id, name=event.name)


@router.post(
    "/api/demo/reset",
    response_model=schemas.DemoResetResponse,
    responses=refusals({404: "Not a public demo.", 500: "The reset failed."}),
)
@limiter.limit(RateLimits.DEMO_RESET)
async def demo_reset(
    request: Request, current_user: CurrentAdmin, db: Annotated[AsyncSession, Depends(get_db)]
) -> schemas.DemoResetResponse:
    """Manually trigger a demo reset. Only available in demo mode, admin only.

    Requires admin auth: every demo visitor shares the demo-editor account, so
    editor access would let any visitor wipe and reseed every table for
    everyone.
    """
    if not settings.demo_mode:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND)

    from ..background.demo_reset import reset_demo

    # End the request's transaction first: the admin check read `users` in it, and the reset's
    # TRUNCATE (its own connection) waits for that read lock – the request would wait on itself.
    await db.rollback()
    try:
        await reset_demo()
    except Exception as e:
        logger.exception("Demo reset failed")
        raise HTTPException(status_code=500, detail="Zurücksetzen fehlgeschlagen") from e
    return schemas.DemoResetResponse(status="reset_complete")
