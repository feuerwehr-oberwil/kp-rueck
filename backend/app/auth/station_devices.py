"""«Stations-PC»: a device whose login with one account lasts 90 days instead of 7.

An administrator marks the browser once for one account (`mark`). The mark is a random secret in
an httpOnly cookie, of which the database keeps the SHA-256. It opens nothing by itself: the
account still signs in, and only a login of THAT account on THAT browser becomes a long one
(`begin_login`). The end is fixed at 90 days after the login; a renewal never moves it.

What ends it early:
- an administrator removes the mark (`end`): the login family goes onto the token blocklist, which
  every request, renewal and socket already asks;
- «Abmelden» ends the login and keeps the mark;
- a new password or a deactivated account, as for every login (`users.session_version`);
- the account becomes an administrator (`end_for_user`). Whoever stands at the PC has the rights
  of its account, so an administrator's never stays signed in there.

A renewal (`renew`) changes nothing about the login, so it is safe to repeat and to run at once in
several tabs or workers: every copy of a live login stays good until one of the above.

Lock order: the account's row, then the device's (`update_user` holds the account first as well).
"""

import hashlib
import secrets
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from ..models import StationDevice, User
from ..utils.error_codes import DomainError, ErrorCode
from .config import auth_settings
from .security import create_access_token, create_refresh_token
from .token_blocklist import token_blocklist

COOKIE = "station_device"
#: The longest a browser keeps a cookie. Each login writes it again.
COOKIE_MAX_AGE = 400 * 24 * 60 * 60
#: The claim of a token that belongs to a marked device: the device's id.
DEVICE_CLAIM = "station_device"


class SessionEndedError(Exception):
    """This login of a marked device is over; the person signs in again."""


@dataclass(frozen=True)
class SessionTokens:
    access_token: str
    refresh_token: str
    expires_at: datetime


def _digest(secret: str) -> str:
    return hashlib.sha256(secret.encode()).hexdigest()


def _may_hold_mark(user: User) -> bool:
    return user.is_active and user.role in ("editor", "viewer")


async def _end_session(db: AsyncSession, device: StationDevice) -> None:
    """Revoke the device's login in this transaction. The mark stays."""
    if device.session_jti and device.session_expires_at:
        await token_blocklist.revoke_in(db, device.session_jti, device.session_expires_at)
    device.session_jti = device.session_expires_at = device.session_user_version = None


async def find(db: AsyncSession, secret: str | None, *, lock: bool = True) -> StationDevice | None:
    """The marked device this cookie belongs to. Locked: a removal and a login do not cross."""
    if not secret:
        return None
    query = select(StationDevice).where(StationDevice.secret_hash == _digest(secret))
    device: StationDevice | None = await db.scalar(query.with_for_update() if lock else query)
    return device


async def mark(
    db: AsyncSession, *, user_id: uuid.UUID, label: str, marked_by: str, replaces: str | None
) -> tuple[StationDevice, str]:
    """Mark a browser for one account; returns the row and the secret for its cookie.

    `replaces`: the mark the browser already carries. One device has one mark, so that one ends.
    """
    user = await db.scalar(select(User).where(User.id == user_id).with_for_update())
    if user is None or not user.is_active or user.role == "pending":
        raise DomainError(ErrorCode.STATION_DEVICE_NO_ACCOUNT, "Dieses Konto kann sich nicht anmelden.")
    if user.role == "admin":
        raise DomainError(
            ErrorCode.STATION_DEVICE_ADMIN,
            "Ein Admin-Konto bleibt nicht 90 Tage angemeldet: Wer an diesem PC steht, könnte sonst Benutzer und "
            "Einstellungen ändern. Nimm ein Stationskonto ohne Admin-Recht.",
        )
    if previous := await find(db, replaces):
        await end(db, previous)
    secret = secrets.token_urlsafe(32)
    device = StationDevice(user_id=user.id, label=label, secret_hash=_digest(secret), marked_by=marked_by)
    db.add(device)
    await db.flush()
    await db.refresh(device)
    return device, secret


async def end(db: AsyncSession, device: StationDevice) -> None:
    """Take the mark away and end its login, both with this transaction's commit."""
    await _end_session(db, device)
    await db.delete(device)
    await db.flush()


async def end_for_user(db: AsyncSession, user_id: uuid.UUID) -> None:
    """Every mark of an account. The caller holds the account's row."""
    devices = await db.scalars(
        select(StationDevice).where(StationDevice.user_id == user_id).order_by(StationDevice.id).with_for_update()
    )
    for device in devices.all():
        await end(db, device)


async def begin_login(db: AsyncSession, user: User, secret: str | None) -> SessionTokens | None:
    """The long login of a marked device, or None: an ordinary login. SessionEndedError when the
    account changed after its password was checked."""
    if not secret:
        return None
    await db.flush()
    verified = user.session_version
    # The account as it is now: an administrator may be changing it.
    await db.refresh(user, with_for_update=True)
    if user.session_version != verified or not user.is_active:
        raise SessionEndedError
    device = await find(db, secret)
    if device is None or device.user_id != user.id or not _may_hold_mark(user):
        return None
    now = datetime.now(UTC)
    # A second sign-in (two windows, a lost answer) joins the live login instead of ending it.
    if (
        device.session_jti is None
        or device.session_user_version != user.session_version
        or await token_blocklist.is_revoked(device.session_jti)
    ):
        device.session_jti = str(uuid.uuid4())
    # Whole seconds: a token's `exp` has no fraction.
    expires_at = now.replace(microsecond=0) + timedelta(days=auth_settings.STATION_TOKEN_EXPIRE_DAYS)
    device.session_expires_at, device.session_user_version, device.last_used_at = expires_at, user.session_version, now
    await db.flush()
    account = {"sub": str(user.id), "user_session_version": user.session_version, DEVICE_CLAIM: str(device.id)}
    family = {"family_jti": device.session_jti, "family_exp": expires_at.timestamp()}
    return SessionTokens(
        access_token=create_access_token({**account, **family, "username": user.username, "role": user.role}),
        refresh_token=create_refresh_token(account, jti=device.session_jti, expires_at=expires_at),
        expires_at=expires_at,
    )


async def renew(db: AsyncSession, user: User, claims: dict[str, Any], secret: str | None) -> None:
    """May this login go on? SessionEndedError when the mark, the browser or the account is not the
    one of that login any more. Takes no lock: what ends a login also ends the token made here."""
    device = await find(db, secret, lock=False)
    if (
        device is None
        or str(device.id) != claims.get(DEVICE_CLAIM)
        or device.session_jti != claims.get("jti")
        or device.user_id != user.id
        or not _may_hold_mark(user)
    ):
        raise SessionEndedError
    # A statement, not the loaded row: an administrator may have removed it since.
    await db.execute(update(StationDevice).where(StationDevice.id == device.id).values(last_used_at=datetime.now(UTC)))


async def forget_login(db: AsyncSession, session_jti: str) -> None:
    """«Abmelden» on a marked device: its login is over, the mark stays."""
    device = await db.scalar(select(StationDevice).where(StationDevice.session_jti == session_jti).with_for_update())
    if device is not None:
        await _end_session(db, device)
        await db.flush()
