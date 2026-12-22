"""The Restliste, the Abholliste and the Einsatzzettel QR (plan 25, phase 3).

Three things that only make sense together: nobody clicks twenty-three cards
individually, so the gaps have to be countable in one place (§6, V-8); the
material half of those gaps is next morning's driving list, so it has to come out
on paper (decision 25); and the crew that is standing at one of those addresses
gets there from a QR on the slip it was handed (decision 19).

The fixture below is a deliberate mix — submitted / draft / none, a unit left on
site, a unit that came back, a consumable, a released assignment and an open
pickup — because every one of those is a row somebody could plausibly have
counted wrongly.
"""

from datetime import UTC, datetime
from uuid import uuid4

import pytest
import pytest_asyncio
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.crud import feld as feld_crud
from app.crud import print_jobs as print_job_crud
from app.models import (
    Event,
    Incident,
    IncidentAssignment,
    IncidentGroup,
    IncidentGroupAssignment,
    Material,
    PrintJob,
    Setting,
    User,
)
from app.services.tokens import validate_feld_token


@pytest_asyncio.fixture
async def printer_enabled(db_session: AsyncSession):
    """A WORKING printer: switched on and reachable.

    Both, because the queue guard wants both — a station with printing on but no address
    stacks jobs that never come out (`require_printer_configured` in app/api/print.py).
    """
    db_session.add(Setting(key="printer.enabled", value="true"))
    db_session.add(Setting(key="printer.ip", value="10.10.10.230"))
    await db_session.commit()


async def _incident(db: AsyncSession, event: Event, user: User, title: str) -> Incident:
    incident = Incident(
        id=uuid4(),
        title=title,
        type="elementarereignis",
        priority="medium",
        location_address=f"{title}strasse 1, Oberwil",
        status="active",
        event_id=event.id,
        created_by=user.id,
    )
    db.add(incident)
    await db.commit()
    await db.refresh(incident)
    return incident


async def _material(db: AsyncSession, name: str, *, consumable: bool = False) -> Material:
    material = Material(
        id=uuid4(),
        name=name,
        type="Sonstiges",
        location="Magazin A",
        status="available",
        consumable=consumable,
    )
    db.add(material)
    await db.commit()
    await db.refresh(material)
    return material


async def _assign_material(
    db: AsyncSession,
    incident: Incident,
    material: Material,
    *,
    released: bool = False,
) -> IncidentAssignment:
    assignment = IncidentAssignment(
        incident_id=incident.id,
        resource_type="material",
        resource_id=material.id,
        assigned_at=datetime(2026, 8, 8, 23, 14, tzinfo=UTC),
        unassigned_at=datetime.now(UTC) if released else None,
    )
    db.add(assignment)
    await db.commit()
    await db.refresh(assignment)
    return assignment


async def _mixed_event(
    editor_client: AsyncClient,
    db: AsyncSession,
    event: Event,
    user: User,
) -> dict[str, Incident]:
    """Four Schadenplätze covering every state the Restliste has to tell apart.

    Filed through the KP twin rather than by writing rows: the counts must be
    right for the data the real handlers produce, not for a hand-built fixture
    that happens to agree with them.
    """
    submitted = await _incident(db, event, user, "Abgeschlossen")
    draft = await _incident(db, event, user, "Angefangen")
    untouched = await _incident(db, event, user, "Nichts")
    pickup = await _incident(db, event, user, "Wartet")

    pump = await _material(db, "Tauchpumpe TP-4")
    saw = await _material(db, "Motorsäge")
    returned_pump = await _material(db, "Tauchpumpe TP-9")
    absorbent = await _material(db, "Ölbindemittel", consumable=True)

    stays = await _assign_material(db, submitted, pump)
    goes_home = await _assign_material(db, submitted, saw)
    # Left on site by the crew, but the board has already released it — the board
    # is the authority on where a unit is, so it must not appear.
    already_released = await _assign_material(db, submitted, returned_pump, released=True)
    consumable = await _assign_material(db, submitted, absorbent)

    response = await editor_client.put(
        f"/api/incidents/{submitted.id}/rapport",
        json={
            "is_draft": False,
            "materials": [
                {"assignment_id": str(stays.id), "used": True, "left_on_site": True},
                {"assignment_id": str(goes_home.id), "used": True, "left_on_site": False},
                {"assignment_id": str(already_released.id), "used": True, "left_on_site": True},
                {"assignment_id": str(consumable.id), "used": True, "left_on_site": True},
            ],
            # Two things that were never on the board (§18.35). The borrowed
            # pump stayed and therefore has to be driven out for; the shovels
            # went home with the crew.
            "extra_materials": [
                {"name": "Pumpe vom Nachbarn", "left_on_site": True},
                {"name": "2 Schaufeln vom Werkhof", "left_on_site": False},
            ],
        },
    )
    assert response.status_code == 200

    draft_response = await editor_client.put(
        f"/api/incidents/{draft.id}/rapport",
        json={"is_draft": True, "kurzbericht": "Angefangen zu tippen"},
    )
    assert draft_response.status_code == 200

    pickup_response = await editor_client.post(
        f"/api/incidents/{pickup.id}/field-report",
        json={"pickup_needed": True, "pickup_note": "3 Personen zu Fuss"},
    )
    assert pickup_response.status_code == 200

    return {"submitted": submitted, "draft": draft, "untouched": untouched, "pickup": pickup}


