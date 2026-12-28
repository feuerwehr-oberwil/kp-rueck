"""Tests for `/api/feld` — the login-less field surface (plan 25, phases 0-1).

The load-bearing file of the phase. The token everything in the wild carries
says *which Ereignis*; it does not say *who*, so every endpoint has to run step
2 as well: the caller's personnel row must have an assignment on an incident in
that event, active or released. A hole in one handler is the realistic failure,
which is why the 403 cases are parametrized over the endpoint list rather than
written once.

A token *can* additionally be bound to one person (`TestPersonBoundToken`).
Nothing mints one yet — the poster QR and the Einsatzzettel slip are printed
before it is known who drives — but the binding is enforced on every one of
those same endpoints.
"""

from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    AuditLog,
    Event,
    EventAttendance,
    Incident,
    IncidentAssignment,
    Material,
    Notification,
    Personnel,
    SchadenplatzReport,
    Setting,
    User,
    Vehicle,
)
from app.services.photo_storage import photo_storage
from app.services.tokens import (
    LinkKind,
    generate_feld_token,
    generate_form_token,
    generate_link_token,
)
from tests.conftest import feld_device_token, feld_unlock_token

# Every endpoint that is scoped to one person: (method, path, personnel_id is a
# query param, json body). A new phase adds a row here instead of quietly
# shipping an unguarded handler — the 403 suite and the "never writes an
# assignment" test both run off this list.
PERSON_SCOPED_ENDPOINTS: list[tuple[str, str, bool, dict[str, Any] | None]] = [
    ("GET", "/api/feld/assignments/{personnel_id}", False, None),
    ("POST", "/api/feld/incidents/{incident_id}/arrived", True, None),
    ("POST", "/api/feld/incidents/{incident_id}/complete", True, None),
    ("POST", "/api/feld/incidents/{incident_id}/pickup", True, {"needed": True, "note": "Zu Fuss unterwegs"}),
    ("POST", "/api/feld/incidents/{incident_id}/message", True, {"message": "Verstärkung nötig"}),
    ("GET", "/api/feld/incidents/{incident_id}/rapport", True, None),
    ("PUT", "/api/feld/incidents/{incident_id}/rapport", True, {"is_draft": True, "kurzbericht": "Keller ausgepumpt"}),
    ("POST", "/api/feld/incidents/{incident_id}/photos", True, None),
    ("DELETE", "/api/feld/incidents/{incident_id}/photos/{filename}", True, None),
    ("GET", "/api/feld/incidents/{incident_id}/photos/{filename}", True, None),
]

ENDPOINT_IDS = [f"{spec[0]} {spec[1].rsplit('/', 1)[-1]}" for spec in PERSON_SCOPED_ENDPOINTS]

# The photo DELETE is the one row with no generic happy path: authorization
# passes and there is simply no such file on a rapport nobody has touched. 404
# is exactly the answer that proves step 2 did NOT refuse, which is what the
# sweeps below are checking.
_MISSING_FILENAME = "gibt-es-nicht.jpg"


def _is_own_list(spec: tuple[str, str, bool, dict[str, Any] | None]) -> bool:
    """The person-scoped GET — "meine Einsatzstellen".

    It is the one endpoint that answers 200-with-nothing rather than 403 when the
    Ereignis holds nothing for the caller. A bound token can only ever ask about
    itself, so the answer leaks nothing — and refusing it was actively harmful:
    the phone's silent poll keeps its rows when a request fails (a cellar must
    not blank the Schadenplatz somebody is standing at), so a 403 left a crew
    looking at a Schadenplatz they no longer had access to.
    """
    return spec[1].endswith("{personnel_id}")


def _expected_ok(spec: tuple[str, str, bool, dict[str, Any] | None]) -> tuple[int, ...]:
    return (404,) if spec[1].endswith("{filename}") else (200, 204)


def _one_pixel_jpeg() -> bytes:
    """A real JPEG — photo_storage validates magic bytes and decodes with PIL."""
    from io import BytesIO

    from PIL import Image

    buffer = BytesIO()
    Image.new("RGB", (8, 8), (200, 30, 30)).save(buffer, format="JPEG")
    return buffer.getvalue()


async def _call(
    client: AsyncClient,
    spec: tuple[str, str, bool, dict[str, Any] | None],
    *,
    token: str,
    personnel_id: UUID,
    incident_id: UUID,
) -> Response:
    """Fire one parametrized endpoint, whatever its shape."""
    method, path, personnel_in_query, body = spec
    url = path.format(personnel_id=personnel_id, incident_id=incident_id, filename=_MISSING_FILENAME)
    params = {"token": token}
    if personnel_in_query:
        params["personnel_id"] = str(personnel_id)
    if method == "POST" and url.endswith("/photos"):
        # Multipart, not JSON. The 403 sweeps never get this far, but the
        # happy-path sweep does and a real image is what makes it a real test.
        return await client.request(
            method,
            url,
            params=params,
            files={"file": ("feld.jpg", _one_pixel_jpeg(), "image/jpeg")},
        )
    return await client.request(method, url, params=params, json=body)


async def _make_person(db: AsyncSession, name: str, role: str = "Feuerwehrmann") -> Personnel:
    person = Personnel(id=uuid4(), name=name, role=role, status="available")
    db.add(person)
    await db.commit()
    await db.refresh(person)
    return person


async def _make_incident(db: AsyncSession, event: Event, user: User, title: str) -> Incident:
    incident = Incident(
        id=uuid4(),
        title=title,
        type="elementarereignis",
        priority="medium",
        location_address=f"{title} 1, Oberwil",
        status="active",
        event_id=event.id,
        created_by=user.id,
    )
    db.add(incident)
    await db.commit()
    await db.refresh(incident)
    return incident


async def _assign(
    db: AsyncSession,
    incident: Incident,
    person: Personnel,
    *,
    released: bool = False,
    is_leader: bool = False,
) -> IncidentAssignment:
    assignment = IncidentAssignment(
        incident_id=incident.id,
        resource_type="personnel",
        resource_id=person.id,
        is_leader=is_leader,
        unassigned_at=datetime.now(UTC) if released else None,
    )
    db.add(assignment)
    await db.commit()
    await db.refresh(assignment)
    return assignment


@pytest.fixture(autouse=True)
def _isolate_photo_storage(tmp_path, monkeypatch):
    """Keep uploaded test photos out of the repo's `data/photos`."""
    monkeypatch.setattr(photo_storage, "photos_dir", tmp_path / "photos")


class TestGenerateLink:
    """POST /api/feld/generate-link is editor-only."""

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_requires_auth(self, client: AsyncClient, test_event: Event):
        response = await client.post(f"/api/feld/generate-link?event_id={test_event.id}")
        assert response.status_code == 401

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_editor_gets_link(self, editor_client: AsyncClient, test_event: Event):
        response = await editor_client.post(f"/api/feld/generate-link?event_id={test_event.id}")
        assert response.status_code == 200
        body = response.json()
        assert body["token"]
        assert body["link"].startswith("/feld?token=")
        assert body["qr_code_data"] == body["link"]


class TestTokenGate:
    """Step 1: only a valid `feld` token opens the door."""

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_garbage_token(self, client: AsyncClient):
        response = await client.get("/api/feld/personnel?token=not-a-token")
        assert response.status_code == 401

    @pytest.mark.asyncio
    @pytest.mark.api
    @pytest.mark.parametrize("kind", ["checkin", "viewer", "alarm"])
    async def test_other_token_types_rejected(self, client: AsyncClient, test_event: Event, kind: LinkKind):
        response = await client.get(f"/api/feld/personnel?token={generate_link_token(kind, test_event.id)}")
        assert response.status_code == 401

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_unknown_event(self, client: AsyncClient):
        # A valid poster still reports a deleted/unknown event at the context door.
        response = await client.get(f"/api/feld/context?token={generate_feld_token(uuid4())}")
        assert response.status_code == 404


