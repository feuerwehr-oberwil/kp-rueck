"""Einsatztagebuch API: read, append a manual line, correct one — append-only."""

import io
import uuid

import pytest
from httpx import AsyncClient
from pypdf import PdfReader
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Event, Incident

pytestmark = [pytest.mark.asyncio, pytest.mark.api]


def _cid() -> str:
    return uuid.uuid4().hex


async def test_read_returns_the_automatic_rows(editor_client: AsyncClient, test_incident: Incident):
    response = await editor_client.get(f"/api/events/{test_incident.event_id}/journal")
    assert response.status_code == 200
    body = response.json()
    (row,) = body["entries"]
    assert row["kind"] == "incident"
    assert row["category"] == "status"
    assert row["incident_title"] == "Wohnungsbrand"
    assert body["latest_seq"] == row["seq"]


async def test_unknown_event_is_404(editor_client: AsyncClient):
    response = await editor_client.get(f"/api/events/{uuid.uuid4()}/journal")
    assert response.status_code == 404


async def test_manual_line_without_and_with_incident(editor_client: AsyncClient, test_incident: Incident):
    url = f"/api/events/{test_incident.event_id}/journal"
    free = await editor_client.post(url, json={"client_id": _cid(), "text": "  Gemeindepräsident informiert "})
    assert free.status_code == 201, free.text
    assert free.json()["text"] == "Gemeindepräsident informiert"
    assert free.json()["incident_id"] is None
    assert free.json()["author_name"] == "fixture_editor"
    assert free.json()["category"] == "manual"

    linked = await editor_client.post(
        url, json={"client_id": _cid(), "text": "Anwohner evakuiert", "incident_id": str(test_incident.id)}
    )
    assert linked.status_code == 201
    assert linked.json()["incident_title"] == "Wohnungsbrand"


async def test_a_retried_post_writes_once(editor_client: AsyncClient, test_event: Event):
    url = f"/api/events/{test_event.id}/journal"
    cid = _cid()
    first = await editor_client.post(url, json={"client_id": cid, "text": "Strom Quartier Nord aus"})
    again = await editor_client.post(url, json={"client_id": cid, "text": "Strom Quartier Nord aus"})
    assert first.json()["id"] == again.json()["id"]
    rows = (await editor_client.get(url)).json()["entries"]
    assert [r["text"] for r in rows] == ["Strom Quartier Nord aus"]


async def test_incident_of_another_event_is_refused(
    editor_client: AsyncClient, test_incident: Incident, db_session: AsyncSession
):
    other = Event(id=uuid.uuid4(), name="Anderes Ereignis")
    db_session.add(other)
    await db_session.commit()
    response = await editor_client.post(
        f"/api/events/{other.id}/journal",
        json={"client_id": _cid(), "text": "x", "incident_id": str(test_incident.id)},
    )
    assert response.status_code == 422


async def test_empty_line_is_refused(editor_client: AsyncClient, test_event: Event):
    response = await editor_client.post(
        f"/api/events/{test_event.id}/journal", json={"client_id": _cid(), "text": "   "}
    )
    assert response.status_code == 422


async def test_a_viewer_reads_but_cannot_write(viewer_client: AsyncClient, test_event: Event):
    url = f"/api/events/{test_event.id}/journal"
    assert (await viewer_client.get(url)).status_code == 200
    assert (await viewer_client.post(url, json={"client_id": _cid(), "text": "x"})).status_code == 403


async def test_correction_appends_and_points_at_the_original(editor_client: AsyncClient, test_event: Event):
    url = f"/api/events/{test_event.id}/journal"
    original = (await editor_client.post(url, json={"client_id": _cid(), "text": "Strom Nord aus"})).json()
    fix1 = await editor_client.post(
        f"{url}/{original['id']}/corrections", json={"client_id": _cid(), "text": "Strom Süd aus"}
    )
    assert fix1.status_code == 201
    assert fix1.json()["corrects_id"] == original["id"]
    # a correction of the correction still points at the ORIGINAL line
    fix2 = await editor_client.post(
        f"{url}/{fix1.json()['id']}/corrections", json={"client_id": _cid(), "text": "Strom Süd und Ost aus"}
    )
    assert fix2.json()["corrects_id"] == original["id"]
    texts = [r["text"] for r in (await editor_client.get(url)).json()["entries"]]
    # nothing was overwritten
    assert texts == ["Strom Nord aus", "Strom Süd aus", "Strom Süd und Ost aus"]


async def test_automatic_rows_cannot_be_corrected(editor_client: AsyncClient, test_incident: Incident):
    url = f"/api/events/{test_incident.event_id}/journal"
    (auto,) = (await editor_client.get(url)).json()["entries"]
    response = await editor_client.post(f"{url}/{auto['id']}/corrections", json={"client_id": _cid(), "text": "x"})
    assert response.status_code == 422


