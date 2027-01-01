"""Authentication API endpoints."""

import asyncio
import logging
import uuid
from datetime import UTC, datetime
from typing import Annotated, Literal, NotRequired, TypedDict, cast

import jwt
from fastapi import APIRouter, Cookie, Depends, HTTPException, Request, Response, Security, status
from fastapi.security import OAuth2PasswordRequestForm
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import schemas
from ..auth import local_autologin, station_devices
from ..auth.config import auth_settings
from ..auth.dependencies import CurrentUser, SessionUser, get_session_user
from ..auth.login_throttle import login_throttle
from ..auth.schemes import NO_LOGIN_NEEDED, SessionToken, refresh_cookie
from ..auth.security import (
    WS_TOKEN_EXPIRE_SECONDS,
    create_access_token,
    create_login_tokens,
    create_ws_token,
    decode_token,
    session_family,
    verify_login_password,
)
from ..auth.token_blocklist import token_blocklist
from ..config import settings
from ..database import get_db
from ..middleware.rate_limit import RateLimits, get_client_identifier, limiter
from ..models import User
from ..services.audit import log_login, log_logout
from ..utils.answers import refusals
from ..utils.errors import ErrorMessages

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/auth", tags=["authentication"])


class _CookieKwargs(TypedDict):
    """Attributes shared by every auth cookie write — set and delete must match."""

    path: str
    httponly: bool
    secure: bool
    samesite: Literal["lax", "strict", "none"]
    domain: NotRequired[str]


def _auth_cookie_kwargs() -> _CookieKwargs:
    """The attributes every auth cookie carries. `path="/"` so it rides along on every path.

    Set `AUTH_COOKIE_DOMAIN` to share the session across subdomains; left empty the cookie is
    bound to the exact host the browser used, which is what a loopback local login relies on.
    """
    kwargs: _CookieKwargs = {
        "path": "/",
        "httponly": auth_settings.COOKIE_HTTPONLY,
        "secure": auth_settings.cookie_secure,
        # auth_settings.cookie_samesite is declared `str`; Starlette wants the literal set.
        "samesite": cast(Literal["lax", "strict", "none"], auth_settings.cookie_samesite),
    }
    if auth_settings.cookie_domain:
        kwargs["domain"] = auth_settings.cookie_domain
    return kwargs


def _set_session_cookies(
    response: Response, access_token: str, refresh_token: str | None = None, expires_at: datetime | None = None
) -> None:
    """Write the access cookie, and the refresh cookie when that one is new.

    `expires_at`: when the login ends (default: a full 7 days from now).
    """
    cookie_kwargs = _auth_cookie_kwargs()

    response.set_cookie(
        key="access_token",
        value=access_token,
        max_age=auth_settings.ACCESS_TOKEN_EXPIRE_MINUTES * 60,
        **cookie_kwargs,
    )
    if refresh_token is None:
        return
    response.set_cookie(
        key="refresh_token",
        value=refresh_token,
        max_age=int((expires_at - datetime.now(UTC)).total_seconds())
        if expires_at
        else auth_settings.REFRESH_TOKEN_EXPIRE_DAYS * 24 * 60 * 60,
        **cookie_kwargs,
    )


def set_station_cookie(response: Response, secret: str) -> None:
    """The mark of a «Stations-PC» (`auth/station_devices.py`), written as far ahead as browsers allow."""
    response.set_cookie(
        key=station_devices.COOKIE, value=secret, max_age=station_devices.COOKIE_MAX_AGE, **_auth_cookie_kwargs()
    )


