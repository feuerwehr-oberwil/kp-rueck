"""A zero byte or half an emoji in a text that people write costs the character, never the text
(`app/storable_body.py`). PostgreSQL stores neither, so one of them kept a whole form out.

Settings, station data and identities are not cleaned: `test_value_refusals.py` holds their refusal.
"""

import json
from typing import Any
from uuid import uuid4

import pytest
import pytest_asyncio
from httpx import AsyncClient, Response
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Event, FieldRequest, Incident, IncidentAssignment, JournalEntry, Personnel
from app.schemas.alarms import storable
from app.services.tokens import generate_form_token, generate_link_token
from tests.conftest import feld_device_token

pytestmark = [pytest.mark.asyncio, pytest.mark.api]

CLEAN = "Rauch im Keller 🔥"
BROKEN = {"zero byte": "Rauch\x00 im Keller 🔥", "half emoji": "Rauch im \ud83dKeller 🔥"}


@pytest.fixture(params=BROKEN)
def bad(request: pytest.FixtureRequest) -> str:
    return BROKEN[request.param]


@pytest_asyncio.fixture
async def ids(
    db_session: AsyncSession, test_event: Event, test_incident: Incident, test_personnel: Personnel
) -> dict[str, str]:
    """What stands in the paths: one Einsatz with a crew, and the credential of each door."""
    event, incident, person = test_event.id, test_incident.id, test_personnel.id
    test_incident.status = "active"
    db_session.add(IncidentAssignment(incident_id=incident, resource_type="personnel", resource_id=person))
    await db_session.commit()
    device = await feld_device_token(db_session, event, person)
    return {
        "event": str(event),
        "incident": str(incident),
        "person": str(person),
        "feld": f"token={device}&personnel_id={person}",
        "alarm": f"token={generate_link_token('alarm', event)}",
        "reko": generate_form_token(str(incident)),
    }


async def _send(client: AsyncClient, method: str, url: str, body: object) -> Response:
    """Escaped as a browser does it: httpx cannot encode half an emoji."""
    return await client.request(method, url, content=json.dumps(body), headers={"Content-Type": "application/json"})


async def _count(db: AsyncSession, model: type[Any]) -> int:
    return await db.scalar(select(func.count()).select_from(model)) or 0


# --- each family of routes ----------------------------------------------------------------


async def test_a_reko_form_is_saved(editor_client: AsyncClient, ids: dict[str, str], bad: str):
    answers = {
        "summary_text": bad,
        "additional_notes": bad,
        "dangers_json": {"fire": True, "other_notes": bad},
        "effort_json": {"personnel_count": 4, "vehicles_needed": [bad]},
    }
    link = {**answers, "incident_id": ids["incident"], "token": ids["reko"]}

    draft = await _send(editor_client, "POST", "/api/reko/?submit=false", link)
    filed = await _send(editor_client, "POST", "/api/reko/", link)
    board = await _send(editor_client, "PATCH", f"/api/reko/{filed.json()['id']}", answers)

    for response in (draft, filed, board):
        assert response.status_code == 200, response.text
        report = response.json()
        assert (report["summary_text"], report["additional_notes"]) == (CLEAN, CLEAN)
        assert (report["dangers_json"]["fire"], report["dangers_json"]["other_notes"]) == (True, CLEAN)
        assert (report["effort_json"]["personnel_count"], report["effort_json"]["vehicles_needed"]) == (4, [CLEAN])
    assert filed.json()["id"] == draft.json()["id"]


@pytest.mark.parametrize("door", ["/api/feld/incidents/{incident}/rapport?{feld}", "/api/incidents/{incident}/rapport"])
async def test_a_rapport_is_saved(editor_client: AsyncClient, ids: dict[str, str], door: str, bad: str):
    body = {
        "is_draft": False,
        "kurzbericht": bad,
        "handed_over_to": bad,
        "extra_materials": [{"name": bad, "left_on_site": True}],
        "extra_personnel": [{"name": bad, "note": bad}],
    }

    for _ in range(2):
        response = await _send(editor_client, "PUT", door.format(**ids), body)

        assert response.status_code == 200, response.text
        rapport = response.json()
        assert (rapport["kurzbericht"], rapport["handed_over_to"]) == (CLEAN, CLEAN)
        assert rapport["extra_materials"] == [{"name": CLEAN, "left_on_site": True}]
        assert rapport["extra_personnel"] == [{"name": CLEAN, "note": CLEAN}]


