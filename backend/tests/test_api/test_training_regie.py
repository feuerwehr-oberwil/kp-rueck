"""The Regie: state, «Jetzt», «Halten», Mitspieler, pause/tempo and the Autopilot tick."""

from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings as app_settings
from app.main import app
from app.models import (
    Event,
    FeldDeviceClaim,
    Incident,
    IncidentAssignment,
    IncidentGroup,
    IncidentGroupAssignment,
    Personnel,
    RekoReport,
    User,
    Vehicle,
)
from app.services import training_regie
from app.services.gps_simulation import SimulatedDrive, gps_simulation
from app.services.training_regie import autopilot_tick
from tests.conftest import TEST_PASSWORD

pytestmark = [pytest.mark.asyncio, pytest.mark.api]


@pytest_asyncio.fixture
async def training_event(db_session: AsyncSession) -> Event:
    event = Event(id=uuid4(), name="Übung Regie", training_flag=True)
    db_session.add(event)
    await db_session.commit()
    return event


@pytest_asyncio.fixture(autouse=True)
async def clean_gps() -> AsyncGenerator[None, None]:
    """The drive registry is process-global: leave it empty and running."""
    yield
    await gps_simulation.stop()
    gps_simulation.paused_at = None
    training_regie._demo_paused.clear()


async def _reko_incident(db: AsyncSession, event: Event, title: str, minutes_ago: int = 10) -> Incident:
    incident = Incident(
        id=uuid4(),
        event_id=event.id,
        title=title,
        type="brandbekaempfung",
        priority="medium",
        status="reko",
        location_address=f"{title} 1",
        created_at=datetime.now(UTC) - timedelta(minutes=minutes_ago),
    )
    db.add(incident)
    await db.commit()
    return incident


async def _make_mitspieler(db: AsyncSession, event: Event, incident: Incident) -> None:
    person = Personnel(id=uuid4(), name="Muster Hans", role="Gruppenführer", status="available")
    db.add(person)
    await db.flush()
    db.add(IncidentAssignment(id=uuid4(), incident_id=incident.id, resource_type="personnel", resource_id=person.id))
    db.add(FeldDeviceClaim(event_id=event.id, personnel_id=person.id))
    await db.commit()


def _incident(state: dict, incident: Incident) -> dict:
    return next(i for i in state["incidents"] if i["incident_id"] == str(incident.id))


async def test_state_shows_the_next_step_with_its_due_time(
    editor_client: AsyncClient, db_session: AsyncSession, training_event: Event
):
    reko = await _reko_incident(db_session, training_event, "Rebgasse")

    response = await editor_client.get(f"/api/training/events/{training_event.id}/regie")
    assert response.status_code == 200
    state = response.json()
    assert state["autopilot"] is False and state["tempo"] == "normal"
    assert state["gps_available"] is True and state["magazin_configured"] is False
    [step] = _incident(state, reko)["steps"]
    assert step["key"] == "reko_arrived"
    assert step["due_at"] is not None and step["rolling"] is False


async def test_a_non_training_event_is_refused(editor_client: AsyncClient, db_session: AsyncSession):
    event = Event(id=uuid4(), name="Ernstfall", training_flag=False)
    db_session.add(event)
    await db_session.commit()
    assert (await editor_client.get(f"/api/training/events/{event.id}/regie")).status_code == 400


async def test_held_and_mitspieler_incidents_are_not_scheduled(
    editor_client: AsyncClient, db_session: AsyncSession, training_event: Event
):
    held = await _reko_incident(db_session, training_event, "Haltweg")
    played = await _reko_incident(db_session, training_event, "Feldweg")
    await _make_mitspieler(db_session, training_event, played)

    response = await editor_client.put(
        f"/api/training/events/{training_event.id}/regie/hold/{held.id}", json={"held": True}
    )
    assert response.status_code == 200
    state = response.json()
    assert _incident(state, held)["held"] is True
    assert _incident(state, held)["steps"][0]["due_at"] is None
    assert _incident(state, played)["mitspieler"] is True
    assert _incident(state, played)["steps"][0]["due_at"] is None


