"""Settings API endpoints."""

from fastapi import APIRouter, BackgroundTasks, Depends, File, HTTPException, Request, Response, UploadFile
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import schemas
from ..auth.dependencies import CurrentAdmin, CurrentEditor, CurrentUser
from ..config import settings as app_settings
from ..database import get_db
from ..middleware.rate_limit import RateLimits, limiter
from ..models import Setting
from ..services import branding, map_layers
from ..services import settings as settings_service
from ..services.audit import log_action
from ..services.settings import DEFAULT_SETTINGS
from ..utils.answers import refusals
from ..websocket_manager import broadcast_settings_update

router = APIRouter(prefix="/settings", tags=["settings"])


@router.get("/", response_model=dict[str, str])
async def get_all_settings(current_user: CurrentUser, db: AsyncSession = Depends(get_db)) -> dict[str, str]:
    """Get all settings (any authenticated user)."""
    return await settings_service.get_all_settings(db)


# ---------------------------------------------------------------------------
# Station logo for printed exports.
#
# Its own three endpoints rather than the generic key/value pair above: the value is
# image bytes, so it is served with an image content type (an <img src> can point at
# it directly), written through a validating, re-encoding upload, and kept out of the
# settings dict the page fetches on every visit. Declared before `GET /{key}` for
# readability only – that route matches a single path segment and could never have
# swallowed these two-segment paths.
# ---------------------------------------------------------------------------


@router.get(
    "/branding/logo",
    response_class=Response,
    responses=refusals({404: "No logo is set."})
    | {200: {"content": {"image/png": {"schema": {"type": "string", "format": "binary"}}}}},
)
async def get_report_logo(current_user: CurrentUser, db: AsyncSession = Depends(get_db)) -> Response:
    """The station logo as a PNG, or 404 when none is set."""
    png = await branding.get_report_logo(db)
    if png is None:
        raise HTTPException(status_code=404, detail="Kein Logo hinterlegt")
    # no-cache: the settings page has to show a replaced logo immediately, and the
    # payload is ~100 KB fetched on two screens – there is nothing here worth caching.
    return Response(content=png, media_type="image/png", headers={"Cache-Control": "no-store"})


@router.put(
    "/branding/logo",
    response_model=dict[str, int],
    responses=refusals({400: "The file is not a PNG, JPEG or WebP image.", 413: "The image is too large."}),
)
@limiter.limit(RateLimits.PHOTO_UPLOAD)
async def upload_report_logo(
    request: Request,
    current_user: CurrentEditor,
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
) -> dict[str, int]:
    """Upload/replace the station logo (editor only). Returns the stored size in bytes."""
    # One byte past the cap, so an oversized upload is refused rather than read whole.
    raw = await file.read(branding.MAX_UPLOAD_BYTES + 1)
    size = await branding.store_report_logo(db, raw, current_user.id, file.content_type)

    await log_action(
        db=db,
        action_type="update",
        resource_type="setting",
        resource_id=None,
        user=current_user,
        changes={"key": branding.LOGO_SETTING_KEY, "before": None, "after": f"{size} bytes"},
        request=request,
    )
    return {"size": size}