async def _sign_in(request: Request, response: Response, db: AsyncSession, user: User) -> None:
    """Issue the session of a person who proved who they are.

    ONE implementation for every way in – password, Microsoft, and the loopback local login –
    so each issues the same cookies, and a marked device gets its long login by any of them.
    """
    secret = request.cookies.get(station_devices.COOKIE)
    station = await station_devices.begin_login(db, user, secret)
    if station is not None and secret is not None:
        _set_session_cookies(response, station.access_token, station.refresh_token, station.expires_at)
        set_station_cookie(response, secret)
        return
    access_token, refresh_token = create_login_tokens(
        data={
            "sub": str(user.id),
            "username": user.username,
            "role": user.role,
            "user_session_version": user.session_version,
        }
    )
    _set_session_cookies(response, access_token, refresh_token)


@router.post(
    "/login",
    response_model=schemas.UserResponse,
    responses=refusals(
        {
            401: "The user name or the password is wrong, or the account is deactivated.",
            429: "Too many failed sign-ins for this account.",
        }
    ),
)
@limiter.limit(RateLimits.LOGIN)
async def login(
    request: Request,
    response: Response,
    form_data: Annotated[OAuth2PasswordRequestForm, Depends()],
    db: AsyncSession = Depends(get_db),
) -> User:
    """
    Login with username and password.

    Returns user data and sets httpOnly cookies with access/refresh tokens.

    Flow:
        1. Verify credentials
        2. Generate JWT tokens
        3. Set httpOnly cookies
        4. Update last_login timestamp
        5. Log login attempt
        6. Return user data
    """
    # Brute-force control, keyed on (client IP, username) and counting only
    # FAILURES — see auth/login_throttle.py for why this isn't the slowapi
    # per-IP limit (that one would lock out a whole NAT'd command post).
    client_ip = get_client_identifier(request)
    retry_after = await login_throttle.retry_after(client_ip, form_data.username)
    if retry_after:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"Zu viele fehlgeschlagene Anmeldeversuche. Bitte {retry_after} Sekunden warten.",
            headers={"Retry-After": str(retry_after)},
        )

    # Find user by username
    result = await db.execute(select(User).where(User.username == form_data.username))
    user = result.scalar_one_or_none()

    # Verify credentials (password_hash can be None for Microsoft-only users). Always ONE
    # bcrypt check, in a worker thread, whether or not the user exists — see
    # auth/security.verify_login_password for both halves of why.
    password_ok = await verify_login_password(form_data.password, user.password_hash if user else None)
    if not user or not password_ok:
        await login_throttle.record_failure(client_ip, form_data.username)
        # Log failed login attempt if user exists
        if user:
            await log_login(db=db, user=user, request=request, success=False)
            await db.commit()

        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Falscher Benutzername oder Passwort",
            headers={"WWW-Authenticate": "Bearer"},
        )

    # Check if user is active
    if not user.is_active:
        # Not a credential failure — the password was right, so counting it
        # would lock out an account the admin is about to re-enable.
        await log_login(db=db, user=user, request=request, success=False)
        await db.commit()
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Benutzerkonto ist deaktiviert",
            headers={"WWW-Authenticate": "Bearer"},
        )

    # Correct credentials prove this isn't an attack — clear the counter so a
    # few typos before a successful sign-in leave nothing behind.
    await login_throttle.record_success(client_ip, form_data.username)

    await _sign_in(request, response, db, user)

    # Update last login
    user.last_login = datetime.now(UTC)

    # Log successful login
    await log_login(db=db, user=user, request=request, success=True)

    await db.commit()

    return user


