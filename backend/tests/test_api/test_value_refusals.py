"""A request with a value that cannot be stored gets a refusal, each time with the reason in German.

Two parts hold it:

- the request models and the routes: a new Einsatz takes both coordinates or none, a change takes
  no null for a column that needs a value, and an id of a row that is gone answers «nicht gefunden»;
- one handler for a value that does not fit the database (`app/value_refusal.py`): a number out of
  range, a text that is too long, a NUL character, a text that is no id.

An error of a rule between rows (the same value two times, a row that is missing) is not in the
handler: it can be a defect of the code, and it must stay a server error.
"""

import pytest
import pytest_asyncio
from httpx import AsyncClient, Response
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Event, Incident, Material, Personnel, Setting, User, Vehicle
from app.services.tokens import generate_link_token
from app.value_refusal import CHARACTER_NOT_STORABLE, NOT_AN_ID, NUMBER_OUT_OF_RANGE, TEXT_TOO_LONG, refusal_for
from tests.conftest import feld_device_token

pytestmark = [pytest.mark.asyncio, pytest.mark.api]

NEW_EINSATZ = {"title": "Ast über Zufahrt", "type": "elementarereignis", "priority": "low"}
GONE = "00000000-0000-0000-0000-000000000001"
Case = tuple[str, str, dict[str, object] | None, dict[str, object] | None]


@pytest_asyncio.fixture
async def rows(
    admin_client: AsyncClient,
    db_session: AsyncSession,
    test_event: Event,
    test_incident: Incident,
    test_personnel: Personnel,
    test_vehicle: Vehicle,
    test_material: Material,
    test_viewer: User,
) -> dict[str, str]:
    """The ids that a case puts into its path, its query or its body: one stored row of each kind."""
    ids = {
        "event": str(test_event.id),
        "incident": str(test_incident.id),
        "person": str(test_personnel.id),
        "vehicle": str(test_vehicle.id),
        "material": str(test_material.id),
        "user": str(test_viewer.id),
        "gone": GONE,
    }
    made = {
        "template": await admin_client.post("/api/auftrag-templates/", json={"name": "Keller auspumpen"}),
        "auftrag": await admin_client.post("/api/incident-groups/", json={"event_id": ids["event"], "name": "Nord"}),
        "material_group": await admin_client.post("/api/material-groups/", json={"name": "Pumpen"}),
    }
    for kind, response in made.items():
        assert response.status_code == 201, response.text
        ids[kind] = response.json()["id"]
    # The slip routes answer 400 while the printer is off: this one is on.
    db_session.add_all([Setting(key="printer.enabled", value="true"), Setting(key="printer.ip", value="10.10.10.230")])
    await db_session.commit()
    return ids


def _filled(value: object, rows: dict[str, str]) -> object:
    """`value` with each «{kind}» of a text replaced by the id of that row."""
    if isinstance(value, str):
        for kind, row_id in rows.items():
            value = value.replace(f"{{{kind}}}", row_id)
        return value
    if isinstance(value, dict):
        return {key: _filled(item, rows) for key, item in value.items()}
    if isinstance(value, list):
        return [_filled(item, rows) for item in value]
    return value


async def _send(client: AsyncClient, rows: dict[str, str], case: Case) -> Response:
    method, path, query, body = case
    return await client.request(method, str(_filled(path, rows)), params=_filled(query, rows), json=_filled(body, rows))


def _ids(cases: list[Case]) -> list[str]:
    return [f"{method} {path} {'+'.join(query or body or {})}" for method, path, query, body in cases]


# --- a new Einsatz: both coordinates or none ----------------------------------------------


@pytest.mark.parametrize("door", ["Alarm-Link", "Feld", "Board"])
async def test_a_new_einsatz_with_one_coordinate_is_refused(
    editor_client: AsyncClient, db_session: AsyncSession, test_event: Event, test_personnel: Personnel, door: str
):
    event_id, person_id = test_event.id, test_personnel.id
    feld = f"token={await feld_device_token(db_session, event_id, person_id)}&personnel_id={person_id}"
    url, extra = {
        "Alarm-Link": (f"/api/intake/alarm?token={generate_link_token('alarm', event_id)}", {}),
        "Feld": (f"/api/feld/incidents?{feld}", {}),
        "Board": ("/api/incidents/", {"event_id": str(event_id)}),
    }[door]

    one = await editor_client.post(url, json={**NEW_EINSATZ, **extra, "location_lat": "47.4"})
    both = await editor_client.post(url, json={**NEW_EINSATZ, **extra, "location_lat": "47.4", "location_lng": "7.5"})
    none = await editor_client.post(url, json={**NEW_EINSATZ, **extra})

    assert (one.status_code, both.status_code, none.status_code) == (422, 201, 201), one.text


