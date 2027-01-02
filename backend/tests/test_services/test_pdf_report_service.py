"""Tests for the PDF after-action report builder (pure function).

The builder (:func:`build_event_report_pdf`) is synchronous and pure — it takes
an :class:`EventReportData` plus the generating user's name and returns PDF
bytes. These tests construct :class:`EventReportData` directly (no DB needed for
the pure builder, though a couple use the DB collector) and assert on extracted
text via ``pypdf``.
"""

import io
import json
import re
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
import pytest_asyncio
from pypdf import PdfReader
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    AuditLog,
    Event,
    EventAttendance,
    Incident,
    IncidentAssignment,
    Personnel,
    RekoReport,
    SchadenplatzReport,
    StatusTransition,
    User,
    Vehicle,
)
from app.schemas.journal import JournalEntryOut
from app.services.address_display import format_location_for_display
from app.services.audit_export_service import EventReportData, collect_event_report_data
from app.services.pdf_report_service import build_event_report_pdf, build_journal_entries, journal_row_text
from app.services.rapport_rows import (
    LOCAL_TZ,
    extra_material_left_on_site_names,
    format_corrected_count,
    format_extra_material,
    format_material_unit,
    material_left_on_site_names,
    material_used_label,
    vehicle_present_names,
)

_LOCATION_CASES: list[dict[str, str]] = json.loads(
    (Path(__file__).parent / "location_display_cases.json").read_text(encoding="utf-8")
)["cases"]

# How long somebody served, shared with KP Front (shared/README.md): one presence must not be two
# different hours in the two reports.
_HOURS_CASES: list[dict[str, Any]] = json.loads(
    (Path(__file__).parents[3] / "docs" / "attendance-hours-cases.json").read_text(encoding="utf-8")
)["cases"]


def _extract_text(pdf_bytes: bytes) -> str:
    reader = PdfReader(io.BytesIO(pdf_bytes))
    return "\n".join(page.extract_text() for page in reader.pages)


def _page_count(pdf_bytes: bytes) -> int:
    return len(PdfReader(io.BytesIO(pdf_bytes)).pages)


# ============================================
# Fixtures — in-memory model objects (no DB)
# ============================================


@pytest.fixture
def simple_event() -> Event:
    return Event(
        id=uuid4(),
        name="Hochwasser Übung 2026",
        training_flag=False,
        created_at=datetime(2026, 6, 1, 8, 0, tzinfo=UTC),
    )


@pytest.fixture
def simple_incident(simple_event: Event) -> Incident:
    return Incident(
        id=uuid4(),
        event_id=simple_event.id,
        title="Wohnungsbrand Hauptstrasse",
        type="brandbekaempfung",
        priority="high",
        status="returning",
        location_address="Hauptstrasse 123, Basel",
        description="Brand in Mehrfamilienhaus mit Rauchentwicklung.",
        contact="Meldung via 118",
        nachbarhilfe=True,
        nachbarhilfe_note="Zug Allschwil",
        am_warten=False,
        zu_fuss=False,
        created_at=datetime(2026, 6, 1, 9, 15, tzinfo=UTC),
        completed_at=datetime(2026, 6, 1, 11, 0, tzinfo=UTC),
    )


# ============================================
# 1. Golden content
# ============================================


class TestGoldenContent:
    """Full report with incident, assignments, transition, reko report."""

    def test_golden_report_contains_expected_text(self, simple_event: Event, simple_incident: Incident):
        personnel = Personnel(id=uuid4(), name="Max Mustermann", role="Gruppenführer", status="available")
        vehicle = Vehicle(id=uuid4(), name="TLF 1", type="TLF", status="available", radio_call_sign="Florian-1")
        pers_assignment = IncidentAssignment(
            id=uuid4(),
            incident_id=simple_incident.id,
            resource_type="personnel",
            resource_id=personnel.id,
            assigned_at=datetime(2026, 6, 1, 9, 20, tzinfo=UTC),
        )
        veh_assignment = IncidentAssignment(
            id=uuid4(),
            incident_id=simple_incident.id,
            resource_type="vehicle",
            resource_id=vehicle.id,
            assigned_at=datetime(2026, 6, 1, 9, 20, tzinfo=UTC),
            unassigned_at=datetime(2026, 6, 1, 11, 0, tzinfo=UTC),
        )
        transition = StatusTransition(
            id=uuid4(),
            incident_id=simple_incident.id,
            from_status="incoming",
            to_status="active",
            timestamp=datetime(2026, 6, 1, 9, 25, tzinfo=UTC),
        )
        reko = RekoReport(
            id=uuid4(),
            incident_id=simple_incident.id,
            token="tok",
            is_relevant=True,
            summary_text="Lage unter Kontrolle",
            is_draft=False,
            submitted_at=datetime(2026, 6, 1, 9, 40, tzinfo=UTC),
        )

        data = EventReportData(
            event=simple_event,
            incidents=[simple_incident],
            assignments=[pers_assignment, veh_assignment],
            transitions=[transition],
            reko_reports=[reko],
            incident_map={simple_incident.id: simple_incident},
            personnel_map={personnel.id: personnel},
            vehicle_map={vehicle.id: vehicle},
        )

        pdf_bytes = build_event_report_pdf(data, generated_by="fixture_editor")

        assert pdf_bytes[:4] == b"%PDF"
        text = _extract_text(pdf_bytes)
        assert "Einsatztagebuch Gesamtereignis" in text  # the title, not only the chapter
        assert "Hochwasser" in text  # event name
        assert "1 · Hauptstrasse 123, Basel" in text  # number and street name the Einsatz
        assert "Wohnungsbrand Hauptstrasse" in text  # its title says more than the street
        assert "Ausgerückt 11:25" in text  # first «Disponiert», local time, no date on a one-day Ereignis
        assert "1 / 2" in text  # footer
        assert "Max Mustermann" in text  # assigned crew
        # The exporting user is in the PDF's author metadata and the audit log, not on the page.
        assert "fixture_editor" not in text

    def test_returns_bytes_starting_with_pdf_magic(self, simple_event: Event):
        data = EventReportData(
            event=simple_event,
            incidents=[],
            assignments=[],
            transitions=[],
            reko_reports=[],
        )
        pdf_bytes = build_event_report_pdf(data, generated_by="u")
        assert isinstance(pdf_bytes, bytes)
        assert pdf_bytes.startswith(b"%PDF")


# ============================================
# 2. Empty event
# ============================================


class TestEmptyEvent:
    def test_zero_incidents_renders_placeholder(self, simple_event: Event):
        data = EventReportData(
            event=simple_event,
            incidents=[],
            assignments=[],
            transitions=[],
            reko_reports=[],
        )
        pdf_bytes = build_event_report_pdf(data, generated_by="u")
        text = _extract_text(pdf_bytes)
        assert "Keine Einsätze erfasst" in text
        # One sheet: box, lines for the pen, signatures. No table without an Einsatz.
        assert _page_count(pdf_bytes) == 1
        assert "Unterschriften" in text
        for heading in ("Reaktionszeiten", "Einsatzdetails"):
            assert heading not in text


# ============================================
# 3. Training event
# ============================================


