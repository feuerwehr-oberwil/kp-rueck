"""The layout rules of the Einsatztagebuch that can break.

The builder is pure: these tests make an :class:`EventReportData` in memory and read the
text of the PDF (``pypdf``), or the rows a section is drawn from.
"""

import io
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

from pypdf import PdfReader
from reportlab.platypus import Paragraph, Table

from app.models import (
    Event,
    EventAttendance,
    Incident,
    IncidentAssignment,
    Material,
    Personnel,
    StatusTransition,
    Vehicle,
)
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


def _words(prefix: str, length: int) -> str:
    """Numbered words, `length` characters in all: a cut shows as a missing word."""
    words = ""
    n = 0
    while len(f"{words} {prefix}{n:02d}".strip()) <= length:
        words = f"{words} {prefix}{n:02d}".strip()
        n += 1
    return words


def _flat(pdf: bytes) -> str:
    """The text of the PDF with every run of spaces and line breaks as one space."""
    return " ".join(_text(pdf).split())


def _use(incident: Incident, vehicle: Vehicle, von: datetime, bis: datetime) -> IncidentAssignment:
    return IncidentAssignment(
        id=uuid4(),
        incident_id=incident.id,
        resource_type="vehicle",
        resource_id=vehicle.id,
        assigned_at=von,
        unassigned_at=bis,
    )


def _step(incident: Incident, from_status: str, to_status: str, when: datetime) -> StatusTransition:
    return StatusTransition(
        id=uuid4(), incident_id=incident.id, from_status=from_status, to_status=to_status, timestamp=when
    )