async def test_since_seq_returns_what_is_new_plus_the_recent_overlap(editor_client: AsyncClient, test_event: Event):
    url = f"/api/events/{test_event.id}/journal"
    await editor_client.post(url, json={"client_id": _cid(), "text": "eins"})
    cursor = (await editor_client.get(url)).json()["latest_seq"]
    await editor_client.post(url, json={"client_id": _cid(), "text": "zwei"})
    page = (await editor_client.get(url, params={"since_seq": cursor})).json()
    # «zwei» is new; «eins» comes again because it is recent (services/journal.OVERLAP) —
    # the client merges by id. That is what keeps a late-committed row from being skipped.
    assert [r["text"] for r in page["entries"]] == ["eins", "zwei"]
    assert page["latest_seq"] > cursor
    # the cursor never goes backwards, even on an empty page
    empty = (await editor_client.get(url, params={"since_seq": page["latest_seq"] + 1000})).json()
    assert empty["latest_seq"] == page["latest_seq"] + 1000


async def test_there_is_no_edit_or_delete(editor_client: AsyncClient, test_event: Event):
    url = f"/api/events/{test_event.id}/journal"
    row = (await editor_client.post(url, json={"client_id": _cid(), "text": "eins"})).json()
    assert (await editor_client.delete(f"{url}/{row['id']}")).status_code == 404
    assert (await editor_client.put(f"{url}/{row['id']}", json={"text": "x"})).status_code == 404


async def test_same_id_with_a_different_line_is_a_conflict(editor_client: AsyncClient, test_event: Event):
    url = f"/api/events/{test_event.id}/journal"
    cid = _cid()
    assert (await editor_client.post(url, json={"client_id": cid, "text": "Strom Nord aus"})).status_code == 201
    edited = await editor_client.post(url, json={"client_id": cid, "text": "Strom Süd aus"})
    assert edited.status_code == 409
    texts = [r["text"] for r in (await editor_client.get(url)).json()["entries"]]
    assert texts == ["Strom Nord aus"]


async def test_two_copies_racing_into_the_index_answer_with_one_row(
    editor_client: AsyncClient, test_event: Event, db_session: AsyncSession, monkeypatch
):
    """The pre-check sees nothing (the other copy has not committed yet), the insert hits
    the unique index — the answer is the row the other copy wrote, not a 500."""
    from app.api import journal as journal_api
    from app.models import JournalEntry

    cid = _cid()
    db_session.add(JournalEntry(event_id=test_event.id, kind="manual", text="Doppelt getippt", client_id=cid))
    await db_session.commit()

    real = journal_api._by_client_id
    calls = {"n": 0}

    async def blind_first(db, event_id, client_id):
        calls["n"] += 1
        return None if calls["n"] == 1 else await real(db, event_id, client_id)

    monkeypatch.setattr(journal_api, "_by_client_id", blind_first)
    response = await editor_client.post(
        f"/api/events/{test_event.id}/journal", json={"client_id": cid, "text": "Doppelt getippt"}
    )
    assert response.status_code == 201, response.text
    assert response.json()["text"] == "Doppelt getippt"
    assert calls["n"] == 2
    # (read straight from the session: the request's rollback expired the shared test
    # session's objects, which a second request through the app would trip over)
    from sqlalchemy import func, select

    count = await db_session.scalar(select(func.count()).where(JournalEntry.client_id == cid))
    assert count == 1


async def test_a_deleted_einsatz_is_marked(
    editor_client: AsyncClient, test_incident: Incident, db_session: AsyncSession
):
    from datetime import UTC, datetime

    test_incident.deleted_at = datetime.now(UTC)
    await db_session.commit()
    (row,) = (await editor_client.get(f"/api/events/{test_incident.event_id}/journal")).json()["entries"]
    assert row["incident_deleted"] is True
    assert row["incident_title"] == "Wohnungsbrand"


# --- Pendenzen (sweep 04.12.2026, block 27) ----------------------------------------------


def _in(minutes: int) -> str:
    from datetime import UTC, datetime, timedelta

    return (datetime.now(UTC) + timedelta(minutes=minutes)).isoformat()