class TestTrainingEvent:
    def test_training_flag_renders_uebung_badge(self):
        event = Event(
            id=uuid4(),
            name="Übungsdienst",
            training_flag=True,
            created_at=datetime(2026, 6, 1, 8, 0, tzinfo=UTC),
        )
        data = EventReportData(
            event=event,
            incidents=[],
            assignments=[],
            transitions=[],
            reko_reports=[],
        )
        pdf_bytes = build_event_report_pdf(data, generated_by="u")
        text = _extract_text(pdf_bytes)
        assert "ÜBUNG" in text


# ============================================
# 4. Null-tolerance
# ============================================


class TestNullTolerance:
    def test_incident_all_optional_none_does_not_raise(self, simple_event: Event):
        incident = Incident(
            id=uuid4(),
            event_id=simple_event.id,
            title="Minimal",
            type="diverse_einsaetze",
            priority="low",
            status="incoming",
            # all optional fields left as their defaults / None
            location_address=None,
            description=None,
            contact=None,
            nachbarhilfe=False,
            am_warten=False,
            zu_fuss=False,
            created_at=datetime(2026, 6, 1, 9, 0, tzinfo=UTC),
            completed_at=None,
        )
        data = EventReportData(
            event=simple_event,
            incidents=[incident],
            assignments=[],
            transitions=[],
            reko_reports=[],
            incident_map={incident.id: incident},
        )
        pdf_bytes = build_event_report_pdf(data, generated_by="u")
        assert pdf_bytes.startswith(b"%PDF")
        text = _extract_text(pdf_bytes)
        # The Einsatz is on the page under its title (it has no street), and the label of
        # every field it has no value for is absent.
        assert "1 · Minimal" in text
        assert "Diverse Einsätze" in text
        for absent in ("Kontaktperson", "Merkmale", "Personal", "Material", "Titel"):
            assert absent not in text, f"{absent} printed for an incident that has no value for it"


# ============================================
# 5. Long text -> multipage
# ============================================


class TestLongText:
    def test_long_description_produces_multipage_pdf(self, simple_event: Event):
        long_desc = "Lorem ipsum dolor sit amet. " * 250  # ~7000 chars
        incident = Incident(
            id=uuid4(),
            event_id=simple_event.id,
            title="Grossbrand",
            type="brandbekaempfung",
            priority="high",
            status="active",
            description=long_desc,
            nachbarhilfe=False,
            am_warten=False,
            zu_fuss=False,
            created_at=datetime(2026, 6, 1, 9, 0, tzinfo=UTC),
        )
        data = EventReportData(
            event=simple_event,
            incidents=[incident],
            assignments=[],
            transitions=[],
            reko_reports=[],
            incident_map={incident.id: incident},
        )
        pdf_bytes = build_event_report_pdf(data, generated_by="u")
        assert pdf_bytes.startswith(b"%PDF")
        assert _page_count(pdf_bytes) > 1


# ============================================
# 6. XML/special-char safety
# ============================================


class TestSpecialCharacters:
    def test_ampersand_and_angle_brackets_do_not_break_render(self, simple_event: Event):
        incident = Incident(
            id=uuid4(),
            event_id=simple_event.id,
            title="Brand & Rauch <Halle 3>",
            type="brandbekaempfung",
            priority="medium",
            status="incoming",
            description="Gefahr durch <Chemikalien> & Hitze",
            nachbarhilfe=False,
            am_warten=False,
            zu_fuss=False,
            created_at=datetime(2026, 6, 1, 9, 0, tzinfo=UTC),
        )
        data = EventReportData(
            event=simple_event,
            incidents=[incident],
            assignments=[],
            transitions=[],
            reko_reports=[],
            incident_map={incident.id: incident},
        )
        pdf_bytes = build_event_report_pdf(data, generated_by="u")
        assert pdf_bytes.startswith(b"%PDF")


# ============================================
# 7. Integration with collect_event_report_data (DB-backed)
# ============================================


@pytest_asyncio.fixture
async def event_with_full_data(
    db_session: AsyncSession, test_user: User, test_event: Event, test_personnel: Personnel
) -> Event:
    """Create an event with an incident + assignment + transition + reko."""
    incident = Incident(
        id=uuid4(),
        event_id=test_event.id,
        title="DB Wohnungsbrand",
        type="brandbekaempfung",
        priority="high",
        status="returning",
        location_address="Teststrasse 1",
        description="DB test incident",
        created_by=test_user.id,
        completed_at=datetime.now(UTC),
    )
    db_session.add(incident)
    await db_session.flush()

    db_session.add(
        IncidentAssignment(
            id=uuid4(),
            incident_id=incident.id,
            resource_type="personnel",
            resource_id=test_personnel.id,
            assigned_by=test_user.id,
        )
    )
    db_session.add(
        StatusTransition(
            id=uuid4(),
            incident_id=incident.id,
            from_status="incoming",
            to_status="active",
            user_id=test_user.id,
            notes="DB transition",
        )
    )
    db_session.add(
        RekoReport(
            id=uuid4(),
            incident_id=incident.id,
            token="db-tok",
            is_relevant=True,
            summary_text="DB reko summary",
            submitted_by_personnel_id=test_personnel.id,
            is_draft=False,
        )
    )
    # Journal-worthy audit row (must be collected for the Einsatztagebuch)
    db_session.add(
        AuditLog(
            id=uuid4(),
            user_id=test_user.id,
            action_type="divera_alarm",
            resource_type="incident",
            resource_id=incident.id,
            changes_json={"recipients": [str(uuid4()), str(uuid4())]},
        )
    )
    # Noisy audit row that must NOT be collected (not whitelisted)
    db_session.add(
        AuditLog(
            id=uuid4(),
            user_id=test_user.id,
            action_type="update",
            resource_type="incident",
            resource_id=incident.id,
            changes_json={"title": "changed"},
        )
    )
    await db_session.commit()
    await db_session.refresh(test_event)
    return test_event


