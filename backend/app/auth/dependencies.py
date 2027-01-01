"""FastAPI dependency injection for authentication."""

import logging
import time
import uuid
from datetime import UTC
from typing import Annotated

import jwt
from fastapi import Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..archive_scope import keep_to_running
from ..database import get_db
from ..demo_scope import scope_to_login
from ..models import User
from ..utils.error_codes import CodedHTTPException, ErrorCode
from .config import auth_settings
from .schemes import SessionToken
from .security import SessionFamily, decode_token, session_family
from .station_devices import DEVICE_CLAIM
from .token_blocklist import token_blocklist

logger = logging.getLogger(__name__)


async def get_session_user(
    request: Request,
    access_token: SessionToken = None,
    db: AsyncSession = Depends(get_db),
) -> User:
    """
    Who is signed in, from the JWT cookie – also an account that has no right yet.

    Only for the routes about the login itself (`/auth/me`, `/auth/logout`). Everything else asks
    `get_current_user`.

    Raises:
        HTTPException 401: If token missing, invalid, or user not found

    Note: If AUTH_BYPASS_AUTH_DEV is enabled (development only), returns a mock editor user.
    """
    # Development bypass mode - return mock user
    if auth_settings.is_auth_bypassed:
        # Create a mock user for development
        from datetime import datetime

        mock_user = User(
            id=uuid.UUID("00000000-0000-0000-0000-000000000000"),
            username="dev-user",
            password_hash="",  # Not used in bypass mode
            role="admin",  # Admin role for full access in dev mode
            display_name="Development User",
            is_active=True,
            created_at=datetime.now(UTC),  # Required field
            last_login=None,
        )
        # Set on request state for logging/audit
        request.state.user = mock_user
        return mock_user

    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        headers={"WWW-Authenticate": "Bearer"},
    )

    # Check if token present
    if not access_token:
        logger.debug("No access_token cookie found")
        raise credentials_exception

    try:
        # Decode token (never log token content for security)
        payload = decode_token(access_token)

        # Verify token type
        if payload.get("type") != "access":
            raise credentials_exception

        family = session_family(payload)
        if family is not None and family.expires_at <= time.time():
            raise credentials_exception

        # Check if the token or its session family has been revoked (logout) – one lookup
        # for both, this runs on every authenticated request.
        jti = payload.get("jti")
        revocable = [j for j in (jti, family.jti if family is not None else None) if j]
        if revocable and await token_blocklist.is_revoked(*revocable):
            logger.debug("Token has been revoked")
            raise credentials_exception

        # Extract user ID
        user_id_str: str | None = payload.get("sub")
        if user_id_str is None:
            raise credentials_exception

        user_id = uuid.UUID(user_id_str)

    except jwt.PyJWTError:
        logger.debug("JWT decoding failed")
        raise credentials_exception from None
    except ValueError:  # Invalid UUID
        logger.debug("Invalid user ID format in token")
        raise credentials_exception from None

    # Load user from database
    result = await db.execute(select(User).where(User.id == user_id))
    user = result.scalar_one_or_none()

    if user is None:
        logger.debug("User from token not found in database")
        raise credentials_exception

    # Check if user is active
    if not user.is_active:
        logger.debug("User %s is deactivated", user.username)
        raise credentials_exception

    if payload["user_session_version"] != user.session_version:
        raise credentials_exception

    # A marked device never holds an administrator's rights, however the role got there.
    if DEVICE_CLAIM in payload and user.role == "admin":
        raise credentials_exception

    logger.debug("User authenticated: %s", user.username)

    # Set user on request state for middleware access
    request.state.user = user
    # The public demo: every visitor shares this account, the login session tells them apart.
    login = family if family is not None else SessionFamily(payload["jti"], float(payload["exp"]))
    scope_to_login(db, login.jti, login.expires_at)

    return user


async def get_current_user(
    request: Request,
    access_token: SessionToken = None,
    db: AsyncSession = Depends(get_db),
) -> User:
    """
    The signed-in user with a right on the board (viewer, editor or admin).

    Dependency injection:
        current_user: User = Depends(get_current_user)

    A viewer's request reads the running Ereignisse only (app/archive_scope.py).

    Raises:
        HTTPException 401: If token missing, invalid, or user not found
        CodedHTTPException 403: If no administrator allowed the account yet, or a viewer asks for
            an archived Ereignis
    """
    user = await get_session_user(request, access_token, db)
    if user.role == "pending":
        raise CodedHTTPException(
            status.HTTP_403_FORBIDDEN,
            ErrorCode.ACCOUNT_PENDING,
            "Dieses Konto ist noch nicht freigegeben. Bitte einen Administrator um die Freigabe.",
        )
    await keep_to_running(db, user, request)
    return user


async def get_current_editor(current_user: Annotated[User, Depends(get_current_user)]) -> User:
    """
    Verify current user has 'editor' or 'admin' role.

    Dependency injection:
        current_user: User = Depends(get_current_editor)

    Raises:
        HTTPException 403: If user is not an editor or admin
    """
    if current_user.role not in ("editor", "admin"):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Bearbeiter-Berechtigung erforderlich")
    return current_user


async def get_current_admin(current_user: Annotated[User, Depends(get_current_user)]) -> User:
    """
    Verify current user has 'admin' role.

    Dependency injection:
        current_user: User = Depends(get_current_admin)

    Raises:
        HTTPException 403: If user is not an admin
    """
    if current_user.role != "admin":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin-Berechtigung erforderlich")
    return current_user


async def get_optional_user(
    request: Request,
    access_token: SessionToken = None,
    db: AsyncSession = Depends(get_db),
) -> User | None:
    """
    The logged-in user, or None for an anonymous caller or a session that is no longer valid.

    For the doors a person with a Rück login does not have to knock on (the Feld-Code): the
    session counts IN PLACE OF the code, never in addition to it – the caller decides which
    roles qualify (the Feld door: editor and admin only) – and every check
    `get_current_user` makes (expiry, logout, deactivation, session version) still decides —
    an expired session is simply «no session», and the caller falls back to the code. An account
    without a right yet counts as no session too.
    """
    try:
        return await get_current_user(request, access_token, db)
    except CodedHTTPException as exc:
        if exc.code == ErrorCode.ACCOUNT_PENDING:
            return None
        raise
    except HTTPException as exc:
        if exc.status_code == status.HTTP_401_UNAUTHORIZED:
            return None
        raise


# Convenience type aliases
OptionalUser = Annotated[User | None, Depends(get_optional_user)]
SessionUser = Annotated[User, Depends(get_session_user)]
CurrentUser = Annotated[User, Depends(get_current_user)]
CurrentEditor = Annotated[User, Depends(get_current_editor)]
CurrentAdmin = Annotated[User, Depends(get_current_admin)]
