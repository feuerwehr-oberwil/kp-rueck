"""Sperrungen on the Lagekarte (block 31 C): set, re-word, remove – and an archived Ereignis
takes no change."""

from datetime import UTC, datetime

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Event

pytestmark = [pytest.mark.asyncio, pytest.mark.api]


async def _list(client: AsyncClient, event: Event) -> list[dict]:
    response = await client.get(f"/api/closures/?event_id={event.id}")
    assert response.status_code == 200, response.text
    return response.json()


async def test_set_reword_remove(editor_client: AsyncClient, test_event: Event):
    created = await editor_client.post(
        "/api/closures/",
        json={
            "event_id": str(test_event.id),
            "latitude": 47.51,
            "longitude": 7.56,
            "text": "  Hauptstrasse gesperrt  ",
        },
    )
    assert created.status_code == 201, created.text
    closure = created.json()
    assert closure["text"] == "Hauptstrasse gesperrt"
    assert [c["id"] for c in await _list(editor_client, test_event)] == [closure["id"]]

    renamed = await editor_client.patch(f"/api/closures/{closure['id']}", json={"text": "Hauptstrasse gesperrt – Baum"})
    assert renamed.status_code == 200
    assert (await _list(editor_client, test_event))[0]["text"] == "Hauptstrasse gesperrt – Baum"

    assert (await editor_client.delete(f"/api/closures/{closure['id']}")).status_code == 204
    assert await _list(editor_client, test_event) == []
    assert (await editor_client.delete(f"/api/closures/{closure['id']}")).status_code == 404


async def test_blank_text_is_refused(editor_client: AsyncClient, test_event: Event):
    body = {"event_id": str(test_event.id), "latitude": 47.51, "longitude": 7.56, "text": "   "}
    assert (await editor_client.post("/api/closures/", json=body)).status_code == 422


async def test_archived_event_takes_no_change(editor_client: AsyncClient, db_session: AsyncSession, test_event: Event):
    created = await editor_client.post(
        "/api/closures/",
        json={"event_id": str(test_event.id), "latitude": 47.51, "longitude": 7.56, "text": "Baum auf Strasse"},
    )
    test_event.archived_at = datetime.now(UTC)
    await db_session.commit()
    refused = await editor_client.delete(f"/api/closures/{created.json()['id']}")
    assert refused.status_code == 409
    assert refused.json()["code"] == "event_archived"