class TestCollectAndBuild:
    @pytest.mark.asyncio
    async def test_collect_then_build_produces_valid_pdf(self, db_session: AsyncSession, event_with_full_data: Event):
        data = await collect_event_report_data(db_session, event_with_full_data.id)
        assert isinstance(data, EventReportData)
        assert len(data.incidents) == 1

        pdf_bytes = build_event_report_pdf(data, generated_by="fixture_editor")
        assert pdf_bytes.startswith(b"%PDF")
        text = _extract_text(pdf_bytes)
        assert "DB Wohnungsbrand" in text
        assert "Max Mustermann" in text  # linked personnel name

        # Einsatztagebuch: the journal log, written by the flush hook — the whitelisted
        # audit row became a row, the noisy one did not
        kinds = sorted(r.kind for r in data.journal)
        assert kinds == ["alarm", "assignment", "incident", "reko", "status"]
        assert "Einsatztagebuch" in text
        assert "Divera-Alarm ausgelöst (2 Empfänger)" in text

    @pytest.mark.asyncio
    async def test_collect_lists_a_deleted_einsatz_but_not_a_merged_card(
        self, db_session: AsyncSession, test_event: Event
    ):
        """A merged card is soft-deleted too, and it is no deleted Einsatz: its report lives on
        in the card it went into."""
        base = {"event_id": test_event.id, "type": "elementarereignis", "priority": "low", "status": "incoming"}
        kept = Incident(id=uuid4(), title="Bleibt", **base)
        db_session.add(kept)
        await db_session.flush()
        now = datetime.now(UTC)
        gone = Incident(id=uuid4(), title="Gelöscht", deleted_at=now, **base)
        merged = Incident(id=uuid4(), title="Zusammengeführt", deleted_at=now, merged_into_id=kept.id, **base)
        db_session.add_all([gone, merged])
        await db_session.commit()

        data = await collect_event_report_data(db_session, test_event.id)
        assert [inc.title for inc in data.incidents] == ["Bleibt"]
        assert [inc.title for inc in data.deleted_incidents] == ["Gelöscht"]

    @pytest.mark.asyncio
    async def test_collect_raises_for_unknown_event(self, db_session: AsyncSession):
        with pytest.raises(ValueError, match="not found"):
            await collect_event_report_data(db_session, uuid4())

    @pytest.mark.asyncio
    async def test_archived_event_period_shows_dates(self, db_session: AsyncSession):
        archived = Event(
            id=uuid4(),
            name="Archiviertes Ereignis",
            training_flag=False,
            archived_at=datetime.now(UTC) - timedelta(hours=2),
        )
        db_session.add(archived)
        await db_session.commit()

        data = await collect_event_report_data(db_session, archived.id)
        pdf_bytes = build_event_report_pdf(data, generated_by="u")
        text = _extract_text(pdf_bytes)
        assert "Ereignisbeginn" in text
        assert "Einsatzende" in text


# ============================================
# Anwesenheit (roll-call with An-/Abmeldezeit)
# ============================================


class TestAnwesenheit:
    """Who was here, from when to when — and who the section must not invent."""

    @pytest.mark.asyncio
    async def test_section_lists_arrivals_with_from_to(self, db_session: AsyncSession, test_event: Event):
        arrived = datetime(2026, 6, 1, 8, 5, tzinfo=UTC)

        gone = Personnel(id=uuid4(), name="Gegangen Greta", role="Offizier", status="available", role_sort_order=1)
        present = Personnel(id=uuid4(), name="Anwesend Anna", role="Korporal", status="available", role_sort_order=2)
        absent = Personnel(id=uuid4(), name="Niemals Nils", role="Mannschaft", status="available", role_sort_order=3)
        # A bulk check-out can leave a row for somebody who never arrived: a departure
        # without an arrival is not attendance, and must not lengthen the list.
        ghost = Personnel(id=uuid4(), name="Geist Gustav", role="Mannschaft", status="available", role_sort_order=4)
        db_session.add_all([gone, present, absent, ghost])
        await db_session.flush()

        db_session.add_all(
            [
                EventAttendance(
                    id=uuid4(),
                    event_id=test_event.id,
                    personnel_id=gone.id,
                    checked_in=False,
                    checked_in_at=arrived,
                    checked_out_at=arrived + timedelta(hours=2, minutes=35),
                ),
                EventAttendance(
                    id=uuid4(),
                    event_id=test_event.id,
                    personnel_id=present.id,
                    checked_in=True,
                    checked_in_at=arrived + timedelta(minutes=10),
                    checked_out_at=None,
                ),
                EventAttendance(
                    id=uuid4(),
                    event_id=test_event.id,
                    personnel_id=ghost.id,
                    checked_in=False,
                    checked_in_at=None,
                    checked_out_at=arrived + timedelta(hours=1),
                ),
            ]
        )
        await db_session.commit()

        data = await collect_event_report_data(db_session, test_event.id)
        assert [a.personnel_id for a in data.attendance] == [gone.id, present.id]

        text = _extract_text(build_event_report_pdf(data, generated_by="u"))
        assert "Anwesenheit" in text
        # Closed attendance: both clocks, local time.
        local = lambda at: at.astimezone(LOCAL_TZ).strftime("%H:%M")
        assert local(arrived) in text
        assert local(arrived + timedelta(hours=2, minutes=35)) in text
        # Open attendance on a running Ereignis: named, the end is left for the pen.
        assert "Anwesend Anna" in text
        assert text.count("–") >= 2
        # Nobody who did not arrive.
        assert "Niemals Nils" not in text
        assert "Geist Gustav" not in text

    @pytest.mark.asyncio
    async def test_a_returning_member_counts_both_stints(self, db_session: AsyncSession, test_event: Event):
        """Astra hunt 2026-12-12, kp-rueck-7: 01:00–02:10 and 04:00–04:10 are 1:20 for one person,
        rounded once to 1:30 (per stint it would be 2:00) – the report printed only the second
        stint when the return overwrote the first arrival."""
        at = lambda hour, minute=0: datetime(2026, 6, 1, hour, minute, tzinfo=UTC)
        person = Personnel(id=uuid4(), name="Zurück Zora", role="Mannschaft", status="available")
        db_session.add(person)
        await db_session.flush()
        db_session.add(
            EventAttendance(
                id=uuid4(),
                event_id=test_event.id,
                personnel_id=person.id,
                checked_in=False,
                checked_in_at=at(4),
                checked_out_at=at(4, 10),
                earlier_stints=[[at(1).isoformat(), at(2, 10).isoformat()]],
            )
        )
        test_event.archived_at = at(6)
        await db_session.commit()

        text = _extract_text(
            build_event_report_pdf(await collect_event_report_data(db_session, test_event.id), generated_by="u")
        )
        assert "1 Anwesende · Einsatzstunden 01:20 · gerundet 01:30" in text
        # One printing of the name, one line per stint (local time).
        assert text.count("Zurück Zora") == 1
        for clock in ("03:00", "04:10", "06:00", "06:10"):
            assert clock in text

    async def test_an_ended_ereignis_counts_nobody_past_its_end(self, db_session: AsyncSession, test_event: Event):
        """Ended at 06:00. Offen was never checked out, Spät has a departure at 08:00: both rows
        end at 06:00, and the totals count the same – 5:00 and 2:00."""
        at = lambda hour, minute=0: datetime(2026, 6, 1, hour, minute, tzinfo=UTC)
        still_open = Personnel(id=uuid4(), name="Offen Olga", role="Mannschaft", status="available")
        late = Personnel(id=uuid4(), name="Spät Sven", role="Mannschaft", status="available")
        db_session.add_all([still_open, late])
        await db_session.flush()
        db_session.add_all(
            [
                EventAttendance(
                    id=uuid4(),
                    event_id=test_event.id,
                    personnel_id=still_open.id,
                    checked_in=True,
                    checked_in_at=at(1),
                ),
                EventAttendance(
                    id=uuid4(),
                    event_id=test_event.id,
                    personnel_id=late.id,
                    checked_in=False,
                    checked_in_at=at(4),
                    checked_out_at=at(8),
                ),
            ]
        )
        test_event.archived_at = at(6)
        await db_session.commit()

        text = _extract_text(
            build_event_report_pdf(await collect_event_report_data(db_session, test_event.id), generated_by="u")
        )
        assert "2 Anwesende · Einsatzstunden 07:00 · gerundet 07:00" in text
        assert "noch anwesend" not in text
        # The roster: both rows end at the end of the Ereignis, and the later departure is not printed.
        end = at(6).astimezone(LOCAL_TZ).strftime("%d.%m. %H:%M")
        assert f"Offen Olga {at(1).astimezone(LOCAL_TZ):%d.%m. %H:%M} – {end}" in text
        assert f"Spät Sven {at(4).astimezone(LOCAL_TZ):%d.%m. %H:%M} – {end}" in text
        assert at(8).astimezone(LOCAL_TZ).strftime("%H:%M") not in text

    async def test_stint_seconds_add_up_before_the_minutes_are_cut(self, db_session: AsyncSession, test_event: Event):
        """Sol review of kp-rueck-7: two stints of 3:30 and 2:30 are six minutes, not five."""
        at = lambda minute, second=0: datetime(2026, 6, 1, 1, minute, second, tzinfo=UTC)
        person = Personnel(id=uuid4(), name="Kurz Kai", role="Mannschaft", status="available")
        db_session.add(person)
        await db_session.flush()
        db_session.add(
            EventAttendance(
                id=uuid4(),
                event_id=test_event.id,
                personnel_id=person.id,
                checked_in=False,
                checked_in_at=at(10),
                checked_out_at=at(12, 30),
                earlier_stints=[[at(0).isoformat(), at(3, 30).isoformat()]],
            )
        )
        test_event.archived_at = at(30)
        await db_session.commit()

        text = _extract_text(
            build_event_report_pdf(await collect_event_report_data(db_session, test_event.id), generated_by="u")
        )
        assert "Einsatzstunden 00:06" in text

    @pytest.mark.parametrize("case", _HOURS_CASES, ids=lambda case: case["name"])
    def test_the_hours_both_products_agree_on(self, simple_event: Event, case: dict[str, Any]):
        *earlier, current = case["blocks"]
        record = EventAttendance(
            id=uuid4(),
            event_id=simple_event.id,
            personnel_id=uuid4(),
            checked_in=False,
            checked_in_at=datetime.fromisoformat(current[0]),
            checked_out_at=datetime.fromisoformat(current[1]),
            earlier_stints=earlier,
        )
        simple_event.archived_at = datetime(2026, 6, 2, 12, 0, tzinfo=UTC)
        data = EventReportData(
            event=simple_event,
            incidents=[],
            assignments=[],
            transitions=[],
            reko_reports=[],
            incident_map={},
            attendance=[record],
        )

        text = _extract_text(build_event_report_pdf(data, generated_by="u"))
        clock = lambda minutes: f"{minutes // 60:02d}:{minutes % 60:02d}"
        assert f"Einsatzstunden {clock(case['minutes'])} · gerundet {clock(case['rounded'])}" in text

    def test_no_heading_without_a_single_check_in(self, simple_event: Event, simple_incident: Incident):
        data = EventReportData(
            event=simple_event,
            incidents=[simple_incident],
            assignments=[],
            transitions=[],
            reko_reports=[],
            incident_map={simple_incident.id: simple_incident},
        )
        assert "Anwesenheit" not in _extract_text(build_event_report_pdf(data, generated_by="u"))


