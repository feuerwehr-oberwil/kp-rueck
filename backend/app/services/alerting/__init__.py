"""Provider registry for outbound alerting.

The active provider is derived from environment configuration (secrets are
env-only; the DB stores behavior, not credentials): Divera, and KP Alarm, the
station's own alarm server. Adding another means one adapter module plus an
entry here.

This is also the seam at which a deployment role can refuse to alert at all —
one guard here rather than a check in every route, so a new caller cannot
forget it (see ``get_provider``).
"""

from typing import Any

from ...config import settings
from ...environment import blocked_reason, is_domain_blocked
from .. import alarm_server
from .base import (
    AlarmBlockedError,
    AlarmChannels,
    AlarmModeChangedError,
    AlarmNoAnswerError,
    AlarmProvider,
    AlarmResult,
    AlarmSendError,
    AlarmTakenError,
    MessageNotSupportedError,
    MessageResult,
)
from .divera import DiveraAlarmProvider
from .kp_alarm import KpAlarmProvider

__all__ = [
    "AlarmBlockedError",
    "AlarmChannels",
    "AlarmModeChangedError",
    "AlarmNoAnswerError",
    "AlarmProvider",
    "AlarmResult",
    "AlarmSendError",
    "AlarmTakenError",
    "KpAlarmProvider",
    "MessageNotSupportedError",
    "MessageResult",
    "get_incident_provider",
    "get_provider",
]


class BlockedAlarmProvider:
    """Stands in front of the configured provider when the deployment role refuses alerting.

    It keeps the real provider's identity, so the registry and the UI still report *which*
    service this station would page through — the block is about the effect, not about the
    configuration. Sending raises instead of returning a fake success: an operator who presses
    the button must be told nobody was alarmed.
    """

    def __init__(self, provider: AlarmProvider) -> None:
        self.slug = provider.slug
        self.display_name = provider.display_name

    async def send_alarm(self, **kwargs: Any) -> AlarmResult:
        reason = blocked_reason("alerting") or "Ausalarmierung ist auf diesem System gesperrt."
        raise AlarmBlockedError(reason)

    async def send_message(self, **kwargs: Any) -> MessageResult:
        # A Mitteilung is quieter than an alarm but still lands on every phone in
        # the unit, so the same block covers it — no "it's only an info" exception.
        reason = blocked_reason("alerting") or "Ausalarmierung ist auf diesem System gesperrt."
        raise AlarmBlockedError(reason)


def _configured_provider() -> AlarmProvider | None:
    """The provider this station has credentials for, ignoring any deployment-role block."""
    if settings.divera_access_key:
        return DiveraAlarmProvider()
    return None


def _guarded(provider: AlarmProvider) -> AlarmProvider:
    return BlockedAlarmProvider(provider) if is_domain_blocked("alerting") else provider


def get_provider() -> AlarmProvider | None:
    """The outbound alerting provider for messages and the test alarm, or None when none is set up.

    On a deployment whose role blocks alerting, the real provider is wrapped so that every
    send — incident alarm, setup test alarm, anything added later — fails loudly at this one
    place. The DB setting ``alerting.enabled`` cannot re-open it; that setting arrives with a
    copied database and is exactly what the role exists to overrule.
    """
    provider = _configured_provider()
    return _guarded(provider) if provider else None


async def get_incident_provider() -> tuple[AlarmProvider, alarm_server.Mode | None] | None:
    """Who alarms people for an Einsatz now, and whether phones ring (``None`` = not known).

    KP Alarm only while it is live: its trial run must not take a working Divera alarm away. A
    station without Divera gets it in every mode, and the page then says that nothing rings.
    """
    divera = _configured_provider()
    if not alarm_server.configured():
        return (_guarded(divera), "live") if divera else None
    mode = await alarm_server.mode()
    if divera and mode != "live":
        return _guarded(divera), "live"
    return _guarded(KpAlarmProvider(mode)), mode