async def test_a_change_of_one_coordinate_of_an_einsatz_that_has_both_is_stored(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident
):
    test_incident.location_lat, test_incident.location_lng = 47.5, 7.5
    await db_session.commit()

    response = await editor_client.patch(f"/api/incidents/{test_incident.id}", json={"location_lat": "47.6"})

    assert response.status_code == 200, response.text
    assert (float(response.json()["location_lat"]), float(response.json()["location_lng"])) == (47.6, 7.5)


# --- a change: no null for a column that needs a value ------------------------------------

NULLS: list[Case] = [
    ("PUT", "/api/events/{event}", None, {"name": None}),
    ("PUT", "/api/events/{event}", None, {"training_flag": None}),
    ("PUT", "/api/events/{event}", None, {"auto_attach_divera": None}),
    ("PATCH", "/api/auftrag-templates/{template}", None, {"name": None}),
    ("PATCH", "/api/auftrag-templates/{template}", None, {"auto_create": None}),
    ("PATCH", "/api/incident-groups/{auftrag}", None, {"name": None}),
    ("PUT", "/api/material-groups/{material_group}", None, {"name": None}),
    ("PUT", "/api/material-groups/{material_group}", None, {"location": None}),
    ("PUT", "/api/material-groups/{material_group}", None, {"location_sort_order": None}),
    ("PUT", "/api/users/{user}", None, {"username": None}),
    ("PUT", "/api/users/{user}", None, {"role": None}),
    ("PUT", "/api/users/{user}", None, {"display_name": None}),
    ("PUT", "/api/users/{user}", None, {"is_active": None}),
]


@pytest.mark.parametrize("case", NULLS, ids=_ids(NULLS))
async def test_a_null_for_a_column_that_needs_a_value_is_refused(
    admin_client: AsyncClient, rows: dict[str, str], case: Case
):
    response = await _send(admin_client, rows, case)

    assert response.status_code == 422, response.text


# What the pages send and what a script may send: a null that clears, and a null that means «not sent».
CLEARS: list[Case] = [
    ("PUT", "/api/events/{event}", None, {"archived_at": None}),
    ("PATCH", "/api/auftrag-templates/{template}", None, {"color": None, "notes": None, "resources": None}),
    ("PATCH", "/api/incident-groups/{auftrag}", None, {"color": None, "notes": None}),
    ("PUT", "/api/material-groups/{material_group}", None, {"description": None, "material_ids": None}),
]


@pytest.mark.parametrize("case", CLEARS, ids=_ids(CLEARS))
async def test_a_null_for_a_field_that_can_be_empty_is_taken(
    admin_client: AsyncClient, rows: dict[str, str], case: Case
):
    response = await _send(admin_client, rows, case)

    assert response.status_code == 200, response.text


# --- an id of a row that is gone: «nicht gefunden» ----------------------------------------

MISSING: list[Case] = [
    ("POST", "/api/materials/", None, {"name": "Tauchpumpe", "type": "Pumpe", "location": "Magazin", "group_id": GONE}),
    ("PUT", "/api/materials/{material}", None, {"group_id": GONE}),
    (
        "POST",
        "/api/events/{event}/special-functions/",
        None,
        {"personnel_id": "{person}", "vehicle_id": GONE, "function_type": "driver"},
    ),
    ("POST", "/api/events/{gone}/special-functions/", None, {"personnel_id": "{person}", "function_type": "reko"}),
    ("POST", "/api/reko/generate-link", {"incident_id": "{incident}", "personnel_id": GONE}, None),
    ("POST", "/api/personnel/check-in/{person}/in", {"event_id": GONE}, None),
    ("POST", "/api/personnel/check-in/{person}/out", {"event_id": GONE}, None),
    ("PUT", "/api/personnel/check-in/{person}/plan", {"event_id": GONE}, {"planned_from": "2026-05-01T18:00:00Z"}),
    (
        "POST",
        "/api/print/qr-code/",
        None,
        {"qr_content": "https://kp.example.org/check-in", "title": "Check-In", "event_id": GONE},
    ),
]


@pytest.mark.parametrize("case", MISSING, ids=_ids(MISSING))
async def test_an_id_of_a_row_that_is_gone_answers_not_found(
    admin_client: AsyncClient, rows: dict[str, str], case: Case
):
    response = await _send(admin_client, rows, case)

    assert response.status_code == 404, response.text
    assert "nicht gefunden" in response.json()["detail"]


# --- a value that does not fit the database: one handler ----------------------------------

