"""The end of an Übung's simulation (`services/training_end.py`): archive, the Regie moving on,
and a regular card sent «Unterwegs» with a simulated vehicle."""

from collections.abc import AsyncGenerator
from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    Event,
    Incident,
    IncidentAssignment,
    IncidentGroup,
    IncidentGroupAssignment,
    Personnel,
    User,
    Vehicle,
)
from app.services import training_regie, training_trickle
from app.services.gps_simulation import SimulatedDrive, gps_simulation
from app.services.settings import update_setting
from app.services.training_autogen_task import ENABLED_KEY, read_autogen_state

pytestmark = [pytest.mark.asyncio, pytest.mark.api]


@pytest_asyncio.fixture(autouse=True)
async def clean_simulation() -> AsyncGenerator[None, None]:
    """Drives, the pause clock and trickles are process-global: leave them empty."""
    yield
    await gps_simulation.stop()
    gps_simulation.paused_at = None
    for event_id in list(training_trickle._tasks):
        training_trickle.stop(event_id)


async def _event(db: AsyncSession, name: str, *, training: bool = True) -> Event:
    event = Event(id=uuid4(), name=name, training_flag=training)
    db.add(event)
    await db.commit()
    return event


async def _incident(db: AsyncSession, event: Event, status: str = "enroute") -> Incident:
    incident = Incident(
        id=uuid4(), event_id=event.id, title="Brand", type="brandbekaempfung", priority="medium", status=status
    )
    db.add(incident)
    await db.commit()
    return incident


async def _drive(name: str, incident_id: UUID) -> None:
    await gps_simulation.start(
        SimulatedDrive(
            vehicle_id=uuid4(),
            vehicle_name=name,
            start_lat=47.5164,
            start_lng=7.5618,
            target_lat=47.5180,
            target_lng=7.5559,
            target_label="Testweg 1",
            kind="incident",
            cruise_kmh=40.0,
            started_at=datetime.now(UTC),
            incident_id=incident_id,
        )
    )


async def _run_the_uebung(client: AsyncClient, db: AsyncSession, event: Event) -> None:
    """Autopilot on and paused, Automatik on, a trickle running."""
    db.add(Personnel(id=uuid4(), name="AdF Trickle", status="available"))
    await db.commit()
    base = f"/api/training/events/{event.id}"
    assert (await client.put(f"{base}/regie", json={"autopilot": True, "paused": True})).status_code == 200
    assert (await client.put(f"{base}/autogen", json={"enabled": True})).status_code == 200
    assert (await client.post(f"{base}/simulate/checkin", json={"count": 1, "over_minutes": 5})).status_code == 200
    assert gps_simulation.paused_at is not None


async def _assert_ended(db: AsyncSession, event: Event) -> None:
    run = await training_regie.read_regie_run(db, event.id)
    assert run is None or (not run.autopilot and run.paused_at is None)
    assert gps_simulation.paused_at is None
    assert not (await read_autogen_state(db, event.id)).enabled
    assert not training_trickle.running(event.id)


async def test_archiving_an_uebung_ends_its_simulation(editor_client: AsyncClient, db_session: AsyncSession):
    uebung = await _event(db_session, "Übung A")
    other = await _event(db_session, "Übung B")
    await _drive("TLF", (await _incident(db_session, uebung)).id)
    await _drive("Pio", (await _incident(db_session, other)).id)
    await _run_the_uebung(editor_client, db_session, uebung)

    assert (await editor_client.post(f"/api/events/{uebung.id}/archive")).status_code == 200

    assert [d.vehicle_name for d in gps_simulation.list_drives()] == ["Pio"]  # another Übung's drive rolls on
    await _assert_ended(db_session, uebung)


async def test_the_regie_moving_to_another_uebung_ends_the_one_it_leaves(
    editor_client: AsyncClient, db_session: AsyncSession
):
    left = await _event(db_session, "Übung A")
    taken = await _event(db_session, "Übung B")
    await _drive("TLF", (await _incident(db_session, left)).id)
    await _run_the_uebung(editor_client, db_session, left)

    response = await editor_client.put(f"/api/training/events/{taken.id}/regie", json={"tempo": "sturm"})
    assert response.status_code == 200

    assert not gps_simulation.any_active()
    await _assert_ended(db_session, left)


