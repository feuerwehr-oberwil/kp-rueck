"""The layout rules of the Einsatztagebuch that can break.

The builder is pure: these tests make an :class:`EventReportData` in memory and read the
text of the PDF (``pypdf``), or the rows a section is drawn from.
"""

import io
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

from pypdf import PdfReader
from reportlab.platypus import Paragraph, Table

from app.models import Event, EventAttendance, Incident, IncidentAssignment, Personnel, StatusTransition, Vehicle
from app.schemas.incidents import IncidentNote
from app.schemas.journal import JournalEntryOut
from app.services import report_paper as paper
from app.services.audit_export_service import EventReportData
from app.services.pdf_report_service import (
    _journal_rows,
    _roster_rows,
    _sheet,
    _typed_or_lines,
    build_event_report_pdf,
)

DAY = datetime(2026, 6, 1, tzinfo=UTC)


def at(hour: int, minute: int = 0, *, day: int = 0) -> datetime:
    """A moment in UTC; Swiss local time in June is two hours later."""
    return DAY + timedelta(days=day, hours=hour, minutes=minute)


def _event(**more: object) -> Event:
    return Event(id=uuid4(), name="Sturm Testdorf", training_flag=False, created_at=at(8), **more)


def _incident(event: Event, street: str, created: datetime, **more: object) -> Incident:
    fields: dict[str, object] = {
        "id": uuid4(),
        "event_id": event.id,
        "title": f"Sturmschaden, {street}",
        "type": "elementarereignis",
        "priority": "medium",
        "status": "complete",
        "location_address": f"{street}, Basel",
        "description": "Baum auf Strasse",
        "created_at": created,
        "completed_at": created + timedelta(hours=1),
    }
    return Incident(**(fields | more))


def _data(event: Event, incidents: list[Incident], **more: object) -> EventReportData:
    return EventReportData(
        event=event,
        incidents=incidents,
        assignments=more.pop("assignments", []),  # type: ignore[arg-type]
        transitions=more.pop("transitions", []),  # type: ignore[arg-type]
        reko_reports=[],
        incident_map={inc.id: inc for inc in incidents},
        **more,  # type: ignore[arg-type]
    )


def _text(pdf: bytes) -> str:
    return "\n".join(page.extract_text() for page in PdfReader(io.BytesIO(pdf)).pages)


def _journal_row(when: datetime, incident: Incident | None, text: str) -> JournalEntryOut:
    return JournalEntryOut(
        id=uuid4(),
        seq=0,
        event_id=uuid4(),
        incident_id=incident.id if incident else None,
        incident_title=incident.title if incident else None,
        kind="manual",
        category="status",
        text=text,
        data=None,
        occurred_at=when,
        created_at=when,
        author_name=None,
        corrects_id=None,
    )


def _note(text: str, when: datetime, author: str | None = "Dispo Eins", **more: object) -> IncidentNote:
    return IncidentNote(id=uuid4(), text=text, at=when, author=author, **more)  # type: ignore[arg-type]


class TestClock:
    def test_one_day_prints_the_time_alone(self) -> None:
        event = _event(archived_at=at(20))
        text = _text(build_event_report_pdf(_data(event, [_incident(event, "Birkenweg 4", at(9, 15))]), "u"))
        assert "Eingang 11:15 · kein Ausrücken · Ende 12:15" in text
        # The date stands in the box, once for begin and once for end.
        assert "01.06. 11:15" not in text
        assert "Ereignisbeginn: 01.06.2026 10:00" in text

    def test_several_days_print_the_date_with_every_time(self) -> None:
        event = _event(archived_at=at(7, day=1))
        first = _incident(event, "Birkenweg 4", at(9, 15))
        second = _incident(event, "Ulmenweg 9", at(5, 30, day=1))
        text = _text(build_event_report_pdf(_data(event, [first, second]), "u"))
        assert "Eingang 01.06. 11:15" in text
        assert "Eingang 02.06. 07:30" in text


