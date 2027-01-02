"""Golden-file tests for the assignment slip.

The slip is the one artefact that leaves the building: a crew carries it to an address and
treats it as ground truth, and `docs/AUSFALL_SOP.md` falls back to it when nothing else
works. It had no test at all, and by 2026-07 it had drifted into printing the alarm time in
unlabelled UTC (one to two hours early), a person's name under a "Tel:" label, no incident
reference, and no exercise marker — while the board-snapshot formatter beside it had one.

Rendering a known payload and comparing the whole output is the cheapest way to keep a
document honest: any change to what the paper says has to be stated in the expected text.

Stdlib only, like the rest of the agent. `escpos` is an optional extra (see pyproject), so
it is stubbed here — these tests are about the characters, not the wire protocol.
"""

from __future__ import annotations

import sys
import types
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))


class _FakePrinter:
    """Captures what would be sent to the printer, decoded back to text."""

    def __init__(self) -> None:
        self.chunks: list[str] = []
        self.cut_count = 0

    def set(self, **_kwargs) -> None:
        # Font/alignment don't change the characters, which is what these tests assert on.
        pass

    def _raw(self, data: bytes) -> None:
        self.chunks.append(data.decode("cp437", errors="replace"))

    def cut(self) -> None:
        self.cut_count += 1

    def qr(self, *_args, **_kwargs) -> None:
        # The QR is pixels, not characters.
        pass

    @property
    def text(self) -> str:
        return "".join(self.chunks)


@pytest.fixture(autouse=True)
def _stub_escpos():
    """`escpos` is an optional dependency; the formatter only needs its type at import."""
    if "escpos.printer" not in sys.modules:
        escpos = types.ModuleType("escpos")
        printer = types.ModuleType("escpos.printer")
        printer.Network = object
        escpos.printer = printer
        sys.modules.setdefault("escpos", escpos)
        sys.modules["escpos.printer"] = printer
    yield


def _render(payload: dict) -> str:
    import formatters

    p = _FakePrinter()
    formatters.format_assignment_slip(p, payload)
    return p.text


def _payload(**overrides) -> dict:
    base = {
        "incident_id": "3f2b1c8e-9a4d-4e11-8c77-51d0a9b6e2f4",
        "training_flag": False,
        "type": "brandbekaempfung",
        "priority": "high",
        "location": "Hauptstrasse 12, Oberwil",
        "description": "Rauch aus dem Dachstock",
        "contact": "Frau Meier",
        "contact_phone": "061 401 22 33",
        # Naive UTC, exactly what the backend serialises: `datetime.utcnow()` written into a
        # timezone=True column. 12:32 UTC is 14:32 in Zurich in July.
        "created_at": "2026-07-30T12:32:00",
        "crew": [{"name": "Müller Hans", "role": "Offizier"}],
        "vehicles": [{"name": "TLF", "radio_call_sign": "Omega 1"}],
        "materials": [{"name": "Tauchpumpe Gr."}],
    }
    base.update(overrides)
    return base


def test_alarm_text_cannot_send_printer_commands():
    out = _render(_payload(description="Brand\x1b@\x1dV\x00 Ende", contact="Meier\x0c\x7f"))
    assert "Brand" in out and "Ende" in out and "Meier" in out
    assert all(ord(character) >= 32 or character == "\n" for character in out)
    assert "\x7f" not in out


class TestTheAlarmTime:
    def test_is_converted_to_station_local_time(self):
        """The slip showed UTC. In Switzerland that is an alarm time 1–2 h in the past."""
        # Only this line: the slip also carries the time of the print.
        (line,) = [line for line in _render(_payload()).splitlines() if "Alarmiert:" in line]
        assert "30.07.2026 14:32" in line
        assert "12:32" not in line

    def test_says_which_clock_it_means(self):
        """An unlabelled time on paper is a time somebody has to guess about."""
        assert "Alarmiert: 30.07.2026 14:32 Ortszeit" in _render(_payload())

    def test_an_explicitly_utc_timestamp_lands_on_the_same_local_time(self):
        """Whether the backend emits `+00:00` or a naive string must not change the paper."""
        naive = _render(_payload(created_at="2026-07-30T12:32:00"))
        aware = _render(_payload(created_at="2026-07-30T12:32:00+00:00"))
        assert "Alarmiert: 30.07.2026 14:32" in naive
        assert "Alarmiert: 30.07.2026 14:32" in aware

    def test_an_unparseable_timestamp_omits_the_line_rather_than_inventing_one(self):
        out = _render(_payload(created_at="not a timestamp"))
        assert "Alarmiert:" not in out


