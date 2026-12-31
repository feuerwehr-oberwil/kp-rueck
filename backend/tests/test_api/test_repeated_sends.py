"""A write sent again with the same `client_request_id` answers with the first result."""

import uuid

from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Event, Incident, IncidentFieldMessage, Personnel
from tests.conftest import feld_device_token


def _report(event: Event, request_id: str | None) -> dict[str, object]:
    return {
        "event_id": str(event.id),
        "title": "Bachweg 4",
        "type": "elementarereignis",
        "priority": "low",
        "status": "incoming",
        "client_request_id": request_id,
    }


async def _count(db: AsyncSession, title: str) -> int | None:
    return await db.scalar(select(func.count()).select_from(Incident).where(Incident.title == title))


async def test_a_new_einsatz_sent_twice_is_one_card(
    editor_client: AsyncClient, db_session: AsyncSession, test_event: Event
) -> None:
    body = _report(test_event, str(uuid.uuid4()))
    first = await editor_client.post("/api/incidents/", json=body)
    again = await editor_client.post("/api/incidents/", json=body)
    assert (first.status_code, again.status_code) == (201, 201), again.text
    assert again.json()["id"] == first.json()["id"]
    assert await _count(db_session, "Bachweg 4") == 1


async def test_a_card_deleted_before_the_repeat_is_written_anew(
    editor_client: AsyncClient, test_event: Event
) -> None:
    body = _report(test_event, str(uuid.uuid4()))
    first = (await editor_client.post("/api/incidents/", json=body)).json()["id"]
    assert (await editor_client.delete(f"/api/incidents/{first}")).status_code in (200, 204)
    again = await editor_client.post("/api/incidents/", json=body)
    assert again.status_code == 201, again.text
    assert again.json()["id"] != first


async def test_a_client_without_ids_still_writes_each_time(
    editor_client: AsyncClient, db_session: AsyncSession, test_event: Event
) -> None:
    for _ in range(2):
        assert (await editor_client.post("/api/incidents/", json=_report(test_event, None))).status_code == 201
    assert await _count(db_session, "Bachweg 4") == 2


async def test_a_nachtrag_sent_twice_is_one_nachtrag(
    editor_client: AsyncClient, db_session: AsyncSession, test_event: Event, test_incident: Incident
) -> None:
    body = {"target_id": str(test_incident.id), "incident": _report(test_event, str(uuid.uuid4()))}
    first = await editor_client.post("/api/incidents/merge-report", json=body)
    again = await editor_client.post("/api/incidents/merge-report", json=body)
    assert (first.status_code, again.status_code) == (200, 200), again.text
    assert again.json()["merged_incident_id"] == first.json()["merged_incident_id"]
    assert again.json()["target"]["id"] == str(test_incident.id)
    assert await _count(db_session, "Bachweg 4") == 1


async def test_a_nachtrag_separated_before_the_repeat_stays_one_report(
    editor_client: AsyncClient, db_session: AsyncSession, test_event: Event, test_incident: Incident
) -> None:
    body = {"target_id": str(test_incident.id), "incident": _report(test_event, str(uuid.uuid4()))}
    report_id = (await editor_client.post("/api/incidents/merge-report", json=body)).json()["merged_incident_id"]
    assert (await editor_client.post(f"/api/incidents/{report_id}/unmerge")).status_code == 200
    again = await editor_client.post("/api/incidents/merge-report", json=body)
    assert again.status_code == 200, again.text
    assert again.json()["merged_incident_id"] == report_id
    assert await _count(db_session, "Bachweg 4") == 1


async def test_an_id_used_again_for_another_squad_reaches_that_squad(
    editor_client: AsyncClient, db_session: AsyncSession, test_event: Event, test_incident: Incident
) -> None:
    other = (await editor_client.post("/api/incidents/", json=_report(test_event, None))).json()["id"]
    body = {"message": "Rückzug", "client_request_id": str(uuid.uuid4())}
    for incident_id in (test_incident.id, other):
        sent = await editor_client.post(f"/api/incidents/{incident_id}/field-messages", json=body)
        assert sent.status_code == 201, sent.text
    rows = list(await db_session.scalars(select(IncidentFieldMessage)))
    assert {str(row.incident_id) for row in rows} == {str(test_incident.id), other}


async def test_a_message_to_the_squad_sent_twice_is_read_once(
    editor_client: AsyncClient, db_session: AsyncSession, test_incident: Incident
) -> None:
    url = f"/api/incidents/{test_incident.id}/field-messages"
    body = {"message": "Rückzug", "client_request_id": str(uuid.uuid4())}
    first = await editor_client.post(url, json=body)
    again = await editor_client.post(url, json=body)
    assert (first.status_code, again.status_code) == (201, 201), again.text
    assert again.json()["id"] == first.json()["id"]
    assert len(list(await db_session.scalars(select(IncidentFieldMessage)))) == 1


async def test_a_feld_report_sent_twice_says_the_same_takeover(
    client: AsyncClient, db_session: AsyncSession, test_event: Event
) -> None:
    person = Personnel(id=uuid.uuid4(), name="Brunner Marco", role="Feuerwehrmann", status="available")
    db_session.add(person)
    await db_session.commit()
    token = await feld_device_token(db_session, test_event.id, person.id)
    url = f"/api/feld/incidents?token={token}&personnel_id={person.id}"
    body = {
        "title": "Bachweg 4",
        "type": "elementarereignis",
        "priority": "low",
        "location_address": "Bachweg 4",
        "take_over": True,
        "client_request_id": str(uuid.uuid4()),
    }
    first = await client.post(url, json=body)
    again = await client.post(url, json=body)
    assert (first.status_code, again.status_code) == (201, 201), again.text
    assert first.json()["takeover"] != "none"
    assert again.json() == first.json()
    assert await _count(db_session, "Bachweg 4") == 1