async def test_a_reko_filed_by_the_regie_tells_connected_boards(
    editor_client: AsyncClient, db_session: AsyncSession, training_event: Event, monkeypatch
):
    """A board reads the findings and photos on `reko_update` only."""
    broadcast = AsyncMock()
    monkeypatch.setattr("app.services.training_regie.broadcast_reko_update", broadcast)
    reko = await _reko_incident(db_session, training_event, "Rebgasse")
    url = f"/api/training/events/{training_event.id}/regie/step/{reko.id}"

    assert (await editor_client.post(url, json={"key": "reko_arrived"})).status_code == 200
    broadcast.assert_not_awaited()
    assert (await editor_client.post(url, json={"key": "reko_report"})).status_code == 200
    broadcast.assert_awaited_once_with({"incident_id": str(reko.id)}, "submit")


async def test_a_step_runs_now_and_a_stale_one_is_409(
    editor_client: AsyncClient, db_session: AsyncSession, training_event: Event
):
    reko = await _reko_incident(db_session, training_event, "Rebgasse")
    url = f"/api/training/events/{training_event.id}/regie/step/{reko.id}"

    response = await editor_client.post(url, json={"key": "reko_arrived"})
    assert response.status_code == 200
    state = response.json()
    assert _incident(state, reko)["steps"][0]["key"] == "reko_report"
    assert state["history"][0]["text"] == "Reko vor Ort · Rebgasse 1"
    assert state["history"][0]["by"] == "trainer"

    # The page was behind: the crew already arrived.
    response = await editor_client.post(url, json={"key": "reko_arrived"})
    assert response.status_code == 409


async def test_pause_freezes_drives_and_tempo_repaces_them(
    editor_client: AsyncClient, db_session: AsyncSession, training_event: Event
):
    await gps_simulation.start(
        SimulatedDrive(
            vehicle_id=uuid4(),
            vehicle_name="Pio",
            start_lat=47.5164,
            start_lng=7.5618,
            target_lat=47.5180,
            target_lng=7.5559,
            target_label="Testweg 1",
            kind="incident",
            cruise_kmh=40.0,
            started_at=datetime.now(UTC) - timedelta(seconds=10),
        )
    )
    url = f"/api/training/events/{training_event.id}/regie"

    response = await editor_client.put(url, json={"paused": True})
    assert response.status_code == 200
    assert response.json()["paused_at"] is not None
    assert gps_simulation.paused_at is not None
    frozen = gps_simulation.current_position("Pio")

    await editor_client.put(url, json={"tempo": "sturm"})
    assert gps_simulation.list_drives()[0].cruise_kmh == 80.0
    assert gps_simulation.current_position("Pio") == pytest.approx(frozen)

    response = await editor_client.put(url, json={"paused": False})
    assert response.json()["paused_at"] is None
    assert gps_simulation.paused_at is None


async def test_the_autopilot_runs_due_steps_but_not_held_or_mitspieler(
    editor_client: AsyncClient, db_session: AsyncSession, training_event: Event, test_editor: User
):
    due = await _reko_incident(db_session, training_event, "Rebgasse")
    fresh = await _reko_incident(db_session, training_event, "Neuweg", minutes_ago=0)
    held = await _reko_incident(db_session, training_event, "Haltweg")
    played = await _reko_incident(db_session, training_event, "Feldweg")
    await _make_mitspieler(db_session, training_event, played)
    base = f"/api/training/events/{training_event.id}/regie"
    await editor_client.put(f"{base}/hold/{held.id}", json={"held": True})

    assert await autopilot_tick(db_session) == 0  # Autopilot still off

    await editor_client.put(base, json={"autopilot": True})
    assert await autopilot_tick(db_session) == 1

    state = (await editor_client.get(base)).json()
    assert state["history"][0] == {**state["history"][0], "text": "Reko vor Ort · Rebgasse 1", "by": "autopilot"}
    assert state["started_at"] is not None
    assert _incident(state, due)["steps"][0]["key"] == "reko_report"
    for untouched in (fresh, held, played):
        assert _incident(state, untouched)["steps"][0]["key"] == "reko_arrived"

    # Paused, nothing runs – not even what has fallen due meanwhile.
    await editor_client.put(base, json={"paused": True})
    await editor_client.put(f"{base}/hold/{held.id}", json={"held": False})
    assert await autopilot_tick(db_session) == 0


async def _auftrag_stop_played_from_feld(db: AsyncSession, event: Event) -> Incident:
    """A stop on site for long enough that «Einsatz beendet» is due; the Trupp sits on the
    Auftrag (no row on the stop) and one of them claimed a phone on /feld."""
    auftrag = IncidentGroup(id=uuid4(), event_id=event.id, name="Keller Nord", position=0)
    person = Personnel(id=uuid4(), name="Muster Hans", role="Gruppenführer", status="available")
    db.add_all([auftrag, person])
    await db.flush()
    stop = await _reko_incident(db, event, "Kellerweg", minutes_ago=30)
    stop.status, stop.group_id = "active", auftrag.id
    db.add(IncidentGroupAssignment(incident_group_id=auftrag.id, resource_type="personnel", resource_id=person.id))
    db.add(FeldDeviceClaim(event_id=event.id, personnel_id=person.id))
    await db.commit()
    return stop


