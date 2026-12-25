"""The printed board slip (`crud.print_jobs.build_board_payload`).

The Fahrzeugstatus block: the slip is read at the board when the screen is not, so it has to
answer the same question the screen does — «was steht noch bereit» — with the same three
axes and the same precedence: archived is not inventory at all, `out_of_service`
beats deployment, deployment beats free. It used to read the legacy `status`
mirror and no archive filter, so a sold vehicle printed and a defective one could
print as available once the mirror drifted.

The Einsätze: each one lists its vehicles, crew and material, its own and those of its Auftrag,
and the slip reads them for all Einsätze at once.
"""

from datetime import UTC, datetime
from uuid import uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.background.fallback_print import FallbackPrintTask
from app.crud.materials import apply_out_of_service
from app.crud.print_jobs import build_board_payload
from app.models import (
    Event,
    EventAttendance,
    EventSpecialFunction,
    Incident,
    IncidentAssignment,
    IncidentGroup,
    IncidentGroupAssignment,
    Material,
    Personnel,
    PrintJob,
    Setting,
    Vehicle,
)
from tests.conftest import statements


async def _vehicle(db: AsyncSession, name: str, display_order: int) -> Vehicle:
    vehicle = Vehicle(
        name=name,
        type="TLF",
        status="available",
        display_order=display_order,
        radio_call_sign=name,
    )
    db.add(vehicle)
    await db.commit()
    await db.refresh(vehicle)
    return vehicle


@pytest.mark.asyncio
async def test_archived_vehicles_are_not_printed(db_session: AsyncSession, test_event: Event):
    """A vehicle the station no longer owns must not stand on the slip."""
    await _vehicle(db_session, "TLF 1", 1)
    sold = await _vehicle(db_session, "Alter MTW", 2)
    sold.archived_at = datetime.now(UTC)
    await db_session.commit()

    payload = await build_board_payload(db_session, test_event)

    assert [row["name"] for row in payload["vehicle_status"]] == ["TLF 1"]


@pytest.mark.asyncio
async def test_an_out_of_service_vehicle_prints_as_unavailable(db_session: AsyncSession, test_event: Event):
    """«Nicht einsatzbereit» reaches the paper — it is why the vehicle is nowhere."""
    ready = await _vehicle(db_session, "TLF 1", 1)
    broken = await _vehicle(db_session, "MTW", 2)
    apply_out_of_service(broken, True)
    await db_session.commit()

    payload = await build_board_payload(db_session, test_event)
    available = {row["name"]: row["available"] for row in payload["vehicle_status"]}

    assert available == {ready.name: True, broken.name: False}


async def _einsatz(db: AsyncSession, of: Event, title: str, **resources: list[IncidentAssignment]) -> Incident:
    """An Einsatz of the Ereignis with these assignment rows (their `incident_id` is set here)."""
    incident = Incident(
        id=uuid4(), title=title, type="elementarereignis", priority="medium", status="enroute", event_id=of.id
    )
    db.add(incident)
    await db.flush()
    for resource_type, rows in resources.items():
        for row in rows:
            row.incident_id, row.resource_type = incident.id, resource_type
            db.add(row)
    await db.commit()
    return incident


