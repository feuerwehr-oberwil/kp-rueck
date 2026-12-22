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

It also knows which visitor is here (`visitor_here`): at the demo's cap of Ereignisse a new
visitor gets the room of one who is away (api/health.py). A visitor is here while a board of
theirs is connected, and for `AWAY_GRACE` after their last request or their board closing –
somebody who comes back in that time keeps their Demo-Lage. A phone on /feld and a share link
have no login: there the Ereignis they open is the sign of its visitor. Of the visitors who
are away, the oldest login makes room first (`session_end`).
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

#: Per sign, when it was last here, in the order of these times. In memory like the sockets:
#: every boot resets the demo. It holds the signs of the last `AWAY_GRACE` only
#: (`_forget_the_away`), so one it does not hold has been away for that long.
_last_seen: dict[Sign, datetime] = {}

#: Per login that made an Ereignis, when its session ends (`auth.security.SessionFamily`): a
#: fact of the login that nothing changes. Every login lives equally long, so the one that
#: ends first is the oldest – to the second, as the token says it: two logins of one second
#: are equally old. In memory like `_last_seen`. A login whose session has ended is dropped:
#: it is older than all that live.
_session_end: dict[str, float] = {}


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


def away_since() -> datetime:
    """Who or what was last here or changed before this moment has been away for `AWAY_GRACE`."""
    return _now() - AWAY_GRACE


def _forget_the_away() -> None:
    """Drop the signs last seen `AWAY_GRACE` ago or longer. They are at the front of
    `_last_seen`: a sign that is seen again moves to its end."""
    limit = away_since()
    while _last_seen:
        sign, seen = next(iter(_last_seen.items()))
        if seen > limit:
            return
        del _last_seen[sign]


def visitor_seen(sign: Sign) -> None:
    """On the demo: this visitor is here now. Called with the login for each of its requests
    and when its board closes, and with the Ereignis for each request through a link of it
    (/feld, `services/share_links.py`) – so «away» starts with the last sign of them."""
    if settings.demo_mode:
        _forget_the_away()
        _last_seen.pop(sign, None)
        _last_seen[sign] = _now()


def visit_began(login: str, ends: float) -> None:
    """On the demo: this login, whose session ends at `ends`, makes an Ereignis
    (app/demo_scope.py) – from now on its visit holds room."""
    if settings.demo_mode and login not in _session_end:
        now = _now().timestamp()
        for ended in [known for known, end in _session_end.items() if end <= now]:
            del _session_end[ended]
        _session_end[login] = ends


def session_end(login: str) -> float:
    """Sorts logins by age, the oldest first: when the session of this login ends. 0 – older
    than all – for a login whose session has ended."""
    return _session_end.get(login, 0.0)


def visitor_here(*signs: Sign) -> bool:
    """Whether the visitor with these signs – their login and their Ereignisse – is not away:
    a board of theirs is connected now, or one of the signs was seen within `AWAY_GRACE`."""
    from .websocket_manager import ws_manager  # websocket_manager imports half the app

    _forget_the_away()
    return any(sign in _last_seen for sign in signs) or not ws_manager.connected_logins().isdisjoint(signs)