# ============================================
# Reaction times (debrief metrics)
# ============================================


class TestReactionTimes:
    """The Reaktionszeiten table: first time each status was reached."""

    def test_reaction_times_section_renders_deltas(self, simple_event: Event, simple_incident: Incident):
        # created 9:15 → einsatz first reached 9:25 = 10 min
        transition = StatusTransition(
            id=uuid4(),
            incident_id=simple_incident.id,
            from_status="enroute",
            to_status="active",
            timestamp=datetime(2026, 6, 1, 9, 25, tzinfo=UTC),
        )
        # A later re-entry into the same status must NOT override the first one.
        later = StatusTransition(
            id=uuid4(),
            incident_id=simple_incident.id,
            from_status="returning",
            to_status="active",
            timestamp=datetime(2026, 6, 1, 10, 45, tzinfo=UTC),
        )
        data = EventReportData(
            event=simple_event,
            incidents=[simple_incident],
            assignments=[],
            transitions=[transition, later],
            reko_reports=[],
            incident_map={simple_incident.id: simple_incident},
        )

        pdf_bytes = build_event_report_pdf(data, generated_by="tester")
        text = _extract_text(pdf_bytes)
        assert "Reaktionszeiten" in text
        assert "0:10" in text  # eingegangen 9:15 → einsatz 9:25, as h:mm

    def test_reaction_times_without_transitions_shows_dashes(self, simple_event: Event, simple_incident: Incident):
        data = EventReportData(
            event=simple_event,
            incidents=[simple_incident],
            assignments=[],
            transitions=[],
            reko_reports=[],
            incident_map={simple_incident.id: simple_incident},
        )
        pdf_bytes = build_event_report_pdf(data, generated_by="tester")
        assert pdf_bytes[:4] == b"%PDF"
        assert "Reaktionszeiten" in _extract_text(pdf_bytes)


# ============================================
# Einsatztagebuch (chronological journal)
# ============================================


def _row(
    kind: str,
    at: datetime,
    *,
    data: dict | None = None,
    text: str | None = None,
    title: str | None = "Wohnungsbrand Hauptstrasse",
    author: str | None = None,
    corrects=None,
    created: datetime | None = None,
    seq: int = 0,
) -> JournalEntryOut:
    """A journal row as `journal_rows` hands it to the PDF."""
    return JournalEntryOut(
        id=uuid4(),
        seq=seq,
        event_id=uuid4(),
        incident_id=uuid4() if title else None,
        incident_title=title,
        kind=kind,
        category="status",
        text=text,
        data=data,
        occurred_at=at,
        created_at=created or at,
        author_name=author,
        corrects_id=corrects,
    )


def _journal_fixture_data(simple_event: Event, simple_incident: Incident) -> EventReportData:
    """Event with a full mix of journal rows, deliberately out of order."""
    t = lambda h, m: datetime(2026, 6, 1, h, m, tzinfo=UTC)
    rows = [
        _row(
            "assignment",
            t(10, 50),
            data={"action": "unassigned", "resource_type": "vehicle", "resource_name": "TLF 1 (Florian-1)"},
        ),
        _row("status", t(9, 25), data={"from_status": "incoming", "to_status": "enroute"}),
        _row(
            "incident",
            t(9, 15),
            data={"action": "created", "title": "Wohnungsbrand Hauptstrasse", "source": "operator"},
        ),
        _row(
            "assignment",
            t(9, 30),
            data={"action": "assigned", "resource_type": "vehicle", "resource_name": "TLF 1 (Florian-1)"},
        ),
        _row("reko", t(9, 40), text="Lage unter Kontrolle, keine weiteren Massnahmen nötig", author="Max Mustermann"),
        _row("alarm", t(9, 28), data={"recipients": 3}),
        _row(
            "message",
            t(9, 45),
            data={"direction": "from_field", "source": "feld"},
            text="Wasser marsch",
            author="Max Mustermann",
        ),
        _row("message", t(9, 46), data={"direction": "to_field"}, text="Verstanden", author="Dispo Eins"),
        _row("field", t(9, 47), data={"type": "field_arrived", "source": "feld"}),
        _row("field", t(9, 48), data={"type": "field_pickup_requested", "source": "kp"}, text="3 Pers. beim Bach"),
        _row("manual", t(9, 50), text="Gemeindepräsident informiert", title=None, author="Dispo Eins"),
    ]
    return EventReportData(
        event=simple_event,
        incidents=[simple_incident],
        assignments=[],
        transitions=[],
        reko_reports=[],
        journal=rows,
        incident_map={simple_incident.id: simple_incident},
    )


