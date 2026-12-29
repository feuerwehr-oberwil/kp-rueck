"""KP Alarm implementation of the AlarmProvider protocol (``services/alarm_server``)."""

from .. import alarm_server
from .base import (
    AlarmChannels,
    AlarmModeChangedError,
    AlarmNoAnswerError,
    AlarmResult,
    AlarmSendError,
    MessageNotSupportedError,
    MessageResult,
)


class KpAlarmProvider:
    """People are named by every id the station knows of them (``provider:external_id``): the
    alarm server finds them by any one, and names those it does not know."""

    slug = "kp-alarm"
    display_name = "KP Alarm"

    def __init__(self, mode: alarm_server.Mode | None) -> None:
        #: What the operator saw. An unknown one is sent as «live»: a server that is live rings,
        #: any other refuses and names its own.
        self.mode = mode

    async def send_alarm(
        self,
        *,
        external_ids: list[str],
        title: str,
        text: str,
        foreign_id: str,
        priority: bool = False,
        address: str | None = None,
        lat: float | None = None,
        lng: float | None = None,
        channels: AlarmChannels,
    ) -> AlarmResult:
        """``foreign_id`` names the order: the same one again rings nobody twice."""
        pairs = [e.partition(":") for e in external_ids]
        try:
            sent = await alarm_server.dispatch(
                {
                    "expected_mode": self.mode or "live",
                    "external_ref": foreign_id,
                    "title": title[:200],
                    "address": (address or "")[:200],
                    "text": text[:4000],
                    "lat": lat,
                    "lng": lng,
                    "identities": [{"provider": p, "external_id": e} for p, _, e in pairs],
                }
            )
        except alarm_server.AlarmServerError as e:
            if e.problem == "unreachable":
                raise AlarmNoAnswerError("Keine Antwort von KP Alarm") from e
            detail = e.body.get("detail") if isinstance(e.body, dict) else None
            if isinstance(detail, dict) and detail.get("code") == "crew_sender_mode":
                raise AlarmModeChangedError("KP Alarm läuft anders als angezeigt") from e
            said = detail.get("message") if isinstance(detail, dict) else detail
            raise AlarmSendError(said if isinstance(said, str) else f"KP Alarm: HTTP {e.status}") from e
        return AlarmResult(
            provider_alarm_id=sent.alarm_id,
            count_recipients=None,
            mode=sent.mode,
            phones=sent.phones,
            without_phone=sent.without_phone + sent.not_on_list,
            repeated=sent.repeated,
            unknown_ids=[f"{i.provider}:{i.external_id}" for i in sent.unknown],
        )

    async def send_message(
        self,
        *,
        title: str,
        text: str,
        foreign_id: str,
        channels: AlarmChannels,
        group_ids: list[int] | None = None,
        to_everyone: bool = False,
    ) -> MessageResult:
        raise MessageNotSupportedError("KP Alarm nimmt von KP Rück keine Mitteilungen an")
