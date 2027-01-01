"""Token generation and validation for check-in forms and reko forms."""

import hmac
from base64 import b64decode, urlsafe_b64encode
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal
from uuid import UUID

import jwt

from ..config import get_settings

settings = get_settings()


# The three share links of an Ereignis. The value is the token's `type` claim.
LinkKind = Literal["checkin", "viewer", "alarm"]


@dataclass(frozen=True, slots=True)
class LinkClaims:
    """What a valid share-link token says: its Ereignis and the generation it was issued with."""

    event_id: UUID
    generation: int


# How long a link of each kind lives. The alarm link is long-lived (30 days) so a phone desk
# can post or bookmark it for the duration of an Ereignis; it grants write access (it creates
# Einsätze), so its routes are strictly rate-limited and flag what comes in.
LINK_VALID_HOURS: dict[LinkKind, int] = {"checkin": 24, "viewer": 24, "alarm": 720}


def generate_link_token(kind: LinkKind, event_id: UUID, generation: int = 0, expires_hours: int | None = None) -> str:
    """Sign a share-link token. Routes issue links through `services/share_links.issue`,
    which passes the Ereignis's current generation."""
    payload = {
        "event_id": str(event_id),
        "exp": datetime.now(UTC) + timedelta(hours=LINK_VALID_HOURS[kind] if expires_hours is None else expires_hours),
        "type": kind,
        "gen": generation,
    }
    return jwt.encode(payload, settings.secret_key, algorithm="HS256")


def link_claims(token: str, kind: LinkKind) -> LinkClaims | None:
    """Read a share-link token: signature, expiry and kind. None when any of them is wrong.

    This does NOT say that the link still opens its Ereignis: it may have been revoked.
    Routes ask `services/share_links.event_of`, which compares the generation.
    """
    try:
        payload = jwt.decode(token, settings.secret_key, algorithms=["HS256"], options={"require": ["exp"]})
        # A link issued before generations existed carries none: it is generation 0.
        generation = payload.get("gen", 0)
        if payload.get("type") != kind or type(generation) is not int or generation < 0:
            return None
        return LinkClaims(event_id=UUID(payload["event_id"]), generation=generation)
    except (jwt.InvalidTokenError, KeyError, ValueError, TypeError, AttributeError):
        return None


# ============================================
# THE CHECK-IN POSTER
# ============================================


def _poster_signature(poster_id: UUID) -> bytes:
    return hmac.digest(settings.secret_key.encode(), b"checkin_poster:" + poster_id.bytes, "sha256")[:16]


def generate_poster_token(poster_id: UUID) -> str:
    """The token in the fixed poster's QR: the id and its signature. Not a JWT, because a short
    address makes a coarse code that a phone reads from a distance. It never expires: it is good
    while `poster_id` is the current one (`services/checkin_poster.is_valid`)."""
    return urlsafe_b64encode(poster_id.bytes + _poster_signature(poster_id)).decode().rstrip("=")


def poster_id_of(token: str) -> UUID | None:
    """The poster a token was made for; None when it is forged or of another kind."""
    try:
        raw = b64decode(token + "=" * (-len(token) % 4), altchars=b"-_", validate=True)
    except ValueError:
        return None
    if len(raw) != 32:
        return None
    poster_id = UUID(bytes=raw[:16])
    return poster_id if hmac.compare_digest(raw[16:], _poster_signature(poster_id)) else None


# ============================================
# REKO FORM TOKENS
# ============================================

# Retire old links whose field-device provenance cannot be established.
# Routine releases must retain this version so new links keep their lifetime.
FORM_CREDENTIAL_VERSION = 1


@dataclass(frozen=True, slots=True)
class FormTokenBinding:
    """A field-derived form lives and dies with its original device claim."""

    claim_id: UUID
    event_id: UUID
    personnel_id: UUID


@dataclass(frozen=True, slots=True)
class FormTokenClaims:
    field_binding: FormTokenBinding | None = None