async def test_a_regie_paused_as_it_moves_here_stays_paused(editor_client: AsyncClient, db_session: AsyncSession):
    left = await _event(db_session, "Übung A")
    taken = await _event(db_session, "Übung B")
    await editor_client.put(f"/api/training/events/{left.id}/regie", json={"paused": True})

    response = await editor_client.put(f"/api/training/events/{taken.id}/regie", json={"paused": True})

    assert response.json()["paused_at"] is not None
    assert gps_simulation.paused_at is not None  # the end of A's ⏸ does not undo B's


async def test_an_autopilot_step_read_before_the_regie_moved_on_is_refused(
    editor_client: AsyncClient, db_session: AsyncSession, test_editor: User
):
    left = await _event(db_session, "Übung A")
    taken = await _event(db_session, "Übung B")
    card = await _incident(db_session, left, status="reko")
    await editor_client.put(f"/api/training/events/{left.id}/regie", json={"autopilot": True})
    await editor_client.put(f"/api/training/events/{taken.id}/regie", json={"tempo": "sturm"})

    with pytest.raises(training_regie.NotCurrentStepError):
        await training_regie._step_and_record(
            db_session, left.id, card.id, "reko_arrived", user=test_editor, by="autopilot"
        )
    assert await training_regie.read_regie_run(db_session, taken.id) is not None  # B keeps the Regie


async def test_a_regular_card_sent_unterwegs_with_a_simulated_vehicle_stops_the_drives(
    editor_client: AsyncClient, db_session: AsyncSession
):
    uebung = await _event(db_session, "Übung")
    regular = await _event(db_session, "Unwetter", training=False)
    vehicle = Vehicle(id=uuid4(), name="TLF", type="TLF", display_order=1, status="available")
    db_session.add(vehicle)
    await db_session.commit()
    cards = {}
    for event in (uebung, regular):
        card = await _incident(db_session, event, status="incoming")
        db_session.add(IncidentAssignment(incident_id=card.id, resource_type="vehicle", resource_id=vehicle.id))
        cards[event.training_flag] = card
    await db_session.commit()
    await _drive("TLF", cards[True].id)

    move = {"from_status": "incoming", "to_status": "enroute"}
    assert (await editor_client.post(f"/api/incidents/{cards[True].id}/status", json=move)).status_code == 200
    assert gps_simulation.any_active()  # the Übung's own dispatch keeps its drives

    assert (await editor_client.post(f"/api/incidents/{cards[False].id}/status", json=move)).status_code == 200
    assert not gps_simulation.any_active()


async def test_an_auftrag_stop_sent_unterwegs_with_a_simulated_route_vehicle_stops_the_drives(
    editor_client: AsyncClient, db_session: AsyncSession
):
    uebung = await _event(db_session, "Übung")
    regular = await _event(db_session, "Unwetter", training=False)
    vehicle = Vehicle(id=uuid4(), name="TLF", type="TLF", display_order=1, status="available")
    route = IncidentGroup(id=uuid4(), event_id=regular.id, name="Auftrag Keller")
    db_session.add_all([vehicle, route])
    await db_session.flush()
    db_session.add(IncidentGroupAssignment(incident_group_id=route.id, resource_type="vehicle", resource_id=vehicle.id))
    stop = await _incident(db_session, regular, status="incoming")
    stop.group_id = route.id
    await db_session.commit()
    await _drive("TLF", (await _incident(db_session, uebung)).id)

    move = {"from_status": "incoming", "to_status": "enroute"}
    assert (await editor_client.post(f"/api/incidents/{stop.id}/status", json=move)).status_code == 200
    assert not gps_simulation.any_active()


async def test_ending_the_uebung_a_run_less_automatik_feeds_switches_it_off(
    editor_client: AsyncClient, db_session: AsyncSession
):
    """An older install has the switch on and no run row: the Automatik feeds the newest open Übung.
    Ending that one must not hand its alarms to the next open Übung."""
    await _event(db_session, "Übung alt")
    newest = await _event(db_session, "Übung neu")
    await update_setting(db_session, ENABLED_KEY, "true", None)
    await db_session.commit()

    assert (await editor_client.post(f"/api/events/{newest.id}/archive")).status_code == 200

    assert not (await read_autogen_state(db_session, None)).enabled
