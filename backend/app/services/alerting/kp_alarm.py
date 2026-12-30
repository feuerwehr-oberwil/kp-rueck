"""KP Alarm implementation of the AlarmProvider protocol (``services/alarm_server``)."""

from .. import alarm_server
from .base import (
    AlarmChannels,
    AlarmModeChangedError,
    AlarmNoAnswerError,
    AlarmResult,
    AlarmSendError,
    AlarmTakenError,
    MessageNotSupportedError,
    MessageResult,
)

#: Our own words for a refusal. Those of the other server go neither to the board nor into a log.
_SAYS = {
    "nobody": "KP Alarm kennt keine dieser Personen",
    "invalid": "KP Alarm kann dieses Aufgebot nicht lesen",
    "not_sent": "KP Alarm kann im Moment nicht senden",
    "sending_off": "Der Alarmversand von KP Alarm ist ausgeschaltet",
    "key_wrong": "KP Alarm lehnt den Schlüssel ab",
    "right_missing": "Der Schlüssel darf bei KP Alarm nicht alarmieren",
    "no_consumer": "KP Alarm lehnt den Schlüssel ab",
}


class KpAlarmProvider:
    """People are named by one id each, ``provider:external_id``. The alarm server names those it does not know."""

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
            if e.maybe_sent:
                raise AlarmNoAnswerError("Keine Antwort von KP Alarm") from e
            if e.code == "crew_sender_mode":
                raise AlarmModeChangedError("KP Alarm läuft anders als angezeigt") from e
            if e.code == "crew_other_target":
                raise AlarmTakenError("Dieses Aufgebot ging schon an andere Empfänger. Text ändern") from e
            if e.problem == "unreachable":
                raise AlarmSendError("KP Alarm ist nicht erreichbar") from e
            raise AlarmSendError(_SAYS.get(e.code or "", "KP Alarm hat das Aufgebot abgelehnt")) from e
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