@router.post(
    "/local-login",
    response_model=schemas.UserResponse,
    responses=refusals(
        {403: "The request did not come from the station itself.", 404: "The sign-in without a password is off."}
    ),
)
@limiter.limit(RateLimits.LOGIN)
async def local_login(
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
) -> User:
    """Sign the station's own machine in without a password. Off unless configured.

    The whole reasoning – and why a loopback-bound port is the trust boundary rather than this
    check – is in `app/auth/local_autologin.py`. Two answers and no third:

    * **404** when the feature is off, which is the default. A deployment that never configured
      it does not advertise that the route exists.
    * **403** when the `X-Local-Autologin` header is missing or wrong. Only Caddy's
      loopback-only listener stamps it on, and the public `:80` site DELETES whatever a client
      sent, so from the LAN this endpoint can never do anything but 403.

    On success it issues exactly the cookies `POST /auth/login` issues (same helper), for one
    ordinary non-admin account – so everything downstream treats the session as if that person
    had typed their password.
    """
    # Cache-Control on both exits: a shortcut opens this URL on every launch, and a cached
    # 404 would outlive the day the station switches the feature on.
    response.headers["Cache-Control"] = "no-store"

    if not local_autologin.is_enabled():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Nicht gefunden")

    if not local_autologin.secret_matches(request.headers.get(local_autologin.HEADER_NAME)):
        # Worth a line: on the station machine it means the shortcut stopped working, and
        # from anywhere else it means somebody tried to guess the header.
        logger.warning(
            "Local login refused: %s header missing or wrong (from %s)",
            local_autologin.HEADER_NAME,
            get_client_identifier(request),
        )
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Lokale Anmeldung ist nicht erlaubt")

    user = await local_autologin.load_account(db)
    # The boot refuses all three of these (verify_account_on_boot), so getting here means the
    # account changed under a running deployment – deleted, deactivated, or promoted to admin.
    # Refuse rather than hand out a session on a premise nobody re-checked.
    if user is None or not user.is_active or user.role == "admin":
        logger.error(
            "Local login refused: LOCAL_AUTOLOGIN_USER %r is now missing, inactive or an admin",
            settings.local_autologin_user,
        )
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Lokale Anmeldung ist nicht erlaubt")

    await _sign_in(request, response, db, user)

    user.last_login = datetime.now(UTC)

    # `method` puts "this was the loopback shortcut, not a typed password" in the audit row.
    await log_login(db=db, user=user, request=request, method="local_autologin")

    await db.commit()

    return user


@router.post(
    "/refresh",
    response_model=schemas.UserResponse,
    dependencies=[Security(refresh_cookie)],
    responses=refusals({401: "The refresh token is missing, has ended or was revoked, or the account is deactivated."}),
)
@limiter.limit(RateLimits.DEFAULT)
async def refresh_token(
    request: Request,
    response: Response,
    refresh_token: Annotated[str | None, Cookie()] = None,
    db: AsyncSession = Depends(get_db),
) -> User:
    """
    Refresh access token using refresh token.

    The frontend calls this before the access token ends (8 hours), and when a start or a request
    finds it ended. The login itself keeps its end. A marked device gets a new refresh token too.
    """
    if not refresh_token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Refresh-Token fehlt")

    try:
        payload = decode_token(refresh_token)

        # Verify token type
        if payload.get("type") != "refresh":
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Ungültiger Token-Typ")

        # Check if refresh token has been revoked (logout)
        jti = payload.get("jti")
        if not isinstance(jti, str) or not jti or await token_blocklist.is_revoked(jti):
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Token wurde widerrufen")

        user_id = uuid.UUID(payload.get("sub"))

    except (jwt.PyJWTError, ValueError, TypeError):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Ungültiger Refresh-Token") from None

    # Load user
    result = await db.execute(select(User).where(User.id == user_id))
    user = result.scalar_one_or_none()

    if not user:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=ErrorMessages.USER_NOT_FOUND)
    if not user.is_active:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Benutzerkonto ist deaktiviert")

    if payload["user_session_version"] != user.session_version:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Anmeldung wurde widerrufen")

    if station_devices.DEVICE_CLAIM in payload:
        secret = request.cookies.get(station_devices.COOKIE)
        try:
            station = await station_devices.renew(db, user, payload, secret)
        except station_devices.SessionEndedError:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Anmeldung wurde widerrufen") from None
        _set_session_cookies(response, station.access_token, station.refresh_token, station.expires_at)
        if secret is not None:
            set_station_cookie(response, secret)
        return user

    # Create new access token
    access_token = create_access_token(
        data={
            "sub": str(user.id),
            "username": user.username,
            "role": user.role,
            "user_session_version": payload["user_session_version"],
            "family_jti": jti,
            "family_exp": payload["exp"],
        }
    )

    _set_session_cookies(response, access_token)

    return user