BIG: list[Case] = [
    ("GET", "/api/events/", {"skip": 2**63}, None),
    ("GET", "/api/incidents/", {"event_id": "{event}", "skip": 2**63}, None),
    ("GET", "/api/events/{event}/journal", {"since_seq": 2**63}, None),
    ("GET", "/api/audit", {"offset": 2**63}, None),
    ("GET", "/api/divera/emergencies", {"skip": 2**63}, None),
    ("POST", "/api/material-groups/", None, {"name": "Schläuche", "location_sort_order": 2**31}),
]
NUL: list[Case] = [
    (
        "POST",
        "/api/vehicles/",
        None,
        {"name": "TLF\x00", "type": "TLF", "display_order": 1, "status": "available", "radio_call_sign": "Florian 1"},
    ),
    ("POST", "/api/personnel/", None, {"name": "Muster\x00 Anna", "status": "available"}),
    ("POST", "/api/materials/", None, {"name": "Pumpe\x00", "type": "Pumpe", "location": "Magazin"}),
    ("POST", "/api/events/", None, {"name": "Sturm\x00"}),
    ("POST", "/api/incident-groups/", None, {"event_id": "{event}", "name": "Nord\x00"}),
    ("POST", "/api/events/{event}/journal", None, {"text": "Funk\x00", "client_id": "nul-1"}),
    ("PATCH", "/api/settings/funkrufname", None, {"value": "Florian\x00"}),
]
LONG: list[Case] = [
    ("POST", "/api/events/", None, {"name": "S" * 300}),
    ("POST", "/api/material-groups/", None, {"name": "S" * 300}),
    ("PUT", "/api/events/{event}", None, {"name": "S" * 300}),
]
NO_ID: list[Case] = [("GET", "/api/incidents/sync-version", {"event_id": "x"}, None)]


@pytest.mark.parametrize(
    ("case", "reason"),
    [
        *[(case, NUMBER_OUT_OF_RANGE) for case in BIG],
        *[(case, CHARACTER_NOT_STORABLE) for case in NUL],
        *[(case, TEXT_TOO_LONG) for case in LONG],
        *[(case, NOT_AN_ID) for case in NO_ID],
    ],
    ids=_ids(BIG + NUL + LONG + NO_ID),
)
async def test_a_value_that_does_not_fit_the_database_is_refused_with_its_reason(
    admin_client: AsyncClient, rows: dict[str, str], case: Case, reason: str
):
    response = await _send(admin_client, rows, case)

    assert (response.status_code, response.json()) == (422, {"detail": reason})


@pytest.mark.parametrize(
    ("webhook", "alarm"),
    [
        ("/api/alarms", {"source": "leitstelle", "source_id": "A-1", "title": "Baum auf Strasse\x00"}),
        ("/api/divera/webhook", {"id": 4711, "title": "Baum auf Strasse\x00"}),
    ],
    ids=["the alarm webhook", "the Divera webhook"],
)
async def test_an_alarm_webhook_refuses_such_a_value_with_the_same_reason(
    client: AsyncClient, db_session: AsyncSession, webhook: str, alarm: dict[str, object]
):
    """The two webhooks have an answer of their own for a fault while they store an alarm. A value
    that cannot be stored is not such a fault: the sender gets the reason."""
    db_session.add(Setting(key="alarm_webhook_secret", value="test_secret"))
    await db_session.commit()

    response = await client.post(webhook, params={"secret": "test_secret"}, json=alarm)

    assert (response.status_code, response.json()) == (422, {"detail": CHARACTER_NOT_STORABLE})


@pytest.mark.parametrize(
    ("statement", "reason"),
    [
        ("SELECT 100000::numeric(5, 2)", NUMBER_OUT_OF_RANGE),
        ("""SELECT '{"text": "\\u0000"}'::jsonb ->> 'text'""", CHARACTER_NOT_STORABLE),
    ],
    ids=["a number above its numeric column", "a NUL character in a JSON text"],
)
async def test_what_the_database_itself_refuses_has_the_same_reasons(
    db_session: AsyncSession, statement: str, reason: str
):
    with pytest.raises(DBAPIError) as refused:
        await db_session.execute(text(statement))

    assert refusal_for(refused.value) == reason


async def test_a_rule_between_rows_is_not_a_refusal(db_session: AsyncSession, test_viewer: User):
    """The same username two times breaks a rule between rows: the handler leaves it a server error."""
    db_session.add(User(username=test_viewer.username, password_hash="x", role="viewer"))

    with pytest.raises(IntegrityError) as broken:
        await db_session.flush()

    assert isinstance(broken.value, DBAPIError)
    assert refusal_for(broken.value) is None