@pytest.mark.asyncio
async def test_each_einsatz_lists_its_own_vehicles_crew_and_material(db_session: AsyncSession, test_event: Event):
    """Two Einsätze, the first with two resources of each kind. The Reko of the Ereignis is not
    in a crew, the Einsatzleiter is marked, and a vehicle says who drives it and that its
    driver stays. The slip asks for no order inside a list, so each list is compared sorted."""
    tlf, mtw, pio = [await _vehicle(db_session, name, order) for order, name in enumerate(("TLF", "MTW", "Pio"), 1)]
    leader, driver, reko, second, other = people = [
        Personnel(id=uuid4(), name=f"{name} Muster", status="available")
        for name in ("Lea", "Dario", "Rita", "Nico", "Urs")
    ]
    pump, hose, saw = materials = [
        Material(id=uuid4(), name=name, type="Gerät", location="Magazin", status="available")
        for name in ("Tauchpumpe", "Schlauch", "Kettensäge")
    ]
    db_session.add_all([*people, *materials])
    await db_session.flush()
    db_session.add_all(
        [
            EventSpecialFunction(
                event_id=test_event.id, personnel_id=driver.id, function_type="driver", vehicle_id=tlf.id
            ),
            EventSpecialFunction(event_id=test_event.id, personnel_id=reko.id, function_type="reko"),
        ]
    )
    row = IncidentAssignment
    await _einsatz(
        db_session,
        test_event,
        "Keller unter Wasser",
        vehicle=[row(resource_id=tlf.id, driver_stay=True), row(resource_id=mtw.id)],
        personnel=[row(resource_id=leader.id, is_leader=True), row(resource_id=second.id), row(resource_id=reko.id)],
        material=[row(resource_id=pump.id), row(resource_id=hose.id)],
    )
    await _einsatz(
        db_session,
        test_event,
        "Baum auf Strasse",
        vehicle=[row(resource_id=pio.id)],
        personnel=[row(resource_id=other.id), row(resource_id=leader.id, unassigned_at=datetime.now(UTC))],
        material=[row(resource_id=saw.id)],
    )

    payload = await build_board_payload(db_session, test_event)

    slip = {
        einsatz["title"]: (
            sorted((v["name"], v["driver"], v["driver_stay"]) for v in einsatz["vehicles"]),
            sorted((member["name"], member["is_leader"]) for member in einsatz["crew"]),
            sorted(material["name"] for material in einsatz["materials"]),
        )
        for einsatz in payload["incidents"]
    }
    assert slip == {
        "Keller unter Wasser": (
            [("MTW", None, False), ("TLF", "Dario Muster", True)],
            [("Lea Muster", True), ("Nico Muster", False)],
            ["Schlauch", "Tauchpumpe"],
        ),
        "Baum auf Strasse": ([("Pio", None, False)], [("Urs Muster", False)], ["Kettensäge"]),
    }