class TestRestliste:
    """The three counts on the events page."""

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_requires_auth(self, client: AsyncClient, test_event: Event):
        assert (await client.get(f"/api/events/{test_event.id}/restliste")).status_code == 401

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_unknown_event_is_404(self, editor_client: AsyncClient):
        assert (await editor_client.get(f"/api/events/{uuid4()}/restliste")).status_code == 404

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_archive_dialog_counts(
        self,
        editor_client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
        test_personnel,
    ):
        """The two fields the archive dialog reads (field test 07.09.): every
        incident short of «Abschluss», and who is still checked in."""
        from app.models import EventAttendance

        open_incident = await _incident(db_session, test_event, test_user, "Offen")
        closed = await _incident(db_session, test_event, test_user, "Zu")
        closed.status = "complete"
        db_session.add(
            EventAttendance(
                event_id=test_event.id,
                personnel_id=test_personnel.id,
                checked_in=True,
                checked_in_at=datetime.now(UTC),
            )
        )
        await db_session.commit()

        body = (await editor_client.get(f"/api/events/{test_event.id}/restliste")).json()
        assert [row["incident_id"] for row in body["open_incidents"]] == [str(open_incident.id)]
        assert body["attendees_present"] == 1

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_archive_refuses_a_check_that_changed(
        self,
        editor_client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_personnel,
    ):
        """kp-rueck-13: the dialog showed «nobody present»; a late check-in after that refuses
        the archive until the dialog checks again."""
        from app.models import EventAttendance

        shown = (await editor_client.get(f"/api/events/{test_event.id}/restliste")).json()["revision"]
        db_session.add(
            EventAttendance(
                event_id=test_event.id,
                personnel_id=test_personnel.id,
                checked_in=True,
                checked_in_at=datetime.now(UTC),
            )
        )
        await db_session.commit()

        refused = await editor_client.post(f"/api/events/{test_event.id}/archive?revision={shown}")
        assert refused.status_code == 409, refused.text
        assert refused.json()["code"] == "event_archive_check_changed"
        await db_session.refresh(test_event)
        assert test_event.archived_at is None

        again = (await editor_client.get(f"/api/events/{test_event.id}/restliste")).json()["revision"]
        assert again != shown
        archived = await editor_client.post(f"/api/events/{test_event.id}/archive?revision={again}")
        assert archived.status_code == 200, archived.text
        assert archived.json()["archived_at"] is not None

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_the_check_changes_with_what_the_dialog_counts_only(
        self,
        editor_client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        """Sol review: a pickup cleared and asked for again is new work; a Rapport draft on a
        running card (open anyway) and a renamed unit on site are not."""
        incidents = await _mixed_event(editor_client, db_session, test_event, test_user)

        async def revision() -> str:
            return (await editor_client.get(f"/api/events/{test_event.id}/restliste")).json()["revision"]

        shown = await revision()
        running = await _incident(db_session, test_event, test_user, "Neu")
        with_running = await revision()
        assert with_running != shown

        draft = await editor_client.put(f"/api/incidents/{running.id}/rapport", json={"is_draft": True})
        assert draft.status_code == 200, draft.text
        pump = await db_session.scalar(select(Material).where(Material.name == "Tauchpumpe TP-4"))
        assert pump is not None
        pump.name = "Tauchpumpe TP-4 (neu beschriftet)"
        # Reko → Anfahrt: the dialog lists the same open card (Sol review round 2).
        running.status = "enroute"
        await db_session.commit()
        assert await revision() == with_running

        pickup = incidents["pickup"].id
        for needed in (False, True):
            answer = await editor_client.post(f"/api/incidents/{pickup}/field-report", json={"pickup_needed": needed})
            assert answer.status_code == 200, answer.text
        assert await revision() != with_running

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_the_three_counts_against_a_deliberate_mix(
        self,
        editor_client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        incidents = await _mixed_event(editor_client, db_session, test_event, test_user)
        db_session.add(Setting(key="home_city", value="Oberwil"))
        await db_session.commit()

        response = await editor_client.get(f"/api/events/{test_event.id}/restliste")
        assert response.status_code == 200
        body = response.json()

        # "x von 4 Schadenplätzen ohne Rapport" — a draft counts as missing: a
        # rapport somebody started and walked away from is exactly the gap the
        # list exists to surface.
        assert body["incident_total"] == 4
        missing = {row["incident_id"]: row for row in body["missing_rapport"]}
        assert set(missing) == {
            str(incidents["draft"].id),
            str(incidents["untouched"].id),
            str(incidents["pickup"].id),
        }
        assert missing[str(incidents["draft"].id)]["rapport_state"] == "draft"
        assert missing[str(incidents["untouched"].id)]["rapport_state"] == "none"

        # Two lines, not six: the saw came back, the second pump was released by
        # the board, a used consumable is gone (decision 26) and the shovels went
        # home. The borrowed pump counts even though the board never had it —
        # something is standing at that address either way (§18.35).
        assert [unit["name"] for unit in body["material_on_site"]] == ["Pumpe vom Nachbarn", "Tauchpumpe TP-4"]
        named, unit = body["material_on_site"]
        assert unit["incident_id"] == str(incidents["submitted"].id)
        assert unit["location_address"] == "Abgeschlossenstrasse 1, Oberwil"
        # The screen names it like the board does: «12 · Abgeschlossenstrasse 1».
        assert unit["location_display"] == "Abgeschlossenstrasse 1"
        assert unit["number"] is not None
        assert unit["number"] == incidents["submitted"].number
        assert unit["location"] == "Magazin A"
        assert unit["since"].startswith("2026-08-08T23:14")
        assert unit["tracked"] is True

        # A named entry carries no ids at all (decision 18) — it can be fetched,
        # never released — and "seit wann" is when the rapport that says it
        # stayed was filed, because there is no assignment to ask.
        assert named["tracked"] is False
        assert named["assignment_id"] is None and named["material_id"] is None
        assert named["location"] is None
        assert named["since"] is not None

        # The pickup is about the Trupp and stays its own list.
        assert [row["incident_id"] for row in body["open_pickups"]] == [str(incidents["pickup"].id)]
        assert body["open_pickups"][0]["pickup_note"] == "3 Personen zu Fuss"
        assert body["open_pickups"][0]["since"] is not None

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_a_pickup_survives_the_card_being_completed(
        self,
        editor_client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        # Completing an incident releases the personnel while they are still
        # standing at the address — which is precisely when the Restliste has to
        # keep showing them (decision 24).
        incident = await _incident(db_session, test_event, test_user, "Wartet")
        await editor_client.post(
            f"/api/incidents/{incident.id}/field-report",
            json={"pickup_needed": True},
        )
        await editor_client.post(f"/api/incidents/{incident.id}/status", json={"to_status": "complete"})

        body = (await editor_client.get(f"/api/events/{test_event.id}/restliste")).json()
        assert [row["incident_id"] for row in body["open_pickups"]] == [str(incident.id)]

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_a_schadenplatz_that_was_never_disponiert_owes_no_rapport(
        self,
        editor_client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        """§18.27 — and it leaves BOTH sides of "x von y" alone.

        A card nobody was ever sent to is not a gap somebody has to close at
        02:00. Counting it as one is how a Restliste that can never reach zero
        gets ignored, which costs the real gaps their audience.
        """
        dispatched = await _incident(db_session, test_event, test_user, "Disponiert")
        never = await _incident(db_session, test_event, test_user, "Nie")
        never.status = "incoming"
        await db_session.commit()

        body = (await editor_client.get(f"/api/events/{test_event.id}/restliste")).json()

        assert [row["incident_id"] for row in body["missing_rapport"]] == [str(dispatched.id)]
        # The denominator counts the same population as the numerator, or the
        # sentence quietly lies about how much is left.
        assert body["incident_total"] == 1

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_a_rapport_filed_anyway_still_shows_up_as_a_draft_gap(
        self,
        editor_client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        # Written work always beats the gate: a draft on a card that was never
        # disponiert is somebody who started and walked away, and hiding it
        # would lose exactly the state the list exists to surface.
        never = await _incident(db_session, test_event, test_user, "Nie")
        never.status = "incoming"
        await db_session.commit()
        assert (
            await editor_client.put(
                f"/api/incidents/{never.id}/rapport",
                json={"is_draft": True, "kurzbericht": "Angefangen"},
            )
        ).status_code == 200

        body = (await editor_client.get(f"/api/events/{test_event.id}/restliste")).json()
        assert [row["incident_id"] for row in body["missing_rapport"]] == [str(never.id)]
        assert body["incident_total"] == 1

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_an_empty_event_has_nothing_open(
        self,
        editor_client: AsyncClient,
        test_event: Event,
    ):
        body = (await editor_client.get(f"/api/events/{test_event.id}/restliste")).json()
        assert body["incident_total"] == 0
        assert body["missing_rapport"] == []
        assert body["material_on_site"] == []
        assert body["open_pickups"] == []


async def _route_with_pump(
    db: AsyncSession, event: Event, user: User
) -> tuple[list[Incident], Material, IncidentGroupAssignment]:
    """An Auftrag with two stops and a pump that belongs to the Auftrag, not to a stop."""
    group = IncidentGroup(event_id=event.id, name="Route Nord")
    db.add(group)
    await db.commit()
    stops = [await _incident(db, event, user, name) for name in ("Erster", "Letzter")]
    for position, stop in enumerate(stops):
        stop.group_id, stop.group_position = group.id, position
    pump = await _material(db, "Tauchpumpe TP-4")
    on_route = IncidentGroupAssignment(incident_group_id=group.id, resource_type="material", resource_id=pump.id)
    db.add(on_route)
    await db.commit()
    return stops, pump, on_route


async def _close(client: AsyncClient, stop: Incident) -> None:
    filed = await client.put(f"/api/incidents/{stop.id}/rapport", json={"is_draft": False})
    assert filed.status_code == 200, filed.text
    closed = await client.post(
        f"/api/incidents/{stop.id}/status", json={"from_status": "active", "to_status": "complete"}
    )
    assert closed.status_code == 200, closed.text


async def _answer(client: AsyncClient, stop: Incident, material: Material, *, left_on_site: bool) -> None:
    """The completion gate's «Vor Ort» / «Magazin» for one unit."""
    answered = await client.patch(
        f"/api/incidents/{stop.id}/rapport/material-return",
        json={"decisions": [{"material_id": str(material.id), "left_on_site": left_on_site}]},
    )
    assert answered.json() == {"applied": True}


async def _on_site(client: AsyncClient, event: Event) -> list[tuple[str, str]]:
    restliste = (await client.get(f"/api/events/{event.id}/restliste")).json()
    return [(row["name"], row["incident_id"]) for row in restliste["material_on_site"]]


class TestAuftragMaterial:
    """Material of an Auftrag belongs to no single stop. Left behind at the last one, it stands at
    that address and has to be fetched like any other unit (it was missing from the list)."""

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_left_at_the_last_stop_it_is_listed_there_until_it_is_fetched(
        self, editor_client: AsyncClient, db_session: AsyncSession, test_event: Event, test_user: User
    ):
        (first, last), pump, on_route = await _route_with_pump(db_session, test_event, test_user)
        await _close(editor_client, first)
        await _close(editor_client, last)
        assert await _on_site(editor_client, test_event) == []

        await _answer(editor_client, last, pump, left_on_site=True)
        listed = [("Tauchpumpe TP-4", str(last.id))]
        assert await _on_site(editor_client, test_event) == listed

        # The crew files again without touching the pump: the KP's answer stays.
        checklist = (await editor_client.get(f"/api/incidents/{last.id}/rapport")).json()["materials"]
        refiled = await editor_client.put(
            f"/api/incidents/{last.id}/rapport",
            json={
                "is_draft": False,
                "materials": [{k: row[k] for k in ("assignment_id", "used", "left_on_site")} for row in checklist],
            },
        )
        assert refiled.status_code == 200, refiled.text
        assert await _on_site(editor_client, test_event) == listed

        path = f"/api/incidents/{last.id}/material-collected/{on_route.id}"
        fetched = await editor_client.post(path)
        assert fetched.status_code == 200, fetched.text
        assert await _on_site(editor_client, test_event) == []
        undone = await editor_client.delete(path, params={"released_at": fetched.json()["released_at"]})
        assert undone.status_code == 204, undone.text
        assert await _on_site(editor_client, test_event) == listed

        # Fetched for good, then the Auftrag is deleted: the undo must not put the pump back on it.
        released_at = (await editor_client.post(path)).json()["released_at"]
        deleted = await editor_client.delete(f"/api/incident-groups/{on_route.incident_group_id}")
        assert deleted.status_code == 204, deleted.text
        assert (await editor_client.delete(path, params={"released_at": released_at})).status_code == 409

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_a_route_that_ends_again_elsewhere_lists_the_unit_once_at_the_new_last_stop(
        self, editor_client: AsyncClient, db_session: AsyncSession, test_event: Event, test_user: User
    ):
        (first, last), pump, _ = await _route_with_pump(db_session, test_event, test_user)
        await _close(editor_client, first)
        await _close(editor_client, last)
        await _answer(editor_client, last, pump, left_on_site=True)

        reopened = await editor_client.post(
            f"/api/incidents/{first.id}/status", json={"from_status": "complete", "to_status": "active"}
        )
        assert reopened.status_code == 200, reopened.text
        # The first stop marks it too, but runs again: the pump still stands at the last one.
        await _answer(editor_client, first, pump, left_on_site=True)
        assert await _on_site(editor_client, test_event) == [("Tauchpumpe TP-4", str(last.id))]
        await _close(editor_client, first)
        assert await _on_site(editor_client, test_event) == [("Tauchpumpe TP-4", str(first.id))]

        # Taken back there: nobody drives to the address before.
        await _answer(editor_client, first, pump, left_on_site=False)
        assert await _on_site(editor_client, test_event) == []

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_moved_onto_the_auftrag_with_its_einsatz_it_is_listed_once(
        self, editor_client: AsyncClient, db_session: AsyncSession, test_event: Event, test_user: User
    ):
        (first, last), _, on_route = await _route_with_pump(db_session, test_event, test_user)
        late = await _incident(db_session, test_event, test_user, "Übertragen")
        own = await _material(db_session, "Tauchpumpe TP-9")
        db_session.add(IncidentAssignment(incident_id=late.id, resource_type="material", resource_id=own.id))
        await db_session.commit()
        moved = await editor_client.post(
            f"/api/incident-groups/{on_route.incident_group_id}/transfer", json={"incident_id": str(late.id)}
        )
        assert moved.status_code == 200, moved.text
        for stop in (first, last, late):
            await _close(editor_client, stop)

        await _answer(editor_client, late, own, left_on_site=True)
        assert await _on_site(editor_client, test_event) == [("Tauchpumpe TP-9", str(late.id))]
        # The row of the assignment that ended with the transfer says nothing about now.
        checklist = (await editor_client.get(f"/api/incidents/{late.id}/rapport")).json()["materials"]
        assert sorted(row["left_on_site"] for row in checklist) == [False, True]

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_the_magazin_sees_the_unit_out_with_the_auftrag_and_then_left_at_the_address(
        self, editor_client: AsyncClient, db_session: AsyncSession, test_event: Event, test_user: User
    ):
        async def pump_row() -> tuple[str, str | None]:
            [row] = [r for r in await feld_crud.material_overview(db_session, test_event.id) if r["name"] == pump.name]
            return row["state"], row["at"]

        (first, last), pump, _ = await _route_with_pump(db_session, test_event, test_user)
        assert await pump_row() == ("out", "Route Nord")
        await _close(editor_client, first)
        await _close(editor_client, last)
        await _answer(editor_client, last, pump, left_on_site=True)
        assert await pump_row() == ("left", last.location_address)


class TestAbholliste:
    """The material half on paper: address · unit · since when (decision 25)."""

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_printing_requires_the_printer_to_be_enabled(
        self,
        editor_client: AsyncClient,
        test_event: Event,
    ):
        assert (await editor_client.post(f"/api/print/abholliste/{test_event.id}/")).status_code == 400

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_payload_carries_one_line_per_unit(
        self,
        editor_client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
        printer_enabled,
    ):
        incidents = await _mixed_event(editor_client, db_session, test_event, test_user)

        response = await editor_client.post(f"/api/print/abholliste/{test_event.id}/")
        assert response.status_code == 201
        job_id = response.json()["id"]

        job = (await db_session.execute(select(PrintJob).where(PrintJob.id == job_id))).scalar_one()
        assert job.job_type == "abholliste"
        assert job.event_id == test_event.id
        assert job.payload["event_name"] == test_event.name
        # Exactly the units the Restliste counts — the sheet and the screen must
        # never disagree, or somebody drives out for a pump that came back.
        assert job.payload["units"] == [
            {
                # Named, not tracked: no depot to return it to, and the sheet
                # says so rather than sending somebody to look it up.
                "name": "Pumpe vom Nachbarn",
                "location": None,
                "address": "Abgeschlossenstrasse 1, Oberwil",
                "since": job.payload["units"][0]["since"],
                "tracked": False,
            },
            {
                "name": "Tauchpumpe TP-4",
                "location": "Magazin A",
                "address": "Abgeschlossenstrasse 1, Oberwil",
                "since": "2026-08-08T23:14:00+00:00",
                "tracked": True,
            },
        ]
        assert incidents["submitted"].location_address == job.payload["units"][1]["address"]


class TestEinsatzzettelFeldQR:
    """The second QR on the slip (decision 19): same token, plus the incident."""

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_payload_carries_the_event_token_and_the_incident(
        self,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        incident = await _incident(db_session, test_event, test_user, "Keller")
        loaded = (
            await db_session.execute(
                select(Incident).options(selectinload(Incident.assignments)).where(Incident.id == incident.id)
            )
        ).scalar_one()

        payload = await print_job_crud.build_assignment_payload(db_session, loaded)
        link = payload["feld_qr"]
        assert link

        assert "/feld?token=" in link
        assert link.endswith(f"&incident_id={incident.id}")
        # Not a new token type: the same event token the poster carries. That is
        # what makes the slip a shortcut rather than a second door — and it is
        # also why a slip left in a vehicle is a credential until it expires.
        token = link.split("token=", 1)[1].split("&", 1)[0]
        claims = validate_feld_token(token)
        assert claims is not None
        assert claims.event_id == test_event.id
        # The slip is printed before it is known who drives, so it cannot be
        # bound to a person — see `generate_feld_token`.
        assert claims.personnel_id is None

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_the_code_travels_with_the_qr(
        self,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        """A QR that opens a code prompt is useless on paper without the code.

        The board can show both side by side because somebody is standing in
        front of it; the slip is read in a vehicle, where nobody is.
        """
        incident = await _incident(db_session, test_event, test_user, "Keller")
        loaded = (
            await db_session.execute(
                select(Incident).options(selectinload(Incident.assignments)).where(Incident.id == incident.id)
            )
        ).scalar_one()

        payload = await print_job_crud.build_assignment_payload(db_session, loaded)
        assert payload["feld_code"] == test_event.feld_code
        assert len(payload["feld_code"]) == 6

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_no_qr_when_the_installation_has_no_public_origin(
        self,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
        monkeypatch,
    ):
        # There is no address to send a phone to, so the slip prints exactly as
        # it always did rather than carrying a QR that resolves nowhere.
        monkeypatch.setattr(print_job_crud.settings, "cors_origins", [])
        incident = await _incident(db_session, test_event, test_user, "Keller")
        loaded = (
            await db_session.execute(
                select(Incident).options(selectinload(Incident.assignments)).where(Incident.id == incident.id)
            )
        ).scalar_one()

        payload = await print_job_crud.build_assignment_payload(db_session, loaded)
        assert payload["feld_qr"] is None