@pytest.mark.parametrize(
    "door", ["/api/feld/incidents/{incident}/message?{feld}", "/api/incidents/{incident}/field-requests"]
)
async def test_a_message_or_a_request_arrives_once(
    editor_client: AsyncClient, db_session: AsyncSession, ids: dict[str, str], door: str, bad: str
):
    sent = {"kind": "material", "item": bad, "quantity": 2, "message": bad, "client_request_id": str(uuid4())}

    for _ in range(2):
        response = await _send(editor_client, "POST", door.format(**ids), sent)
        assert response.is_success, response.text

    stored = (await db_session.scalars(select(FieldRequest))).all()
    assert [(row.item, row.text, str(row.client_request_id)) for row in stored] == [
        (CLEAN, CLEAN, sent["client_request_id"])
    ]


async def test_the_other_field_texts_are_saved(editor_client: AsyncClient, ids: dict[str, str], bad: str):
    incident = f"/api/incidents/{ids['incident']}"
    pickup = f"/api/feld/incidents/{ids['incident']}/pickup?{ids['feld']}"

    crew = await _send(editor_client, "POST", pickup, {"needed": True, "note": bad})
    board = await _send(editor_client, "POST", f"{incident}/field-report", {"pickup_note": bad})
    to_crew = await _send(editor_client, "POST", f"{incident}/field-messages", {"message": bad})

    assert (crew.status_code, crew.json()["pickup_note"]) == (200, CLEAN), crew.text
    assert (board.status_code, board.json()["pickup_note"]) == (200, CLEAN), board.text
    assert (to_crew.is_success, to_crew.json()["message"]) == (True, CLEAN), to_crew.text


async def test_a_journal_line_and_its_correction_are_stored_once(
    editor_client: AsyncClient, db_session: AsyncSession, ids: dict[str, str], bad: str
):
    """The retry compares its text with the stored one: a dropped character is no other text."""
    url = f"/api/events/{ids['event']}/journal"
    before = await _count(db_session, JournalEntry)

    lines = [await _send(editor_client, "POST", url, {"client_id": "a", "text": bad}) for _ in range(2)]
    fix = f"{url}/{lines[0].json()['id']}/corrections"
    corrections = [await _send(editor_client, "POST", fix, {"client_id": "b", "text": bad}) for _ in range(2)]

    for first, again in (lines, corrections):
        assert (first.status_code, again.status_code) == (201, 201), again.text
        assert first.json()["text"] == CLEAN
        assert again.json()["id"] == first.json()["id"]
    assert await _count(db_session, JournalEntry) == before + 2


@pytest.mark.parametrize("door", ["/api/incidents/", "/api/feld/incidents?{feld}", "/api/intake/alarm?{alarm}"])
async def test_a_new_einsatz_is_created(
    editor_client: AsyncClient, db_session: AsyncSession, ids: dict[str, str], door: str, bad: str
):
    texts = ("title", "location_address", "description", "internal_notes")
    body = {"type": "elementarereignis", "priority": "low", "event_id": ids["event"], **dict.fromkeys(texts, bad)}

    response = await _send(editor_client, "POST", door.format(**ids), body)

    assert response.status_code == 201, response.text
    stored = (await db_session.scalars(select(Incident).where(Incident.title == CLEAN))).one()
    assert [getattr(stored, name) for name in texts] == [CLEAN] * len(texts)