class TestDispatch:
    def test_ausgerueckt_is_the_first_disponiert_and_no_vehicle_is_kein_ausruecken(self) -> None:
        event = _event()
        went = _incident(event, "Birkenweg 4", at(9, 15))
        stayed = _incident(event, "Ulmenweg 9", at(9, 40))
        vehicle = Vehicle(id=uuid4(), name="TLF", type="TLF", status="available")
        data = _data(
            event,
            [went, stayed],
            assignments=[
                IncidentAssignment(
                    id=uuid4(),
                    incident_id=went.id,
                    resource_type="vehicle",
                    resource_id=vehicle.id,
                    assigned_at=at(9, 20),
                    unassigned_at=at(10, 5),
                )
            ],
            transitions=[
                StatusTransition(
                    id=uuid4(), incident_id=went.id, from_status="incoming", to_status="enroute", timestamp=at(9, 22)
                ),
                StatusTransition(
                    id=uuid4(), incident_id=went.id, from_status="enroute", to_status="active", timestamp=at(9, 31)
                ),
                # Closed from «Eingegangen»: the board counts that as every stage reached.
                StatusTransition(
                    id=uuid4(), incident_id=stayed.id, from_status="incoming", to_status="complete", timestamp=at(9, 50)
                ),
            ],
            vehicle_map={vehicle.id: vehicle},
        )
        text = _text(build_event_report_pdf(data, "u"))
        assert "Eingang 11:15 · Ausgerückt 11:22 · Vor Ort 11:31 · Ende 12:15" in text
        assert "Eingang 11:40 · kein Ausrücken · Ende 12:40" in text
        assert "Einsätze: 2, davon 1 mit Ausrücken" in text
        assert "TLF 11:20–12:05" in text


class TestDeleted:
    def test_a_deleted_einsatz_is_one_line_of_the_overview_with_its_note(self) -> None:
        event = _event()
        kept = _incident(event, "Birkenweg 4", at(9, 15), number=2)
        gone = _incident(event, "Ulmenweg 9", at(9, 5), number=1, deleted_at=at(9, 30))
        data = _data(
            event,
            [kept],
            deleted_incidents=[gone],
            notes={gone.id: [_note("Doppelt erfasst", at(9, 6))]},
            journal=[_journal_row(at(9, 6), gone, "Doppelt erfasst").model_copy(update={"incident_deleted": True})],
        )
        text = _text(build_event_report_pdf(data, "u"))
        overview = text[text.index("Einsatzübersicht") : text.index("Reaktionszeiten")]
        assert "Ulmenweg 9" in overview
        assert "gelöscht" in overview
        assert "Doppelt erfasst" in overview
        # It is no Einsatz of the Ereignis: no reaction time, no block, not counted.
        rest = text[text.index("Reaktionszeiten") : text.index("Einsatztagebuch", text.index("Reaktionszeiten"))]
        assert "Ulmenweg 9" not in rest
        assert "Einsätze: 1, davon 0 mit Ausrücken" in text
        # Its journal lines stay, marked.
        assert "1 · Ulmenweg 9, Basel (gelöscht)" in text


class TestJournal:
    def test_entries_of_one_einsatz_in_the_same_minute_share_a_row(self) -> None:
        event = _event()
        one = _incident(event, "Birkenweg 4", at(9, 15))
        two = _incident(event, "Ulmenweg 9", at(9, 15))
        journal = [
            _journal_row(at(9, 20), one, "erstens"),
            _journal_row(at(9, 20) + timedelta(seconds=40), one, "zweitens"),
            _journal_row(at(9, 20) + timedelta(seconds=50), two, "anderer Einsatz"),
            _journal_row(at(9, 21), one, "nächste Minute"),
            _journal_row(at(9, 21), None, "Ereignis"),
        ]
        rows = _journal_rows(_sheet(_data(event, [one, two], journal=journal), ""))
        assert rows == [
            ("11:20", "1 · Birkenweg 4, Basel", ["erstens", "zweitens"]),
            ("11:20", "2 · Ulmenweg 9, Basel", ["anderer Einsatz"]),
            ("11:21", "1 · Birkenweg 4, Basel", ["nächste Minute"]),
            ("11:21", "", ["Ereignis"]),
        ]

    def test_a_joined_row_stays_shorter_than_a_page(self) -> None:
        """A table row cannot break across pages: long entries of one minute get rows of their own."""
        event = _event()
        one = _incident(event, "Birkenweg 4", at(9, 15))
        journal = [_journal_row(at(9, 20), one, f"{n} " + "Wort " * 390) for n in range(4)]
        data = _data(event, [one], journal=journal)
        assert [len(texts) for *_, texts in _journal_rows(_sheet(data, ""))] == [1, 1, 1, 1]
        assert build_event_report_pdf(data, "u").startswith(b"%PDF")