@router.post("/logout", response_model=schemas.LogoutResponse, openapi_extra=NO_LOGIN_NEEDED)
async def logout(
    request: Request,
    response: Response,
    access_token: SessionToken = None,
    refresh_token: Annotated[str | None, Cookie()] = None,
    db: AsyncSession = Depends(get_db),
) -> schemas.LogoutResponse:
    """
    Logout by revoking tokens and clearing cookies.

    Adds token JTIs to the blocklist so they cannot be reused,
    even if someone intercepts them before expiry.
    Works whether authenticated or not - just clears cookies.
    """
    # Try to get current user for logging purposes (but don't require it)
    current_user = None
    if access_token:
        try:  # noqa: SIM105 — the comment below is the point; suppress() would hide it
            current_user = await get_session_user(request=request, access_token=access_token, db=db)
        except HTTPException:
            # If token is invalid/expired, that's fine - just clear cookies
            pass

    # The login each credential belongs to: both name the same one, either may be missing.
    families: set[str] = set()

    # Revoke access token by adding JTI to blocklist
    if access_token:
        try:
            # Even an expired access credential can identify a still-live
            # refresh family. Verify its signature, then revoke that family.
            payload = decode_token(access_token, allow_expired=True)
            if payload.get("type") != "access":
                raise jwt.InvalidTokenError("Invalid access token type")
            jti = payload.get("jti")
            exp = payload.get("exp")
            if jti and exp:
                # Convert exp timestamp to datetime
                expires_at = datetime.fromtimestamp(exp, tz=UTC)
                await token_blocklist.revoke(jti, expires_at)
            family = session_family(payload)
            if family is not None:
                families.add(family.jti)
                await token_blocklist.revoke(family.jti, datetime.fromtimestamp(family.expires_at, tz=UTC))
        except (jwt.PyJWTError, ValueError, TypeError):
            # Token already invalid, no need to revoke
            pass

    # Revoke refresh token by adding JTI to blocklist
    if refresh_token:
        try:
            payload = decode_token(refresh_token, allow_expired=True)
            if payload.get("type") != "refresh":
                raise jwt.InvalidTokenError("Invalid refresh token type")
            jti = payload.get("jti")
            exp = payload.get("exp")
            if jti and exp:
                families.add(jti)
                expires_at = datetime.fromtimestamp(exp, tz=UTC)
                await token_blocklist.revoke(jti, expires_at)
        except (jwt.PyJWTError, ValueError, TypeError):
            # Token already invalid, no need to revoke
            pass

    # Log logout event if we have a user
    if current_user:
        await log_logout(db=db, user=current_user, request=request)
    for family_jti in families:
        await station_devices.forget_login(db, family_jti)
    await db.commit()

    # Always clear cookies - must match attributes used when setting them
    cookie_kwargs = _auth_cookie_kwargs()

    response.delete_cookie(key="access_token", **cookie_kwargs)
    response.delete_cookie(key="refresh_token", **cookie_kwargs)
    return schemas.LogoutResponse(message="Erfolgreich abgemeldet")


@router.get("/me", response_model=schemas.UserResponse)
async def get_current_user_info(current_user: SessionUser) -> User:
    """
    Get current authenticated user info.

    Used by frontend to verify authentication status. Also answers an account without a right yet
    (role `pending`): the app shows it a page that says so.
    """
    return current_user


