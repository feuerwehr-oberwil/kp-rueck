"""Rate limiting middleware using slowapi.

Uses pure ASGI middleware (not BaseHTTPMiddleware) to avoid
TaskGroup/ExceptionGroup crashes when stacked with other middlewares.

Provides protection against:
- Brute force attacks on authentication endpoints
- DoS attacks through resource-heavy endpoints
- API abuse

Configuration:
- Auth endpoints: Stricter limits (5/minute for login)
- General API: Moderate limits (100/minute)
- Health checks: No limits

Features:
- X-RateLimit-* headers on all responses
- Retry-After header on 429 responses
"""

import ipaddress
import re
import secrets
import time
from typing import Literal

from slowapi import Limiter
from slowapi.errors import RateLimitExceeded
from slowapi.util import get_remote_address
from starlette.requests import Request
from starlette.responses import JSONResponse

from ..config import settings

# The caller's address as the frontend's `/backend-api` proxy saw it, and the secret that
# proves the header came from that proxy (CLIENT_ADDRESS_SECRET, set on both services).
CLIENT_ADDRESS_HEADER = "X-KP-Client-Address"
CLIENT_ADDRESS_SECRET_HEADER = "X-KP-Client-Address-Secret"  # noqa: S105 – a header name, not a secret

ClientIpSource = Literal["frontend-proxy", "x-forwarded-for", "socket"]


def client_ip_and_source(request: Request) -> tuple[str | None, ClientIpSource]:
    """The caller's IP address in a way a caller cannot forge, and where it was read from.

    **From the frontend proxy, when it proves itself.** On Railway the browser's HTTP calls go
    browser → edge → frontend → `API_URL` (the backend's PUBLIC domain) → edge → backend. The
    second edge rewrites X-Forwarded-For to «frontend, edge node», so the entry read below is
    the same for every caller. The proxy therefore sends the caller's address (the X-Real-IP its
    own edge set) in `X-KP-Client-Address`, with `CLIENT_ADDRESS_SECRET`; only a
    request carrying that secret is believed. Direct callers (the WebSocket, webhooks, the
    print agent) never carry it and fall through to the rule below.

    **Otherwise X-Forwarded-For**: the client writes this header first and each proxy appends,
    so its LEFTMOST entry is whatever the caller typed. The trustworthy entry is the one OUR
    OWN outermost proxy appended, i.e. the `trusted_proxy_count`-th from the right (one hop:
    Caddy in the compose stack, Railway's edge for a direct call). Behind Caddy the frontend
    proxy reaches the backend on the private network, adds no hop, and needs no secret.

    Set `TRUSTED_PROXY_COUNT=0` when the app is directly exposed with no proxy in front:
    then the header is ignored entirely and only the socket address counts.
    """
    secret = settings.client_address_secret
    if secret:
        sent = request.headers.get(CLIENT_ADDRESS_SECRET_HEADER, "")
        address = _ip(request.headers.get(CLIENT_ADDRESS_HEADER))
        if address and secrets.compare_digest(sent.encode(), secret.encode()):
            return address, "frontend-proxy"

    count = settings.trusted_proxy_count
    if count > 0:
        forwarded = request.headers.get("X-Forwarded-For")
        if forwarded:
            hops = [part.strip() for part in forwarded.split(",") if part.strip()]
            if len(hops) >= count:
                return hops[-count], "x-forwarded-for"
            # Fewer hops than configured: the request did not traverse the expected
            # chain. Trust the socket instead of guessing.

    return (request.client.host if request.client else None), "socket"


def _ip(raw: str | None) -> str | None:
    try:
        return str(ipaddress.ip_address((raw or "").strip()))
    except ValueError:
        return None


def client_ip(request: Request) -> str | None:
    """The caller's IP address – see `client_ip_and_source` for how it is read."""
    return client_ip_and_source(request)[0]


def get_client_identifier(request: Request) -> str:
    """Get client identifier for rate limiting."""
    return client_ip(request) or get_remote_address(request)


# Create limiter instance with custom key function
# headers_enabled=False: _inject_headers requires Response objects but FastAPI
# endpoints return dicts. Header injection crashes with "parameter `response`
# must be an instance of starlette.responses.Response". Rate limit enforcement
# still works – 429 responses are handled by rate_limit_exceeded_handler.
limiter = Limiter(
    key_func=get_client_identifier,
    headers_enabled=False,
)


