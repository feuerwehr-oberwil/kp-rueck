"""The orphan photo sweep (background/photo_orphans.py): files a crash left without their
report row go, and no file a row points at ever does."""

import os
import shutil
import time
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest

from app.background.photo_orphans import sweep_orphan_photos
from app.models import RekoReport, RekoReportFolded, SchadenplatzReport
from app.services.photo_storage import photo_storage

pytestmark = pytest.mark.asyncio

#: «Now» for the sweep: two days ahead, so every file written by the test counts as old
#: (a file's change time cannot be set back; a FRESH file gets a modification time ahead).
LATER = datetime.now(UTC) + timedelta(days=2)


@pytest.fixture
def photos_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(photo_storage, "photos_dir", tmp_path)
    return tmp_path


def _file(folder, name: str):
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / name
    path.write_bytes(b"\xff\xd8\xff photo")
    return path


async def test_only_files_no_row_names_go(db_session, test_incident, photos_dir):
    incident_dir = photos_dir / str(test_incident.id)
    reko = _file(incident_dir, "reko.jpg")
    rapport = _file(incident_dir, "rapport.jpg")
    folded = _file(incident_dir, "folded.jpg")
    orphan = _file(incident_dir, "crash.jpg")
    partial = _file(incident_dir, "copy.jpg.part")
    db_session.add(RekoReport(incident_id=test_incident.id, token="t", is_draft=False, photos_json=["reko.jpg"]))
    db_session.add(
        SchadenplatzReport(
            incident_id=test_incident.id, is_draft=True, personnel_count_corrected=False, photos_json=["rapport.jpg"]
        )
    )
    db_session.add(
        RekoReportFolded(id=uuid4(), incident_id=test_incident.id, kept=False, row_json={"photos_json": ["folded.jpg"]})
    )
    await db_session.flush()

    assert await sweep_orphan_photos(db_session, now=LATER) == 2

    assert reko.exists() and rapport.exists() and folded.exists()
    assert not orphan.exists() and not partial.exists()


async def test_a_young_file_and_a_fresh_merge_copy_stay(db_session, test_incident, photos_dir):
    """An upload whose row is still on its way is young; a merge copy keeps its source's
    modification time (copy2) but is new by its change time."""
    incident_dir = photos_dir / str(test_incident.id)
    young = _file(incident_dir, "uploading.jpg")
    ahead = (LATER - timedelta(hours=1)).timestamp()
    os.utime(young, (ahead, ahead))

    source = _file(photos_dir / str(uuid4()), "merged.jpg")
    long_ago = time.time() - 30 * 24 * 3600
    os.utime(source, (long_ago, long_ago))
    copy = incident_dir / "merged.jpg"
    shutil.copy2(source, copy)
    assert copy.stat().st_mtime < time.time() - 24 * 3600  # looks old by mtime alone

    # The sweep runs NOW: the copy is a day younger than the cut by its change time.
    assert await sweep_orphan_photos(db_session) == 0
    assert copy.exists()
    # Two days on, the young upload is still within the day, the unreferenced copies are not.
    assert await sweep_orphan_photos(db_session, now=LATER) == 2
    assert young.exists()


async def test_folders_and_files_that_are_not_photos_are_left_alone(db_session, photos_dir):
    stray = _file(photos_dir / "not-an-incident", "x.jpg")
    top = _file(photos_dir, "README")

    assert await sweep_orphan_photos(db_session, now=LATER) == 0
    assert stray.exists() and top.exists()


async def test_the_sweep_waits_for_a_merge_that_attaches_photos(test_engine, photos_dir):
    """A merge holds the shared photo-files lock from its copy to its commit; the sweep takes
    it exclusively, so it reads the rows such a merge writes."""
    import asyncio

    from sqlalchemy.ext.asyncio import async_sessionmaker

    from app.services.photo_storage import lock_photo_files

    maker = async_sessionmaker(bind=test_engine, expire_on_commit=False)
    async with maker() as merge, maker() as sweep:
        await lock_photo_files(merge, exclusive=False)
        running = asyncio.create_task(sweep_orphan_photos(sweep, now=LATER))
        await asyncio.sleep(0.3)
        assert not running.done()
        await merge.commit()
        assert await asyncio.wait_for(running, timeout=5) == 0
        await sweep.rollback()