class TestNothingIsLost:
    """Every fact somebody recorded stands in full somewhere on the paper."""

    def test_the_longest_einsatzleiter_and_rueckmeldung_stand_in_full_in_the_box(self) -> None:
        leader, elz = _words("Name", 100), _words("Elz", 255)
        text = _flat(build_event_report_pdf(_data(_event(einsatzleiter=leader, rueckmeldung_elz=elz), []), "u"))
        box = text[: text.index("Kurzbericht / durchgeführte Arbeiten")]
        assert [word for word in (leader + " " + elz).split() if word not in box] == []

    def test_the_block_names_the_priority(self) -> None:
        event = _event()
        data = _data(event, [_incident(event, "Birkenweg 4", at(9, 15), priority="high")])
        assert "· Priorität Hoch" in _flat(build_event_report_pdf(data, "u"))

    def test_a_title_that_says_more_than_the_address_prints_in_full(self) -> None:
        event = _event()
        long_title = "Gasse 2 – " + _words("Gefahr", 110)
        data = _data(
            event,
            [
                _incident(event, "Gasse 2", at(9, 15), title="Gasse 2 – Explosionsgefahr"),
                _incident(event, "Ulmenweg 9", at(9, 20), title="ulmenweg 9"),
                _incident(event, "Gasse 2", at(9, 25), title=long_title),
                # Nothing but the address, in another spelling of it.
                _incident(event, "Im Garten 19", at(9, 30), title="Im Garten 19, Basel"),
                _incident(event, "Im Hof 3", at(9, 35), title="Im Hof", location_address="Im Hof 3, 4104 Testdorf BL"),
                _incident(event, "Ahornweg 1", at(9, 40), title="Sturmschaden, Ahornweg 1"),
                # A word of the address alone is a title of its own.
                _incident(event, "Im Brand 5", at(9, 45), title="Brand"),
                _incident(
                    event, "Eschenweg 7", at(9, 50), title="Testdorf", location_address="Eschenweg 7, 4104 Testdorf BL"
                ),
            ],
        )
        text = _flat(build_event_report_pdf(data, "u"))
        assert "Titel Gasse 2 – Explosionsgefahr" in text
        assert f"Titel {long_title}" in text
        assert "Titel Sturmschaden, Ahornweg 1" in text
        # A title that holds nothing but the address is not said twice.
        assert "Titel Brand " in text
        assert "Titel Testdorf " in text
        assert text.count("Titel ") == 5

    def test_a_vehicle_taken_off_before_disponiert_is_no_departure(self) -> None:
        event = _event()
        stayed = _incident(event, "Birkenweg 4", at(9, 15))
        vehicle = Vehicle(id=uuid4(), name="TLF", type="TLF", status="available")
        data = _data(
            event,
            [stayed],
            assignments=[_use(stayed, vehicle, at(9, 20), at(9, 25))],
            transitions=[_step(stayed, "incoming", "complete", at(10, 15))],
            vehicle_map={vehicle.id: vehicle},
        )
        text = _flat(build_event_report_pdf(data, "u"))
        assert "Einsätze: 1, davon 0 mit Ausrücken" in text
        assert "Eingang 11:15 · kein Ausrücken · Ende 12:15" in text

    def test_an_einsatz_created_disponiert_went_out_at_its_eingang(self) -> None:
        event = _event()
        taken = _incident(event, "Birkenweg 4", at(9, 15))
        data = _data(event, [taken], transitions=[_step(taken, "enroute", "complete", at(10, 15))])
        text = _flat(build_event_report_pdf(data, "u"))
        assert "Einsätze: 1, davon 1 mit Ausrücken" in text
        assert "Eingang 11:15 · Ausgerückt 11:15" in text

    def test_each_stretch_of_a_vehicle_has_its_own_gps_arrival_and_the_call_sign(self) -> None:
        event = _event()
        inc = _incident(event, "Birkenweg 4", at(7, 55))
        vehicle = Vehicle(id=uuid4(), name="TLF", type="TLF", status="available", radio_call_sign="Testdorf 1")

        def arrival(when: datetime) -> JournalEntryOut:
            return _journal_row(when, inc, "TLF").model_copy(
                update={"kind": "field", "data": {"type": "vehicle_on_site"}}
            )

        data = _data(
            event,
            [inc],
            assignments=[_use(inc, vehicle, at(8), at(8, 10)), _use(inc, vehicle, at(8, 30), at(8, 40))],
            journal=[arrival(at(8, 5)), arrival(at(8, 35))],
            vehicle_map={vehicle.id: vehicle},
        )
        text = _flat(build_event_report_pdf(data, "u"))
        assert "TLF (Testdorf 1) 10:00–10:10 (am Ort 10:05) · TLF (Testdorf 1) 10:30–10:40 (am Ort 10:35)" in text

    def test_an_arrival_on_the_border_of_two_stretches_belongs_to_the_later_one(self) -> None:
        event = _event()
        inc = _incident(event, "Birkenweg 4", at(6, 55))
        vehicle = Vehicle(id=uuid4(), name="TLF", type="TLF", status="available")
        # A material of the same name: the arrival is the vehicle's.
        material = Material(id=uuid4(), name="TLF", type="Gerät", status="available")
        same_name = IncidentAssignment(
            id=uuid4(),
            incident_id=inc.id,
            resource_type="material",
            resource_id=material.id,
            assigned_at=at(7),
            unassigned_at=at(7, 30),
        )
        arrival = _journal_row(at(7, 10), inc, "TLF").model_copy(
            update={"kind": "field", "data": {"type": "vehicle_on_site"}}
        )
        data = _data(
            event,
            [inc],
            assignments=[_use(inc, vehicle, at(7), at(7, 10)), _use(inc, vehicle, at(7, 10), at(7, 30)), same_name],
            journal=[arrival],
            vehicle_map={vehicle.id: vehicle},
            material_map={material.id: material},
        )
        text = _flat(build_event_report_pdf(data, "u"))
        assert "Fahrzeuge TLF 09:00–09:10 · TLF 09:10–09:30 (am Ort 09:10)" in text
        assert "Material TLF 09:00–09:30" in text
        assert text.count("am Ort") == 1

    def test_an_assignment_across_midnight_prints_every_time_with_its_date(self) -> None:
        """Every other moment of the Ereignis is on 1 June; the vehicle came back a day later."""
        event = _event()
        inc = _incident(event, "Birkenweg 4", at(8, 55))
        vehicle = Vehicle(id=uuid4(), name="TLF", type="TLF", status="available")
        data = _data(
            event,
            [inc],
            assignments=[_use(inc, vehicle, at(9), at(9, 30, day=1))],
            vehicle_map={vehicle.id: vehicle},
        )
        assert "TLF 01.06. 11:00–02.06. 11:30" in _flat(build_event_report_pdf(data, "u"))

    def test_a_dispatch_recorded_before_the_eingang_prints_at_the_eingang(self) -> None:
        event = _event()
        inc = _incident(event, "Birkenweg 4", at(9))
        data = _data(event, [inc], transitions=[_step(inc, "incoming", "enroute", at(8, 58))])
        assert "Eingang 11:00 · Ausgerückt 11:00" in _flat(build_event_report_pdf(data, "u"))

    def test_a_merged_einsatz_has_one_eingang_on_the_whole_paper(self) -> None:
        """A card created «Disponiert» at 12:00 local was merged into one of 13:00: the Eingang
        of the place is the earlier one, in the overview, the block and the Reaktionszeiten."""
        event = _event()
        kept = _incident(event, "Birkenweg 4", at(11), number=2)
        first = _incident(event, "Birkenweg 4", at(10), number=1, status="enroute", completed_at=None)
        data = _data(
            event,
            [kept],
            merged_cards=[(first, kept.id)],
            transitions=[_step(kept, "incoming", "complete", at(12))],
        )
        text = _flat(build_event_report_pdf(data, "u"))
        assert "Eingang 12:00 · Ausgerückt 12:00" in text
        overview = text[text.index("Einsatzübersicht") : text.index("Reaktionszeiten")]
        assert "12:00 14:00" in overview and "13:00" not in overview
        # Disponiert at the Eingang, closed two hours after it.
        reaction = text[text.index("→ Abschluss") : text.index("Unterschriften")]
        assert "2 Birkenweg 4, Basel 00:00 02:00" in reaction

    def test_the_box_prints_for_a_whole_fleet_and_the_longest_typed_values(self) -> None:
        """30 vehicles with names of 30 characters, and each typed value at its maximum."""
        typed = {
            "einsatzleiter": _words("Name", 100),
            "rueckmeldung_elz": _words("Elz", 255),
            "partner": _words("Partner", 255),
            "kurzbericht": _words("Bericht", 2000),
        }
        event = _event(**typed)
        inc = _incident(event, "Birkenweg 4", at(9))
        fleet = [
            Vehicle(id=uuid4(), name=f"Tanklöschfahrzeug Magazin Nr{n:02d}", type="TLF", status="available")
            for n in range(30)
        ]
        data = _data(
            event,
            [inc],
            assignments=[_use(inc, vehicle, at(9), at(10)) for vehicle in fleet],
            vehicle_map={vehicle.id: vehicle for vehicle in fleet},
        )
        text = _flat(build_event_report_pdf(data, "u"))
        box = text[: text.index("Kurzbericht / durchgeführte Arbeiten")]
        assert all(len(vehicle.name) == 30 for vehicle in fleet)
        wanted = [*typed["einsatzleiter"].split(), *typed["rueckmeldung_elz"].split(), *(v.name[-4:] for v in fleet)]
        assert [word for word in wanted if word not in box] == []
        assert [word for value in typed.values() for word in value.split() if word not in text] == []

    def test_a_deleted_einsatz_keeps_its_whole_meldung_and_title(self) -> None:
        event = _event()
        meldung = _words("Meldung", 600)
        gone = _incident(
            event,
            "Ulmenweg 9",
            at(9, 5),
            number=1,
            deleted_at=at(9, 30),
            description=meldung,
            title="Gasleck im Keller",
        )
        text = _flat(build_event_report_pdf(_data(event, [], deleted_incidents=[gone]), "u"))
        assert [word for word in meldung.split() if word not in text] == []
        assert "Gasleck im Keller" in text

    def test_somebody_with_very_many_stints_continues_in_next_rows(self) -> None:
        """The server sets no limit on the stints of one person; 200 is far past any real day."""
        event = _event(archived_at=at(23))
        person = Personnel(id=uuid4(), name="Ammann Ali", status="available")
        start = at(0)
        earlier = [
            [(start + timedelta(minutes=4 * n)).isoformat(), (start + timedelta(minutes=4 * n + 2)).isoformat()]
            for n in range(199)
        ]
        record = EventAttendance(
            id=uuid4(),
            event_id=event.id,
            personnel_id=person.id,
            earlier_stints=earlier,
            checked_in_at=at(22),
            checked_out_at=at(22, 30),
        )
        data = _data(event, [], attendance=[record], personnel_map={person.id: person})
        text = _flat(build_event_report_pdf(data, "u"))
        # The first, a middle and the last stint are all there.
        for clock in ("02:00", "08:40", "15:12", "00:00", "00:30"):
            assert clock in text
        assert "Forts." in text

    def test_two_hours_with_the_same_local_time_stay_two_rows(self) -> None:
        """At the autumn clock change 00:30 UTC and 01:30 UTC both print «02:30»."""
        event = Event(id=uuid4(), name="Herbst", training_flag=False, created_at=datetime(2026, 10, 24, 22, tzinfo=UTC))
        first, second = datetime(2026, 10, 25, 0, 30, tzinfo=UTC), datetime(2026, 10, 25, 1, 30, tzinfo=UTC)
        journal = [_journal_row(first, None, "vor der Umstellung"), _journal_row(second, None, "eine Stunde später")]
        rows = _journal_rows(_sheet(_data(event, [], journal=journal), ""))
        assert [(time[-5:], texts) for time, _, texts in rows] == [
            ("02:30", ["vor der Umstellung"]),
            ("02:30", ["eine Stunde später"]),
        ]


class TestEinsatzende:
    """One end on the paper: the typed Einsatzende, else the archive time, else the pen."""

    def _box(self, event: Event) -> str:
        text = _flat(build_event_report_pdf(_data(event, []), "u", home_city="Testdorf"))
        return text

    def test_the_typed_einsatzende_prints_in_place_of_the_archive_time(self) -> None:
        text = self._box(_event(archived_at=at(20), einsatzende=at(21, 30, day=1)))
        assert "Einsatzende: 02.06.2026 23:30" in text
        assert "Ereignisende" not in text and "01.06.2026 22:00" not in text
        # The Einsatzleiter signs for the day the work ended.
        assert "Ort, Datum: Testdorf, 02.06.2026" in text

    def test_without_one_the_archive_time_prints(self) -> None:
        text = self._box(_event(archived_at=at(20)))
        assert "Einsatzende: 01.06.2026 22:00" in text
        assert "Ort, Datum: Testdorf, 01.06.2026" in text

    def test_a_running_ereignis_without_one_has_a_line_for_the_pen(self) -> None:
        text = self._box(_event())
        assert "Einsatzende: Einsatzleiter:" in text
        assert "laufend" not in text
