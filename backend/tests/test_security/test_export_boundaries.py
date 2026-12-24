"""Untrusted operational text stays data in PDFs and every XLSX export."""

from datetime import UTC, datetime
from io import BytesIO
from unittest.mock import Mock
from uuid import uuid4

import openpyxl
import pytest
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from pypdf import PdfReader

from app.models import (
    Event,
    Incident,
    IncidentAssignment,
    Material,
    Personnel,
    RekoReport,
    SchadenplatzReport,
    StatusTransition,
    User,
    Vehicle,
)
from app.services.audit_export_service import EventReportData, _build_audit_workbook
from app.services.excel_import_export import ARCHIVE_SHEET, _build_export_workbook, build_einsaetze_workbook
from app.services.lageblatt_service import build_lageblatt_pdf
from app.services.pdf_report_service import build_event_report_pdf

# Each character that the workbook library refuses in a cell, and the two that the XML of the file
# cannot hold. A line break and a tab are not among them.
NOT_FOR_A_CELL = [char for char in map(chr, range(0x10000)) if ILLEGAL_CHARACTERS_RE.search(char)] + [
    "\ufffe",
    "\uffff",
]
# A stored text that holds each of them, and what a cell holds of it.
STORED = "Muster" + "".join(NOT_FOR_A_CELL) + "weg 1\nHinterhaus\tB"
WRITTEN = "Musterweg 1\nHinterhaus\tB"


def _data(name: str, incidents: list[Incident] | None = None) -> EventReportData:
    return EventReportData(
        event=Event(id=uuid4(), name=name, training_flag=False, created_at=datetime.now(UTC)),
        incidents=incidents or [],
        assignments=[],
        transitions=[],
        reko_reports=[],
    )


def _incident(text: str) -> Incident:
    return Incident(
        id=uuid4(),
        title=text,
        location_address=text,
        description=text,
        contact=text,
        type="elementarereignis",
        priority="medium",
        status="incoming",
        nachbarhilfe=False,
        created_at=datetime.now(UTC),
        updated_at=datetime.now(UTC),
    )


@pytest.mark.parametrize("source", ["http://127.0.0.1:9/private.png", "file:///private/station.png"])
def test_lageblatt_event_name_cannot_load_images(monkeypatch, source):
    image_reader = Mock(side_effect=AssertionError("Event text attempted server-side image I/O"))
    monkeypatch.setattr("reportlab.platypus.paraparser.ImageReader", image_reader)
    name = f'<img src="{source}"/>'

    pdf = build_lageblatt_pdf(_data(name))

    image_reader.assert_not_called()
    assert name in "\n".join(page.extract_text() for page in PdfReader(BytesIO(pdf)).pages)


@pytest.mark.parametrize("text", ["=1+1", '=HYPERLINK("https://example.invalid", "click")', "#N/A"])
def test_inventory_and_archive_exports_preserve_text_cells(text):
    vehicle = Vehicle(name=text, type=text, display_order=3, status="available", radio_call_sign=text)
    material = Material(name=text, type=text, location=text, description=text)
    vehicle.archived_at = material.archived_at = datetime.now(UTC)
    output = _build_export_workbook(
        [Personnel(name=text, role=text, status="available")], [vehicle], [material], [vehicle], [material]
    )
    wb = openpyxl.load_workbook(output)
    for sheet_name, coordinate in [("Personnel", "A2"), ("Vehicles", "A2"), ("Materials", "A2"), (ARCHIVE_SHEET, "B3")]:
        cell = wb[sheet_name][coordinate]
        assert (cell.value, cell.data_type) == (text, "s")
    assert wb["Vehicles"]["C2"].value == 3
    assert wb["Vehicles"]["C2"].data_type == "n"