async def test_a_merged_away_card_keeps_its_originals(db_session, test_incident, photos_dir):
    """«Trennen» copies them back – after a merge by an older build (a short copy on the
    surviving card) they are the only complete ones."""
    from app.models import Incident

    merged = Incident(
        id=uuid4(),
        event_id=test_incident.event_id,
        title="Bahnhofstrasse 4",
        type="elementarereignis",
        priority="medium",
        status="incoming",
        location_address="Bahnhofstrasse 4",
        merged_into_id=test_incident.id,
    )
    db_session.add(merged)
    await db_session.flush()
    original = _file(photos_dir / str(merged.id), "a.jpg")

    assert await sweep_orphan_photos(db_session, now=LATER) == 0
    assert original.exists()


async def test_an_open_standby_conflict_keeps_the_photos_it_can_put_back(db_session, test_incident, photos_dir):
    """«Wiederherstellen» or «die andere» writes the lost version back – with its photo names.
    A decided conflict puts nothing back."""
    from app.models import EventConflict

    folder = photos_dir / str(test_incident.id)
    deleted_row, lost_field, decided = (_file(folder, name) for name in ("row.jpg", "lost.jpg", "decided.jpg"))

    def conflict(**fields) -> EventConflict:
        return EventConflict(
            event_id=test_incident.event_id, table_name="reko_reports", row_id=uuid4(), kept_on="hosted", **fields
        )

    db_session.add_all(
        [
            conflict(kind="deleted", deleted_on="hosted", row={"photos_json": ["row.jpg"]}),
            conflict(kind="field", columns={"photos_json": {"kept": [], "lost": ["lost.jpg"]}}),
            conflict(
                kind="field",
                columns={"photos_json": {"kept": [], "lost": ["decided.jpg"]}},
                resolved_at=datetime.now(UTC),
                resolution="kept",
            ),
        ]
    )
    await db_session.flush()

    assert await sweep_orphan_photos(db_session, now=LATER) == 1
    assert deleted_row.exists() and lost_field.exists()
    assert not decided.exists()


async def test_a_restore_committed_while_the_sweep_reads_keeps_its_photo(test_engine, photos_dir, monkeypatch):
    """«Wiederherstellen» writes the report back and resolves its conflict in one commit. The
    sweep reads every reference in one statement, so a commit landing right after that read is
    seen in neither half – the open conflict still holds the name. Read in separate statements,
    the report read came before the commit and the conflict read after it, and the photo went."""
    from sqlalchemy import delete, update
    from sqlalchemy.ext.asyncio import async_sessionmaker

    from app.models import Event, EventConflict, Incident

    maker = async_sessionmaker(bind=test_engine, expire_on_commit=False)
    event_id, incident_id, conflict_id = uuid4(), uuid4(), uuid4()
    async with maker() as setup:
        setup.add(Event(id=event_id, name="Offline geführt", training_flag=False))
        await setup.flush()
        setup.add(
            Incident(
                id=incident_id,
                event_id=event_id,
                title="Keller",
                type="elementarereignis",
                priority="high",
                status="incoming",
            )
        )
        setup.add(
            EventConflict(
                id=conflict_id,
                event_id=event_id,
                table_name="reko_reports",
                row_id=uuid4(),
                kind="deleted",
                kept_on="hosted",
                deleted_on="hosted",
                row={"photos_json": ["restored.jpg"]},
            )
        )
        await setup.commit()
    photo = _file(photos_dir / str(incident_id), "restored.jpg")

    async def restore() -> None:
        async with maker() as other:
            other.add(RekoReport(incident_id=incident_id, token="t", is_draft=False, photos_json=["restored.jpg"]))
            await other.execute(
                update(EventConflict).where(EventConflict.id == conflict_id).values(resolved_at=datetime.now(UTC))
            )
            await other.commit()

    try:
        async with maker() as sweep:
            execute = sweep.execute
            calls = 0

            async def restored_after_the_first_read(*args, **kwargs):
                nonlocal calls
                result = await execute(*args, **kwargs)
                calls += 1
                if calls == 2:  # the photo-files lock, then the first read of references
                    await restore()
                return result

            monkeypatch.setattr(sweep, "execute", restored_after_the_first_read)
            assert await sweep_orphan_photos(sweep, now=LATER) == 0
            await sweep.rollback()
        assert photo.exists()
    finally:
        async with maker() as cleanup:
            await cleanup.execute(delete(RekoReport).where(RekoReport.incident_id == incident_id))
            await cleanup.execute(delete(Incident).where(Incident.id == incident_id))
            await cleanup.execute(delete(Event).where(Event.id == event_id))
            await cleanup.commit()