async def test_the_autopilot_leaves_an_auftrag_stop_its_crew_plays_on_feld(
    editor_client: AsyncClient, db_session: AsyncSession, training_event: Event
):
    stop = await _auftrag_stop_played_from_feld(db_session, training_event)
    base = f"/api/training/events/{training_event.id}/regie"
    await editor_client.put(base, json={"autopilot": True})

    assert await autopilot_tick(db_session) == 0

    played = _incident((await editor_client.get(base)).json(), stop)
    assert played["mitspieler"] is True
    assert played["steps"][0] == {**played["steps"][0], "key": "field_complete", "due_at": None}


async def test_the_autopilot_checks_mitspieler_again_but_jetzt_still_runs(
    editor_client: AsyncClient, db_session: AsyncSession, training_event: Event, monkeypatch: pytest.MonkeyPatch
):
    """The tick read the state before the crew's phone joined: the step itself refuses, and the
    next due step still runs."""
    stop = await _auftrag_stop_played_from_feld(db_session, training_event)  # due first
    other = await _reko_incident(db_session, training_event, "Rebgasse")
    base, stop_id = f"/api/training/events/{training_event.id}/regie", stop.id
    await editor_client.put(base, json={"autopilot": True})
    real = training_regie._mitspieler_ids
    reads = 0

    async def claim_joins_after_the_state(db: AsyncSession, event_id: UUID) -> set[UUID]:
        nonlocal reads
        reads += 1
        return set() if reads == 1 else await real(db, event_id)

    with monkeypatch.context() as patch:
        patch.setattr(training_regie, "_mitspieler_ids", claim_joins_after_the_state)
        assert await autopilot_tick(db_session) == 1

    state = (await editor_client.get(base)).json()
    assert _incident(state, stop)["steps"][0]["key"] == "field_complete"
    assert _incident(state, other)["steps"][0]["key"] == "reko_report"
    assert (await editor_client.post(f"{base}/step/{stop_id}", json={"key": "field_complete"})).status_code == 200


async def test_neuer_schadenplatz_comes_from_the_auftrag_crew(
    editor_client: AsyncClient, db_session: AsyncSession, training_event: Event
):
    stop = await _auftrag_stop_played_from_feld(db_session, training_event)

    response = await editor_client.post(
        f"/api/training/events/{training_event.id}/simulate/field-report/{stop.id}", json={"text": "Baum auf Strasse"}
    )
    assert response.status_code == 200
    assert response.json()["reported_by"] == "Muster Hans"


async def test_an_inject_writes_vorhin(editor_client: AsyncClient, db_session: AsyncSession, training_event: Event):
    vehicle = Vehicle(id=uuid4(), name="TLF 1", type="TLF", status="available", display_order=1)
    incident = await _reko_incident(db_session, training_event, "Rebgasse")
    db_session.add(vehicle)
    await db_session.flush()
    db_session.add(
        IncidentAssignment(id=uuid4(), incident_id=incident.id, resource_type="vehicle", resource_id=vehicle.id)
    )
    await db_session.commit()

    response = await editor_client.post(
        f"/api/training/events/{training_event.id}/simulate/vehicle-breakdown/{incident.id}"
    )
    assert response.status_code == 200
    state = (await editor_client.get(f"/api/training/events/{training_event.id}/regie")).json()
    assert state["history"][0]["text"] == "Fahrzeug fällt aus · TLF 1 · Rebgasse 1"
    assert state["history"][0]["by"] == "trainer"