@router.get(
    "/ws-token",
    response_model=schemas.WsTokenResponse,
    responses=refusals({409: "The session must be refreshed first (`session_refresh_required`)."}),
)
async def get_ws_token(request: Request, current_user: CurrentUser) -> schemas.WsTokenResponse:
    """A short-lived token for the Socket.IO connect (sweep 27 §P3.4).

    The socket's own auth reads the `access_token` cookie, which never reaches
    the backend on split-origin deployments (Railway staging, kp.fwo.li →
    kp-api.fwo.li) — every connect was rejected under `ws_require_auth` and
    clients silently fell back to 5s polling. The frontend fetches this token
    same-origin through its proxy (the cookie rides along HERE), then passes it
    in the Socket.IO `auth` payload; the connect handler accepts either.

    Not rate-limited beyond the client's own behaviour: it is fetched once per
    connection attempt, requires a valid session, and grants nothing but a
    60-second connect.
    """
    access_token = None if auth_settings.is_auth_bypassed else request.cookies.get("access_token")
    if not access_token and not auth_settings.is_auth_bypassed:
        raise HTTPException(status_code=401, detail="Anmeldung erforderlich")
    try:
        claims = decode_token(access_token) if access_token else {}
        family = session_family(claims)
    except jwt.PyJWTError:
        # The access token can expire while the auth dependency loads the user.
        raise HTTPException(status_code=401, detail="Anmeldung erforderlich") from None
    if family is None and not auth_settings.is_auth_bypassed:
        # A current credential issued without a family needs a normal refresh
        # before socket admission. Pre-upgrade credentials already failed auth.
        raise HTTPException(status_code=409, detail="session_refresh_required")
    return schemas.WsTokenResponse(
        token=create_ws_token(
            current_user.id,
            current_user.role,
            session_jti=claims.get("jti"),
            session_expires_at=claims.get("exp"),
            family_jti=family.jti if family else None,
            family_expires_at=family.expires_at if family else None,
            user_session_version=claims.get("user_session_version", 0),
        ),
        expires_in=WS_TOKEN_EXPIRE_SECONDS,
    )


@router.get("/microsoft-config", response_model=schemas.MicrosoftAuthConfig)
async def get_microsoft_auth_config() -> schemas.MicrosoftAuthConfig:
    """
    Get Microsoft auth configuration for the frontend.

    Returns client_id, tenant_id, and redirect_uri if Microsoft auth is enabled.
    Never exposes the client secret.
    """
    if not settings.microsoft_auth_enabled:
        return schemas.MicrosoftAuthConfig(enabled=False)

    return schemas.MicrosoftAuthConfig(
        enabled=True,
        client_id=settings.microsoft_client_id,
        tenant_id=settings.microsoft_tenant_id,
        redirect_uri=settings.microsoft_redirect_uri,
    )


async def _free_username(db: AsyncSession, wanted: str) -> str:
    """A username for a NEW account: `wanted`, or `wanted-2`, `wanted-3` … when it is taken.

    A matching e-mail prefix proves no relationship to an existing account, so the new
    Microsoft account never takes that account over. It gets its own, numbered name instead:
    a member's first login must work without an administrator. `users.username` holds 50
    characters; an Entra name can be longer.
    """
    candidate, number = wanted[:50], 1
    while (await db.execute(select(User.id).where(User.username == candidate))).first() is not None:
        number += 1
        suffix = f"-{number}"
        candidate = wanted[: 50 - len(suffix)] + suffix
    return candidate


def _is_on_editor_allowlist(email: str) -> bool:
    """Whether this email gets editor rights on SSO auto-provision.

    SSO_EDITOR_ALLOWLIST is a comma-separated email list, matched
    case-insensitively; surrounding whitespace is ignored.
    """
    allowlist = {entry.strip().lower() for entry in settings.sso_editor_allowlist.split(",") if entry.strip()}
    return email.lower().strip() in allowlist