class TestTheExerciseMarker:
    def test_a_training_slip_says_so_at_the_top(self):
        """A training slip and a real one were indistinguishable once torn off."""
        out = _render(_payload(training_flag=True))
        assert "UEBUNG - KEIN ECHTER EINSATZ" in out
        # Above the address, because that is the first thing read.
        assert out.index("UEBUNG") < out.index("Hauptstrasse 12")

    def test_and_repeats_it_at_the_end(self):
        """The top can be torn off; the marker has to survive that."""
        assert _render(_payload(training_flag=True)).count("UEBUNG - KEIN ECHTER EINSATZ") == 2

    def test_a_real_slip_carries_no_marker(self):
        assert "UEBUNG" not in _render(_payload())


class TestTheContact:
    def test_the_phone_number_is_printed_under_the_phone_label(self):
        out = _render(_payload())
        assert "Tel: 061 401 22 33" in out

    def test_the_reporter_is_named_as_a_person_not_as_a_number(self):
        """`contact` is a NAME; it used to be printed as `Tel: Frau Meier`."""
        out = _render(_payload())
        assert "Meldende(r): Frau Meier" in out
        assert "Tel: Frau Meier" not in out

    def test_a_missing_number_omits_only_that_line(self):
        out = _render(_payload(contact_phone=""))
        assert "Meldende(r): Frau Meier" in out
        assert "Tel:" not in out


class TestTheFooter:
    def test_carries_a_reference_to_the_incident(self):
        """The id was in the payload all along and never rendered, so a radio call about
        "the slip" had no way to say which incident it meant."""
        assert "Ref: 3f2b1c8e" in _render(_payload())

    def test_marks_the_end_so_a_truncated_slip_is_visible(self):
        """A thermal print that runs out of paper just stops. Without a terminator, a slip
        missing its crew list is indistinguishable from one with no crew assigned."""
        out = _render(_payload())
        assert out.rstrip().endswith("--- ENDE ---")

    def test_the_stamp_is_local_and_labelled_too(self):
        """The footer stamp (`_stamp`: content-capture time, print time as fallback) has to
        say which clock it means, same as the alarm time above it."""
        assert "Ortszeit" in _render(_payload())

    def test_the_stamp_converts_a_queued_jobs_capture_time(self):
        """`printed_at` is aware UTC from the backend; the paper shows station-local time."""
        out = _render(_payload(printed_at="2026-07-30T13:05:00+00:00"))
        assert "30.07.2026 15:05 Ortszeit" in out


def test_a_long_line_of_dangers_wraps_between_words():
    """The Reko's own words stand in it («Weitere Gefahren»): the printer must not cut them."""
    dangers = ["Brandgefahr", "Einsturz", "Gasflaschen im Keller hinter der Treppe, Zugang nur vom Hof"]
    out = _render(_payload(reko_summary={"is_relevant": True, "dangers": dangers}))
    assert "Gefahren: " + ", ".join(dangers) in " ".join(out.split())
    assert max(len(line) for line in out.splitlines()) <= 64


class TestTheWholeSlip:
    def test_still_carries_every_operational_section(self):
        """Guards the sections a crew reads, so a refactor cannot quietly drop one."""
        out = _render(_payload())
        for expected in (
            "Hauptstrasse 12, Oberwil",
            "BRANDEINSATZ",
            "Rauch aus dem Dachstock",
            "FAHRZEUGE",
            "TLF",
            "Omega 1",
            "BESATZUNG",
            "Müller Hans",
            "MATERIAL",
            "Tauchpumpe Gr.",
        ):
            assert expected in out, f"missing from the slip: {expected}"

    def test_cuts_the_paper_exactly_once(self):
        import formatters

        p = _FakePrinter()
        formatters.format_assignment_slip(p, _payload())
        assert p.cut_count == 1

    def test_an_empty_payload_still_produces_a_terminated_slip(self):
        """A slip with nothing on it must still be recognisably complete."""
        out = _render({})
        assert "KEIN STANDORT" in out
        assert out.rstrip().endswith("--- ENDE ---")


@pytest.mark.parametrize(
    ("since", "printed"),
    [
        ("2026-03-29T00:30:00+00:00", "seit 29.03. 01:30"),  # before the spring-forward
        ("2026-03-29T01:30:00+00:00", "seit 29.03. 03:30"),  # after it
        ("2026-10-25T00:30:00+00:00", "seit 25.10. 02:30"),  # summer time, last hour
        ("2026-10-25T01:30:00+00:00", "seit 25.10. 02:30"),  # winter time, same wall clock
    ],
)
def test_abholliste_prints_since_in_station_time(monkeypatch, since, printed):
    """The «seit» of a unit left on site is station time, like the footer – never the host's
    zone (a UTC host printed it one or two hours early)."""
    import formatters
    from zoneinfo import ZoneInfo

    import time

    monkeypatch.setattr(formatters, "LOCAL_TZ", ZoneInfo("Europe/Zurich"))
    # The host runs on UTC (the agent's container does): the process zone must not leak in.
    monkeypatch.setenv("TZ", "UTC")
    time.tzset()
    try:
        p = _FakePrinter()
        formatters.format_abholliste(
            p, {"event_name": "Unwetter", "units": [{"address": "Hauptstrasse 1", "name": "Pumpe", "since": since}]}
        )
    finally:
        monkeypatch.undo()
        time.tzset()
    assert printed in p.text