class TestTypedOrPen:
    TYPED = {
        "einsatzleiter": "Beispiel Bea",
        "rueckmeldung_elz": "21:40 per Telefon gemeldet",
        "partner": "Förster, Werkhof",
        "kurzbericht": "Drei Bäume entfernt.\nKeine Verletzten.",
    }

    def test_a_typed_value_prints(self) -> None:
        text = _text(build_event_report_pdf(_data(_event(**self.TYPED), []), "u", kommandant="Kommando Karl"))
        assert "Einsatzleiter: Beispiel Bea" in text
        assert "Rückmeldung ELZ: 21:40 per Telefon gemeldet" in text
        assert "Förster, Werkhof" in text
        assert "Drei Bäume entfernt." in text and "Keine Verletzten." in text
        # Einsatzleiter and Kommandant are named at their signature lines too.
        signatures = text[text.index("Unterschriften") :]
        assert "Beispiel Bea" in signatures and "Kommando Karl" in signatures

    def test_an_empty_value_is_lines_for_the_pen(self) -> None:
        sheet = _sheet(_data(_event(), []), "")
        [lines] = _typed_or_lines(None, 2, sheet)
        assert isinstance(lines, Table) and lines._nrows == 2
        assert all(isinstance(part, Paragraph) for part in _typed_or_lines("Zeile\nZeile", 2, sheet))
        # Blank counts as empty.
        assert isinstance(_typed_or_lines("  ", 1, sheet)[0], Table)

    def test_a_form_field_keeps_its_line_count(self) -> None:
        """A value longer than its field ends in an ellipsis; the box keeps its height."""
        short = paper.FormRows([[paper.FormField("Rückmeldung ELZ", "kurz", max_lines=3)]], boxed=True)
        long = paper.FormRows([[paper.FormField("Rückmeldung ELZ", "lang " * 400, max_lines=3)]], boxed=True)
        assert long.height - short.height == 2 * 4.0 * paper.mm


class TestRoster:
    def test_sorted_by_name_then_two_empty_rows(self) -> None:
        event = _event(archived_at=at(12))
        people = [Personnel(id=uuid4(), name=name, status="available") for name in ("Zeller Zoe", "Ammann Ali")]
        attendance = [
            EventAttendance(
                id=uuid4(), event_id=event.id, personnel_id=people[0].id, checked_in_at=at(8, 5), checked_out_at=at(11)
            ),
            # Never checked out: the end of the Ereignis, marked as not recorded.
            EventAttendance(id=uuid4(), event_id=event.id, personnel_id=people[1].id, checked_in_at=at(8, 10)),
        ]
        data = _data(event, [], attendance=attendance, personnel_map={p.id: p for p in people})
        rows = _roster_rows(_sheet(data, ""))
        assert [row.name for row in rows] == ["Ammann Ali", "Zeller Zoe", "", ""]
        assert rows[0].stints == [paper.Stint("10:10", "14:00", derived=True)]
        assert rows[1].stints == [paper.Stint("10:05", "13:00")]
        assert "Ammann Ali" in _text(build_event_report_pdf(data, "u"))


class TestLongText:
    def test_long_texts_flow_and_nothing_leaves_the_page(self) -> None:
        """The longest values the API takes: typed fields, a Meldung, many Notizen."""
        event = _event(
            einsatzleiter="E" * 100,
            rueckmeldung_elz="R " * 127,
            partner="P " * 127,
            kurzbericht=("Kurzbericht des Ereignisses. " * 68).strip() + " ENDE",
        )
        incident = _incident(event, "Birkenweg 4", at(9, 15), description="Meldung " * 250 + "SCHLUSS")
        notes: dict[UUID, list[IncidentNote]] = {
            incident.id: [_note(f"Notiz {n} " + "Text " * 390, at(9, 20 + n)) for n in range(12)]
        }
        pdf = build_event_report_pdf(_data(event, [incident], notes=notes), "u")
        text = _text(pdf)
        # The whole Kurzbericht and the whole Meldung are on the paper (the Meldung in the block).
        assert "ENDE" in text and "SCHLUSS" in text
        assert "Notiz 11" in text
        # Every text run stays inside the page: above the footer line, left of the right margin.
        for page in PdfReader(io.BytesIO(pdf)).pages:
            for run, x, y in _text_positions(page):
                assert y > 20 and x < 560, f"{run[:30]!r} at {x:.0f}, {y:.0f}"


def _text_positions(page: object) -> list[tuple[str, float, float]]:
    """(text, x, y) of every text run of a page, in page coordinates (points from bottom left)."""
    found: list[tuple[str, float, float]] = []

    def visit(text: str, cm: list[float], tm: list[float], _font: object, _size: object) -> None:
        if text.strip():
            x, y = tm[4], tm[5]
            found.append((text, x * cm[0] + y * cm[2] + cm[4], x * cm[1] + y * cm[3] + cm[5]))

    page.extract_text(visitor_text=visit)  # type: ignore[attr-defined]
    return found
