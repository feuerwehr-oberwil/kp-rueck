"""Audit logging service for comprehensive action tracking."""

import uuid
from datetime import UTC, datetime
from typing import Any

from fastapi import Request
from sqlalchemy.ext.asyncio import AsyncSession

from ..middleware.rate_limit import client_ip
from ..models import AuditLog, User

# Fields that should never be logged for security reasons
SENSITIVE_FIELDS = frozenset(
    {
        # Authentication
        "password",
        "password_hash",
        "token",
        "access_token",
        "refresh_token",
        "secret",
        "secret_key",
        "api_key",
        # Personal identifiable information
        "email",
        "phone",
        "phone_number",
        # Other sensitive data
        "credit_card",
        "card_number",
        "cvv",
        "ssn",
        "social_security",
    }
)


def _sanitize_changes(changes: dict[str, Any] | None) -> dict[str, Any] | None:
    """
    Remove sensitive fields from changes dict before logging.

    Security: Prevents passwords, tokens, and PII from being stored in audit logs.
    """
    if changes is None:
        return None

    def sanitize_value(key: str, value: Any) -> Any:
        """Recursively sanitize nested dictionaries."""
        # Check if key contains sensitive field name (case-insensitive)
        key_lower = key.lower()
        for sensitive in SENSITIVE_FIELDS:
            if sensitive in key_lower:
                return "[REDACTED]"

        # Recursively sanitize nested dicts
        if isinstance(value, dict):
            return {k: sanitize_value(k, v) for k, v in value.items()}

        # Recursively sanitize lists
        if isinstance(value, list):
            return [sanitize_value(key, item) if isinstance(item, dict) else item for item in value]

        return value

    return {k: sanitize_value(k, v) for k, v in changes.items()}


async def log_action(
    db: AsyncSession,
    action_type: str,
    resource_type: str,
    resource_id: uuid.UUID | None = None,
    user: User | None = None,
    changes: dict[str, Any] | None = None,
    request: Request | None = None,
) -> AuditLog:
    """
    Create an audit log entry.

    Args:
        db: Database session
        action_type: Type of action (create, update, delete, assign, login, etc.)
        resource_type: Type of resource affected (incident, vehicle, personnel, etc.)
        resource_id: UUID of affected resource (if applicable)
        user: User who performed the action (None for system actions)
        changes: Before/after state for updates (JSON format)
        request: FastAPI request object (for IP/user-agent capture)

    Returns:
        Created AuditLog instance

    Example usage:
        await log_action(
            db=db,
            action_type="update",
            resource_type="incident",
            resource_id=incident.id,
            user=current_user,
            changes={
                "before": {"status": "incoming"},
                "after": {"status": "reko"}
            },
            request=request
        )
    """
    audit_entry = _entry(action_type, resource_type, resource_id, user, changes, request)
    db.add(audit_entry)
    await db.flush()  # Don't commit yet (let caller handle transaction)

    return audit_entry


def _entry(
    action_type: str,
    resource_type: str,
    resource_id: uuid.UUID | None,
    user: User | None,
    changes: dict[str, Any] | None,
    request: Request | None,
) -> AuditLog:
    """One audit row, not yet in the session."""
    ip_address = None
    user_agent = None

    if request:
        # One shared implementation with the rate limiter — see middleware/rate_limit.py.
        # Reading the leftmost X-Forwarded-For entry, as this used to, let any caller write
        # their own address into the audit trail.
        ip_address = client_ip(request)
        user_agent = request.headers.get("User-Agent")

    # Skip user_id if it's the auth bypass mock user (doesn't exist in DB)
    user_id = None
    if user and str(user.id) != "00000000-0000-0000-0000-000000000000":
        user_id = user.id

    return AuditLog(
        user_id=user_id,
        action_type=action_type,
        resource_type=resource_type,
        resource_id=resource_id,
        # Sensitive data never reaches the trail.
        changes_json=_sanitize_changes(changes),
        ip_address=ip_address,
        user_agent=user_agent,
        timestamp=datetime.now(UTC),
    )


async def log_actions(
    db: AsyncSession,
    action_type: str,
    resource_type: str,
    rows: list[tuple[uuid.UUID, dict[str, Any]]],
    user: User | None = None,
    request: Request | None = None,
) -> None:
    """One audit entry for each ``(resource_id, changes)``, written in one insert: a sweep over
    many rows («Alle auschecken») keeps an entry per person without a statement per person."""
    db.add_all([_entry(action_type, resource_type, rid, user, changes, request) for rid, changes in rows])
    await db.flush()


async def log_login(
    db: AsyncSession, user: User, request: Request, success: bool = True, method: str | None = None
) -> AuditLog:
    """
    Log login attempt (success or failure).

    Args:
        db: Database session
        user: User attempting login
        request: Request object
        success: Whether login succeeded
        method: How the credential was presented, when it was NOT an ordinary password –
            today only "local_autologin", the station machine's passwordless loopback login
            (app/auth/local_autologin.py). Recorded in `changes` so a reader of the audit log
            can tell that session apart from one somebody typed a password for, without a
            second action_type that the audit filter and the Einsatztagebuch would both have
            to learn.

    Returns:
        Created AuditLog instance
    """
    action_type = "login_success" if success else "login_failure"

    return await log_action(
        db=db,
        action_type=action_type,
        resource_type="user",
        resource_id=user.id,
        user=user if success else None,
        changes={"method": method} if method else None,
        request=request,
    )


async def log_logout(db: AsyncSession, user: User, request: Request) -> AuditLog:
    """Log logout event."""
    return await log_action(
        db=db,
        action_type="logout",
        resource_type="user",
        resource_id=user.id,
        user=user,
        request=request,
    )


def calculate_changes(before: dict[str, Any], after: dict[str, Any]) -> dict[str, Any]:
    """
    Calculate diff between before/after states.

    Args:
        before: Previous state
        after: New state

    Returns:
        Dict with before/after values for changed fields only

    Example:
        before = {"status": "incoming", "priority": "high"}
        after = {"status": "reko", "priority": "high"}
        result = {
            "status": {"before": "incoming", "after": "reko"}
        }
    """
    changes = {}

    # Find all keys (from both dicts)
    all_keys = set(before.keys()) | set(after.keys())

    for key in all_keys:
        before_val = before.get(key)
        after_val = after.get(key)

        if before_val != after_val:
            changes[key] = {
                "before": before_val,
                "after": after_val,
            }

    return changes