class TestEinsatztagebuch:
    """The Einsatztagebuch chapter reads the journal log (single source)."""

    def test_entries_are_chronologically_sorted(self, simple_event: Event, simple_incident: Incident):
        data = _journal_fixture_data(simple_event, simple_incident)
        entries = build_journal_entries(data)
        timestamps = [e.timestamp for e in entries]
        assert timestamps == sorted(timestamps)
        # created (9:15) first, vehicle release (10:50) last
        assert "Einsatz erstellt" in entries[0].text
        assert "vom Einsatz freigegeben" in entries[-1].text

    def test_german_sentences_per_kind(self, simple_event: Event, simple_incident: Incident):
        data = _journal_fixture_data(simple_event, simple_incident)
        texts = [e.text for e in build_journal_entries(data)]
        assert "Status: Eingegangen → Disponiert / Anfahrt" in texts
        assert "TLF 1 (Florian-1) zugewiesen" in texts
        assert "TLF 1 (Florian-1) vom Einsatz freigegeben" in texts
        assert any(t.startswith("Reko-Bericht eingegangen: Lage unter Kontrolle") for t in texts)
        assert "Divera-Alarm ausgelöst (3 Empfänger)" in texts
        assert "Meldung vom Feld (Max Mustermann): Wasser marsch" in texts
        assert "Meldung an den Trupp (Dispo Eins): Verstanden" in texts
        assert "Vor Ort gemeldet" in texts
        assert "Abholung nötig: 3 Pers. beim Bach (im KP erfasst)" in texts
        assert "Gemeindepräsident informiert (Dispo Eins)" in texts

    def test_manual_line_without_incident_has_empty_ref(self, simple_event: Event, simple_incident: Incident):
        data = _journal_fixture_data(simple_event, simple_incident)
        manual = next(e for e in build_journal_entries(data) if e.text == "Gemeindepräsident informiert (Dispo Eins)")
        assert manual.incident_ref == ""

    def test_correction_prints_newest_text_at_original_time(self, simple_event: Event):
        original = _row("manual", datetime(2026, 6, 1, 9, 0, tzinfo=UTC), text="Strom Quartier Nord aus", title=None)
        fix = _row(
            "manual",
            datetime(2026, 6, 1, 9, 20, tzinfo=UTC),
            text="Strom Quartier Süd aus",
            title=None,
            corrects=original.id,
            created=datetime(2026, 6, 1, 9, 20, tzinfo=UTC),
        )
        data = EventReportData(
            event=simple_event, incidents=[], assignments=[], transitions=[], reko_reports=[], journal=[original, fix]
        )
        entries = build_journal_entries(data)
        assert len(entries) == 1
        assert entries[0].timestamp == original.occurred_at
        # 09:20 UTC = 11:20 CEST
        assert entries[0].text == "Strom Quartier Süd aus (korrigiert 11:20; ursprünglich: «Strom Quartier Nord aus»)"

    def test_a_pendenz_prints_its_due_time_and_its_tick(self, simple_event: Event):
        pendenz = _row("manual", datetime(2026, 6, 1, 9, 0, tzinfo=UTC), text="Melderin zurückrufen", title=None)
        pendenz = pendenz.model_copy(update={"due_at": datetime(2026, 6, 1, 9, 30, tzinfo=UTC)})
        tick = _row("manual", datetime(2026, 6, 1, 9, 25, tzinfo=UTC), text="Melderin zurückrufen", title=None)
        tick = tick.model_copy(update={"resolves_id": pendenz.id})
        data = EventReportData(
            event=simple_event, incidents=[], assignments=[], transitions=[], reko_reports=[], journal=[pendenz, tick]
        )
        # 09:30 UTC = 11:30 CEST
        assert [e.text for e in build_journal_entries(data)] == [
            "Melderin zurückrufen (fällig 11:30)",
            "Erledigt: Melderin zurückrufen",
        ]

    def test_intake_source_is_mentioned(self, simple_event: Event):
        row = _row(
            "incident",
            datetime(2026, 6, 1, 9, 0, tzinfo=UTC),
            data={"action": "created", "title": "Wassereinbruch Keller", "source": "intake"},
            title="Wassereinbruch Keller",
        )
        data = EventReportData(
            event=simple_event, incidents=[], assignments=[], transitions=[], reko_reports=[], journal=[row]
        )
        entries = build_journal_entries(data)
        assert entries[0].text == "Einsatz erstellt: «Wassereinbruch Keller» (Telefon)"

    @pytest.mark.parametrize(
        ("kind", "data", "text", "line"),
        [
            ("incident", {"action": "items_moved"}, "TLF 1, Meier Hans", "Übernommen von «Keller»: TLF 1, Meier Hans"),
            ("incident", {"action": "items_returned"}, "TLF 1", "Zurück von «Keller»: TLF 1"),
            ("incident", {"action": "items_moved"}, None, "Übernommen von «Keller»"),
            ("field", {"type": "field_request_moved"}, "Pumpe ×2", "Anforderung übernommen von «Keller»: Pumpe ×2"),
            ("field", {"type": "field_request_returned"}, "Pumpe ×2", "Anforderung zurück von «Keller»: Pumpe ×2"),
        ],
    )
    def test_work_that_moved_with_a_merge_says_what_and_from_where(self, kind: str, data: dict, text: str, line: str):
        row = _row(kind, datetime(2026, 6, 1, 9, 0, tzinfo=UTC), data=data | {"other_title": "Keller"}, text=text)
        assert journal_row_text(row) == line

    @pytest.mark.parametrize(
        ("action", "line"),
        [("kp_front_linked", "Mit KP Front verbunden"), ("kp_front_link_released", "Verbindung zu KP Front gelöst")],
    )
    def test_the_link_to_kp_front_is_not_printed_as_a_new_einsatz(self, action: str, line: str):
        row = _row("incident", datetime(2026, 6, 1, 9, 0, tzinfo=UTC), data={"action": action}, title="Keller")
        assert journal_row_text(row) == line

    def test_pdf_renders_journal_chapter_with_full_mix(self, simple_event: Event, simple_incident: Incident):
        data = _journal_fixture_data(simple_event, simple_incident)
        pdf_bytes = build_event_report_pdf(data, generated_by="tester")
        assert pdf_bytes.startswith(b"%PDF")
        assert _page_count(pdf_bytes) >= 1
        text = _extract_text(pdf_bytes)
        assert "Einsatztagebuch" in text
        assert "Divera-Alarm ausgelöst (3 Empfänger)" in text
        assert "Gemeindepräsident informiert" in text
        assert "zugewiesen" in text

    def test_multiday_event_uses_date_prefixed_times(self, simple_event: Event, simple_incident: Incident):
        rows = [
            _row("incident", datetime(2026, 6, 1, 9, 15, tzinfo=UTC), data={"action": "created"}),
            _row(
                "incident",
                datetime(2026, 6, 2, 7, 5, tzinfo=UTC),
                data={"action": "created"},
                title="Sturmschaden Tag 2",
            ),
        ]
        data = EventReportData(
            event=simple_event,
            incidents=[simple_incident],
            assignments=[],
            transitions=[],
            reko_reports=[],
            journal=rows,
            incident_map={simple_incident.id: simple_incident},
        )
        pdf_bytes = build_event_report_pdf(data, generated_by="tester")
        text = _extract_text(pdf_bytes)
        # 07:05 UTC renders as Swiss local time (09:05 CEST in June)
        assert "02.06. 09:05" in text

    def test_many_entries_paginate_cleanly(self, simple_event: Event, simple_incident: Incident):
        rows = [
            _row(
                "status",
                datetime(2026, 6, 1, 9, 0, tzinfo=UTC) + timedelta(minutes=i),
                data={"from_status": "incoming", "to_status": "enroute"},
            )
            for i in range(150)
        ]
        data = EventReportData(
            event=simple_event,
            incidents=[simple_incident],
            assignments=[],
            transitions=[],
            reko_reports=[],
            journal=rows,
            incident_map={simple_incident.id: simple_incident},
        )
        pdf_bytes = build_event_report_pdf(data, generated_by="tester")
        assert pdf_bytes.startswith(b"%PDF")
        assert _page_count(pdf_bytes) > 1


