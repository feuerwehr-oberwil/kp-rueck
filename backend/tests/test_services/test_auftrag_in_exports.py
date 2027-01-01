"""A stop of an Auftrag names the crew, vehicles and material of the whole route in each export.

They are assigned to the Auftrag, not to the stop (``services.einsatz_resources``): an export that
reads only the Einsatz's own rows says that nobody was there.
"""

import io
import re
from datetime import UTC, datetime
from uuid import uuid4

import openpyxl
import pytest
from pypdf import PdfReader

from app.models import (
    Event,
    Incident,
    IncidentAssignment,
    IncidentGroup,
    IncidentGroupAssignment,
    Material,
    Personnel,
    SchadenplatzReport,
    StatusTransition,
    User,
    Vehicle,
)
from app.services.audit_export_service import EventReportData, _build_audit_workbook
from app.services.excel_import_export import build_einsaetze_workbook
from app.services.pdf_report_service import build_event_report_pdf


def _at(hour: int, minute: int = 0) -> datetime:
    return datetime(2026, 6, 1, hour, minute, tzinfo=UTC)


class Route:
    """Auftrag «Nord» with one stop, open 09:15–11:00, and what each test puts on both."""

    def __init__(self) -> None:
        self.event = Event(id=uuid4(), name="Sturm", training_flag=False, created_at=_at(8))
        self.group = IncidentGroup(id=uuid4(), event_id=self.event.id, name="Nord")
        self.stop = Incident(
            id=uuid4(),
            event_id=self.event.id,
            group_id=self.group.id,
            group_position=0,
            title="Baum auf Strasse",
            type="elementarereignis",
            priority="medium",
            status="complete",
            nachbarhilfe=False,
            am_warten=False,
            zu_fuss=False,
            created_at=_at(9, 15),
            updated_at=_at(11),
            completed_at=_at(11),
        )
        self.person = Personnel(id=uuid4(), name="Muster Anna", role="Soldat", status="available")
        self.vehicle = Vehicle(id=uuid4(), name="PIF", type="Pionierfahrzeug", display_order=1, status="available")
        self.saw = Material(id=uuid4(), name="Motorsäge", type="Gerät", location="Magazin")
        self.data = EventReportData(
            event=self.event,
            incidents=[self.stop],
            assignments=[],
            transitions=[],
            reko_reports=[],
            incident_groups=[self.group],
            incident_map={self.stop.id: self.stop},
            group_map={self.group.id: self.group},
            personnel_map={self.person.id: self.person},
            vehicle_map={self.vehicle.id: self.vehicle},
            material_map={self.saw.id: self.saw},
        )

    def on_route(self, resource_type: str, resource_id, start: datetime, end: datetime | None) -> None:
        self.data.group_assignments.append(
            IncidentGroupAssignment(
                id=uuid4(),
                incident_group_id=self.group.id,
                resource_type=resource_type,
                resource_id=resource_id,
                assigned_at=start,
                unassigned_at=end,
            )
        )

    def on_stop(self, start: datetime, end: datetime | None) -> None:
        self.data.assignments.append(
            IncidentAssignment(
                id=uuid4(),
                incident_id=self.stop.id,
                resource_type="personnel",
                resource_id=self.person.id,
                assigned_at=start,
                unassigned_at=end,
            )
        )

    def pdf(self) -> str:
        """The text of the Einsatztagebuch, each run of spaces and line breaks as one space."""
        reader = PdfReader(io.BytesIO(build_event_report_pdf(self.data, "tester")))
        return re.sub(r"\s+", " ", " ".join(page.extract_text() for page in reader.pages))

    def crew_lines(self) -> list[str]:
        """What the stop's block says about the one person of this test: one entry for each time."""
        return re.findall(r"(?:Auftrag «Nord»: )?Muster Anna \d\d:\d\d–\d\d:\d\d", self.pdf())


@pytest.fixture
def route() -> Route:
    return Route()