async def test_a_pendenz_is_ticked_off_by_a_new_row_once(editor_client: AsyncClient, test_event: Event):
    url = f"/api/events/{test_event.id}/journal"
    pendenz = (
        await editor_client.post(url, json={"client_id": _cid(), "text": "Melderin zurückrufen", "due_at": _in(30)})
    ).json()
    assert pendenz["due_at"] is not None
    # the tick repeats the NEWEST wording; the Pendenz keeps its due time through a correction
    await editor_client.post(
        f"{url}/{pendenz['id']}/corrections", json={"client_id": _cid(), "text": "Melderin Huber zurückrufen"}
    )
    done = await editor_client.post(f"{url}/{pendenz['id']}/done", json={"client_id": _cid()})
    assert done.status_code == 201, done.text
    assert done.json()["resolves_id"] == pendenz["id"]
    assert done.json()["text"] == "Melderin Huber zurückrufen"
    # another board ticks it too: the same row, not a second one
    again = await editor_client.post(f"{url}/{pendenz['id']}/done", json={"client_id": _cid()})
    assert again.json()["id"] == done.json()["id"]
    rows = (await editor_client.get(url)).json()["entries"]
    assert [r["resolves_id"] for r in rows].count(pendenz["id"]) == 1
    assert next(r for r in rows if r["id"] == pendenz["id"])["due_at"] == pendenz["due_at"]
    # the tick itself is not a line to correct
    fix = await editor_client.post(f"{url}/{done.json()['id']}/corrections", json={"client_id": _cid(), "text": "x"})
    assert fix.status_code == 422


async def test_only_a_pendenz_can_be_ticked(editor_client: AsyncClient, test_event: Event):
    url = f"/api/events/{test_event.id}/journal"
    line = (await editor_client.post(url, json={"client_id": _cid(), "text": "Strom Nord aus"})).json()
    response = await editor_client.post(f"{url}/{line['id']}/done", json={"client_id": _cid()})
    assert response.status_code == 422


async def test_a_due_time_beyond_a_day_is_refused(editor_client: AsyncClient, test_event: Event):
    response = await editor_client.post(
        f"/api/events/{test_event.id}/journal",
        json={"client_id": _cid(), "text": "Übermorgen", "due_at": _in(48 * 60)},
    )
    assert response.status_code == 422


async def test_two_boards_ticking_at_once_answer_with_one_row(
    editor_client: AsyncClient, test_event: Event, db_session: AsyncSession, monkeypatch
):
    """Both pre-checks see no tick yet; the second insert hits the unique `resolves_id` and
    answers with the first board's row, not a 500."""
    from datetime import UTC, datetime, timedelta

    from sqlalchemy import func, select

    from app.api import journal as journal_api
    from app.models import JournalEntry

    pendenz = JournalEntry(
        event_id=test_event.id,
        kind="manual",
        text="Netzbetreiber fragen",
        due_at=datetime.now(UTC) + timedelta(hours=1),
    )
    db_session.add(pendenz)
    await db_session.flush()
    db_session.add(
        JournalEntry(event_id=test_event.id, kind="manual", text="Netzbetreiber fragen", resolves_id=pendenz.id)
    )
    await db_session.commit()
    pendenz_id = pendenz.id

    real = journal_api._done_row
    calls = {"n": 0}

    async def blind_first(db, entry_id):
        calls["n"] += 1
        return None if calls["n"] == 1 else await real(db, entry_id)

    monkeypatch.setattr(journal_api, "_done_row", blind_first)
    response = await editor_client.post(
        f"/api/events/{test_event.id}/journal/{pendenz_id}/done", json={"client_id": _cid()}
    )
    assert response.status_code == 201, response.text
    assert calls["n"] == 2
    count = await db_session.scalar(select(func.count()).where(JournalEntry.resolves_id == pendenz_id))
    assert count == 1


async def test_the_bell_warns_when_a_pendenz_is_due_and_the_tick_dismisses_it(
    editor_client: AsyncClient, test_incident: Incident, db_session: AsyncSession
):
    from datetime import UTC, datetime, timedelta

    from sqlalchemy import select

    from app.models import JournalEntry, Notification
    from app.services.notification_service import evaluate_notifications

    now = datetime.now(UTC)
    due_time = now - timedelta(minutes=11)
    due = JournalEntry(
        event_id=test_incident.event_id,
        incident_id=test_incident.id,
        kind="manual",
        text="Melderin zurückrufen",
        due_at=due_time,
    )
    later = JournalEntry(
        event_id=test_incident.event_id, kind="manual", text="Gemeindepräsident", due_at=now + timedelta(minutes=34)
    )
    db_session.add_all([due, later])
    await db_session.commit()
    due_id, event_id = due.id, test_incident.event_id

    async def warnings() -> list[Notification]:
        rows = await db_session.scalars(
            select(Notification).where(Notification.type == "journal_due").execution_options(populate_existing=True)
        )
        return list(rows.all())

    await evaluate_notifications(db_session, event_id)
    await evaluate_notifications(db_session, event_id)  # a second tick of the watch adds nothing
    await db_session.commit()
    (warning,) = await warnings()
    assert warning.severity == "warning"
    assert warning.incident_id == test_incident.id
    assert warning.params["entry_id"] == str(due_id)
    # the same id on a standby box that saw it fall due too: the sync merges one row
    assert warning.id == uuid.uuid5(uuid.NAMESPACE_URL, f"kp-journal-due:{due_id}")
    assert warning.created_at == due_time
    assert warning.params["text"] == "Melderin zurückrufen"
    assert not warning.dismissed

    # the Einsatz moves: the place is only in `params`, and the open warning follows it
    test_incident.location_address = "Rebbergstrasse 31"
    await db_session.commit()
    await evaluate_notifications(db_session, event_id)
    await db_session.commit()
    (warning,) = await warnings()
    assert warning.params["place"] == "Rebbergstrasse 31"

    done = await editor_client.post(f"/api/events/{event_id}/journal/{due_id}/done", json={"client_id": _cid()})
    assert done.status_code == 201, done.text
    (warning,) = await warnings()
    assert warning.dismissed