# ============================================
# 6. Schadenplatz-Rapport block (plan 25, §7)
# ============================================


def _material_row(name: str, *, used: bool | None, left_on_site: bool = False, consumable: bool = False) -> dict:
    """One `materials_json` entry as `/feld` and the KP twin both store it."""
    return {
        "assignment_id": str(uuid4()),
        "material_id": str(uuid4()),
        "name": name,
        "consumable": consumable,
        "used": used,
        "left_on_site": left_on_site,
    }


def _vehicle_row(name: str, *, present: bool = True) -> dict:
    """One `vehicles_json` entry, prefilled ticked as both doors store it."""
    return {
        "assignment_id": str(uuid4()),
        "vehicle_id": str(uuid4()),
        "name": name,
        "present": present,
    }


def _rapport(incident_id, **overrides) -> SchadenplatzReport:
    defaults: dict = {
        "id": uuid4(),
        "incident_id": incident_id,
        "is_draft": False,
        "submitted_at": datetime(2026, 6, 1, 12, 32, tzinfo=UTC),
        "created_at": datetime(2026, 6, 1, 12, 0, tzinfo=UTC),
        "updated_at": datetime(2026, 6, 1, 12, 32, tzinfo=UTC),
        "personnel_count_corrected": False,
    }
    defaults.update(overrides)
    return SchadenplatzReport(**defaults)


class TestRapportHelpers:
    """The pure helpers the three outputs share — exact strings, no PDF."""

    def test_used_has_two_answers_and_a_legacy_null_reads_as_ja(self):
        """§18.32 dropped "keine Angabe" with the three-state control.

        A rapport filed before the reversal can still carry `null` in its JSONB;
        it reads as *gebraucht*, the same way `crud.feld._material_used` reads
        it, so one rapport never prints two different answers on two surfaces.
        """
        assert material_used_label(True) == "gebraucht"
        assert material_used_label(False) == "nicht gebraucht"
        assert material_used_label(None) == "gebraucht"

    def test_a_legacy_unanswered_unit_prints_as_gebraucht(self):
        line = format_material_unit(_material_row("Nassauger", used=None))
        assert "Nassauger: gebraucht" in line

    def test_consumable_carries_no_left_on_site_state(self):
        """Decision 26: a consumable that was used is gone — no third answer."""
        line = format_material_unit(_material_row("Ölbindemittel", used=True, consumable=True))
        assert "gebraucht" in line
        assert "vor Ort verblieben" not in line
        assert "zurück" not in line

    def test_non_consumable_says_which_way_it_went(self):
        assert "vor Ort verblieben" in format_material_unit(_material_row("Pumpe", used=True, left_on_site=True))
        assert "zurück" in format_material_unit(_material_row("Pumpe", used=True, left_on_site=False))

    def test_corrected_count_carries_the_board_value(self):
        assert format_corrected_count(8, True, 6) == "8 (vom Board: 6)"
        assert format_corrected_count(6, False, 6) == "6"

    def test_consumables_are_never_left_on_site_names(self):
        report = _rapport(
            uuid4(),
            materials_json=[
                _material_row("Tauchpumpe", used=True, left_on_site=True),
                # An impossible row (the CRUD layer forbids it) — the outputs
                # must not print it either.
                _material_row("Ölbindemittel", used=True, left_on_site=True, consumable=True),
            ],
        )
        assert material_left_on_site_names(report) == ["Tauchpumpe"]

    def test_extra_material_carries_its_own_on_site_answer(self):
        """§18.35 — one line per named thing, and no *gebraucht* state at all.

        Listing something under "Weiteres Material" already says it was used,
        so the only state worth printing is whether it is still standing there.
        """
        assert format_extra_material({"name": "Pumpe vom Nachbarn", "left_on_site": True}) == (
            "Pumpe vom Nachbarn (vor Ort verblieben)"
        )
        assert format_extra_material({"name": "2 Schaufeln", "left_on_site": False}) == "2 Schaufeln"
        assert "gebraucht" not in format_extra_material({"name": "2 Schaufeln", "left_on_site": False})

    def test_named_leftovers_are_marked_as_untracked(self):
        """They share a line with real units on the Lageblatt, so they say so.

        Somebody has to fetch them either way; nobody can release them off a
        board, because there is no assignment under a name (decision 18).
        """
        report = _rapport(
            uuid4(),
            extra_materials_json=[
                {"name": "Pumpe vom Nachbarn", "left_on_site": True},
                {"name": "2 Schaufeln", "left_on_site": False},
                {"name": "   ", "left_on_site": True},
            ],
        )
        assert extra_material_left_on_site_names(report) == ["Pumpe vom Nachbarn (nicht erfasst)"]
        assert extra_material_left_on_site_names(_rapport(uuid4())) == []

    def test_only_the_ticked_vehicles_are_named(self):
        """The list replaced the count: an unticked vehicle simply was not there."""
        report = _rapport(
            uuid4(),
            vehicles_json=[_vehicle_row("TLF 1"), _vehicle_row("MTW", present=False)],
        )
        assert vehicle_present_names(report) == ["TLF 1"]
        assert vehicle_present_names(_rapport(uuid4())) == []