# Rate limit constants - centralized for easy adjustment
class RateLimits:
    """Rate limit configurations."""

    # Authentication.
    #
    # LOGIN is deliberately NOT the brute-force control. It keys on client IP
    # and counts every attempt, successful ones included – and a command post
    # NATs every tablet and wall display behind one public IP, so a tight
    # value here locked out the whole crew whenever a few people signed in
    # within the same minute, with no recovery but waiting.
    #
    # Brute force is handled by auth/login_throttle.py, which keys on
    # (IP, username) and counts only FAILURES. This ceiling just blunts
    # username spraying from a single host, so it sits well above legitimate
    # command-post traffic. Tune via LOGIN_RATE_LIMIT_PER_IP.
    LOGIN = settings.login_rate_limit_per_ip

    # Handing a credential back to an admin who asked for it (the alarm webhook secret).
    # Deliberately loose enough that an admin copying it into a dispatch provider's form,
    # fumbling it and asking again is not locked out, and tight enough that the endpoint is
    # useless as an oracle if a session is ever stolen. Every call is in the audit log.
    SECRET_REVEAL = "10/minute"  # noqa: S105 – a rate limit, not a secret

    # The client-error sink has no login (the boot screen reports before anyone is signed
    # in), so the ceiling is per client IP: well above a crashing wall display behind the
    # station's NAT, far below what it takes to rotate the backend's log window away.
    CLIENT_ERROR = "60/minute"

    # General API - moderate limits
    DEFAULT = "100/minute"

    # Demo mode - tighter limits
    DEMO_RESET = "2/hour"
    DEMO_SANDBOX = "10/hour"
    # «Neues Ereignis» on the public demo only (api/events.py): per address, so one visitor
    # with many logins cannot fill the demo's Ereignisse. A login owns five at most.
    DEMO_EVENT = "10/hour"

    # Resource-intensive endpoints
    EXPORT = "10/minute"

    # File uploads
    PHOTO_UPLOAD = "30/minute"

    # Webhooks - prevent flooding
    # The standby box's sync (api/standby.py): one call per taken-over Ereignis every few
    # seconds, plus its photos after an outage. Behind a token; this only blunts a stuck loop.
    STANDBY_SYNC = "240/minute"

    WEBHOOK = "10/minute"

    # The live link of KP Front: every running Einsatz says something at least twice a minute, and
    # a storm has many. Behind the alarm secret.
    LINK = "600/minute"

    # Public alarm intake - token-gated write endpoint, keep tight against abuse
    INTAKE = "10/minute"

    # «als Gast einchecken» on the check-in link: a token-gated write that creates a person.
    # Per LINK (the token), because a station NATs every phone behind one address and an
    # address bucket would make one door's crowd block the next. A door adds a guest every
    # few minutes at most; this blunts a script. The address bucket is only a backstop
    # against a flood of forged tokens, each of which would get its own link bucket. The
    # per-Ereignis ceiling (`crud.personnel_checkin.DOOR_GUESTS_PER_EVENT`) bounds the rest.
    CHECKIN_GUEST_PER_LINK = "20/minute"
    CHECKIN_GUEST_PER_ADDRESS = "60/minute"

    # The fixed check-in poster: its link never ends, and a right name checks somebody in, so the
    # limits bound how many names a stranger can try. A crew of 30 behind the station's one
    # address fits with two typing errors each (90 tries), even within one minute; the poster's
    # own bucket bounds many addresses together.
    CHECKIN_POSTER_STATE = "240/minute"
    CHECKIN_POSTER_PER_ADDRESS = "120/minute;300/hour"
    CHECKIN_POSTER_PER_POSTER = "180/minute"

    # /feld field surface - token-gated and public, but the page polls and
    # autosaves a draft, so it needs more headroom than INTAKE. Still capped:
    # anyone with the event link reaches it. Photo upload keeps PHOTO_UPLOAD.
    FELD = "60/minute"

    # The Feld-Code exchange.
    #
    # This is NOT the brute-force control, for the same reason LOGIN above is
    # not: it keys on client IP and counts every attempt, and a station NATs
    # every phone behind one address — so a tight value here locks crews out of
    # the poster on the one night it matters, from the eleventh phone on.
    #
    # Guessing is handled by `record_code_failure` in `crud/feld/access.py`,
    # which counts only FAILURES, per phone and per address. This ceiling just
    # blunts a flood from a single host and sits well above any real depot.
    FELD_UNLOCK = "120/minute"


def rate_limit_exceeded_handler(request: Request, exc: RateLimitExceeded) -> JSONResponse:
    """
    Custom handler for rate limit exceeded errors.

    Returns a user-friendly error message in German with rate limit headers.
    """
    # Parse the limit from exception detail (e.g., "5 per 1 minute")
    retry_after = 60  # Default to 60 seconds
    limit_value = "unknown"
    limit_match = re.search(r"(\d+)\s+per\s+(\d+)\s+(\w+)", str(exc.detail))
    if limit_match:
        limit_value = limit_match.group(1)
        window = int(limit_match.group(2))
        unit = limit_match.group(3)

        # Convert to seconds
        if "minute" in unit:
            retry_after = window * 60
        elif "hour" in unit:
            retry_after = window * 3600
        elif "second" in unit:
            retry_after = window

    reset_time = int(time.time()) + retry_after

    return JSONResponse(
        status_code=429,
        content={
            "detail": "Zu viele Anfragen. Bitte warten Sie einen Moment.",
            "error": "rate_limit_exceeded",
            "retry_after": retry_after,
        },
        headers={
            "Retry-After": str(retry_after),
            "X-RateLimit-Limit": limit_value,
            "X-RateLimit-Remaining": "0",
            "X-RateLimit-Reset": str(reset_time),
        },
    )
