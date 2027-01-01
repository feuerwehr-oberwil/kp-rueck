"""«Notizen» of an Einsatz are the manual Verlauf lines linked to it (`services/incident_notes.py`):
written from the card, corrected like a Verlauf line, and read by the card, the Chronik, the
Feld link, the slip, the Lageblatt and the Einsatztagebuch."""

from datetime import UTC, datetime, timedelta

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.crud.print_jobs import build_assignment_payload
from app.models import Event, Incident, IncidentAssignment, JournalEntry, Personnel, User
from app.services.audit_export_service import collect_event_report_data
from app.services.lageblatt_service import _detail_rows
from app.services.pdf_report_service import build_journal_entries
from app.services.rapport_rows import LOCAL_TZ
from app.services.settings import NOTE_QUICK_TEXTS, read
from tests.conftest import feld_device_token
from tests.notes import operator_note


async def _write(client: AsyncClient, event: Event, incident: Incident, text: str, client_id: str) -> dict:
    response = await client.post(
        f"/api/events/{event.id}/journal",
        json={"client_id": client_id, "text": text, "incident_id": str(incident.id)},
    )
    assert response.status_code == 201, response.text
    return response.json()


async def _card(client: AsyncClient, incident: Incident) -> dict:
    return (await client.get(f"/api/incidents/{incident.id}")).json()


async def test_a_line_written_on_an_einsatz_is_its_newest_notiz(
    editor_client: AsyncClient, test_event: Event, test_incident: Incident, test_editor: User
):
    await _write(editor_client, test_event, test_incident, "Rückruf folgt", "n1")
    await _write(editor_client, test_event, test_incident, "Kein Einsatz nötig", "n2")
    # A Verlauf line without an Einsatz is no Notiz of any card.
    plain = await editor_client.post(
        f"/api/events/{test_event.id}/journal", json={"client_id": "n3", "text": "Strom Quartier aus"}
    )
    assert plain.status_code == 201

    notes = (await _card(editor_client, test_incident))["notes"]
    assert [(note["text"], note["author"], note["origin"]) for note in notes] == [
        ("Kein Einsatz nötig", test_editor.display_name or test_editor.username, None),
        ("Rückruf folgt", test_editor.display_name or test_editor.username, None),
    ]
    # The board reads the same list with the whole Ereignis.
    board = (await editor_client.get("/api/incidents/board", params={"event_id": str(test_event.id)})).json()
    (card,) = [row for row in board if row["id"] == str(test_incident.id)]
    assert [note["text"] for note in card["notes"]] == ["Kein Einsatz nötig", "Rückruf folgt"]
    # And it stands in the Verlauf of the Ereignis, linked to its Einsatz.
    journal = (await editor_client.get(f"/api/events/{test_event.id}/journal")).json()["entries"]
    assert {(e["text"], e["incident_id"]) for e in journal if e["kind"] == "manual"} == {
        ("Rückruf folgt", str(test_incident.id)),
        ("Kein Einsatz nötig", str(test_incident.id)),
        ("Strom Quartier aus", None),
    }


async def test_a_correction_shows_the_new_wording_at_the_old_time_and_a_tick_is_no_notiz(
    editor_client: AsyncClient, test_event: Event, test_incident: Incident
):
    written = await _write(editor_client, test_event, test_incident, "Eigentümer erledigt selbt", "n1")
    corrected = await editor_client.post(
        f"/api/events/{test_event.id}/journal/{written['id']}/corrections",
        json={"client_id": "c1", "text": "Eigentümer erledigt selbst"},
    )
    assert corrected.status_code == 201, corrected.text
    # A Pendenz on the Einsatz is a Notiz; its «Erledigt» row repeats it and is none.
    due = (datetime.now(UTC) + timedelta(hours=1)).isoformat()
    pendenz = await editor_client.post(
        f"/api/events/{test_event.id}/journal",
        json={"client_id": "p1", "text": "Melder zurückrufen", "incident_id": str(test_incident.id), "due_at": due},
    )
    assert pendenz.status_code == 201, pendenz.text
    done = await editor_client.post(
        f"/api/events/{test_event.id}/journal/{pendenz.json()['id']}/done", json={"client_id": "d1"}
    )
    assert done.status_code == 201, done.text

    notes = (await _card(editor_client, test_incident))["notes"]
    assert [(note["id"], note["text"], note["corrected"]) for note in notes] == [
        (pendenz.json()["id"], "Melder zurückrufen", False),
        (written["id"], "Eigentümer erledigt selbst", True),
    ]
    assert notes[1]["at"] == written["occurred_at"]


async def test_a_viewer_reads_the_notizen_and_cannot_write_one(
    viewer_client: AsyncClient, db_session: AsyncSession, test_event: Event, test_incident: Incident
):
    await operator_note(db_session, test_incident, "Rückruf folgt")
    await db_session.commit()

    assert [note["text"] for note in (await _card(viewer_client, test_incident))["notes"]] == ["Rückruf folgt"]
    refused = await viewer_client.post(
        f"/api/events/{test_event.id}/journal",
        json={"client_id": "v1", "text": "x", "incident_id": str(test_incident.id)},
    )
    assert refused.status_code == 403