def test_the_einsatztagebuch_names_and_counts_what_the_auftrag_held(route: Route):
    route.on_route("personnel", route.person.id, _at(9), _at(12))
    route.on_route("vehicle", route.vehicle.id, _at(9), _at(12))
    route.on_route("material", route.saw.id, _at(9), _at(12))

    text = route.pdf()
    for name in ("Muster Anna", "PIF", "Motorsäge"):
        # Local time: 09:00 UTC is 11:00 in June.
        assert f"Auftrag «Nord»: {name} 11:00–14:00" in text
    # The tables of the whole Ereignis list them too, and the vehicle counts as out.
    assert "Einsätze: 1, davon 1 mit Ausrücken" in text
    for name in ("PIF", "Motorsäge"):
        assert f"{name} Auftrag «Nord» (Nr 1) 11:00 14:00" in text


@pytest.mark.parametrize(
    ("own", "on_route", "lines"),
    [
        # «Wir übernehmen» on /feld writes both rows for one person: one line. The stop's row ends
        # with the stop, the route's with the last stop.
        ((_at(9, 20), _at(11)), (_at(9, 20), _at(12)), ["Muster Anna 11:20–13:00"]),
        # «Übertragen»: first on the Einsatz, then on the Auftrag. Two lines, or the second half is gone.
        (
            (_at(9, 20), _at(10)),
            (_at(10), _at(12)),
            ["Muster Anna 11:20–12:00", "Auftrag «Nord»: Muster Anna 12:00–14:00"],
        ),
        # Left the Auftrag before this Einsatz existed, or came after it was over: never here.
        (None, (_at(8), _at(9)), []),
        (None, (_at(11, 30), _at(12)), []),
    ],
    ids=["both rows", "transferred", "left before", "came after"],
)
def test_one_person_gets_one_line_for_each_time_on_the_einsatz(route: Route, own, on_route, lines):
    if own:
        route.on_stop(*own)
    route.on_route("personnel", route.person.id, *on_route)
    assert route.crew_lines() == lines


def test_who_left_the_auftrag_before_the_einsatz_went_out_was_never_there(route: Route):
    """The crew worked another stop and went home; this one still waited in «Eingegangen»."""
    route.data.transitions = [
        StatusTransition(
            id=uuid4(), incident_id=route.stop.id, from_status="incoming", to_status="enroute", timestamp=_at(10)
        )
    ]
    route.on_route("personnel", route.person.id, _at(9), _at(9, 50))
    assert route.crew_lines() == []


def test_a_corrected_count_is_compared_with_the_crew_of_the_auftrag(route: Route):
    route.on_route("personnel", route.person.id, _at(9), _at(12))
    route.data.schadenplatz_reports = [
        SchadenplatzReport(
            incident_id=route.stop.id,
            is_draft=False,
            personnel_count=3,
            personnel_count_corrected=True,
            updated_at=_at(12),
        )
    ]
    assert "3 (vom Board: 1)" in route.pdf()
    sheet = openpyxl.load_workbook(build_einsaetze_workbook(route.data)).worksheets[0]
    assert any("(Board: 1)" in str(cell.value) for row in sheet for cell in row)


def test_the_audit_workbook_has_a_row_for_each_assignment_of_an_auftrag(route: Route):
    route.on_route("personnel", route.person.id, _at(9), _at(12))
    route.on_route("vehicle", route.vehicle.id, _at(9), _at(12))
    route.on_route("material", route.saw.id, _at(9), None)

    buffer, metadata = _build_audit_workbook(route.data, User(username="tester", display_name="tester"))
    wb = openpyxl.load_workbook(buffer)
    for sheet, name, released in (
        ("Personal Zuweisungen", "Muster Anna", _at(12).isoformat()),
        ("Fahrzeug Zuweisungen", "PIF", _at(12).isoformat()),
        ("Material Zuweisungen", "Motorsäge", None),
    ):
        header, *rows = wb[sheet].iter_rows(values_only=True)
        [row] = [dict(zip(header, values, strict=True)) for values in rows]
        assert row["Einsatz Titel"] == "Auftrag «Nord» (Nr 1)"
        assert name in row.values()
        assert row["Zugewiesen Um"] == _at(9).isoformat()
        assert row["Freigegeben Um"] == released
    assert wb["Ereignis Übersicht"]["B12"].value == metadata["assignment_count"] == 3
