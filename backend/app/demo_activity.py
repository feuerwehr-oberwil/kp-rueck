"""Whether anyone is using the public demo right now – so its background work can stop.

The demo runs on Railway Serverless: a service sleeps once it has sent no packets for 5–10
minutes, and the next request wakes it (a cold boot, which resets the demo – see
background/demo_reset.py). Any job that reads Postgres or calls out keeps the backend AND the
database awake, so on the demo such a job asks `demo_idle()` first and skips its tick while
nobody is there. A job that only touches memory needs no check.

«Somebody is there» means a board is connected over the socket – every open board holds one;
a hidden tab drops it after a while (components/demo-banner.tsx). For `BOOT_GRACE_SECONDS`
after the start the demo counts as used anyway: on Serverless a boot is caused by a visitor
whose board is still loading, and the jobs' first runs (weather, notifications) are for them.

Never idle outside demo mode: a station's board does its work whether or not a tab is open.

It also knows which visitor is here (`visitors_here`): at the demo's cap of Ereignisse a new
visitor gets the room of one who is away (api/health.py). A visitor is here while a board of
theirs is connected, and for `AWAY_GRACE` after their last request or their board closing –
somebody who comes back in that time keeps their Demo-Lage. A phone on /feld and a share link
have no login: there the Ereignis they open is the sign of its visitor.
"""

import time
import uuid
from datetime import UTC, datetime, timedelta

from .config import settings

BOOT_GRACE_SECONDS = 120.0
_booted_at = time.monotonic()

#: How long a visitor without a connected board still counts as here.
AWAY_GRACE = timedelta(minutes=30)

#: A sign of a visitor: their demo login, or – from a request without a login – their Ereignis.
type Sign = str | uuid.UUID

#: Per sign, when it was last here. In memory like the sockets: every boot resets the demo.
#: A sign it does not hold has been away for `AWAY_GRACE` – `visitors_here` drops those.
_last_seen: dict[Sign, datetime] = {}


def _now() -> datetime:
    return datetime.now(UTC)


def demo_unwatched() -> bool:
    """On the demo: no board is connected. False everywhere else."""
    if not settings.demo_mode:
        return False
    from .websocket_manager import ws_manager  # websocket_manager imports half the app

    return not ws_manager.user_sessions


def demo_idle() -> bool:
    """On the demo: no board connected and the boot grace is over. False everywhere else."""
    return demo_unwatched() and time.monotonic() - _booted_at > BOOT_GRACE_SECONDS


def visitor_seen(sign: Sign) -> None:
    """On the demo: this visitor is here now. Called with the login for each of its requests
    and when its board closes, and with the Ereignis for each request through a link of it
    (/feld, `services/share_links.py`) – so «away» starts with the last sign of them."""
    if settings.demo_mode:
        _last_seen[sign] = _now()


def away_since() -> datetime:
    """Who or what was last here or changed before this moment has been away for `AWAY_GRACE`."""
    return _now() - AWAY_GRACE


def visitors_here() -> set[Sign]:
    """The signs of the visitors who are not away: a login with a board connected now, and
    every login and Ereignis seen within `AWAY_GRACE`."""
    from .websocket_manager import ws_manager  # websocket_manager imports half the app

    limit = away_since()
    for sign in [sign for sign, seen in _last_seen.items() if seen <= limit]:
        del _last_seen[sign]
    return ws_manager.connected_logins() | _last_seen.keys()