class TestPersonnelList:
    """GET /api/feld/personnel — the picker, which since plan 26 IS the roster.

    It used to be "everyone with an assignment", on the grounds that handing
    somebody an empty page was worse than leaving them out. That held while the
    page could only show Schadenplätze; it stopped holding when attendance moved
    in (decision 10), because a person the Ereignis holds nothing for now gets
    "eingecheckt · noch kein Auftrag" — which answers the most common question
    in the field instead of nothing at all.

    The accepted cost is stated plainly: roster enumeration now sits behind the
    `feld` token. It is not a new class of exposure — the `checkin` token has
    always permitted exactly this — but it is two exposures behind one door, and
    the Feld-Code is what holds both.
    """

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_lists_the_roster_with_each_persons_own_counts(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        incident = await _make_incident(db_session, test_event, test_user, "Keller Wasser")
        assigned = await _make_person(db_session, "Muster Hans")
        released = await _make_person(db_session, "Frey Marc")
        await _make_person(db_session, "Nie Dabei")  # in the roster, never assigned
        await _assign(db_session, incident, assigned)
        await _assign(db_session, incident, released, released=True)

        response = await client.get(f"/api/feld/personnel?token={await feld_unlock_token(client, test_event)}")
        assert response.status_code == 200
        body = response.json()
        names = [p["name"] for p in body["personnel"]]

        # Alphabetical, and the whole roster: somebody with nothing yet is
        # exactly who needs to find their own name to check in.
        assert names == ["Frey Marc", "Muster Hans", "Nie Dabei"]
        assert body["event_id"] == str(test_event.id)
        assert body["event_name"] == test_event.name

        by_name = {p["name"]: p for p in body["personnel"]}
        assert by_name["Muster Hans"]["incident_count"] == 1
        assert by_name["Muster Hans"]["open_count"] == 1
        assert by_name["Muster Hans"]["missing_rapport_count"] == 1
        # A released person still belongs in the picker — they file afterwards.
        assert by_name["Frey Marc"]["incident_count"] == 1
        assert by_name["Frey Marc"]["open_count"] == 0
        # Nothing for them yet — and no counts pretending otherwise.
        assert by_name["Nie Dabei"]["incident_count"] == 0
        assert by_name["Nie Dabei"]["missing_rapport_count"] == 0
        assert by_name["Nie Dabei"]["checked_in"] is False

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_another_events_work_does_not_leak_into_the_counts(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        other_event = Event(id=uuid4(), name="Anderes Ereignis", training_flag=False)
        db_session.add(other_event)
        await db_session.commit()

        mine = await _make_person(db_session, "Meins Max")
        theirs = await _make_person(db_session, "Fremd Franz")
        await _assign(db_session, await _make_incident(db_session, test_event, test_user, "A"), mine)
        await _assign(db_session, await _make_incident(db_session, other_event, test_user, "B"), theirs)

        response = await client.get(f"/api/feld/personnel?token={await feld_unlock_token(client, test_event)}")
        assert response.status_code == 200
        by_name = {p["name"]: p for p in response.json()["personnel"]}

        # The roster is the brigade's, not the Ereignis' — both are listed. What
        # must NOT cross is the WORK: the counts are per Ereignis, so somebody
        # busy in another one reads as having nothing here, and the token cannot
        # be used to see what they are doing elsewhere.
        assert set(by_name) == {"Meins Max", "Fremd Franz"}
        assert by_name["Meins Max"]["incident_count"] == 1
        assert by_name["Fremd Franz"]["incident_count"] == 0


class TestAuthorizationStepTwo:
    """Step 2: only my own Schadenplätze, enforced server-side (decision 4)."""

    @pytest.mark.asyncio
    @pytest.mark.api
    @pytest.mark.parametrize("spec", PERSON_SCOPED_ENDPOINTS, ids=ENDPOINT_IDS)
    async def test_person_without_assignment_gets_403(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
        spec: tuple[str, str, bool, dict[str, Any] | None],
    ):
        # The event has work — just not for this person.
        incident = await _make_incident(db_session, test_event, test_user, "Fremde Stelle")
        await _assign(db_session, incident, await _make_person(db_session, "Muster Hans"))
        outsider = await _make_person(db_session, "Nie Dabei")

        response = await _call(
            client,
            spec,
            token=await feld_device_token(db_session, test_event.id, outsider.id),
            personnel_id=outsider.id,
            incident_id=incident.id,
        )
        if _is_own_list(spec):
            assert response.status_code == 200
            assert response.json()["assignments"] == []
        else:
            assert response.status_code == 403

    @pytest.mark.asyncio
    @pytest.mark.api
    @pytest.mark.parametrize("spec", PERSON_SCOPED_ENDPOINTS, ids=ENDPOINT_IDS)
    async def test_unknown_personnel_id_gets_403_not_404(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
        spec: tuple[str, str, bool, dict[str, Any] | None],
    ):
        # A public token must not become a way to probe which UUIDs exist.
        incident = await _make_incident(db_session, test_event, test_user, "Irgendwas")
        response = await _call(
            client,
            spec,
            token=await feld_unlock_token(client, test_event),
            personnel_id=uuid4(),
            incident_id=incident.id,
        )
        assert response.status_code == 403

    @pytest.mark.asyncio
    @pytest.mark.api
    @pytest.mark.parametrize("spec", PERSON_SCOPED_ENDPOINTS, ids=ENDPOINT_IDS)
    async def test_token_from_event_a_cannot_reach_event_b(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
        spec: tuple[str, str, bool, dict[str, Any] | None],
    ):
        event_b = Event(id=uuid4(), name="Ereignis B", training_flag=False)
        db_session.add(event_b)
        await db_session.commit()

        person = await _make_person(db_session, "Nur In B")
        incident_b = await _make_incident(db_session, event_b, test_user, "B-Stelle")
        await _assign(db_session, incident_b, person)

        response = await _call(
            client,
            spec,
            token=await feld_device_token(db_session, test_event.id, person.id),
            personnel_id=person.id,
            incident_id=incident_b.id,
        )
        if _is_own_list(spec):
            # Cross-event isolation still holds, it just reads as "nothing here"
            # instead of a refusal: the token names event A, so event B's work is
            # simply not in the answer.
            assert response.status_code == 200
            assert response.json()["assignments"] == []
        else:
            assert response.status_code == 403

    @pytest.mark.asyncio
    @pytest.mark.api
    @pytest.mark.parametrize("spec", PERSON_SCOPED_ENDPOINTS, ids=ENDPOINT_IDS)
    async def test_incident_i_am_not_on_gets_403(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
        spec: tuple[str, str, bool, dict[str, Any] | None],
    ):
        # Assigned somewhere in this event, but not to THIS Schadenplatz. Step 2
        # is per incident, not per event — a valid person is not a valid caller.
        mine = await _make_incident(db_session, test_event, test_user, "Meine Stelle")
        theirs = await _make_incident(db_session, test_event, test_user, "Fremde Stelle")
        person = await _make_person(db_session, "Muster Hans")
        await _assign(db_session, mine, person)
        await _assign(db_session, theirs, await _make_person(db_session, "Frey Marc"))

        response = await _call(
            client,
            spec,
            token=await feld_device_token(db_session, test_event.id, person.id),
            personnel_id=person.id,
            incident_id=theirs.id,
        )
        # The person-scoped GET legitimately succeeds (it is not incident-scoped);
        # every incident-scoped write must refuse.
        expected = 200 if spec[1].endswith("{personnel_id}") else 403
        assert response.status_code == expected

    @pytest.mark.asyncio
    @pytest.mark.api
    @pytest.mark.parametrize("spec", PERSON_SCOPED_ENDPOINTS, ids=ENDPOINT_IDS)
    async def test_released_assignment_still_permits_everything(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
        spec: tuple[str, str, bool, dict[str, Any] | None],
    ):
        # The crew files AFTER being released — requiring an active assignment
        # would lock out exactly the moment the page is for. This has to hold for
        # every action, not just the read.
        incident = await _make_incident(db_session, test_event, test_user, "Schon Weg")
        person = await _make_person(db_session, "Spaet Filer")
        await _assign(db_session, incident, person, released=True)

        response = await _call(
            client,
            spec,
            token=await feld_device_token(db_session, test_event.id, person.id),
            personnel_id=person.id,
            incident_id=incident.id,
        )
        assert response.status_code in _expected_ok(spec)

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_released_assignment_is_listed(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        incident = await _make_incident(db_session, test_event, test_user, "Schon Weg")
        person = await _make_person(db_session, "Spaet Filer")
        await _assign(db_session, incident, person, released=True)

        response = await client.get(
            f"/api/feld/assignments/{person.id}?token={await feld_device_token(db_session, test_event.id, person.id)}"
        )
        assert response.status_code == 200
        rows = response.json()["assignments"]
        assert [r["incident_id"] for r in rows] == [str(incident.id)]
        assert rows[0]["is_active_assignment"] is False


class TestPersonBoundToken:
    """A token minted for one person may only ever act as that person.

    The shared poster QR and the Einsatzzettel slip are unbound — they are
    printed before it is known who drives — and those keep working exactly as
    before. A bound token is the stricter variant: same endpoints, but the
    `personnel_id` in the URL is no longer the caller's to choose.
    """

    @pytest.mark.asyncio
    @pytest.mark.api
    @pytest.mark.parametrize("spec", PERSON_SCOPED_ENDPOINTS, ids=ENDPOINT_IDS)
    async def test_bound_token_cannot_act_as_another_person(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
        spec: tuple[str, str, bool, dict[str, Any] | None],
    ):
        """Person A's link on person B's Schadenplatz: 403, on every endpoint.

        Both are properly assigned in the event, so the assignment check alone
        would let this through — this is the binding, and nothing else.
        """
        theirs = await _make_incident(db_session, test_event, test_user, "Fremde Stelle")
        person_b = await _make_person(db_session, "Frey Marc")
        await _assign(db_session, theirs, person_b)
        mine = await _make_incident(db_session, test_event, test_user, "Meine Stelle")
        person_a = await _make_person(db_session, "Muster Hans")
        await _assign(db_session, mine, person_a)

        response = await _call(
            client,
            spec,
            token=await feld_device_token(db_session, test_event.id, person_a.id),
            personnel_id=person_b.id,
            incident_id=theirs.id,
        )
        assert response.status_code == 403

    @pytest.mark.asyncio
    @pytest.mark.api
    @pytest.mark.parametrize("spec", PERSON_SCOPED_ENDPOINTS, ids=ENDPOINT_IDS)
    async def test_bound_token_still_works_for_its_own_person(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
        spec: tuple[str, str, bool, dict[str, Any] | None],
    ):
        incident = await _make_incident(db_session, test_event, test_user, "Meine Stelle")
        person = await _make_person(db_session, "Muster Hans")
        await _assign(db_session, incident, person)

        response = await _call(
            client,
            spec,
            token=await feld_device_token(db_session, test_event.id, person.id),
            personnel_id=person.id,
            incident_id=incident.id,
        )
        assert response.status_code in _expected_ok(spec), (spec, response.text)

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_a_bare_link_token_can_no_longer_act_as_anybody(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        """The trade plan 26 made, pinned in the direction it now runs.

        This test used to assert the opposite — that a poster link kept working
        as every crew in the event — and it was written to fail loudly if that
        was ever traded away rather than lost on a quiet Sunday. It has now been
        traded away **deliberately** (decisions 13 and 18): a link on its own is
        the right to be asked for the Feld-Code and nothing more.

        What that buys: a forwarded WhatsApp link, or an Einsatzzettel left in a
        vehicle for three weeks, stops being a working credential for the board.
        What it costs: everyone types four digits once per device, and the
        printed poster must carry the code next to the QR or it strands people.
        """
        mine = await _make_incident(db_session, test_event, test_user, "Meine Stelle")
        person = await _make_person(db_session, "Muster Hans")
        await _assign(db_session, mine, person)

        link_token = generate_feld_token(test_event.id)

        # Not even the picker, which is what the code buys you first.
        picker = await client.get(f"/api/feld/personnel?token={link_token}")
        assert picker.status_code == 403

        # And certainly not somebody's Schadenplätze.
        response = await client.get(f"/api/feld/assignments/{person.id}?token={link_token}")
        assert response.status_code == 403


class TestAssignments:
    """GET /api/feld/assignments/{personnel_id} — "meine Einsatzstellen"."""

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_only_my_incidents(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        mine = await _make_incident(db_session, test_event, test_user, "Meine Stelle")
        theirs = await _make_incident(db_session, test_event, test_user, "Fremde Stelle")
        person = await _make_person(db_session, "Muster Hans")
        other = await _make_person(db_session, "Frey Marc")
        await _assign(db_session, mine, person)
        await _assign(db_session, theirs, other)

        response = await client.get(
            f"/api/feld/assignments/{person.id}?token={await feld_device_token(db_session, test_event.id, person.id)}"
        )
        assert response.status_code == 200
        body = response.json()
        assert body["personnel_name"] == "Muster Hans"
        assert body["event_name"] == test_event.name
        assert [r["incident_id"] for r in body["assignments"]] == [str(mine.id)]

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_carries_when_the_ereignis_started(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        # The header says «Ereignis · Sa 14.11.»: the date is the Ereignis' own,
        # not the phone's today, so a night past midnight keeps its date.
        incident = await _make_incident(db_session, test_event, test_user, "Meine Stelle")
        person = await _make_person(db_session, "Muster Hans")
        await _assign(db_session, incident, person)

        response = await client.get(
            f"/api/feld/assignments/{person.id}?token={await feld_device_token(db_session, test_event.id, person.id)}"
        )
        assert response.status_code == 200
        started = datetime.fromisoformat(response.json()["event_started_at"])
        assert started == test_event.created_at

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_row_carries_the_incident_number_and_priority(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        # The phone puts «14» and the priority mark before the address, like the
        # board card, the map and the wall (D3) – both come from the server.
        incident = await _make_incident(db_session, test_event, test_user, "Meine Stelle")
        incident.priority = "high"
        await db_session.commit()
        await db_session.refresh(incident)
        person = await _make_person(db_session, "Muster Hans")
        await _assign(db_session, incident, person)

        response = await client.get(
            f"/api/feld/assignments/{person.id}?token={await feld_device_token(db_session, test_event.id, person.id)}"
        )
        assert response.status_code == 200
        row = response.json()["assignments"][0]
        assert incident.number is not None
        assert row["number"] == incident.number
        assert row["priority"] == "high"

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_location_display_is_computed_server_side(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        # The row ships the home-city-stripped label, so the crew's phone paints
        # the final address on first render instead of the long one first and the
        # short one once its settings have loaded.
        db_session.add(Setting(key="home_city", value="Oberwil"))
        incident = await _make_incident(db_session, test_event, test_user, "Meine Stelle")
        person = await _make_person(db_session, "Muster Hans")
        await _assign(db_session, incident, person)

        response = await client.get(
            f"/api/feld/assignments/{person.id}?token={await feld_device_token(db_session, test_event.id, person.id)}"
        )
        assert response.status_code == 200
        row = response.json()["assignments"][0]
        assert row["location_address"] == "Meine Stelle 1, Oberwil"
        assert row["location_display"] == "Meine Stelle 1"

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_einsatzleiter_is_named_per_incident(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        # Decision 22: the EL is briefed before the form opens, and `is_leader`
        # belongs to ONE assignment — one incident's leader must never leak into
        # another incident's row.
        with_leader = await _make_incident(db_session, test_event, test_user, "Mit EL")
        without_leader = await _make_incident(db_session, test_event, test_user, "Ohne EL")
        person = await _make_person(db_session, "Muster Hans")
        leader = await _make_person(db_session, "Chef Karl", role="Offizier")
        await _assign(db_session, with_leader, person)
        await _assign(db_session, with_leader, leader, is_leader=True)
        await _assign(db_session, without_leader, person)

        response = await client.get(
            f"/api/feld/assignments/{person.id}?token={await feld_device_token(db_session, test_event.id, person.id)}"
        )
        assert response.status_code == 200
        rows = {r["incident_id"]: r for r in response.json()["assignments"]}
        assert rows[str(with_leader.id)]["leader_name"] == "Chef Karl"
        assert rows[str(with_leader.id)]["leader_personnel_id"] == str(leader.id)
        assert rows[str(without_leader.id)]["leader_name"] is None
        assert rows[str(without_leader.id)]["leader_personnel_id"] is None

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_completed_incident_still_names_its_einsatzleiter(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        # The value case of decision 22. Completing an incident releases the crew
        # and clears `is_leader` from every row, so a finished Schadenplatz — the
        # only kind a crew opens to file a rapport — would read "kein EL erfasst"
        # for everybody. `Incident.leader_personnel_id` is what keeps the answer
        # (decision 29).
        incident = await _make_incident(db_session, test_event, test_user, "Fertig")
        incident.status = "complete"
        person = await _make_person(db_session, "Muster Hans")
        leader = await _make_person(db_session, "Chef Karl", role="Offizier")
        incident.leader_personnel_id = leader.id
        await _assign(db_session, incident, person, released=True)
        await _assign(db_session, incident, leader, released=True)
        await db_session.commit()

        response = await client.get(
            f"/api/feld/assignments/{person.id}?token={await feld_device_token(db_session, test_event.id, person.id)}"
        )
        assert response.status_code == 200
        row = response.json()["assignments"][0]
        assert row["incident_id"] == str(incident.id)
        assert row["leader_name"] == "Chef Karl"
        assert row["leader_personnel_id"] == str(leader.id)

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_active_flag_wins_over_the_recorded_leader(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        # Order matters: a running incident whose leader has changed since the
        # last stamp must show the person actually leading it now.
        incident = await _make_incident(db_session, test_event, test_user, "Läuft noch")
        old = await _make_person(db_session, "Alt Anton", role="Offizier")
        now_leading = await _make_person(db_session, "Neu Nadia", role="Offizier")
        incident.leader_personnel_id = old.id
        await _assign(db_session, incident, old, released=True)
        await _assign(db_session, incident, now_leading, is_leader=True)
        await db_session.commit()

        response = await client.get(
            f"/api/feld/assignments/{old.id}?token={await feld_device_token(db_session, test_event.id, old.id)}"
        )
        row = response.json()["assignments"][0]
        assert row["leader_name"] == "Neu Nadia"

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_viewer_is_the_leader(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        incident = await _make_incident(db_session, test_event, test_user, "Ich bin EL")
        person = await _make_person(db_session, "Muster Hans", role="Offizier")
        await _assign(db_session, incident, person, is_leader=True)

        response = await client.get(
            f"/api/feld/assignments/{person.id}?token={await feld_device_token(db_session, test_event.id, person.id)}"
        )
        row = response.json()["assignments"][0]
        assert row["leader_personnel_id"] == str(person.id)

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_rapport_state_and_timestamps(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        none_yet = await _make_incident(db_session, test_event, test_user, "Nichts")
        draft = await _make_incident(db_session, test_event, test_user, "Entwurf")
        submitted = await _make_incident(db_session, test_event, test_user, "Erfasst")
        person = await _make_person(db_session, "Muster Hans")
        for incident in (none_yet, draft, submitted):
            await _assign(db_session, incident, person)

        arrived = datetime(2026, 8, 8, 14, 32, tzinfo=UTC)
        db_session.add(SchadenplatzReport(incident_id=draft.id, is_draft=True, arrived_at=arrived))
        db_session.add(SchadenplatzReport(incident_id=submitted.id, is_draft=False))
        submitted.field_complete_reported_at = datetime(2026, 8, 8, 15, 0, tzinfo=UTC)
        await db_session.commit()

        response = await client.get(
            f"/api/feld/assignments/{person.id}?token={await feld_device_token(db_session, test_event.id, person.id)}"
        )
        assert response.status_code == 200
        rows = {r["incident_id"]: r for r in response.json()["assignments"]}
        assert rows[str(none_yet.id)]["rapport_state"] == "none"
        assert rows[str(draft.id)]["rapport_state"] == "draft"
        assert rows[str(submitted.id)]["rapport_state"] == "submitted"
        assert rows[str(draft.id)]["arrived_at"] is not None
        assert rows[str(none_yet.id)]["arrived_at"] is None
        assert rows[str(submitted.id)]["field_complete_reported_at"] is not None

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_deleted_incidents_are_hidden(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        incident = await _make_incident(db_session, test_event, test_user, "Geloescht")
        alive = await _make_incident(db_session, test_event, test_user, "Aktiv")
        person = await _make_person(db_session, "Muster Hans")
        await _assign(db_session, incident, person)
        await _assign(db_session, alive, person)
        incident.deleted_at = datetime.now(UTC)
        await db_session.commit()

        response = await client.get(
            f"/api/feld/assignments/{person.id}?token={await feld_device_token(db_session, test_event.id, person.id)}"
        )
        assert [r["incident_id"] for r in response.json()["assignments"]] == [str(alive.id)]


class TestBriefing:
    """The row carries what the board knows about the Schadenplatz (§18.22).

    Through the ordinary two-step door and nothing else: the briefing is built
    from the SAME rows the list already returns, so it cannot become a way
    around "visibility is only mine".
    """

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_meldung_resources_and_reko_come_back_on_the_row(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        from app.models import RekoReport

        incident = await _make_incident(db_session, test_event, test_user, "Keller Wasser")
        incident.description = "Wasser im Keller"
        incident.contact = "A. Bürgin"
        incident.contact_phone = "079 000 00 00"
        person = await _make_person(db_session, "Muster Hans")
        scout = await _make_person(db_session, "Frey Marc", role="Offizier")
        await _assign(db_session, incident, person)
        vehicle = Vehicle(id=uuid4(), name="TLF 1", type="TLF", status="available")
        material = Material(id=uuid4(), name="Tauchpumpe", type="Sonstiges", location="Depot", status="available")
        db_session.add_all([vehicle, material])
        await db_session.commit()
        db_session.add_all(
            [
                IncidentAssignment(incident_id=incident.id, resource_type="vehicle", resource_id=vehicle.id),
                IncidentAssignment(incident_id=incident.id, resource_type="material", resource_id=material.id),
                RekoReport(
                    incident_id=incident.id,
                    token="t",
                    is_draft=False,
                    summary_text="Keller 20 cm unter Wasser.",
                    dangers_json={"electrical": True},
                    submitted_by_personnel_id=scout.id,
                ),
            ]
        )
        await db_session.commit()

        response = await client.get(
            f"/api/feld/assignments/{person.id}?token={await feld_device_token(db_session, test_event.id, person.id)}"
        )
        assert response.status_code == 200
        row = response.json()["assignments"][0]
        assert row["description"] == "Wasser im Keller"
        assert row["contact"] == "A. Bürgin"
        assert row["contact_phone"] == "079 000 00 00"
        assert row["crew"] == ["Muster Hans"]
        # Each vehicle line names its driver (None when the KP has not set one),
        # whether it stays at the address, and whether it belongs to the Auftrag
        # — the three facts a crew asks about a vehicle on their slip. This one
        # is booked on the Schadenplatz itself, so it does not travel.
        assert row["vehicles"] == [{"name": "TLF 1", "driver": None, "stays": False, "via_auftrag": False}]
        assert row["materials"] == [{"name": "Tauchpumpe", "count": 1, "location": "Depot"}]
        assert row["reko"]["summary"] == "Keller 20 cm unter Wasser."
        assert row["reko"]["dangers"] == ["electrical"]
        assert row["reko"]["submitted_by_name"] == "Frey Marc"

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_a_routes_vehicle_says_it_belongs_to_the_route(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        # «Kommt das TLF mit?» — the question a crew asks about a vehicle on
        # their slip, and the one `/feld` could not answer: a route's vehicle
        # and a Schadenplatz's rendered identically, so a TLF that follows the
        # squad to the next stop looked like it belonged to this address.
        from app.models import IncidentGroup, IncidentGroupAssignment

        incident = await _make_incident(db_session, test_event, test_user, "Sturmholz 1")
        person = await _make_person(db_session, "Muster Hans")
        await _assign(db_session, incident, person)
        group = IncidentGroup(event_id=test_event.id, name="Sturmholz Nord", position=0)
        vehicle = Vehicle(id=uuid4(), name="TLF 2", type="TLF", status="available")
        db_session.add_all([group, vehicle])
        await db_session.commit()
        incident.group_id = group.id
        incident.group_position = 0
        db_session.add(
            IncidentGroupAssignment(
                incident_group_id=group.id,
                resource_type="vehicle",
                resource_id=vehicle.id,
                # Set on the row — and deliberately NOT reported. An Auftrag has
                # no driver-stay toggle, so this column is a copy no operator can
                # correct; answering «bleibt» / «fährt zurück» off it would be the
                # board deciding something nobody decided. `stays` stays None.
                driver_stay=True,
            )
        )
        await db_session.commit()

        response = await client.get(
            f"/api/feld/assignments/{person.id}?token={await feld_device_token(db_session, test_event.id, person.id)}"
        )
        row = response.json()["assignments"][0]
        assert row["vehicles"] == [{"name": "TLF 2", "driver": None, "stays": None, "via_auftrag": True}]

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_a_bare_schadenplatz_carries_empty_lists_not_nulls(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        incident = await _make_incident(db_session, test_event, test_user, "Nur eine Adresse")
        person = await _make_person(db_session, "Muster Hans")
        await _assign(db_session, incident, person)

        response = await client.get(
            f"/api/feld/assignments/{person.id}?token={await feld_device_token(db_session, test_event.id, person.id)}"
        )
        row = response.json()["assignments"][0]
        assert row["crew"] == ["Muster Hans"]
        assert row["vehicles"] == []
        assert row["materials"] == []
        assert row["reko"] is None
        assert row["description"] is None


class TestNeverWritesAssignments:
    """The boundary decisions 17 and 18 rest on.

    `/feld` never writes an ``incident_assignments`` row — that is what keeps
    this surface out of the board's conflict model. Asserted directly rather
    than left to review, because it is exactly the kind of thing a later
    convenience change breaks silently.
    """

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_no_endpoint_touches_incident_assignments(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        incident = await _make_incident(db_session, test_event, test_user, "Unberuehrt")
        person = await _make_person(db_session, "Muster Hans")
        assignment = await _assign(db_session, incident, person, is_leader=True)
        before = (assignment.id, assignment.assigned_at, assignment.unassigned_at, assignment.is_leader)

        token = await feld_device_token(db_session, test_event.id, person.id)
        picker_token = await feld_unlock_token(client, test_event)
        assert (await client.get(f"/api/feld/personnel?token={picker_token}")).status_code == 200
        for spec in PERSON_SCOPED_ENDPOINTS:
            response = await _call(client, spec, token=token, personnel_id=person.id, incident_id=incident.id)
            assert response.status_code in _expected_ok(spec), (spec, response.text)
        # Clearing the pickup again, so the "cleared" branch is covered too.
        assert (
            await client.post(
                f"/api/feld/incidents/{incident.id}/pickup",
                params={"token": token, "personnel_id": str(person.id)},
                json={"needed": False},
            )
        ).status_code == 200

        rows = (await db_session.execute(select(IncidentAssignment))).scalars().all()
        assert len(rows) == 1
        assert (rows[0].id, rows[0].assigned_at, rows[0].unassigned_at, rows[0].is_leader) == before


class TestArrived:
    """POST /api/feld/incidents/{id}/arrived."""

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_creates_the_report_row_and_stamps_arrival(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        incident = await _make_incident(db_session, test_event, test_user, "Keller Wasser")
        person = await _make_person(db_session, "Muster Hans")
        await _assign(db_session, incident, person)

        response = await client.post(
            f"/api/feld/incidents/{incident.id}/arrived",
            params={
                "token": await feld_device_token(db_session, test_event.id, person.id),
                "personnel_id": str(person.id),
            },
        )
        assert response.status_code == 200
        assert response.json()["arrived_at"] is not None
        assert response.json()["arrived_by_personnel_id"] == str(person.id)
        assert response.json()["arrived_in_kp"] is False

        report = (
            await db_session.execute(select(SchadenplatzReport).where(SchadenplatzReport.incident_id == incident.id))
        ).scalar_one()
        assert report.arrived_at is not None
        # A row appears the moment somebody taps "Angekommen" — before any form
        # exists — so its default state must be "not yet filed".
        assert report.is_draft is True
        assert report.created_by_personnel_id == person.id
        assert report.created_by_user_id is None

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_is_idempotent(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        # A crew re-opening the page and hitting the big button again must not
        # move a timestamp the KP has already acted on.
        incident = await _make_incident(db_session, test_event, test_user, "Keller Wasser")
        person = await _make_person(db_session, "Muster Hans")
        await _assign(db_session, incident, person)
        params = {
            "token": await feld_device_token(db_session, test_event.id, person.id),
            "personnel_id": str(person.id),
        }

        first = await client.post(f"/api/feld/incidents/{incident.id}/arrived", params=params)
        second = await client.post(f"/api/feld/incidents/{incident.id}/arrived", params=params)
        assert first.status_code == second.status_code == 200
        assert first.json()["arrived_at"] == second.json()["arrived_at"]

        reports = (await db_session.execute(select(SchadenplatzReport))).scalars().all()
        assert len(reports) == 1
        notifications = (
            (await db_session.execute(select(Notification).where(Notification.type == "field_arrived"))).scalars().all()
        )
        assert len(notifications) == 1


class TestFieldComplete:
    """POST /api/feld/incidents/{id}/complete."""

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_stamps_both_columns_and_moves_the_card_to_returning(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        # Since sweep 27 §P3.3 the field tap moves the card itself: BEENDET /
        # RÜCKFAHRT is the state the crew just described. `complete` stays the
        # operator's alone — that boundary is pinned in
        # tests/test_crud/test_feld_auto_move.py.
        incident = await _make_incident(db_session, test_event, test_user, "Sturmschaden")
        person = await _make_person(db_session, "Muster Hans")
        await _assign(db_session, incident, person)
        assert incident.status == "active"

        response = await client.post(
            f"/api/feld/incidents/{incident.id}/complete",
            params={
                "token": await feld_device_token(db_session, test_event.id, person.id),
                "personnel_id": str(person.id),
            },
        )
        assert response.status_code == 200

        await db_session.refresh(incident)
        assert incident.field_complete_reported_at is not None
        assert incident.field_complete_reported_by == person.id
        assert incident.status == "returning"

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_notifies_once(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        incident = await _make_incident(db_session, test_event, test_user, "Sturmschaden")
        person = await _make_person(db_session, "Muster Hans")
        await _assign(db_session, incident, person)
        params = {
            "token": await feld_device_token(db_session, test_event.id, person.id),
            "personnel_id": str(person.id),
        }

        await client.post(f"/api/feld/incidents/{incident.id}/complete", params=params)
        await client.post(f"/api/feld/incidents/{incident.id}/complete", params=params)

        rows = (
            (await db_session.execute(select(Notification).where(Notification.type == "field_complete")))
            .scalars()
            .all()
        )
        assert len(rows) == 1


class TestPickup:
    """POST /api/feld/incidents/{id}/pickup — decision 24."""

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_set_and_clear(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        incident = await _make_incident(db_session, test_event, test_user, "Zu Fuss")
        person = await _make_person(db_session, "Muster Hans")
        await _assign(db_session, incident, person)
        params = {
            "token": await feld_device_token(db_session, test_event.id, person.id),
            "personnel_id": str(person.id),
        }

        response = await client.post(
            f"/api/feld/incidents/{incident.id}/pickup",
            params=params,
            json={"needed": True, "note": "3 Personen, Ecke Hauptstrasse"},
        )
        assert response.status_code == 200
        body = response.json()
        assert body["pickup_needed"] is True
        assert body["pickup_note"] == "3 Personen, Ecke Hauptstrasse"
        assert body["pickup_requested_at"] is not None
        assert body["pickup_requested_by"] == str(person.id)

        # The only warning of the five: a waiting crew is time-critical.
        warning = (
            (await db_session.execute(select(Notification).where(Notification.type == "field_pickup"))).scalars().all()
        )
        assert [n.severity for n in warning] == ["warning"]

        cleared = await client.post(f"/api/feld/incidents/{incident.id}/pickup", params=params, json={"needed": False})
        assert cleared.status_code == 200
        assert cleared.json()["pickup_needed"] is False
        assert cleared.json()["pickup_note"] is None
        assert cleared.json()["pickup_requested_at"] is None
        assert cleared.json()["pickup_requested_by"] is None

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_waiting_time_survives_a_note_edit(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        # At 02:00 the operationally decisive fact is how long they have been
        # waiting, so amending the note must not restart the clock.
        incident = await _make_incident(db_session, test_event, test_user, "Zu Fuss")
        person = await _make_person(db_session, "Muster Hans")
        await _assign(db_session, incident, person)
        params = {
            "token": await feld_device_token(db_session, test_event.id, person.id),
            "personnel_id": str(person.id),
        }

        first = await client.post(
            f"/api/feld/incidents/{incident.id}/pickup", params=params, json={"needed": True, "note": "2 Personen"}
        )
        second = await client.post(
            f"/api/feld/incidents/{incident.id}/pickup", params=params, json={"needed": True, "note": "3 Personen"}
        )
        assert first.json()["pickup_requested_at"] == second.json()["pickup_requested_at"]
        assert second.json()["pickup_note"] == "3 Personen"


class TestFieldMessage:
    """POST /api/feld/incidents/{id}/message — bell AND Journal."""

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_creates_notification_and_audit_entry(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        incident = await _make_incident(db_session, test_event, test_user, "Keller Wasser")
        person = await _make_person(db_session, "Muster Hans")
        await _assign(db_session, incident, person)

        response = await client.post(
            f"/api/feld/incidents/{incident.id}/message",
            params={
                "token": await feld_device_token(db_session, test_event.id, person.id),
                "personnel_id": str(person.id),
            },
            json={"message": "Verstärkung nötig"},
        )
        assert response.status_code == 204

        notification = (
            (await db_session.execute(select(Notification).where(Notification.type == "field_message"))).scalars().one()
        )
        assert "Verstärkung nötig" in notification.message
        assert "Muster Hans" in notification.message
        assert notification.severity == "info"
        assert notification.incident_id == incident.id

        # The audit entry is how it survives into the Journal after somebody
        # dismisses the bell.
        entry = (
            (await db_session.execute(select(AuditLog).where(AuditLog.action_type == "field_message"))).scalars().one()
        )
        assert entry.resource_id == incident.id
        assert entry.changes_json is not None
        assert entry.changes_json["message"] == "Verstärkung nötig"
        # A field message has no User: the personnel row is the author.
        assert entry.user_id is None

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_messages_come_back_on_the_incident_timeline(
        self,
        editor_client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        """The bell is dismissible; the incident's own Verlauf is not.

        This is the round-trip that makes a Freitext-Meldung reviewable at all:
        the crew radios it in, and hours later somebody opens the incident and
        reads what was said, in order, with a name on it.
        """
        incident = await _make_incident(db_session, test_event, test_user, "Keller Wasser")
        person = await _make_person(db_session, "Muster Hans")
        await _assign(db_session, incident, person)
        params = {
            "token": await feld_device_token(db_session, test_event.id, person.id),
            "personnel_id": str(person.id),
        }

        for text in ("Pumpe läuft", "Wasser steigt weiter"):
            assert (
                await editor_client.post(
                    f"/api/feld/incidents/{incident.id}/message", params=params, json={"message": text}
                )
            ).status_code == 204

        response = await editor_client.get(f"/api/incidents/{incident.id}/timeline")
        assert response.status_code == 200
        messages = [e for e in response.json()["events"] if e["event_type"] == "field_message"]

        # Both survive: two messages seconds apart are two messages, never one
        # deduplicated event.
        assert [m["message"] for m in messages] == ["Wasser steigt weiter", "Pumpe läuft"]
        assert {m["actor_name"] for m in messages} == {"Muster Hans"}
        assert {m["source"] for m in messages} == {"feld"}

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_empty_message_is_rejected(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        incident = await _make_incident(db_session, test_event, test_user, "Keller Wasser")
        person = await _make_person(db_session, "Muster Hans")
        await _assign(db_session, incident, person)

        response = await client.post(
            f"/api/feld/incidents/{incident.id}/message",
            params={
                "token": await feld_device_token(db_session, test_event.id, person.id),
                "personnel_id": str(person.id),
            },
            json={"message": ""},
        )
        assert response.status_code == 422


class TestMessageChips:
    """The station-configurable chips ride along on "meine Einsatzstellen"."""

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_defaults_are_served(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        incident = await _make_incident(db_session, test_event, test_user, "Keller Wasser")
        person = await _make_person(db_session, "Muster Hans")
        await _assign(db_session, incident, person)

        response = await client.get(
            f"/api/feld/assignments/{person.id}?token={await feld_device_token(db_session, test_event.id, person.id)}"
        )
        assert response.status_code == 200
        chips = response.json()["message_chips"]
        # Station config, not i18n (decision 20).
        assert "fertig in ~30 Min" in chips
        assert "" not in chips
        # «Verstärkung nötig» / «Material nötig» are structured buttons since R13.
        assert "Verstärkung nötig" not in chips


class TestRapport:
    """GET/PUT /api/feld/incidents/{id}/rapport — the paper replacement."""

    async def _setup(
        self,
        db: AsyncSession,
        event: Event,
        user: User,
    ) -> tuple[Incident, Personnel, str]:
        incident = await _make_incident(db, event, user, "Keller Wasser")
        person = await _make_person(db, "Muster Hans")
        await _assign(db, incident, person)
        return incident, person, await feld_device_token(db, event.id, person.id)

    async def _material(self, db: AsyncSession, name: str, *, consumable: bool = False) -> Material:
        material = Material(
            id=uuid4(),
            name=name,
            type="Sonstiges",
            location="Depot",
            status="available",
            consumable=consumable,
        )
        db.add(material)
        await db.commit()
        await db.refresh(material)
        return material

    async def _vehicle(self, db: AsyncSession, name: str) -> Vehicle:
        vehicle = Vehicle(id=uuid4(), name=name, type="TLF", status="available")
        db.add(vehicle)
        await db.commit()
        await db.refresh(vehicle)
        return vehicle

    async def _assign_vehicle(self, db: AsyncSession, incident: Incident, name: str) -> Vehicle:
        vehicle = await self._vehicle(db, name)
        db.add(
            IncidentAssignment(
                incident_id=incident.id,
                resource_type="vehicle",
                resource_id=vehicle.id,
            )
        )
        await db.commit()
        return vehicle

    async def _assign_material(self, db: AsyncSession, incident: Incident, material: Material) -> IncidentAssignment:
        assignment = IncidentAssignment(
            incident_id=incident.id,
            resource_type="material",
            resource_id=material.id,
        )
        db.add(assignment)
        await db.commit()
        await db.refresh(assignment)
        return assignment

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_get_prefills_without_writing_a_row(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        incident, person, token = await self._setup(db_session, test_event, test_user)

        response = await client.get(
            f"/api/feld/incidents/{incident.id}/rapport",
            params={"token": token, "personnel_id": str(person.id)},
        )
        assert response.status_code == 200
        body = response.json()
        assert body["exists"] is False
        assert body["prefill"]["location_address"] == incident.location_address
        # A GET that computes and does not write: "kein Rapport" has to keep
        # meaning something after somebody looked at the form.
        assert (await db_session.execute(select(SchadenplatzReport))).scalars().all() == []

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_put_twice_creates_one_row_not_two(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        # UNIQUE(incident_id) plus the upsert path. Two crews on one
        # Schadenplatz amend the same report; they never file competing ones.
        incident, person, token = await self._setup(db_session, test_event, test_user)
        params = {"token": token, "personnel_id": str(person.id)}

        first = await client.put(
            f"/api/feld/incidents/{incident.id}/rapport",
            params=params,
            json={"is_draft": True, "kurzbericht": "Keller ausgepumpt"},
        )
        assert first.status_code == 200
        second = await client.put(
            f"/api/feld/incidents/{incident.id}/rapport",
            params=params,
            json={"is_draft": True, "handed_over_to": "Hauswart"},
        )
        assert second.status_code == 200

        rows = (await db_session.execute(select(SchadenplatzReport))).scalars().all()
        assert len(rows) == 1
        # And a partial autosave does not blank what the previous one wrote.
        assert rows[0].kurzbericht == "Keller ausgepumpt"
        assert rows[0].handed_over_to == "Hauswart"

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_submit_freezes_the_cost_snapshot_against_later_board_edits(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        # Decision 6, and the whole reason the snapshot exists: a later board
        # edit cannot silently change a filed rapport.
        incident, person, token = await self._setup(db_session, test_event, test_user)
        params = {"token": token, "personnel_id": str(person.id)}

        response = await client.put(
            f"/api/feld/incidents/{incident.id}/rapport",
            params=params,
            json={"is_draft": False, "kurzbericht": "Keller ausgepumpt"},
        )
        assert response.status_code == 200
        body = response.json()
        assert body["is_draft"] is False
        assert body["submitted_at"] is not None
        snapshot = body["cost_snapshot_json"]
        assert [entry["name"] for entry in snapshot] == ["Muster Hans"]
        assert body["personnel_count"] == 1

        # The KP adds two more people afterwards.
        for name in ("Frey Marc", "Meier Anna"):
            extra = await _make_person(db_session, name)
            await _assign(db_session, incident, extra)

        after = await client.get(f"/api/feld/incidents/{incident.id}/rapport", params=params)
        assert after.status_code == 200
        assert after.json()["cost_snapshot_json"] == snapshot
        assert after.json()["personnel_count"] == 1
        # The board's own count moved; the filed number did not.
        assert after.json()["prefill"]["board_personnel_count"] == 3

        # A `rapport_submitted` bell entry, once.
        notifications = (
            (await db_session.execute(select(Notification).where(Notification.type == "rapport_submitted")))
            .scalars()
            .all()
        )
        assert len(notifications) == 1

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_a_corrected_count_is_marked_and_an_unchanged_one_is_not(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        # The divergence is itself information: it says the board was behind
        # reality. An agreeing number must not carry the marker, or the export's
        # "korrigiert" flag stops being a signal.
        incident, person, token = await self._setup(db_session, test_event, test_user)
        params = {"token": token, "personnel_id": str(person.id)}

        corrected = await client.put(
            f"/api/feld/incidents/{incident.id}/rapport",
            params=params,
            json={"is_draft": True, "personnel_count": 6},
        )
        assert corrected.status_code == 200
        assert corrected.json()["personnel_count_corrected"] is True

        agreeing = await client.put(
            f"/api/feld/incidents/{incident.id}/rapport",
            params=params,
            json={"is_draft": True, "personnel_count": 1},
        )
        assert agreeing.json()["personnel_count_corrected"] is False

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_the_material_checklist_round_trips_and_obeys_the_consumable_rule(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        incident, person, token = await self._setup(db_session, test_event, test_user)
        params = {"token": token, "personnel_id": str(person.id)}
        pump = await self._material(db_session, "Tauchpumpe TP-4")
        foam = await self._material(db_session, "Ölbindemittel", consumable=True)
        pump_assignment = await self._assign_material(db_session, incident, pump)
        foam_assignment = await self._assign_material(db_session, incident, foam)

        response = await client.put(
            f"/api/feld/incidents/{incident.id}/rapport",
            params=params,
            json={
                "is_draft": True,
                "materials": [
                    {"assignment_id": str(pump_assignment.id), "used": True, "left_on_site": True},
                    # A consumable that was used is gone — it can never be left
                    # on site, even when the payload says so (decision 26).
                    {"assignment_id": str(foam_assignment.id), "used": True, "left_on_site": True},
                ],
            },
        )
        assert response.status_code == 200
        rows = {row["name"]: row for row in response.json()["materials"]}
        assert rows["Tauchpumpe TP-4"]["left_on_site"] is True
        assert rows["Ölbindemittel"]["consumable"] is True
        assert rows["Ölbindemittel"]["left_on_site"] is False

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_the_crew_list_confirms_the_aufgebotenen_and_round_trips(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        # §18.36, the vehicle argument applied to people: the crew confirms WHO,
        # not how many. A ROW belongs to whoever the board sent to this
        # Schadenplatz — being checked in says somebody turned out tonight, not
        # that they stood at this address, and on a storm night the Appell is
        # half the brigade. Both corrections stay possible: somebody who went
        # home is unticked, somebody who came along unplanned is added from the
        # candidates.
        incident, person, token = await self._setup(db_session, test_event, test_user)
        params = {"token": token, "personnel_id": str(person.id)}
        # Checked in at the Ereignis but not on this Schadenplatz.
        walked_in = await _make_person(db_session, "Koch René")
        db_session.add(EventAttendance(event_id=test_event.id, personnel_id=walked_in.id, checked_in=True))
        # At home: on the roster, on no roll-call. Still findable, behind the
        # Appell — the Appell is not always kept, and a name that cannot be found
        # is typed as free text and belongs to no person afterwards.
        await _make_person(db_session, "Zimmermann Fabian")
        await db_session.commit()

        opened = await client.get(f"/api/feld/incidents/{incident.id}/rapport", params=params)
        assert opened.status_code == 200
        assert {row["name"]: row["present"] for row in opened.json()["personnel"]} == {"Muster Hans": True}
        candidates = opened.json()["prefill"]["personnel_candidates"]
        # The Appell first, then the rest of the roster.
        assert [(c["name"], c["checked_in"]) for c in candidates] == [
            ("Koch René", True),
            ("Zimmermann Fabian", False),
        ]

        saved = await client.put(
            f"/api/feld/incidents/{incident.id}/rapport",
            params=params,
            json={
                "is_draft": True,
                "personnel": [
                    # Was aufgeboten and did not come.
                    {"personnel_id": str(person.id), "present": False},
                    # Came along without anybody assigning them.
                    {"personnel_id": str(walked_in.id), "present": True},
                ],
                "extra_personnel": [{"name": "Bräm Urs", "note": "FW Allschwil"}],
            },
        )
        assert saved.status_code == 200
        body = saved.json()
        assert {row["name"]: row["present"] for row in body["personnel"]} == {
            "Muster Hans": False,
            "Koch René": True,
        }
        assert body["extra_personnel"] == [{"name": "Bräm Urs", "note": "FW Allschwil"}]
        # Derived, never typed: one tick plus one hand-added name.
        assert body["personnel_count"] == 2
        # …and it disagrees with the board's one assignment, which is the point.
        assert body["personnel_count_corrected"] is True
        assert body["prefill"]["board_personnel_count"] == 1

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_a_filed_crew_list_does_not_grow_when_the_board_does(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        """Decision 6, now that the head count comes from a list the board feeds."""
        incident, person, token = await self._setup(db_session, test_event, test_user)
        params = {"token": token, "personnel_id": str(person.id)}

        filed = await client.put(
            f"/api/feld/incidents/{incident.id}/rapport",
            params=params,
            json={"is_draft": False, "kurzbericht": "Keller ausgepumpt"},
        )
        assert filed.json()["personnel_count"] == 1

        # The KP puts two more people on the incident afterwards.
        for name in ("Frey Marc", "Meier Anna"):
            extra = await _make_person(db_session, name)
            await _assign(db_session, incident, extra)

        after = await client.get(f"/api/feld/incidents/{incident.id}/rapport", params=params)
        # The filed number stands…
        assert after.json()["personnel_count"] == 1
        # …while the list still offers the new names, so the crew can amend.
        assert {row["name"] for row in after.json()["personnel"]} == {"Muster Hans", "Frey Marc", "Meier Anna"}

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_the_vehicle_checklist_prefills_ticked_and_unticking_round_trips(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        # The crew confirms WHICH vehicles, not how many — and a row belongs to
        # what the board disponiert here. The rest of the fleet is a candidate:
        # reachable through the section's search, because §18.33 is right that a
        # vehicle sometimes comes along that nobody assigned, but not a row,
        # because that case is the exception and not the shape of the list.
        incident, person, token = await self._setup(db_session, test_event, test_user)
        params = {"token": token, "personnel_id": str(person.id)}
        tlf = await self._assign_vehicle(db_session, incident, "TLF 1")
        mtw = await self._assign_vehicle(db_session, incident, "MTW")
        adl = await self._vehicle(db_session, "ADL")

        opened = await client.get(f"/api/feld/incidents/{incident.id}/rapport", params=params)
        assert opened.status_code == 200
        assert {row["name"]: row["present"] for row in opened.json()["vehicles"]} == {
            "TLF 1": True,
            "MTW": True,
        }
        assert [c["name"] for c in opened.json()["prefill"]["vehicle_candidates"]] == ["ADL"]

        saved = await client.put(
            f"/api/feld/incidents/{incident.id}/rapport",
            params=params,
            json={
                "is_draft": True,
                "vehicles": [
                    {"vehicle_id": str(tlf.id), "present": True},
                    {"vehicle_id": str(mtw.id), "present": False},
                    # Came along without ever being dispatched.
                    {"vehicle_id": str(adl.id), "present": True},
                ],
            },
        )
        assert saved.status_code == 200
        assert {row["name"]: row["present"] for row in saved.json()["vehicles"]} == {
            "TLF 1": True,
            "MTW": False,
            "ADL": True,
        }
        # Adding is not assigning — `/feld` never writes an assignment.
        rows = {row["name"]: row for row in saved.json()["vehicles"]}
        assert rows["ADL"]["on_board"] is False
        # …and the vehicle that now has a row is no longer offered a second time.
        assert [c["name"] for c in saved.json()["prefill"]["vehicle_candidates"]] == []

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_material_name_suggestions_are_names_without_ids(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        # "Weiteres Material" stays free text: the autosuggest carries no ids
        # precisely so no client can turn it into a picker that would make
        # `/feld` a writer of assignments.
        incident, person, token = await self._setup(db_session, test_event, test_user)
        await self._material(db_session, "Zulu-Schaufel")

        response = await client.get(
            f"/api/feld/incidents/{incident.id}/rapport",
            params={"token": token, "personnel_id": str(person.id)},
        )
        assert response.status_code == 200
        suggestions = response.json()["prefill"]["material_name_suggestions"]
        assert "Zulu-Schaufel" in suggestions
        assert all(isinstance(name, str) for name in suggestions)

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_the_owner_block_is_stored_as_typed(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        # The first citizen PII in kp-rueck (§9). It lives with the incident and
        # dies with it; the demo does NOT block it (decision 27).
        incident, person, token = await self._setup(db_session, test_event, test_user)
        response = await client.put(
            f"/api/feld/incidents/{incident.id}/rapport",
            params={"token": token, "personnel_id": str(person.id)},
            json={
                "is_draft": True,
                "owner_name": "A. Bürgin",
                "owner_phone": "079 111 22 33",
            },
        )
        assert response.status_code == 200
        report = (await db_session.execute(select(SchadenplatzReport))).scalars().one()
        assert report.owner_name == "A. Bürgin"
        assert report.owner_phone == "079 111 22 33"

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_a_released_crew_can_still_file(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        # The rapport is filed AFTER the crew leaves. Requiring an active
        # assignment would lock out exactly the moment the form is for.
        incident = await _make_incident(db_session, test_event, test_user, "Sturmschaden")
        person = await _make_person(db_session, "Muster Hans")
        await _assign(db_session, incident, person, released=True)

        response = await client.put(
            f"/api/feld/incidents/{incident.id}/rapport",
            params={
                "token": await feld_device_token(db_session, test_event.id, person.id),
                "personnel_id": str(person.id),
            },
            json={"is_draft": False, "kurzbericht": "Baum entfernt"},
        )
        assert response.status_code == 200
        assert response.json()["is_draft"] is False


class TestOwnerPrivacy:
    """§9 — the owner block and the token never reach a log line.

    Asserted against the source rather than by capturing logs: the failure this
    prevents is somebody ADDING a debug line during a storm, and a source scan
    catches that in review where a runtime assertion would only catch the paths
    a test happens to walk.
    """

    def test_no_log_call_in_api_feld_interpolates_owner_data_or_a_token(self):
        from pathlib import Path

        import app.api.feld as feld_module

        source = Path(feld_module.__file__).read_text(encoding="utf-8")
        offenders = [
            line.strip() for line in source.splitlines() if "logger." in line and ("owner_" in line or "token" in line)
        ]
        assert offenders == [], offenders


class TestPhotos:
    """Fotos on the Schadenplatz-Rapport — the field door (phase 3).

    Same storage as the Reko form, and deliberately **not** the same door:
    ``validate_form_token`` was not widened to accept feld tokens, because
    coupling two doors for the sake of one handler is how a token type stops
    meaning anything. The last two tests are that boundary.
    """

    async def _setup(self, db: AsyncSession, event: Event, user: User) -> tuple[Incident, Personnel, str]:
        incident = await _make_incident(db, event, user, "Keller Wasser")
        person = await _make_person(db, "Muster Hans")
        await _assign(db, incident, person)
        return incident, person, await feld_device_token(db, event.id, person.id)

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_upload_then_delete_round_trip(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        incident, person, token = await self._setup(db_session, test_event, test_user)
        params = {"token": token, "personnel_id": str(person.id)}

        upload = await client.post(
            f"/api/feld/incidents/{incident.id}/photos",
            params=params,
            files={"file": ("keller.jpg", _one_pixel_jpeg(), "image/jpeg")},
        )
        assert upload.status_code == 200
        filename = upload.json()["filename"]
        assert filename
        assert upload.json()["photos"] == [filename]

        # The rapport GET carries them, so both mounts render the same list.
        rapport = await client.get(f"/api/feld/incidents/{incident.id}/rapport", params=params)
        assert rapport.status_code == 200
        assert rapport.json()["photos"] == [filename]
        # A photo is field contact, but it is not a filed rapport: the row
        # exists and stays a draft, so the Restliste still counts it as missing.
        assert rapport.json()["exists"] is True
        assert rapport.json()["is_draft"] is True

        removed = await client.delete(f"/api/feld/incidents/{incident.id}/photos/{filename}", params=params)
        assert removed.status_code == 200
        assert removed.json()["photos"] == []

        report = (
            await db_session.execute(select(SchadenplatzReport).where(SchadenplatzReport.incident_id == incident.id))
        ).scalar_one()
        assert report.photos_json == []

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_the_same_photo_sent_again_is_one_photo(
        self, client: AsyncClient, db_session: AsyncSession, test_event: Event, test_user: User
    ):
        incident, person, token = await self._setup(db_session, test_event, test_user)

        async def send(photo_id: str):
            response = await client.post(
                f"/api/feld/incidents/{incident.id}/photos",
                params={"token": token, "personnel_id": str(person.id)},
                data={"client_photo_id": photo_id},
                files={"file": ("keller.jpg", _one_pixel_jpeg(), "image/jpeg")},
            )
            assert response.status_code == 200
            return response.json()

        photo_id = str(uuid4())
        first, other = await send(photo_id), await send(str(uuid4()))
        again = await send(photo_id)

        # Named as the photo it is, not as the newest of the list.
        assert again["filename"] == first["filename"] != other["filename"]
        assert again["photos"] == [first["filename"], other["filename"]]

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_upload_works_in_demo_mode(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
        monkeypatch: pytest.MonkeyPatch,
    ):
        """The demo cap's SQL runs against the real JSONB column.

        The `/feld` copy counted with `array_length` (arrays only) and 500'd
        every demo upload, after the Reko twin had already been fixed.
        """
        from app.config import settings as app_settings

        monkeypatch.setattr(app_settings, "demo_mode", True)
        incident, person, token = await self._setup(db_session, test_event, test_user)

        upload = await client.post(
            f"/api/feld/incidents/{incident.id}/photos",
            params={"token": token, "personnel_id": str(person.id)},
            files={"file": ("keller.jpg", _one_pixel_jpeg(), "image/jpeg")},
        )
        assert upload.status_code == 200, upload.text

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_the_field_can_read_its_own_photo_back(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        """The bug: `/feld` could upload a photo and never see it again.

        The board's `GET /api/photos/...` is session-authenticated and the phone
        has no session, so every field photo rendered as a broken image. The
        read now runs the feld two-step like every other handler here.
        """
        incident, person, token = await self._setup(db_session, test_event, test_user)
        params = {"token": token, "personnel_id": str(person.id)}

        upload = await client.post(
            f"/api/feld/incidents/{incident.id}/photos",
            params=params,
            files={"file": ("keller.jpg", _one_pixel_jpeg(), "image/jpeg")},
        )
        filename = upload.json()["filename"]

        served = await client.get(f"/api/feld/incidents/{incident.id}/photos/{filename}", params=params)
        assert served.status_code == 200
        assert served.headers["content-type"] == "image/jpeg"
        assert served.content[:2] == b"\xff\xd8"  # a real JPEG came back, not an error page
        # Never a shared cache: the URL carries a token.
        assert "private" in served.headers["cache-control"]

        # A part of the file (each answer is checked against the API description, `described_answers.py`).
        url = f"/api/feld/incidents/{incident.id}/photos/{filename}"
        for part, status, media_type in (
            ("bytes=0-1", 206, "image/jpeg"),
            ("bytes=99999999-", 416, "text/plain"),
            ("not a range", 400, "text/plain"),
        ):
            answer = await client.get(url, params=params, headers={"Range": part})
            assert (answer.status_code, answer.headers["content-type"].partition(";")[0]) == (status, media_type)

        # The in-app viewer's open (`?view=full`) is never cached and is logged (Sol review G
        # round 2, S3); the thumbnail above is not.
        full = await client.get(
            f"/api/feld/incidents/{incident.id}/photos/{filename}", params={**params, "view": "full"}
        )
        assert full.headers["cache-control"] == "private, no-store"
        views = (await db_session.execute(select(AuditLog).where(AuditLog.action_type == "view_photo"))).scalars()
        assert [(v.changes_json["via"], v.changes_json["personnel_id"]) for v in views] == [("feld", str(person.id))]

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_reading_a_photo_still_needs_the_token(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        """§9: a rapport photo can be a citizen's property. No credential, no photo."""
        incident, person, token = await self._setup(db_session, test_event, test_user)
        params = {"token": token, "personnel_id": str(person.id)}
        upload = await client.post(
            f"/api/feld/incidents/{incident.id}/photos",
            params=params,
            files={"file": ("keller.jpg", _one_pixel_jpeg(), "image/jpeg")},
        )
        filename = upload.json()["filename"]
        path = f"/api/feld/incidents/{incident.id}/photos/{filename}"

        assert (await client.get(path, params={"personnel_id": str(person.id)})).status_code == 422
        assert (
            await client.get(path, params={"token": "nicht-echt", "personnel_id": str(person.id)})
        ).status_code == 401

        stranger = await _make_person(db_session, "Fremd Frieda")
        assert (await client.get(path, params={"token": token, "personnel_id": str(stranger.id)})).status_code == 403

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_a_photo_from_another_incident_is_not_readable(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        """The assignment says which Schadenplatz; `photos_json` says which files.

        A filename that exists on disk under a different incident must not be
        served just because the caller is assigned to *some* incident.
        """
        incident, person, token = await self._setup(db_session, test_event, test_user)
        other = await _make_incident(db_session, test_event, test_user, "Nicht meiner")
        upload = await client.post(
            f"/api/feld/incidents/{incident.id}/photos",
            params={"token": token, "personnel_id": str(person.id)},
            files={"file": ("keller.jpg", _one_pixel_jpeg(), "image/jpeg")},
        )
        filename = upload.json()["filename"]

        response = await client.get(
            f"/api/feld/incidents/{other.id}/photos/{filename}",
            params={"token": token, "personnel_id": str(person.id)},
        )
        assert response.status_code == 403

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_deleting_an_unknown_photo_is_404(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        incident, person, token = await self._setup(db_session, test_event, test_user)
        response = await client.delete(
            f"/api/feld/incidents/{incident.id}/photos/{_MISSING_FILENAME}",
            params={"token": token, "personnel_id": str(person.id)},
        )
        assert response.status_code == 404

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_feld_token_does_not_open_the_reko_photo_endpoints(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        incident, _person, token = await self._setup(db_session, test_event, test_user)
        response = await client.post(
            f"/api/reko/{incident.id}/photos",
            headers={"X-Reko-Token": token},
            files={"file": ("keller.jpg", _one_pixel_jpeg(), "image/jpeg")},
        )
        assert response.status_code == 400

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_reko_form_token_does_not_open_the_feld_photo_endpoints(
        self,
        client: AsyncClient,
        db_session: AsyncSession,
        test_event: Event,
        test_user: User,
    ):
        incident, person, _token = await self._setup(db_session, test_event, test_user)
        response = await client.post(
            f"/api/feld/incidents/{incident.id}/photos",
            params={"token": generate_form_token(str(incident.id)), "personnel_id": str(person.id)},
            files={"file": ("keller.jpg", _one_pixel_jpeg(), "image/jpeg")},
        )
        assert response.status_code == 401