@pytest.mark.asyncio
async def test_what_an_auftrag_holds_is_on_every_stop_and_is_not_free(db_session: AsyncSession, test_event: Event):
    """A route holds its crew, vehicles and material itself, so its stops have no rows. The TLF
    stands at both levels (a `/feld` takeover puts it there): once on the slip, with the stop's
    «bleibt vor Ort». «Reserve» has no stop yet, but its vehicle and person are not free."""
    tlf, pio, mtw, spare = [
        await _vehicle(db_session, name, order) for order, name in enumerate(("TLF", "Pio", "MTW", "Reserve"), 1)
    ]
    people = [
        Personnel(id=uuid4(), name=f"{name} Muster", status="available") for name in ("Lea", "Nico", "Urs", "Ida")
    ]
    leader, second, waiting = people[:3]
    pump = Material(id=uuid4(), name="Tauchpumpe", type="Gerät", location="Magazin", status="available")
    route, planned, gone = [IncidentGroup(id=uuid4(), event_id=test_event.id, name=n) for n in ("Nord", "Süd", "Alt")]
    gone.deleted_at = datetime.now(UTC)
    db_session.add_all([*people, pump, route, planned, gone])
    await db_session.flush()
    db_session.add_all(
        EventAttendance(event_id=test_event.id, personnel_id=person.id, checked_in=True) for person in people
    )
    row = IncidentGroupAssignment
    db_session.add_all(
        [
            row(incident_group_id=route.id, resource_type="vehicle", resource_id=tlf.id),
            row(incident_group_id=route.id, resource_type="vehicle", resource_id=pio.id),
            row(incident_group_id=route.id, resource_type="personnel", resource_id=leader.id, is_leader=True),
            row(incident_group_id=route.id, resource_type="personnel", resource_id=second.id),
            row(incident_group_id=route.id, resource_type="material", resource_id=pump.id),
            row(incident_group_id=planned.id, resource_type="vehicle", resource_id=mtw.id),
            row(incident_group_id=planned.id, resource_type="personnel", resource_id=waiting.id),
            row(incident_group_id=gone.id, resource_type="vehicle", resource_id=spare.id),
        ]
    )
    first = await _einsatz(
        db_session, test_event, "Stopp 1", vehicle=[IncidentAssignment(resource_id=tlf.id, driver_stay=True)]
    )
    stop = await _einsatz(db_session, test_event, "Stopp 2")
    first.group_id = stop.group_id = route.id
    stop.group_position = 1
    await db_session.commit()

    payload = await build_board_payload(db_session, test_event)

    stays_at = {"Stopp 1": True, "Stopp 2": False}
    assert sorted(einsatz["title"] for einsatz in payload["incidents"]) == sorted(stays_at)
    for einsatz in payload["incidents"]:
        stays = stays_at[einsatz["title"]]
        assert sorted((v["name"], v["driver_stay"]) for v in einsatz["vehicles"]) == [("Pio", False), ("TLF", stays)]
        assert sorted((c["name"], c["is_leader"]) for c in einsatz["crew"]) == [
            ("Lea Muster", True),
            ("Nico Muster", False),
        ]
        assert [m["name"] for m in einsatz["materials"]] == ["Tauchpumpe"]
    assert {v["name"]: v["available"] for v in payload["vehicle_status"]} == {
        "TLF": False,
        "Pio": False,
        "MTW": False,
        "Reserve": True,
    }
    assert {p["name"]: p["assigned"] for p in payload["personnel_list"]} == {
        "Lea Muster": True,
        "Nico Muster": True,
        "Urs Muster": True,
        "Ida Muster": False,
    }


@pytest.mark.asyncio
@pytest.mark.parametrize("door", ["POST /api/print/board/", "the automatic slip"])
async def test_more_einsaetze_cost_a_board_slip_no_more_statements(
    editor_client: AsyncClient,
    db_session: AsyncSession,
    test_event: Event,
    test_vehicle: Vehicle,
    test_personnel: Personnel,
    test_material: Material,
    door: str,
):
    """One statement reads the vehicles of all Einsätze, one the persons and one the material:
    for the slip that an operator sends and for the automatic one (`background/fallback_print.py`)."""
    for key in ("printer.enabled", "fallback.auto_print_enabled"):
        db_session.add(Setting(key=key, value="true"))
    db_session.add(Setting(key="printer.ip", value="10.10.10.230"))

    async def statements_of_a_slip(more_einsaetze: int) -> int:
        for number in range(more_einsaetze):
            await _einsatz(
                db_session,
                test_event,
                f"Keller {number}",
                vehicle=[IncidentAssignment(resource_id=test_vehicle.id)],
                personnel=[IncidentAssignment(resource_id=test_personnel.id)],
                material=[IncidentAssignment(resource_id=test_material.id)],
            )
        # The automatic slip waits for its interval after a job: each count starts with no job.
        await db_session.execute(delete(PrintJob))
        await db_session.commit()
        with statements(db_session) as seen:
            if door == "the automatic slip":
                await FallbackPrintTask()._check_and_print(db_session)
            else:
                response = await editor_client.post("/api/print/board/", json={"event_id": str(test_event.id)})
                assert response.status_code == 201, response.text
        assert await db_session.scalar(select(func.count(PrintJob.id))) == 1
        return len(seen)

    one_einsatz = await statements_of_a_slip(1)
    eleven_einsaetze = await statements_of_a_slip(10)

    assert eleven_einsaetze <= one_einsatz, f"{one_einsatz} statements for 1 Einsatz, {eleven_einsaetze} for 11"