@router.post(
    "/microsoft-start",
    response_model=schemas.MicrosoftLoginStartResponse,
    responses=refusals({400: "The Microsoft sign-in is not configured."}),
)
@limiter.limit(RateLimits.LOGIN)
async def microsoft_start(
    request: Request,
    response: Response,
    body: schemas.MicrosoftLoginStartRequest | None = None,
    db: AsyncSession = Depends(get_db),
) -> schemas.MicrosoftLoginStartResponse:
    """Start a browser-bound Microsoft login with state, PKCE and an OIDC nonce."""
    if not settings.microsoft_auth_enabled:
        raise HTTPException(status_code=400, detail="Microsoft-Anmeldung ist nicht konfiguriert")
    from ..services.microsoft_auth import LOGIN_COOKIE, LOGIN_TRANSACTION_SECONDS, start_login

    transaction = await start_login(db, select_account=body is not None and body.select_account)
    # Host-only and /: the frontend proxy and the direct /api route share this
    # browser proof. Lax permits Microsoft's top-level callback; LAN HTTP follows
    # the existing auth cookie TLS decision without requiring Web Crypto.
    response.set_cookie(
        LOGIN_COOKIE,
        transaction.browser_secret,
        max_age=LOGIN_TRANSACTION_SECONDS,
        path="/",
        httponly=True,
        secure=auth_settings.cookie_secure,
        samesite="lax",
    )
    response.headers["Cache-Control"] = "no-store"
    return schemas.MicrosoftLoginStartResponse(authorization_url=transaction.authorization_url)