def generate_form_token(
    incident_id: str,
    form_type: str = "reko",
    expires_hours: int = 24,
    *,
    field_binding: FormTokenBinding | None = None,
) -> str:
    """
    Generate a secure JWT token for Reko form access.

    SECURITY: Uses JWT with expiration instead of deterministic hash.
    Tokens expire after 24 hours by default to limit exposure.

    Args:
        incident_id: Incident UUID
        form_type: Type of form (e.g., 'reko')
        expires_hours: Token expiration time in hours (default: 24)
        field_binding: Device provenance for a credential minted from /feld

    Returns:
        JWT token string with expiration
    """
    import uuid

    # Token expires in 24 hours (or specified duration)
    expiration = datetime.now(UTC) + timedelta(hours=expires_hours)

    payload = {
        "incident_id": incident_id,
        "form_type": form_type,
        "exp": expiration,
        "iat": datetime.now(UTC),  # Issued at
        "jti": str(uuid.uuid4()),  # Unique JWT ID for token tracking
        "type": "reko_form",
        "form_version": FORM_CREDENTIAL_VERSION,
    }
    if field_binding is not None:
        payload["field_claim_id"] = str(field_binding.claim_id)
        payload["field_event_id"] = str(field_binding.event_id)
        payload["field_personnel_id"] = str(field_binding.personnel_id)

    token = jwt.encode(payload, settings.secret_key, algorithm="HS256")
    return token


def decode_form_token(token: str, incident_id: str, form_type: str = "reko") -> FormTokenClaims | None:
    """
    Verify JWT token is valid and matches incident and form type.

    SECURITY: Checks token signature, expiration, and incident_id match.

    Args:
        token: JWT token to validate
        incident_id: Expected incident UUID
        form_type: Expected form type (e.g., 'reko')

    Returns:
        Validated claims, or None when token signature, scope or binding is invalid
    """
    try:
        # Decode and verify token (automatically checks expiration)
        payload = jwt.decode(token, settings.secret_key, algorithms=["HS256"])

        # Verify token type
        if payload.get("type") != "reko_form":
            return None
        version = payload.get("form_version")
        if type(version) is not int or version != FORM_CREDENTIAL_VERSION:
            return None

        # Verify incident_id matches
        if payload.get("incident_id") != incident_id:
            return None

        # Verify form_type matches
        if payload.get("form_type") != form_type:
            return None

        binding_keys = ("field_claim_id", "field_event_id", "field_personnel_id")
        if any(key in payload for key in binding_keys):
            # Partial or malformed provenance must never degrade to an unbound
            # standalone credential, which would bypass the database check.
            return FormTokenClaims(
                FormTokenBinding(
                    claim_id=UUID(payload["field_claim_id"]),
                    event_id=UUID(payload["field_event_id"]),
                    personnel_id=UUID(payload["field_personnel_id"]),
                )
            )
        return FormTokenClaims()

    except jwt.ExpiredSignatureError:
        # Token has expired
        return None
    except (jwt.InvalidTokenError, KeyError, ValueError, TypeError, AttributeError):
        # Invalid token format or missing fields
        return None


def validate_form_token(token: str, incident_id: str, form_type: str = "reko") -> bool:
    """Validate signature/scope; HTTP admissions also check field-claim revocation."""
    return decode_form_token(token, incident_id, form_type) is not None


# ============================================
# FIELD (/feld) TOKENS
# ============================================


@dataclass(frozen=True, slots=True)
class FeldTokenClaims:
    """What a valid `/feld` token says about its holder.

    A field token comes in three strengths, and which one you hold decides what
    you may do (plan 26, decisions 13 and 18):

    **link** — ``unlocked=False``, no person. What the poster QR and the printed
    Einsatzzettel carry. On its own it opens *nothing*: it is the right to be
    asked for the Feld-Code, and that is all. This is what makes a forwarded
    link or a three-week-old slip in a vehicle harmless.

    **unlocked** — ``unlocked=True`` plus a short-lived ``unlock_id``, no person
    yet. The database grant permits the picker and exactly one claim exchange.
    Rotation and logout-all revoke outstanding grants.

    **bound** — ``unlocked=True`` plus ``personnel_id`` and ``claim_id``. Minted
    when the person picks themselves. Every endpoint refuses to act as anybody
    else, so from here on the device provably cannot speak for another crew.
    ``claim_id`` points at the ``feld_device_claims`` row, which is what makes
    "alle Geräte abmelden" possible at all — a JWT cannot otherwise be recalled.
    """

    event_id: UUID
    personnel_id: UUID | None = None
    unlocked: bool = False
    claim_id: UUID | None = None
    unlock_id: UUID | None = None