async def test_a_vehicle_that_broke_down_plans_no_drive(
    editor_client: AsyncClient, db_session: AsyncSession, training_event: Event
):
    """The only TLF broke down en route: it stays assigned for the trainee to replace. The Regie
    plans neither its drive (the Autopilot would retry a refused step every tick) nor «Fahrzeug
    vor Ort» (nothing may arrive before the replacement): the KP is next."""
    vehicle = Vehicle(id=uuid4(), name="TLF 1", type="TLF", status="available", display_order=1)
    incident = await _reko_incident(db_session, training_event, "Rebgasse")
    incident.status = "enroute"
    incident.location_lat, incident.location_lng = 47.5, 7.55
    db_session.add(vehicle)
    await db_session.flush()
    db_session.add(
        IncidentAssignment(id=uuid4(), incident_id=incident.id, resource_type="vehicle", resource_id=vehicle.id)
    )
    await db_session.commit()
    base = f"/api/training/events/{training_event.id}"
    [step] = _incident((await editor_client.get(f"{base}/regie")).json(), incident)["steps"]
    assert step["key"] == "drive_to_incident"

    assert (await editor_client.post(f"{base}/simulate/vehicle-breakdown/{incident.id}")).status_code == 200

    assert _incident((await editor_client.get(f"{base}/regie")).json(), incident)["steps"] == []


async def test_a_broken_down_vehicle_is_marked_and_refused_again_in_the_uebung(
    editor_client: AsyncClient, db_session: AsyncSession, training_event: Event
):
    """The card says «ausgefallen (Übung)», and unassigning plus assigning it again elsewhere in
    the Übung does not «repair» it: the new assignment is a 409."""
    vehicle = Vehicle(id=uuid4(), name="TLF 1", type="TLF", status="available", display_order=1)
    incident = await _reko_incident(db_session, training_event, "Rebgasse")
    other = await _reko_incident(db_session, training_event, "Hauptstrasse")
    db_session.add(vehicle)
    await db_session.flush()
    assignment = IncidentAssignment(
        id=uuid4(), incident_id=incident.id, resource_type="vehicle", resource_id=vehicle.id
    )
    db_session.add(assignment)
    await db_session.commit()
    base = f"/api/training/events/{training_event.id}"
    assert (await editor_client.post(f"{base}/simulate/vehicle-breakdown/{incident.id}")).status_code == 200

    rows = (await editor_client.get(f"/api/assignments/by-event/{training_event.id}")).json()
    assert [r["down_in_exercise"] for r in rows[str(incident.id)]] == [True]

    released = await editor_client.post(f"/api/incidents/{incident.id}/unassign/{assignment.id}")
    assert released.status_code == 204
    refused = await editor_client.post(
        f"/api/incidents/{other.id}/assign", json={"resource_type": "vehicle", "resource_id": str(vehicle.id)}
    )
    assert refused.status_code == 409
    assert refused.json()["code"] == "training_vehicle_down"


async def test_without_a_field_step_the_state_names_the_kp_move_and_since_when(
    editor_client: AsyncClient, db_session: AsyncSession, training_event: Event
):
    """Eingegangen → disponieren; a Reko that found nothing → abschliessen; both wait since the
    last status change (here: the card's creation)."""
    incoming = await _reko_incident(db_session, training_event, "Rebgasse", minutes_ago=6)
    incoming.status = "incoming"
    nothing = await _reko_incident(db_session, training_event, "Hauptstrasse")
    nothing.status = "reko_done"
    db_session.add(RekoReport(incident_id=nothing.id, token="t", is_draft=False, is_relevant=False))
    await db_session.commit()

    state = (await editor_client.get(f"/api/training/events/{training_event.id}/regie")).json()
    row = _incident(state, incoming)
    assert (row["kp_move"], row["steps"]) == ("dispatch", [])
    assert datetime.fromisoformat(row["kp_waiting_since"]) == incoming.created_at
    assert _incident(state, nothing)["kp_move"] == "close"


async def test_without_gps_the_arrival_leaves_the_move_to_the_kp(
    editor_client: AsyncClient, db_session: AsyncSession, training_event: Event
):
    """«Fahrzeug vor Ort» without coordinates: the crew files «Angekommen» – as a field filing,
    which on /feld would move the card – and the card stays Unterwegs for the operator."""
    incident = await _reko_incident(db_session, training_event, "Rebgasse")
    incident.status = "enroute"
    person = Personnel(id=uuid4(), name="Muster Hans", role="Gruppenführer", status="available")
    db_session.add(person)
    await db_session.flush()
    db_session.add(
        IncidentAssignment(id=uuid4(), incident_id=incident.id, resource_type="personnel", resource_id=person.id)
    )
    await db_session.commit()
    base = f"/api/training/events/{training_event.id}/regie"

    response = await editor_client.post(f"{base}/step/{incident.id}", json={"key": "vehicle_on_scene"})
    assert response.status_code == 200
    assert _incident(response.json(), incident)["steps"] == []
    await db_session.refresh(incident)
    assert incident.status == "enroute"
    board = (await editor_client.get(f"/api/incidents/{incident.id}")).json()
    assert board["field_arrived_at"] is not None