class TestRapportInThePdf:
    def _data(self, event: Event, incident: Incident, report: SchadenplatzReport, **kwargs) -> EventReportData:
        return EventReportData(
            event=event,
            incidents=[incident],
            assignments=kwargs.pop("assignments", []),
            transitions=kwargs.pop("transitions", []),
            reko_reports=[],
            incident_map={incident.id: incident},
            schadenplatz_reports=[report],
            **kwargs,
        )

    def test_block_renders_with_its_fields(self, simple_event: Event, simple_incident: Incident):
        report = _rapport(
            simple_incident.id,
            arrived_at=datetime(2026, 6, 1, 9, 30, tzinfo=UTC),
            kurzbericht="Keller ausgepumpt.",
            handed_over_to="Hauswart",
            owner_name="Muster Hans",
            owner_phone="079 000 00 01",
        )
        text = _extract_text(build_event_report_pdf(self._data(simple_event, simple_incident, report), "tester"))
        assert "Schadenplatz-Rapport" in text
        assert "Keller ausgepumpt." in text
        assert "Hauswart" in text
        assert "Muster Hans" in text
        # The phone is its own line (§18.31) — a number nobody can find is a
        # number nobody dials.
        assert "079 000 00 01" in text

    def test_extra_material_prints_one_bullet_per_entry(self, simple_event: Event, simple_incident: Incident):
        """The whole point of §18.35: which of the borrowed things stayed."""
        report = _rapport(
            simple_incident.id,
            extra_materials_json=[
                {"name": "Pumpe vom Nachbarn", "left_on_site": True},
                {"name": "2 Schaufeln vom Werkhof", "left_on_site": False},
            ],
        )
        text = _extract_text(build_event_report_pdf(self._data(simple_event, simple_incident, report), "tester"))
        assert "Weiteres Material" in text
        assert "Pumpe vom Nachbarn (vor Ort verblieben)" in text
        assert "2 Schaufeln vom Werkhof" in text

    def test_taetigkeit_is_derived_for_a_rapport_that_stored_no_times(
        self, simple_event: Event, simple_incident: Incident
    ):
        """The crew types no times any more; the board's own record prints instead."""
        simple_incident.field_complete_reported_at = datetime(2026, 6, 1, 11, 10, tzinfo=UTC)
        report = _rapport(simple_incident.id, kurzbericht="Keller ausgepumpt.")
        transitions = [
            StatusTransition(
                id=uuid4(),
                incident_id=simple_incident.id,
                from_status="dispatched",
                to_status="active",
                timestamp=datetime(2026, 6, 1, 9, 30, tzinfo=UTC),
            )
        ]
        text = _extract_text(
            build_event_report_pdf(self._data(simple_event, simple_incident, report, transitions=transitions), "tester")
        )
        assert "Tätigkeit" in text
        # Swiss local time: 09:30 UTC = 11:30 CEST, 11:10 UTC = 13:10 CEST.
        assert "11:30" in text
        assert "13:10" in text

    def test_corrected_count_prints_the_board_value(self, simple_event: Event, simple_incident: Incident):
        """Decision 5: the divergence says the board was behind reality."""
        assignments = [
            IncidentAssignment(
                id=uuid4(),
                incident_id=simple_incident.id,
                resource_type="personnel",
                resource_id=uuid4(),
                assigned_at=datetime(2026, 6, 1, 9, 20, tzinfo=UTC),
            )
            for _ in range(6)
        ]
        report = _rapport(simple_incident.id, personnel_count=8, personnel_count_corrected=True)
        data = self._data(simple_event, simple_incident, report, assignments=assignments)
        text = _extract_text(build_event_report_pdf(data, "tester"))
        assert "8 (vom Board: 6)" in text

    def test_the_vehicles_are_printed_by_name_not_as_a_count(self, simple_event: Event, simple_incident: Incident):
        report = _rapport(
            simple_incident.id,
            vehicles_json=[_vehicle_row("TLF 1"), _vehicle_row("MTW", present=False)],
        )
        text = _extract_text(build_event_report_pdf(self._data(simple_event, simple_incident, report), "tester"))
        assert "Fahrzeuge" in text
        assert "TLF 1" in text
        assert "MTW" not in text

    def test_an_unticked_material_renders_nicht_gebraucht(self, simple_event: Event, simple_incident: Incident):
        report = _rapport(simple_incident.id, materials_json=[_material_row("Nassauger", used=False)])
        text = _extract_text(build_event_report_pdf(self._data(simple_event, simple_incident, report), "tester"))
        assert "nicht gebraucht" in text
        assert "keine Angabe" not in text

    def test_consumable_never_renders_a_left_on_site_state(self, simple_event: Event, simple_incident: Incident):
        report = _rapport(
            simple_incident.id,
            materials_json=[_material_row("Ölbindemittel", used=True, consumable=True)],
        )
        text = _extract_text(build_event_report_pdf(self._data(simple_event, simple_incident, report), "tester"))
        assert "Verbrauchsmaterial" in text
        assert "vor Ort verblieben" not in text
        assert "zurück" not in text

    def test_field_filed_report_says_feld(self, simple_event: Event, simple_incident: Incident):
        person = Personnel(id=uuid4(), name="Muster Hans", role="mannschaft", status="available")
        report = _rapport(
            simple_incident.id,
            created_by_personnel_id=person.id,
            updated_by_personnel_id=person.id,
        )
        data = self._data(simple_event, simple_incident, report, personnel_map={person.id: person})
        text = _extract_text(build_event_report_pdf(data, "tester"))
        assert "Erfasst von Muster Hans (Feld)" in text
        assert "Funkmeldung" not in text

    def test_kp_filed_report_says_funkmeldung(self, simple_event: Event, simple_incident: Incident):
        user = User(id=uuid4(), username="beichenberger", display_name="B. Eichenberger", role="editor")
        report = _rapport(simple_incident.id, created_by_user_id=user.id, updated_by_user_id=user.id)
        data = self._data(simple_event, simple_incident, report, user_map={user.id: user})
        text = _extract_text(build_event_report_pdf(data, "tester"))
        assert "Erfasst im KP durch B. Eichenberger (Funkmeldung)" in text
        assert "(Feld)" not in text

    def test_mixed_report_shows_both_lines(self, simple_event: Event, simple_incident: Incident):
        """Crew filed, KP amended — provenance is never faked (decision 28)."""
        person = Personnel(id=uuid4(), name="Muster Hans", role="mannschaft", status="available")
        user = User(id=uuid4(), username="beichenberger", display_name="B. Eichenberger", role="editor")
        report = _rapport(
            simple_incident.id,
            created_by_personnel_id=person.id,
            updated_by_user_id=user.id,
        )
        data = self._data(
            simple_event,
            simple_incident,
            report,
            personnel_map={person.id: person},
            user_map={user.id: user},
        )
        text = _extract_text(build_event_report_pdf(data, "tester"))
        assert "Erfasst von Muster Hans (Feld)" in text
        assert "Zuletzt bearbeitet im KP durch B. Eichenberger (Funkmeldung)" in text

    def test_incident_without_a_rapport_renders_no_block(self, simple_event: Event, simple_incident: Incident):
        data = EventReportData(
            event=simple_event,
            incidents=[simple_incident],
            assignments=[],
            transitions=[],
            reko_reports=[],
            incident_map={simple_incident.id: simple_incident},
        )
        text = _extract_text(build_event_report_pdf(data, "tester"))
        assert "Schadenplatz-Rapport" not in text


# ============================================
# 8. Letterhead, footer date and page breaks
# ============================================


def _page_image_count(pdf_bytes: bytes) -> int:
    """How many image XObjects the first page references."""
    resources = PdfReader(io.BytesIO(pdf_bytes)).pages[0].get("/Resources", {})
    xobjects = resources.get("/XObject", {}) if resources else {}
    return sum(1 for obj in xobjects.values() if obj.get_object().get("/Subtype") == "/Image")