def test_incident_and_audit_exports_cannot_create_formulas():
    text = "=1+1"
    incident = _incident(text)
    data = _data(text, [incident])
    data.schadenplatz_reports = [SchadenplatzReport(incident_id=incident.id, owner_name=text, kurzbericht=text)]
    user = User(username=text, display_name=text)

    audit, _ = _build_audit_workbook(data, user)
    for output in [audit, build_einsaetze_workbook(data)]:
        wb = openpyxl.load_workbook(output)
        cells = [cell for sheet in wb for row in sheet for cell in row if cell.value == text]
        assert cells
        assert all(cell.data_type == "s" for cell in cells)


def test_every_xlsx_sheet_writes_a_stored_text_without_what_a_workbook_cannot_hold():
    """Each sheet of each export has a row of stored text. A line break and a tab stay in the cell."""
    now = datetime.now(UTC)
    user = User(id=uuid4(), username=STORED, display_name=STORED)
    person = Personnel(id=uuid4(), name=STORED, role=STORED, status="available")
    vehicle = Vehicle(id=uuid4(), name=STORED, type=STORED, display_order=3, status="available", radio_call_sign=STORED)
    material = Material(id=uuid4(), name=STORED, type=STORED, location=STORED, description=STORED)
    vehicle.archived_at = material.archived_at = now
    incident = _incident(STORED)
    incident.created_by = user.id
    data = _data(STORED, [incident])
    data.assignments = [
        IncidentAssignment(
            id=uuid4(),
            incident_id=incident.id,
            resource_type=resource_type,
            resource_id=resource_id,
            assigned_at=now,
            assigned_by=user.id,
        )
        for resource_type, resource_id in [("personnel", person.id), ("vehicle", vehicle.id), ("material", material.id)]
    ]
    data.transitions = [
        StatusTransition(
            id=uuid4(),
            incident_id=incident.id,
            from_status="incoming",
            to_status="ready",
            timestamp=now,
            user_id=user.id,
            notes=STORED,
        )
    ]
    data.reko_reports = [
        RekoReport(
            id=uuid4(),
            incident_id=incident.id,
            summary_text=STORED,
            additional_notes=STORED,
            power_supply=STORED,
            submitted_at=now,
            submitted_by_personnel_id=person.id,
            is_draft=False,
        )
    ]
    data.schadenplatz_reports = [
        SchadenplatzReport(incident_id=incident.id, owner_name=STORED, owner_phone=STORED, kurzbericht=STORED)
    ]
    data.incident_map = {incident.id: incident}
    data.personnel_map = {person.id: person}
    data.vehicle_map = {vehicle.id: vehicle}
    data.material_map = {material.id: material}
    data.user_map = {user.id: user}

    inventory = _build_export_workbook([person], [vehicle], [material], [vehicle], [material])
    audit, _ = _build_audit_workbook(data, user)

    sheets = [
        sheet
        for output in [inventory, audit, build_einsaetze_workbook(data)]
        for sheet in openpyxl.load_workbook(output)
    ]
    assert len(sheets) == 4 + 7 + 1
    for sheet in sheets:
        texts = {cell.value for row in sheet for cell in row if isinstance(cell.value, str)}
        assert WRITTEN in texts, sheet.title
        assert not [text for text in texts if any(char in text for char in NOT_FOR_A_CELL)], sheet.title


@pytest.mark.parametrize(
    "build",
    [
        build_lageblatt_pdf,
        lambda data: build_event_report_pdf(data, STORED, STORED, station_name=STORED, kommandant=STORED),
    ],
    ids=["lageblatt", "report"],
)
def test_pdf_exports_are_built_from_a_stored_text_with_those_characters(build):
    incident = _incident(STORED)
    data = _data(STORED, [incident])
    data.schadenplatz_reports = [SchadenplatzReport(incident_id=incident.id, owner_name=STORED, kurzbericht=STORED)]

    pdf = build(data)

    assert "Hinterhaus" in "\n".join(page.extract_text() for page in PdfReader(BytesIO(pdf)).pages)
