"""`d3a7c5e9b1f4` moves the free text of «Notizen» into the Verlauf, and its downgrade puts it back."""

import asyncio
import threading
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

from alembic.config import Config
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from alembic import command
from app.config import settings
from tests.conftest import create_scratch_database, drop_scratch_database, worker_database_url

BEFORE, ENTRIES = "c6f2a9d4e7b1", "d3a7c5e9b1f4"
# The revision right below ENTRIES. The migrations between BEFORE and it leave `incidents` alone.
PREVIOUS = "e5a9c3d7b1f4"
LONG = "Hund im Haus\n\nWeitere Meldung #7 14:32 (Telefon): Wasser im Keller\nNachtrag Melder: Zufahrt frei"


def _config() -> Config:
    cfg = Config()
    cfg.set_main_option("script_location", str(Path(__file__).resolve().parents[2] / "alembic"))
    return cfg


async def _run(url: str, statements: list[tuple[str, dict]], *, autocommit: bool = False) -> None:
    engine = create_async_engine(url, isolation_level="AUTOCOMMIT" if autocommit else None)
    try:
        async with engine.begin() as conn:
            for sql, params in statements:
                await conn.execute(text(sql), params)
    finally:
        await engine.dispose()


async def _all(url: str, sql: str) -> list:
    engine = create_async_engine(url)
    try:
        async with engine.connect() as conn:
            return list(await conn.execute(text(sql)))
    finally:
        await engine.dispose()


def _seed(event: UUID, incidents: dict[UUID, str | None], created: datetime) -> list[tuple[str, dict]]:
    """Raw SQL: the schema as of BEFORE, which the ORM models no longer describe."""
    return [
        (
            "INSERT INTO events (id, name, training_flag, auto_attach_divera, feld_code) "
            "VALUES (:id, 'Sturm', false, false, '1234')",
            {"id": event},
        ),
        *(
            (
                "INSERT INTO incidents (id, event_id, title, type, priority, status, internal_notes, created_at) "
                "VALUES (:id, :event, 'Keller', 'elementarereignis', 'low', 'incoming', :notes, :created)",
                {"id": incident, "event": event, "notes": notes, "created": created},
            )
            for incident, notes in incidents.items()
        ),
    ]


NOTES_SQL = "SELECT incident_id, text, data, occurred_at, author_name, kind FROM journal_entries WHERE kind = 'manual'"


def test_each_text_becomes_one_entry_and_comes_back_on_downgrade(monkeypatch):
    url = worker_database_url(suffix="_notizen")
    asyncio.run(create_scratch_database(url))
    monkeypatch.setattr(settings, "database_url", url)
    cfg = _config()
    event, filled, long, empty, blank = (uuid4() for _ in range(5))
    created = datetime.now(UTC).replace(microsecond=0) - timedelta(hours=3)
    try:
        command.upgrade(cfg, BEFORE)
        asyncio.run(_run(url, _seed(event, {filled: "  Strom aus ", long: LONG, empty: None, blank: " \n "}, created)))

        command.upgrade(cfg, ENTRIES)
        entries = {row.incident_id: row for row in asyncio.run(_all(url, NOTES_SQL))}
        # One entry per Einsatz that had a text; a text of several Nachträge stays one entry, whole.
        assert set(entries) == {filled, long}
        # As it stood, blanks and all: only the question «is there a text» trims.
        assert entries[filled].text == "  Strom aus "
        assert entries[long].text == LONG
        for row in entries.values():
            assert row.data == {"origin": "taken_over"}
            assert row.occurred_at == created
            assert row.author_name is None
        columns = asyncio.run(
            _all(url, "SELECT column_name FROM information_schema.columns WHERE table_name = 'incidents'")
        )
        assert "internal_notes" not in {row.column_name for row in columns}

        # A second run of the data move (a standby box after the mirror delivered the rows) adds nothing.
        command.stamp(cfg, PREVIOUS)
        asyncio.run(_run(url, [("ALTER TABLE incidents ADD COLUMN internal_notes text", {})]))
        asyncio.run(_run(url, [("UPDATE incidents SET internal_notes = 'Strom aus' WHERE id = :id", {"id": filled})]))
        command.upgrade(cfg, ENTRIES)
        assert len(asyncio.run(_all(url, NOTES_SQL))) == 2

        # The way back: a corrected entry returns in its newest wording, a Notiz written since stays a line.
        taken_over = asyncio.run(_all(url, f"SELECT id FROM journal_entries WHERE incident_id = '{filled}'"))[0].id
        line_sql = (
            "INSERT INTO journal_entries (id, event_id, incident_id, kind, text, corrects_id) "
            "VALUES (:id, :event, :incident, 'manual', :text, :corrects)"
        )
        asyncio.run(
            _run(
                url,
                [
                    (
                        line_sql,
                        {
                            "id": uuid4(),
                            "event": event,
                            "incident": filled,
                            "text": "Strom wieder da",
                            "corrects": taken_over,
                        },
                    ),
                    (
                        line_sql,
                        {
                            "id": uuid4(),
                            "event": event,
                            "incident": empty,
                            "text": "Kein Einsatz nötig",
                            "corrects": None,
                        },
                    ),
                ],
            )
        )
        command.downgrade(cfg, PREVIOUS)
        texts = {
            row.id: row.internal_notes for row in asyncio.run(_all(url, "SELECT id, internal_notes FROM incidents"))
        }
        assert texts == {filled: "Strom wieder da", long: LONG, empty: None, blank: None}
        left = asyncio.run(_all(url, NOTES_SQL))
        assert [(row.incident_id, row.text) for row in left] == [(empty, "Kein Einsatz nötig")]
    finally:
        asyncio.run(drop_scratch_database(url))