async def test_a_report_of_the_field_or_of_the_alarm_link_is_corrected(
    editor_client: AsyncClient, ids: dict[str, str], bad: str
):
    new = {"title": "Baum", "type": "elementarereignis", "priority": "low"}
    feld = (await editor_client.post(f"/api/feld/incidents?{ids['feld']}", json=new)).json()
    caller = (await editor_client.post(f"/api/intake/alarm?{ids['alarm']}", json=new)).json()
    feld_id = feld["incident_id"]

    answers = [
        await _send(editor_client, "PUT", f"/api/feld/incidents/{feld_id}/report?{ids['feld']}", {"title": bad}),
        await _send(
            editor_client,
            "PUT",
            f"/api/intake/alarm/{caller['id']}?{ids['alarm']}&receipt={caller['receipt_token']}",
            {"title": bad},
        ),
    ]

    assert [response.status_code for response in answers] == [200, 200], [response.text for response in answers]
    for incident_id in (feld_id, caller["id"]):
        assert (await editor_client.get(f"/api/incidents/{incident_id}")).json()["title"] == CLEAN


async def test_an_einsatz_is_edited_and_the_next_edit_is_no_conflict(
    editor_client: AsyncClient, ids: dict[str, str], bad: str
):
    """The board sends its own text as the base of the next save, with the character still in it."""
    url = f"/api/incidents/{ids['incident']}"
    old = "Brand in Mehrfamilienhaus"

    first = await _send(editor_client, "PATCH", url, {"description": bad, "text_base": {"description": old}})
    retry = await _send(editor_client, "PATCH", url, {"description": bad, "text_base": {"description": old}})
    after = await _send(editor_client, "PATCH", url, {"description": "Gelöscht", "text_base": {"description": bad}})

    assert [(r.status_code, r.json().get("description")) for r in (first, retry, after)] == [
        (200, CLEAN),
        (200, CLEAN),
        (200, "Gelöscht"),
    ], after.text


async def test_a_blank_left_at_the_end_is_no_conflict(editor_client: AsyncClient, ids: dict[str, str]):
    """Without the broken character a blank stands last, and the column holds the text stripped."""
    url = f"/api/incidents/{ids['incident']}"
    base = {"description": "Brand in Mehrfamilienhaus"}
    await _send(editor_client, "PATCH", url, {"description": "Rauch \0", "text_base": base})
    after = await _send(
        editor_client, "PATCH", url, {"description": "Rauch im Keller", "text_base": {"description": "Rauch \0"}}
    )
    assert (after.status_code, after.json().get("description")) == (200, "Rauch im Keller"), after.text


async def test_the_note_of_a_status_change_is_stored(editor_client: AsyncClient, ids: dict[str, str], bad: str):
    move = {"from_status": "active", "to_status": "returning", "notes": bad}

    response = await _send(editor_client, "POST", f"/api/incidents/{ids['incident']}/status", move)

    assert response.is_success, response.text
    timeline = await editor_client.get(f"/api/incidents/{ids['incident']}/timeline")
    assert CLEAN in [row["notes"] for row in timeline.json()["events"]]


# --- taken as sent ------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("method", "url", "body"),
    [
        ("POST", "/api/feld/unlock?{feld}", {"code": "12\x003456"}),
        ("POST", "/api/reko/", {"incident_id": "{incident}", "token": "{reko}\x00", "summary_text": "Rauch"}),
        ("POST", "/api/events/{event}/journal", {"client_id": "a\x001", "text": "Rauch"}),
        (
            "POST",
            "/api/feld/incidents/{incident}/message?{feld}",
            {"message": "x", "client_request_id": f"{uuid4()}\x00"},
        ),
        ("PATCH", "/api/incidents/{incident}", {"location_lat": "4\x007.5"}),
    ],
    ids=["code", "token", "client id", "request id", "position"],
)
async def test_an_identity_or_a_position_with_such_a_character_is_still_refused(
    editor_client: AsyncClient, ids: dict[str, str], method: str, url: str, body: dict[str, str]
):
    response = await _send(editor_client, method, url.format(**ids), {k: v.format(**ids) for k, v in body.items()})

    assert response.status_code in (400, 401, 403, 422), response.text


async def test_only_texts_are_cleaned():
    taken_as_sent = {
        **dict.fromkeys(("id", "client_id", "assignment_ids", "token", "code", "device", "fingerprint"), "a\x00\ud83d"),
        **dict.fromkeys(("lat", "location_lng"), "4\x007"),
        "count": 3,
        "text": CLEAN,
    }
    assert storable([taken_as_sent]) == [taken_as_sent]