def _png_bytes(width: int = 400, height: int = 160) -> bytes:
    """A tiny real PNG — enough for ReportLab to measure and embed."""
    from PIL import Image as PILImage

    buffer = io.BytesIO()
    PILImage.new("RGBA", (width, height), (185, 28, 28, 255)).save(buffer, "PNG")
    return buffer.getvalue()


class TestLetterhead:
    """The station logo is decoration that must never be able to fail an export."""

    def test_logo_is_embedded_in_the_pdf(self, simple_event: Event, simple_incident: Incident):
        data = EventReportData(
            event=simple_event,
            incidents=[simple_incident],
            assignments=[],
            transitions=[],
            reko_reports=[],
            incident_map={simple_incident.id: simple_incident},
        )
        without = build_event_report_pdf(data, "tester")
        with_logo = build_event_report_pdf(data, "tester", logo=_png_bytes())

        assert with_logo.startswith(b"%PDF")
        # An embedded raster arrives as an image XObject; the report has no other picture,
        # so counting them on page 1 is the whole assertion.
        assert _page_image_count(with_logo) == 1
        assert _page_image_count(without) == 0
        # The title still renders next to it.
        assert "Einsatztagebuch Gesamtereignis" in _extract_text(with_logo)

    @pytest.mark.parametrize("broken", [b"", b"not-an-image", b"\x89PNG\r\n\x1a\n truncated"])
    def test_unreadable_logo_renders_the_report_anyway(
        self, simple_event: Event, simple_incident: Incident, broken: bytes
    ):
        """A broken upload costs the report its crest, never its existence."""
        data = EventReportData(
            event=simple_event,
            incidents=[simple_incident],
            assignments=[],
            transitions=[],
            reko_reports=[],
            incident_map={simple_incident.id: simple_incident},
        )
        pdf_bytes = build_event_report_pdf(data, "tester", logo=broken)
        assert pdf_bytes.startswith(b"%PDF")
        assert "Einsatztagebuch Gesamtereignis" in _extract_text(pdf_bytes)


class TestFooterDate:
    def test_footer_dates_the_event_not_the_print_job(self, simple_event: Event, simple_incident: Incident):
        """The running footer carries the event's start, not ``now``.

        A loose page pulled off the pile has to answer "which operation is this?" —
        the generation timestamp is on the cover under «Erstellt am» and answers a
        question nobody asks twice.
        """
        data = EventReportData(
            event=simple_event,
            incidents=[simple_incident],
            assignments=[],
            transitions=[],
            reko_reports=[],
            incident_map={simple_incident.id: simple_incident},
        )
        pdf_bytes = build_event_report_pdf(data, "tester")
        # simple_event.created_at = 2026-06-01 08:00 UTC → 10:00 Swiss local
        assert "Hochwasser Übung 2026 · 01.06.2026 10:00" in _extract_text(pdf_bytes)

        # The print time appears once, under the title, not on every page.
        today = datetime.now(UTC).astimezone(LOCAL_TZ).strftime("%d.%m.%Y")
        pages = [page.extract_text() for page in PdfReader(io.BytesIO(pdf_bytes)).pages]
        assert sum(page.count(today) for page in pages) == 1


class TestPagination:
    def test_many_short_incidents_do_not_each_claim_a_page(self, simple_event: Event):
        """Detail blocks flow. They used to be wrapped in a KeepTogether each, which
        pushed every incident that did not fit whole onto a fresh page — a 21-incident
        storm printed as pages that were three-quarters white."""
        incidents = [
            Incident(
                id=uuid4(),
                event_id=simple_event.id,
                title=f"Keller {idx}",
                type="elementarereignis",
                priority="low",
                status="complete",
                location_address=f"Musterweg {idx}, Basel",
                description="Wasser im Keller, ausgepumpt.",
                created_at=datetime(2026, 6, 1, 9, 0, tzinfo=UTC) + timedelta(minutes=idx),
            )
            for idx in range(1, 22)
        ]
        data = EventReportData(
            event=simple_event,
            incidents=incidents,
            assignments=[],
            transitions=[],
            reko_reports=[],
            incident_map={inc.id: inc for inc in incidents},
        )
        pdf_bytes = build_event_report_pdf(data, "tester")
        # Each block is ~12 lines; four to a page is the honest density. Anything near
        # one page per incident means the blocks stopped flowing again.
        assert _page_count(pdf_bytes) <= 8

    def test_a_section_heading_is_never_the_last_thing_on_a_page(self, simple_event: Event):
        """«Einsatzdetails» and friends carry content onto the page they land on."""
        incidents = [
            Incident(
                id=uuid4(),
                event_id=simple_event.id,
                title=f"Einsatz {idx}",
                type="elementarereignis",
                priority="low",
                status="complete",
                location_address=f"Musterweg {idx}, Basel",
                created_at=datetime(2026, 6, 1, 9, 0, tzinfo=UTC) + timedelta(minutes=idx),
            )
            for idx in range(1, 40)
        ]
        data = EventReportData(
            event=simple_event,
            incidents=incidents,
            assignments=[],
            transitions=[],
            reko_reports=[],
            incident_map={inc.id: inc for inc in incidents},
        )
        reader = PdfReader(io.BytesIO(build_event_report_pdf(data, "tester")))
        headings = {"Einsatzübersicht", "Reaktionszeiten", "Einsatztagebuch", "Einsatzdetails", "Unterschriften"}
        for page in reader.pages:
            lines = [line.strip() for line in page.extract_text().splitlines() if line.strip()]
            # Last line before the footer («n / total», then event name · date).
            body = [line for line in lines if simple_event.name not in line]
            assert not (body and body[-1] in headings), f"stranded heading: {body[-1]}"


# ============================================
# Location display – shared case table
# ============================================


class TestFormatLocationForDisplay:
    """``format_location_for_display`` against the table the frontend also runs.

    The formatter exists twice – here and as ``formatLocationForDisplay`` in
    frontend/lib/utils.ts. This copy is the one that fills the ``location_display``
    the API serves, so a divergence is a wrong label on the board, the map, the
    PDF, the WhatsApp/Divera message and the thermal slip at once. Both suites read
    ``location_display_cases.json`` next to this file; frontend/lib/utils.test.ts
    reaches across the tree for the very same file.
    """

    @pytest.mark.parametrize("case", _LOCATION_CASES, ids=[c["name"] for c in _LOCATION_CASES])
    def test_shared_case_table(self, case: dict[str, str]):
        assert format_location_for_display(case["address"], case["home_city"]) == case["expected"], case["why"]

    def test_never_repeats_the_street_where_the_city_belongs(self):
        """The B1 symptom ("Main Street 45, Main Street") as a property over the table."""
        for case in _LOCATION_CASES:
            output = format_location_for_display(case["address"], case["home_city"])
            street, _, city = output.partition(", ")
            if not city:
                continue
            assert city != re.sub(r" \d+$", "", street), f"{case['address']} → {output}"

    def test_none_address(self):
        assert format_location_for_display(None, "Oberwil, BL") == ""