async def test_the_chronik_lists_the_notizen_of_its_einsatz(
    editor_client: AsyncClient, test_event: Event, test_incident: Incident
):
    await _write(editor_client, test_event, test_incident, "An Werkhof übergeben", "n1")

    events = (await editor_client.get(f"/api/incidents/{test_incident.id}/timeline")).json()["events"]
    (note,) = [e for e in events if e["event_type"] == "journal" and e["journal_kind"] == "manual"]
    assert note["message"] == "An Werkhof übergeben"
    assert note["actor_name"]


async def test_the_crew_on_the_feld_link_reads_the_notizen_of_its_own_einsatz_only(
    client: AsyncClient, db_session: AsyncSession, test_event: Event, test_user: User, test_incident: Incident
):
    other = Incident(
        title="Fremde Stelle", type="elementarereignis", priority="low", status="active", event_id=test_event.id
    )
    person = Personnel(name="Muster Hans", role="Feuerwehrmann", status="available")
    db_session.add_all([other, person])
    await db_session.flush()
    db_session.add(IncidentAssignment(incident_id=test_incident.id, resource_type="personnel", resource_id=person.id))
    await operator_note(db_session, test_incident, "Melder wartet vor dem Haus")
    await operator_note(db_session, other, "Nur für den KP der anderen Stelle")
    await db_session.commit()

    token = await feld_device_token(db_session, test_event.id, person.id)
    response = await client.get(f"/api/feld/assignments/{person.id}?token={token}")

    assert response.status_code == 200, response.text
    (mine,) = response.json()["assignments"]
    assert [(note["text"], note["author"]) for note in mine["notes"]] == [("Melder wartet vor dem Haus", "Keller Max")]
    assert "anderen Stelle" not in response.text


async def test_paper_prints_the_notizen_newest_first_with_time_and_author(
    db_session: AsyncSession, test_event: Event, test_incident: Incident
):
    first = datetime(2027, 1, 1, 18, 12, tzinfo=UTC)
    taken_over = JournalEntry(
        event_id=test_event.id,
        incident_id=test_incident.id,
        kind="manual",
        text="Hund im Haus",
        data={"origin": "taken_over"},
        occurred_at=first,
    )
    db_session.add(taken_over)
    newest = await operator_note(db_session, test_incident, "Kein Einsatz nötig")
    newest.occurred_at = first + timedelta(minutes=14)
    await db_session.commit()
    await db_session.refresh(test_incident)
    # `build_assignment_payload` walks `incident.assignments`: it arrives loaded, as in production.
    await db_session.refresh(test_incident, attribute_names=["assignments"])

    # The slip of the crew: one line per Notiz, the text taken over from the old field is marked.
    payload = await build_assignment_payload(db_session, test_incident)
    assert payload["internal_notes"] == "19:26 Kein Einsatz nötig (Keller Max)\n19:12 Hund im Haus (übernommen)"

    data = await collect_event_report_data(db_session, test_event.id)
    # The Lageblatt, where «Interne Notizen» stood.
    rows = dict(_detail_rows(data, data.incidents[0], ""))
    assert rows["Notizen"] == "01.01. 19:26 Kein Einsatz nötig (Keller Max)\n01.01. 19:12 Hund im Haus (übernommen)"
    # The Einsatztagebuch: time, number and place of the Einsatz, the text, the author.
    lines = [
        (entry.timestamp.astimezone(LOCAL_TZ).strftime("%H:%M"), entry.incident_ref, entry.text)
        for entry in build_journal_entries(data)
        if entry.text.startswith(("Kein Einsatz", "Hund"))
    ]
    ref = f"#{test_incident.number} {test_incident.title}"
    assert lines == [
        ("19:12", ref, "Hund im Haus (übernommen)"),
        ("19:26", ref, "Kein Einsatz nötig (Keller Max)"),
    ]


async def test_the_one_tap_texts_are_a_station_setting_with_the_eight_as_default(db_session: AsyncSession):
    texts = await read(db_session, NOTE_QUICK_TEXTS)
    assert [text.removesuffix(" *") for text in texts] == [
        "Kein Einsatz nötig",
        "Eigentümer erledigt selbst",
        "Rückruf folgt",
        "Fehlalarm",
        "An Werkhof übergeben",
        "An Förster übergeben",
        "Melder nicht erreichbar",
        "Vor Ort nichts festgestellt",
    ]
    # « *» marks a text that ends a short call: all but «Rückruf folgt» and «Melder nicht erreichbar».
    assert [text for text in texts if not text.endswith(" *")] == ["Rückruf folgt", "Melder nicht erreichbar"]