async def test_a_retried_pendenz_finds_its_row_after_the_due_time(editor_client: AsyncClient, test_event: Event):
    """The answer to the first POST was lost; the retry comes after the Pendenz fell due."""
    url = f"/api/events/{test_event.id}/journal"
    body = {"client_id": _cid(), "text": "Melderin zurückrufen", "due_at": _in(-10)}
    first = await editor_client.post(url, json=body)
    again = await editor_client.post(url, json=body)
    assert first.status_code == again.status_code == 201, again.text
    assert again.json()["id"] == first.json()["id"]


async def test_open_pendenzen_reach_the_footer_the_archive_check_and_the_lageblatt(
    editor_client: AsyncClient, test_event: Event
):
    """Fable hunt 11.12.2026 (kp-rueck-2): an open Pendenz was only in the Verlauf. The board's
    count, the archive dialog's Restliste and the Lageblatt (the outage paper) read the same
    list: open ones, soonest due first, in their newest wording – a ticked one is gone."""
    url = f"/api/events/{test_event.id}/journal"

    async def pendenz(text: str, minutes: int) -> str:
        body = {"client_id": _cid(), "text": text, "due_at": _in(minutes)}
        return (await editor_client.post(url, json=body)).json()["id"]

    later = await pendenz("Nachkontrolle Keller", 90)
    sooner = await pendenz("Melderin zurückrufen", 20)
    ticked = await pendenz("Strom Quartier prüfen", 10)
    await editor_client.post(url, json={"client_id": _cid(), "text": "Gemeindepräsident informiert"})
    for text in ("Melderin Huber zurückrufen", "Melderin Huber 079 zurückrufen"):
        await editor_client.post(f"{url}/{sooner}/corrections", json={"client_id": _cid(), "text": text})
    await editor_client.post(f"{url}/{ticked}/done", json={"client_id": _cid()})

    footer = (await editor_client.get(f"{url}/pendenzen")).json()
    assert [(row["id"], row["text"]) for row in footer] == [
        (sooner, "Melderin Huber 079 zurückrufen"),
        (later, "Nachkontrolle Keller"),
    ]
    restliste = (await editor_client.get(f"/api/events/{test_event.id}/restliste")).json()
    assert [row["id"] for row in restliste["open_pendenzen"]] == [sooner, later]

    pdf = await editor_client.get(f"/api/exports/events/{test_event.id}/lageblatt")
    page_one = PdfReader(io.BytesIO(pdf.content)).pages[0].extract_text()
    assert "Offene Pendenzen (2)" in page_one
    assert "Melderin Huber 079 zurückrufen" in page_one
    assert "Strom Quartier prüfen" not in page_one


@pytest.mark.asyncio
async def test_the_lageblatt_prints_long_pendenzen_in_full_across_pages(editor_client: AsyncClient, test_event: Event):
    """Sol review: the outage paper is the instruction – no cut wording, and a long list goes on."""
    url = f"/api/events/{test_event.id}/journal"
    long_text = "Hydrant Bielstrasse prüfen " * 70 + "ENDE-DER-ANWEISUNG"
    assert len(long_text) <= 2000
    for minutes in range(5, 85):
        text = long_text if minutes == 84 else f"Pendenz {minutes}"
        await editor_client.post(url, json={"client_id": _cid(), "text": text, "due_at": _in(minutes)})

    pdf = await editor_client.get(f"/api/exports/events/{test_event.id}/lageblatt")
    assert pdf.status_code == 200
    pages = [page.extract_text() for page in PdfReader(io.BytesIO(pdf.content)).pages]
    assert "Offene Pendenzen (80)" in pages[0]
    # The long one is due last: it ends on a later page, its final words included.
    assert len(pages) > 1
    assert "ENDE-DER-ANWEISUNG" in pages[-1]