@router.post(
    "/microsoft-login",
    response_model=schemas.UserResponse,
    responses=refusals(
        {
            400: "The Microsoft sign-in is not configured, or the account has no e-mail address.",
            401: "The sign-in has ended, Microsoft refused it, or the account is deactivated.",
            403: "A guest account of the Microsoft tenant.",
            409: "An admin must link this Microsoft account first.",
            502: "Microsoft does not answer.",
        }
    ),
)
@limiter.limit(RateLimits.LOGIN)
async def microsoft_login(
    request: Request,
    response: Response,
    body: schemas.MicrosoftLoginRequest,
    db: AsyncSession = Depends(get_db),
) -> User:
    """
    Login with Microsoft Entra ID authorization code.

    Flow:
        1. Exchange auth code for tokens via Microsoft
        2. Validate & decode ID token
        3. Extract the identity (tenant id + object id); refuse a guest that is not allow-listed
        4. Find the user by that identity; else link an existing account by e-mail once;
           else create a `pending` account, which waits for an administrator (editor when on
              SSO_EDITOR_ALLOWLIST)
        5. Issue app JWT tokens as httpOnly cookies
    """
    if not settings.microsoft_auth_enabled:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Microsoft-Anmeldung ist nicht konfiguriert",
        )

    from ..services.microsoft_auth import (
        LOGIN_COOKIE,
        consume_login,
        exchange_code_for_tokens,
        identity_from_claims,
        is_on_guest_allowlist,
        validate_and_decode_id_token,
    )

    try:
        transaction = await consume_login(db, body.state, request.cookies.get(LOGIN_COOKIE))
    except ValueError:
        raise HTTPException(
            status_code=401,
            detail="Anmeldung abgelaufen oder ungültig. Bitte erneut starten.",
        ) from None
    response.delete_cookie(LOGIN_COOKIE, path="/", secure=auth_settings.cookie_secure, httponly=True, samesite="lax")
    response.headers["Cache-Control"] = "no-store"

    # 1. Exchange auth code for tokens
    try:
        token_response = await exchange_code_for_tokens(body.code, transaction.code_verifier)
    except ValueError as e:
        logger.warning("Microsoft token exchange failed: %s", e)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Microsoft-Anmeldung fehlgeschlagen: Code-Austausch ungültig",
        ) from e
    except Exception as e:
        logger.error("Microsoft token exchange error: %s", e)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Verbindung zu Microsoft fehlgeschlagen",
        ) from e

    # 2. Validate & decode ID token
    try:
        claims = await asyncio.to_thread(validate_and_decode_id_token, token_response["id_token"], transaction.nonce)
    except Exception as e:
        logger.warning("Microsoft ID token validation failed: %s", e)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Microsoft-Token ungültig",
        ) from e

    # 3. Extract identity. tid + oid are the account's identity; the e-mail is not.
    try:
        identity = identity_from_claims(claims)
    except ValueError as e:
        logger.warning("Microsoft ID token without identity: %s", e)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Microsoft-Token ungültig",
        ) from e

    # A guest is in the tenant because somebody shared something with them. That is not a
    # reason to read the board: guests are refused unless SSO_GUEST_ALLOWLIST names them.
    if identity.is_guest and not is_on_guest_allowlist(identity.oid):
        logger.warning("Refused Microsoft guest login (object ID %s, not on SSO_GUEST_ALLOWLIST)", identity.oid)
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Dieses Microsoft-Konto ist ein Gastkonto und muss durch einen Administrator freigegeben werden.",
        )

    # 4. Find the user: by its Microsoft identity, else an account from before by its e-mail
    user = (
        await db.execute(select(User).where(User.microsoft_tid == identity.tid, User.microsoft_oid == identity.oid))
    ).scalar_one_or_none()
    linked = user is not None

    link_by_admin = HTTPException(
        status_code=409, detail="Dieses Microsoft-Konto muss durch einen Administrator verknüpft werden."
    )
    if user is None:
        if not identity.email:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Keine E-Mail-Adresse im Microsoft-Konto gefunden",
            )
        # Row lock: two first logins with one address must not both link the same account.
        matches = (
            (await db.execute(select(User).where(func.lower(User.email) == identity.email).with_for_update()))
            .scalars()
            .all()
        )
        # Never merge: the address belongs to an account of another Microsoft identity, or to
        # several accounts (addresses that differ only in case). And never for a guest, even an
        # allow-listed one: its e-mail is set by its home tenant, so it proves no claim on an
        # account here – an address that matches an admin would hand over that account.
        if len(matches) > 1 or (matches and (matches[0].microsoft_oid is not None or identity.is_guest)):
            raise link_by_admin
        user = matches[0] if matches else None

    # A deactivated account is refused before anything about it is changed.
    if user is not None and not user.is_active:
        await log_login(db=db, user=user, request=request, success=False)
        await db.commit()
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Benutzerkonto ist deaktiviert",
        )

    if user is None:
        username = await _free_username(db, identity.email.split("@")[0])
        # Create new user from Microsoft login. Any tenant member can reach
        # this, so the account has no right until an administrator gives it one;
        # SSO_EDITOR_ALLOWLIST is that word in advance. Existing users keep their role on
        # re-login — allowlist changes never downgrade, and promotion of an
        # already-provisioned user stays a manual admin action.
        role = "editor" if _is_on_editor_allowlist(identity.email) else "pending"
        user = User(
            username=username,
            email=identity.email,
            password_hash=None,
            role=role,
            display_name=identity.display_name or username,
            is_active=True,
            microsoft_tid=identity.tid,
            microsoft_oid=identity.oid,
        )
        db.add(user)
        await db.flush()  # Get the ID
        logger.info("Created new user %s from Microsoft login (role: %s)", username, role)
    elif not linked:
        # An account from before the identity columns: the e-mail links it ONCE, on this login.
        user.microsoft_tid, user.microsoft_oid = identity.tid, identity.oid
    elif identity.email and (user.email or "").lower() != identity.email:
        # Linked already: the e-mail is only a label now. Follow a change when the address is
        # free. When it is not, the login still stands: the object ID is the identity.
        taken = await db.execute(select(User.id).where(func.lower(User.email) == identity.email))
        if taken.first() is None:
            user.email = identity.email

    # Update display name if changed in Microsoft
    if identity.display_name and user.display_name != identity.display_name:
        user.display_name = identity.display_name

    # 5. Issue app JWT tokens
    await _sign_in(request, response, db, user)

    # Update last login
    user.last_login = datetime.now(UTC)

    # Log successful login
    await log_login(db=db, user=user, request=request, success=True)

    await db.commit()

    return user