@router.delete("/branding/logo", status_code=204)
async def delete_report_logo(
    request: Request,
    current_user: CurrentEditor,
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Remove the station logo (editor only). Idempotent."""
    await branding.clear_report_logo(db, current_user.id)
    await log_action(
        db=db,
        action_type="update",
        resource_type="setting",
        resource_id=None,
        user=current_user,
        changes={"key": branding.LOGO_SETTING_KEY, "before": "gesetzt", "after": None},
        request=request,
    )
    return Response(status_code=204)


# ---------------------------------------------------------------------------
# The alarm webhook secret: reveal and rotate, admin only.
#
# Declared ABOVE the generic `/{key}` routes below, because FastAPI matches in declaration
# order and `/{key}` would otherwise swallow these paths.
#
# This exists to retire a documented setup step that read a credential out of the database
# with SQL. `GET /api/settings/{key}` refuses every SECRET_SETTING_KEY by name, and it is
# right to – a viewer must not be able to read the key that authorises writing incidents
# onto the board. But that left the ADMIN, the one role that legitimately needs the value
# to hand to a dispatch provider, with psql as the only route. So: same refusal for
# everyone else, a narrow door for the admin, and both sides of it in the audit log.
# ---------------------------------------------------------------------------


@router.get("/alarm-webhook-secret", response_model=schemas.AlarmWebhookSecret)
@limiter.limit(RateLimits.SECRET_REVEAL)
async def reveal_alarm_webhook_secret(
    current_user: CurrentAdmin,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> schemas.AlarmWebhookSecret:
    """Show the current webhook secret to an admin, and say where it comes from."""
    pinned = await settings_service.alarm_webhook_secret_is_pinned()
    secret = await settings_service.get_alarm_webhook_secret(db)

    # Reading a credential is an event worth having in the trail, even when it is allowed.
    # The value itself is never written there – only that somebody looked.
    await log_action(
        db=db,
        action_type="read",
        resource_type="setting",
        resource_id=None,
        user=current_user,
        changes={"key": "alarm_webhook_secret", "action": "revealed"},
        request=request,
    )

    return schemas.AlarmWebhookSecret(
        secret=secret,
        source="env" if pinned else "database",
        configured=bool(secret),
    )


@router.post(
    "/alarm-webhook-secret/rotate",
    response_model=schemas.AlarmWebhookSecret,
    responses=refusals({409: "The secret is set in the environment and cannot be rotated here."}),
)
@limiter.limit(RateLimits.SECRET_REVEAL)
async def rotate_alarm_webhook_secret(
    current_user: CurrentAdmin,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> schemas.AlarmWebhookSecret:
    """Generate a new webhook secret. Refuses when the environment pins one."""
    if await settings_service.alarm_webhook_secret_is_pinned():
        # Rotating the database value while ALARM_WEBHOOK_SECRET is set would report success
        # and change nothing any caller sees. The operator would hand the new value to their
        # dispatch provider and every alarm after that would be rejected.
        raise HTTPException(
            status_code=409,
            detail=(
                "ALARM_WEBHOOK_SECRET ist in der .env gesetzt und hat Vorrang – eine Rotation "
                "hier würde nichts ändern. Wert in der .env anpassen und den Backend-Container "
                "neu starten."
            ),
        )

    new_secret = await settings_service.rotate_alarm_webhook_secret(db, current_user.id)

    await log_action(
        db=db,
        action_type="update",
        resource_type="setting",
        resource_id=None,
        user=current_user,
        changes={"key": "alarm_webhook_secret", "action": "rotated"},
        request=request,
    )

    return schemas.AlarmWebhookSecret(secret=new_secret, source="database", configured=True)


@router.get(
    "/{key}",
    response_model=schemas.Setting,
    responses=refusals({403: "The value is a credential.", 404: "The setting does not exist."}),
)
async def get_setting(key: str, current_user: CurrentUser, db: AsyncSession = Depends(get_db)) -> Setting:
    """Get single setting. Credential-valued keys are not served here."""
    if key in settings_service.SECRET_SETTING_KEYS:
        # Masking the value in the list endpoint would be pointless if this one handed it
        # over by name. The DSN has a redacted read at GET /api/sync/config; the webhook
        # secret is provisioned from the environment.
        raise HTTPException(
            status_code=403,
            detail="Dieser Wert ist ein Zugangsdatum und wird hier nicht ausgegeben.",
        )

    # In the public demo a job's own state row (the Regie's, a demo Übung's) would show another
    # visitor's Übung; the list leaves these rows out everywhere (`is_state_key`).
    if app_settings.demo_mode and settings_service.is_state_key(key):
        raise HTTPException(status_code=404, detail="Einstellung nicht gefunden")

    result = await db.execute(select(Setting).where(Setting.key == key))
    setting = result.scalar_one_or_none()

    if not setting:
        raise HTTPException(status_code=404, detail="Einstellung nicht gefunden")

    return setting


@router.patch(
    "/{key}",
    response_model=schemas.Setting,
    responses=refusals(
        {403: "The setting has a route of its own, or only an admin changes it.", 404: "The setting does not exist."}
    ),
)
async def update_setting(
    key: str,
    update: schemas.SettingUpdate,
    current_user: CurrentEditor,  # Editor only
    request: Request,
    background_tasks: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
) -> Setting:
    """Update setting (editor only)."""
    # Only allow updates to known settings keys. The underlying service creates a
    # row for any key, so without this guard an editor could inject arbitrary keys.
    if key not in DEFAULT_SETTINGS:
        raise HTTPException(status_code=404, detail="Unbekannte Einstellung")

    # ...and a known key can still belong to a dedicated endpoint that does what this one
    # cannot (the logo, the alarm webhook secret). Those are refused here by name.
    if key in settings_service.GENERIC_WRITE_DENYLIST:
        raise HTTPException(status_code=403, detail=settings_service.GENERIC_WRITE_DENY_REASONS[key])

    if key in settings_service.ADMIN_WRITE_KEYS and current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Diese Einstellung ändert nur ein Admin.")

    # Get old value for audit logging
    old_value = await settings_service.get_setting(db, key)

    # Never write a credential's VALUE into the audit trail. Today every SECRET_SETTING_KEY
    # is on the denylist above, so nothing can reach this line - but the audit log is read by
    # more people than the settings table is, and it is exported into after-action reports.
    # "somebody changed it, and when" is the fact worth keeping; the secret itself is not.
    def _audit_value(v: str | None) -> str | None:
        if v and key in settings_service.SECRET_SETTING_KEYS:
            return settings_service.SECRET_PLACEHOLDER
        return v

    setting = await settings_service.update_setting(db, key, update.value, current_user.id)

    # Log the change
    await log_action(
        db=db,
        action_type="update",
        resource_type="setting",
        resource_id=None,  # Settings don't have UUIDs
        user=current_user,
        changes={"key": key, "before": _audit_value(old_value), "after": _audit_value(update.value)},
        request=request,
    )
    background_tasks.add_task(broadcast_settings_update, key)
    if key == settings_service.MAP_UTILITY_LAYERS.key:
        background_tasks.add_task(map_layers.tidy, keep_utility=settings_service.MAP_UTILITY_LAYERS.parse(update.value))

    return setting