def generate_feld_token(
    event_id: UUID,
    personnel_id: UUID | None = None,
    expires_hours: int = 720,
    *,
    unlocked: bool = False,
    claim_id: UUID | None = None,
    unlock_id: UUID | None = None,
    expires_minutes: int | None = None,
) -> str:
    """
    Generate a JWT token for the `/feld` field surface.

    Long-lived by default (30 days), mirroring the alarm token: a storm Ereignis
    runs for days and this QR lives on a printed poster in the vehicle hall.

    **What each strength is worth** — see ``FeldTokenClaims``. The default, with
    no arguments beyond the event, is the weakest one on purpose: that is what
    the poster QR and the Einsatzzettel carry, and it opens nothing until
    somebody types the Feld-Code. Handing out the stronger forms is the job of
    the exchange in `api/feld.py`, which is the only place that has seen the
    code.

    Args:
        event_id: UUID of the event this field surface is for
        personnel_id: bind the token to one person (default: unbound)
        expires_hours: Token expiration time in hours (default: 720 = 30 days)
        unlocked: the Feld-Code has been entered on this device
        claim_id: the ``feld_device_claims`` row this token lives or dies with
        unlock_id: the single-use ``feld_unlock_claims`` row for the picker
        expires_minutes: shorter lifetime for intermediate picker tokens

    Returns:
        JWT token string containing the claims above and an expiration
    """
    lifetime = timedelta(minutes=expires_minutes) if expires_minutes is not None else timedelta(hours=expires_hours)
    expiration = datetime.now(UTC) + lifetime

    payload: dict[str, object] = {
        "event_id": str(event_id),
        "exp": expiration,
        "type": "feld",
    }
    if personnel_id is not None:
        payload["personnel_id"] = str(personnel_id)
    if unlocked:
        payload["unlocked"] = True
    if claim_id is not None:
        payload["claim_id"] = str(claim_id)
    if unlock_id is not None:
        payload["unlock_id"] = str(unlock_id)

    token = jwt.encode(payload, settings.secret_key, algorithm="HS256")
    return token


def validate_feld_token(token: str) -> FeldTokenClaims | None:
    """
    Validate a `/feld` token and extract its claims.

    Args:
        token: The JWT token string to validate

    Returns:
        The token's claims if it is valid, None otherwise. A token whose
        `personnel_id` or `claim_id` is present but unreadable is rejected
        outright rather than degraded to a weaker one — a broken binding must
        never widen access, and a bound token that quietly fell back to
        "unlocked, no person" would be exactly that.
    """
    try:
        payload = jwt.decode(token, settings.secret_key, algorithms=["HS256"], options={"require": ["exp"]})

        # Check token type — a checkin/viewer/alarm token must
        # never open this door, and vice versa.
        if payload.get("type") != "feld":
            return None

        event_id_str = payload.get("event_id")
        if not event_id_str:
            return None

        personnel_id_str = payload.get("personnel_id")
        claim_id_str = payload.get("claim_id")
        unlock_id_str = payload.get("unlock_id")
        unlocked = payload.get("unlocked", False)
        if not isinstance(unlocked, bool):
            return None
        # Accept exactly the three stages. Legacy unbound unlocked tokens had
        # no revocable grant and cannot safely be exchanged after this upgrade.
        if unlocked:
            bound = personnel_id_str is not None and claim_id_str is not None and unlock_id_str is None
            picker = personnel_id_str is None and claim_id_str is None and unlock_id_str is not None
            if not (bound or picker):
                return None
        elif any(value is not None for value in (personnel_id_str, claim_id_str, unlock_id_str)):
            return None
        if any(
            value is not None and not isinstance(value, str)
            for value in (event_id_str, personnel_id_str, claim_id_str, unlock_id_str)
        ):
            return None
        return FeldTokenClaims(
            event_id=UUID(event_id_str),
            personnel_id=UUID(personnel_id_str) if personnel_id_str is not None else None,
            unlocked=unlocked,
            claim_id=UUID(claim_id_str) if claim_id_str is not None else None,
            unlock_id=UUID(unlock_id_str) if unlock_id_str is not None else None,
        )
    except (jwt.ExpiredSignatureError, jwt.InvalidTokenError, ValueError):
        return None