def test_a_text_saved_while_the_migration_starts_is_in_the_entry(monkeypatch):
    """A backend of the version before writes the column until it is replaced: the migration waits
    for that write instead of copying the text from before it and dropping the column over it."""
    url = worker_database_url(suffix="_notizen_lock")
    asyncio.run(create_scratch_database(url))
    monkeypatch.setattr(settings, "database_url", url)
    cfg = _config()
    event, incident = uuid4(), uuid4()
    in_flight, migrated = threading.Event(), threading.Event()

    async def late_write() -> None:
        engine = create_async_engine(url)
        try:
            async with engine.begin() as conn:
                await conn.execute(
                    text("UPDATE incidents SET internal_notes = 'Strom wieder da' WHERE id = :id"), {"id": incident}
                )
                in_flight.set()
                # Long enough for the migration to reach its first statement.
                await asyncio.to_thread(migrated.wait, 2)
        finally:
            await engine.dispose()

    try:
        command.upgrade(cfg, BEFORE)
        asyncio.run(_run(url, _seed(event, {incident: "Strom aus"}, datetime.now(UTC))))
        writer = threading.Thread(target=lambda: asyncio.run(late_write()))
        writer.start()
        assert in_flight.wait(10)

        command.upgrade(cfg, ENTRIES)
        migrated.set()
        writer.join()
        assert [row.text for row in asyncio.run(_all(url, NOTES_SQL))] == ["Strom wieder da"]
    finally:
        migrated.set()
        asyncio.run(drop_scratch_database(url))


def test_a_mirror_writes_only_the_entries_of_the_ereignisse_it_leads(monkeypatch):
    """A standby box gets the other entries from the hosted board through the mirror."""
    url = worker_database_url(suffix="_notizen_mirror")
    asyncio.run(create_scratch_database(url))
    monkeypatch.setattr(settings, "database_url", url)
    cfg = _config()
    mirrored_event, led_event, mirrored, led = (uuid4() for _ in range(4))
    created = datetime.now(UTC).replace(microsecond=0)
    try:
        command.upgrade(cfg, BEFORE)
        asyncio.run(_run(url, _seed(mirrored_event, {mirrored: "kommt vom Spiegel"}, created)))
        asyncio.run(_run(url, _seed(led_event, {led: "auf der Box geschrieben"}, created)))
        asyncio.run(
            _run(
                url,
                [
                    (
                        "INSERT INTO event_leads (event_id, holder, since) VALUES (:id, 'standby', now())",
                        {"id": led_event},
                    )
                ],
            )
        )
        asyncio.run(
            _run(
                url,
                [
                    (
                        "CREATE SUBSCRIPTION kp_standby CONNECTION 'dbname=nowhere' PUBLICATION kp_standby "
                        "WITH (connect = false, slot_name = NONE)",
                        {},
                    )
                ],
                autocommit=True,
            )
        )

        command.upgrade(cfg, ENTRIES)
        assert [(row.incident_id, row.text) for row in asyncio.run(_all(url, NOTES_SQL))] == [
            (led, "auf der Box geschrieben")
        ]
    finally:
        # A subscription holds its database: it goes first (it has no slot, so nothing is asked of a publisher).
        asyncio.run(_run(url, [("DROP SUBSCRIPTION IF EXISTS kp_standby", {})], autocommit=True))
        asyncio.run(drop_scratch_database(url))
