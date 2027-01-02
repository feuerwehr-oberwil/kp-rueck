"""`GET /api/stats/incidents`: which cards leave the board, and what of them."""

from datetime import UTC, datetime, timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models import DiveraEmergency, Event, Incident, JournalEntry

TOKEN = "test-export-token"
URL = "/api/stats/incidents"


@pytest.fixture
def token(monkeypatch):
    monkeypatch.setattr(settings, "incident_export_token", TOKEN)
    return {"X-Stats-Token": TOKEN}


def card(event: Event, address: str, **fields) -> Incident:
    values = {
        "title": "Baum auf Dach bei Familie Muster",
        "type": "elementarereignis",
        "priority": "low",
        "status": "complete",
        "source": "intake",
        "contact": "Frau Muster",
        "contact_phone": "079 000 00 00",
    }
    return Incident(event_id=event.id, location_address=address, **(values | fields))


@pytest.mark.asyncio
@pytest.mark.api
async def test_only_closed_real_einsaetze_without_people(client: AsyncClient, db_session: AsyncSession, token):
    now = datetime.now(UTC)
    real, training = Event(name="Sturm"), Event(name="Übung", training_flag=True)
    db_session.add_all([real, training])
    await db_session.flush()
    db_session.add_all(
        [
            first := card(real, "Beispielweg 1"),
            card(real, "Offen 2", status="incoming"),
            card(real, "Gelöscht 3", deleted_at=now),
            card(real, "Alt 4", created_at=now - timedelta(days=91)),
            card(training, "Übung 5"),
        ]
    )
    await db_session.flush()
    db_session.add(DiveraEmergency(title="Baum", divera_number="E-123", created_incident_id=first.id))
    # A Notiz of the card: it names people too, and stays out like the contact.
    db_session.add(JournalEntry(event_id=real.id, incident_id=first.id, kind="manual", text="Schlüssel beim Nachbarn"))
    await db_session.commit()

    response = await client.get(URL, headers=token)

    assert response.status_code == 200
    rows = response.json()
    assert [r["location_address"] for r in rows] == ["Beispielweg 1"]
    assert rows[0]["alarm_number"] == "E-123"
    assert set(rows[0]) == {
        "id",
        "type",
        "location_address",
        "source",
        "source_ref",
        "alarm_number",
        "created_at",
        "completed_at",
    }


@pytest.mark.asyncio
@pytest.mark.api
async def test_a_wrong_or_missing_token_is_refused(client: AsyncClient, token):
    assert (await client.get(URL)).status_code == 403
    assert (await client.get(URL, headers={"X-Stats-Token": "falsch"})).status_code == 403


@pytest.mark.asyncio
@pytest.mark.api
async def test_without_a_configured_token_nobody_reads(client: AsyncClient, monkeypatch):
    monkeypatch.setattr(settings, "incident_export_token", "")
    assert (await client.get(URL, headers={"X-Stats-Token": ""})).status_code == 403