async def test_a_reinforcement_drives_out_on_its_own_clock(
    editor_client: AsyncClient, db_session: AsyncSession, training_event: Event, monkeypatch: pytest.MonkeyPatch
):
    """The TLF is on scene, the card Im Einsatz and «beendet»; the Pio assigned as reinforcement gets
    its own «Fahrt zu Einsatz», due its dwell after its assignment – only the Pio drives, and the
    Rückfahrt waits until it arrived instead of turning it round on the way, then sends it home."""
    from app.services.settings import update_setting
    from app.services.traccar_poller import traccar_poller
    from app.services.vehicle_facts import record_vehicle_fact
    from app.traccar import traccar_client

    async def no_positions() -> list:
        return []

    async def no_polling() -> None:
        return None

    monkeypatch.setattr(traccar_client, "get_vehicle_positions", no_positions)
    monkeypatch.setattr(traccar_poller, "start_polling", no_polling)
    tlf = Vehicle(id=uuid4(), name="TLF 1", type="TLF", status="available", display_order=1)
    pio = Vehicle(id=uuid4(), name="Pio 1", type="Pio", status="available", display_order=2)
    incident = await _reko_incident(db_session, training_event, "Rebgasse")
    incident.status = "active"
    incident.location_lat, incident.location_lng = 47.5, 7.55
    incident.field_complete_reported_at = datetime.now(UTC) - timedelta(minutes=10)
    await update_setting(db_session, "firestation_latitude", "47.5164", None)
    await update_setting(db_session, "firestation_longitude", "7.5618", None)
    db_session.add_all([tlf, pio])
    await db_session.flush()
    on_scene = IncidentAssignment(
        id=uuid4(),
        incident_id=incident.id,
        resource_type="vehicle",
        resource_id=tlf.id,
        assigned_at=datetime.now(UTC) - timedelta(minutes=10),
    )
    db_session.add(on_scene)
    await db_session.flush()
    await record_vehicle_fact(
        db_session,
        incident_id=incident.id,
        fact="vehicle_on_site",
        vehicle_name=tlf.name,
        source="gps",
        assignment_id=on_scene.id,
    )
    await db_session.commit()
    base = f"/api/training/events/{training_event.id}/regie"
    [home] = _incident((await editor_client.get(base)).json(), incident)["steps"]
    assert home["key"] == "drive_to_magazin" and home["due_at"] is not None

    assigned = datetime.now(UTC)
    db_session.add(
        IncidentAssignment(
            id=uuid4(),
            incident_id=incident.id,
            resource_type="vehicle",
            resource_id=pio.id,
            assigned_at=assigned,
        )
    )
    await db_session.commit()
    first = _incident((await editor_client.get(base)).json(), incident)["steps"][0]
    assert first["key"] == "drive_to_incident"
    due = datetime.fromisoformat(first["due_at"])
    assert assigned + timedelta(seconds=30) < due < assigned + timedelta(seconds=60)

    response = await editor_client.post(f"{base}/step/{incident.id}", json={"key": "drive_to_incident"})
    assert response.status_code == 200
    assert [d.vehicle_name for d in gps_simulation.list_drives()] == ["Pio 1"]
    [home] = _incident(response.json(), incident)["steps"]
    assert home["key"] == "drive_to_magazin" and home["due_at"] is None

    # The TLF already drives home; once the Pio arrived, it is sent home too.
    [pio_drive] = gps_simulation.list_drives()
    pio_drive.started_at -= timedelta(minutes=10)
    await gps_simulation.start(
        SimulatedDrive(
            vehicle_id=tlf.id,
            vehicle_name=tlf.name,
            start_lat=47.5,
            start_lng=7.55,
            target_lat=47.5164,
            target_lng=7.5618,
            target_label="Magazin",
            kind="magazin",
            cruise_kmh=40.0,
            started_at=datetime.now(UTC),
            incident_id=incident.id,
        )
    )
    [home] = _incident((await editor_client.get(base)).json(), incident)["steps"]
    assert home["key"] == "drive_to_magazin" and home["due_at"] is not None