@pytest.mark.parametrize(("code", "printed"), [("482913", "482 913"), ("4712", "4 7 1 2")])
def test_the_feld_code_is_printed_as_the_board_shows_it(code, printed):
    """Six digits in two groups of three, on the Einsatzzettel and on the Feld slip alike; an
    older Ereignis's four digits stay spaced out."""
    import formatters

    slip = _render(_payload(feld_qr="https://kp.example/feld?token=t", feld_code=code))
    assert f"Code: {printed}\n" in slip

    p = _FakePrinter()
    formatters.format_qr_code_slip(p, {"qr_content": "https://kp.example/feld?token=t", "title": "Feld", "code": code})
    assert f"CODE EINGEBEN\n{printed}\n" in p.text


class TestTheBoardWithoutItsList:
    """«Einsätze» is a tick in the print dialog. The backend then sends an empty list and the flag."""

    def _board(self, **overrides) -> str:
        import formatters

        p = _FakePrinter()
        formatters.format_board_snapshot(p, {"event_name": "Sturm", "incidents": [], **overrides})
        return p.text

    def test_a_list_that_was_left_out_says_so(self):
        out = self._board(include_incidents=False)
        assert "Einsatzliste nicht mitgedruckt." in out
        assert "Keine aktiven Einsätze" not in out

    @pytest.mark.parametrize("flag", [{"include_incidents": True}, {}])
    def test_an_empty_board_still_says_that_there_are_none(self, flag):
        out = self._board(**flag)
        assert "Keine aktiven Einsätze." in out
        assert "nicht mitgedruckt" not in out

    def test_a_vehicle_says_its_state_in_brackets(self):
        """Owner, sign-off 25.12.2026. The tick alone does not say what it means."""
        out = self._board(
            vehicle_status=[{"name": "TLF", "available": False}, {"name": "Anhänger", "available": True}]
        )
        assert "[ ] TLF (Belegt)\n[X] Anhänger (Frei)\n" in out


_EVERY_SLIP = {
    "format_assignment_slip": _payload(
        training_flag=True,
        zu_fuss=True,
        nachbarhilfe=True,
        nachbarhilfe_note="Musterdorf",
        internal_notes="Schlüssel beim Nachbarn",
        reko_summary={
            "is_relevant": True,
            "dangers": ["Brandgefahr"],
            "personnel_count": 4,
            "estimated_duration": 2,
            "summary_text": "Keller voll Rauch",
        },
        feld_qr="https://kp.example/feld?token=t",
        feld_code="482913",
    ),
    "format_board_snapshot": {
        "event_name": "Sturm",
        "training_flag": True,
        "incidents": [
            {
                "title": "Ast auf Strasse",
                "status": "active",
                "location": "Lindenweg 12",
                "description": "Ast",
                "contact": "Meier",
                "vehicles": [{"name": "TLF", "driver": "Probe"}],
                "crew": [{"name": "Muster", "is_leader": True}],
                "materials": [{"name": "Säge"}],
            },
            {"title": "Ziegel lose"},
        ],
        "vehicle_status": [{"name": "TLF"}],
        "personnel_list": [{"name": "Muster", "role": "Of", "channel": "kp"}],
    },
    "format_qr_code_slip": {
        "title": "Feld",
        "subtitle": "Sturm",
        "qr_content": "https://kp.example/feld?token=t",
        "code": "482913",
        "valid_until": "2026-07-30T12:32:00",
    },
    "format_abholliste": {
        "event_name": "Sturm",
        "training_flag": True,
        "units": [{"address": "Lindenweg 12", "name": "Pumpe", "location": "Magazin", "since": "2026-07-30T12:32:00"}],
        "requested_by": "KP",
    },
    "format_test_print": {"requested_by": "KP"},
}


@pytest.mark.parametrize("formatter", _EVERY_SLIP)
def test_everything_on_a_slip_starts_at_the_left_edge(formatter):
    """Owner, sign-off 25.12.2026: «left align […] not just some parts». The QR code too: the
    printer places an image as it places text."""
    import formatters

    class LeftOnly(_FakePrinter):
        align = "left"
        qr_count = 0

        def set(self, align="left", **_kwargs) -> None:
            self.align = align

        def _raw(self, data: bytes) -> None:
            super()._raw(data)
            assert self.align == "left", self.chunks[-1]

        def qr(self, *_args, center=False, **_kwargs) -> None:
            self.qr_count += 1
            assert (self.align, center) == ("left", False)

    payload = _EVERY_SLIP[formatter]
    p = LeftOnly()
    getattr(formatters, formatter)(p, payload)

    assert [line for line in p.text.splitlines() if line.startswith(" ")] == []
    assert p.qr_count == ("feld_qr" in payload or "qr_content" in payload)