async def test_a_second_vehicle_is_due_while_the_first_still_rolls(
    editor_client: AsyncClient, db_session: AsyncSession, training_event: Event
):
    """Unterwegs: the TLF's drive rolls, so the card's drive step used to be «under way» – the Pio
    assigned after it never drove out unless the trainer pressed «Jetzt»."""
    tlf = Vehicle(id=uuid4(), name="TLF 1", type="TLF", status="available", display_order=1)
    pio = Vehicle(id=uuid4(), name="Pio 1", type="Pio", status="available", display_order=2)
    incident = await _reko_incident(db_session, training_event, "Rebgasse")
    incident.status = "enroute"
    incident.location_lat, incident.location_lng = 47.5, 7.55
    db_session.add_all([tlf, pio])
    await db_session.flush()
    for vehicle in (tlf, pio):
        db_session.add(
            IncidentAssignment(id=uuid4(), incident_id=incident.id, resource_type="vehicle", resource_id=vehicle.id)
        )
    await db_session.commit()
    await gps_simulation.start(
        SimulatedDrive(
            vehicle_id=tlf.id,
            vehicle_name=tlf.name,
            start_lat=47.5164,
            start_lng=7.5618,
            target_lat=47.5,
            target_lng=7.55,
            target_label="Rebgasse 1",
            kind="incident",
            cruise_kmh=40.0,
            started_at=datetime.now(UTC),
            incident_id=incident.id,
        )
    )

    [step] = _incident((await editor_client.get(f"/api/training/events/{training_event.id}/regie")).json(), incident)[
        "steps"
    ]
    assert step["key"] == "drive_to_incident" and step["rolling"] is True
    assert step["due_at"] is not None


async def test_the_autopilot_leaves_some_rapporte_missing(
    editor_client: AsyncClient, db_session: AsyncSession, training_event: Event
):
    """A closed incident picked to keep its Rapport missing is never due; the others are."""
    from app.services.training_lifecycle import rapport_withheld

    ids = (uuid4() for _ in range(1000))
    missing, filed = next(i for i in ids if rapport_withheld(i)), next(i for i in ids if not rapport_withheld(i))
    for incident_id in (missing, filed):
        db_session.add(
            Incident(
                id=incident_id,
                event_id=training_event.id,
                title=f"Einsatz {incident_id}",
                type="brandbekaempfung",
                priority="medium",
                status="complete",
            )
        )
    await db_session.commit()

    state = (await editor_client.get(f"/api/training/events/{training_event.id}/regie")).json()
    rows = {row["incident_id"]: row["steps"][0] for row in state["incidents"]}
    assert rows[str(missing)] == {**rows[str(missing)], "key": "rapport", "withheld": True, "due_at": None}
    assert rows[str(filed)]["withheld"] is False and rows[str(filed)]["due_at"] is not None


@pytest_asyncio.fixture
async def other_visitor(client: AsyncClient, test_editor: User) -> AsyncGenerator[AsyncClient, None]:
    """A second browser on the public demo: the same shared account, its own login session."""
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as other:
        response = await other.post(
            "/api/auth/login", data={"username": test_editor.username, "password": TEST_PASSWORD}
        )
        assert response.status_code == 200
        yield other


async def test_in_the_demo_each_uebung_has_its_own_regie_and_automatik(
    editor_client: AsyncClient, other_visitor: AsyncClient, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setattr(app_settings, "demo_mode", True)
    own = (await editor_client.post("/api/events/", json={"name": "Meine", "training_flag": True})).json()["id"]
    other = (await other_visitor.post("/api/events/", json={"name": "Fremde", "training_flag": True})).json()["id"]
    theirs = f"/api/training/events/{other}"
    assert (await other_visitor.put(f"{theirs}/regie", json={"paused": True, "tempo": "sturm"})).status_code == 200
    assert (await other_visitor.put(f"{theirs}/autogen", json={"enabled": True})).status_code == 200

    mine = (await editor_client.get(f"/api/training/events/{own}/regie")).json()
    assert mine["paused_at"] is None and mine["tempo"] == "normal"
    assert mine["automatik"] == {"enabled": False, "run": None}
    assert (await editor_client.put(f"/api/training/events/{own}/regie", json={"autopilot": True})).status_code == 200

    # The other visitor's Übung is untouched, and only it stands still.
    state = (await other_visitor.get(f"{theirs}/regie")).json()
    assert state["paused_at"] is not None and state["tempo"] == "sturm" and state["autopilot"] is False
    assert state["automatik"]["enabled"] is True
    assert training_regie.is_paused(UUID(other)) and not training_regie.is_paused(UUID(own))
    assert gps_simulation.paused_at is None

    # Their rows are not settings anyone reads by key or in the list.
    assert not any(":" in key for key in (await editor_client.get("/api/settings/")).json())
    assert (await editor_client.get(f"/api/settings/training_regie.state:{other}")).status_code == 404
