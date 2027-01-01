"""Tests for the per-session demo sandbox endpoint (POST /api/demo/sandbox)."""

import re
import time
from collections.abc import AsyncGenerator, Awaitable, Callable
from datetime import UTC, datetime, timedelta
from io import BytesIO
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from fastapi import HTTPException, UploadFile
from httpx import ASGITransport, AsyncClient
from PIL import Image
from sqlalchemy import func, select
from sqlalchemy.event import listen, remove
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import ORMExecuteState, Session

from app import demo_activity
from app.api import health
from app.api.health import DEMO_SANDBOX_MAX, DEMO_SANDBOX_PREFIX
from app.auth.security import decode_token, session_family
from app.auth.socket_sessions import SocketIdentity
from app.config import settings as app_settings
from app.crud.reko import get_or_create_reko_report
from app.demo_scope import EVENTS_PER_LOGIN, INCIDENTS_PER_EVENT
from app.main import app
from app.middleware.rate_limit import RateLimits, limiter
from app.models import (
    DiveraEmergency,
    EmergencyTemplate,
    Event,
    Incident,
    IncidentAssignment,
    IncidentGroup,
    IncidentGroupAssignment,
    Material,
    Personnel,
    PrintJob,
    RekoReport,
    StatusTransition,
    TrainingLocation,
    User,
    Vehicle,
)
from app.seeds import demo as demo_seed
from app.seeds.demo import seed_demo_database, seed_demo_shared_resources
from app.services.photo_storage import DEMO_MAX_PHOTOS, enforce_demo_photo_limits, photo_storage
from app.services.tokens import generate_feld_token, generate_form_token, generate_link_token
from app.websocket_manager import WebSocketManager, ws_manager
from tests.conftest import TEST_PASSWORD, feld_device_token
from tests.route_table import served_routes

# The storm scenario: 1 featured fire + 16 loose storm/water incidents +
# 4 Auftrag stops ("Sturmholz Oberwil").
EXPECTED_INCIDENT_COUNT = 21

ALL_BOARD_COLUMNS = {
    "incoming",
    "reko",
    "reko_done",
    "enroute",
    "active",
    "returning",
    "complete",
}


@pytest.fixture
def demo_mode(monkeypatch):
    monkeypatch.setattr(app_settings, "demo_mode", True)


@pytest_asyncio.fixture
async def shared_resources(db_session: AsyncSession):
    """Create the shared demo resources the scenario content references."""
    await seed_demo_shared_resources(db_session)
    await db_session.commit()


async def _count(db_session: AsyncSession, model) -> int:
    result = await db_session.execute(select(func.count(model.id)))
    return result.scalar() or 0


class TestDemoSandbox:
    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_creates_populated_sandbox(
        self, editor_client: AsyncClient, db_session: AsyncSession, demo_mode, shared_resources
    ):
        personnel_before = await _count(db_session, Personnel)

        response = await editor_client.post("/api/demo/sandbox")

        assert response.status_code == 200
        body = response.json()
        assert body["name"].startswith(DEMO_SANDBOX_PREFIX)
        event_id = UUID(body["event_id"])

        event = (await db_session.execute(select(Event).where(Event.id == event_id))).scalar_one()
        assert event.archived_at is None

        incidents = (await db_session.execute(select(Incident).where(Incident.event_id == event_id))).scalars().all()
        assert len(incidents) == EXPECTED_INCIDENT_COUNT

        incident_ids = [i.id for i in incidents]
        assignment_count = (
            await db_session.execute(
                select(func.count(IncidentAssignment.id)).where(IncidentAssignment.incident_id.in_(incident_ids))
            )
        ).scalar()
        assert assignment_count > 0

        transition_count = (
            await db_session.execute(
                select(func.count(StatusTransition.id)).where(StatusTransition.incident_id.in_(incident_ids))
            )
        ).scalar()
        assert transition_count > 0

        # Shared resources were not duplicated
        assert await _count(db_session, Personnel) == personnel_before

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_relevant_reko_reports_serve_their_illustration(
        self, editor_client: AsyncClient, db_session: AsyncSession, demo_mode, shared_resources
    ):
        event_id = UUID((await editor_client.post("/api/demo/sandbox")).json()["event_id"])
        reports = (
            (
                await db_session.execute(
                    select(RekoReport)
                    .join(Incident, RekoReport.incident_id == Incident.id)
                    .where(Incident.event_id == event_id)
                )
            )
            .scalars()
            .all()
        )
        submitted = [r for r in reports if not r.is_draft]
        assert len(submitted) == 4
        assert sum(r.is_relevant for r in submitted) == 3

        for report in submitted:
            if not report.is_relevant:
                assert not report.photos_json
                continue
            assert len(report.photos_json) == 1, report.summary_text
            response = await editor_client.get(f"/api/photos/{report.incident_id}/{report.photos_json[0]}")
            assert response.status_code == 200
            assert response.headers["content-type"] == "image/jpeg"

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_seeded_illustrations_do_not_fill_the_demo_upload_cap(
        self, editor_client: AsyncClient, db_session: AsyncSession, demo_mode, shared_resources
    ):
        for _ in range(DEMO_MAX_PHOTOS // 3 + 1):
            await editor_client.post("/api/demo/sandbox")
        illustrated = (
            (await db_session.execute(select(RekoReport).where(func.jsonb_array_length(RekoReport.photos_json) > 0)))
            .scalars()
            .all()
        )
        # A follow-up form copies the illustration into a draft: the same file, not a new one.
        # An editor's verdict change does not turn the seed's file into an upload.
        for report in illustrated:
            report.is_relevant = False
            await get_or_create_reko_report(
                db_session, report.incident_id, generate_form_token(str(report.incident_id))
            )
        upload = UploadFile(file=BytesIO(b"jpeg"), filename="a.jpg")

        await enforce_demo_photo_limits(db_session, upload, RekoReport.photos_json)

        # Visitor uploads on a seeded report still count.
        illustrated[0].photos_json = illustrated[0].photos_json + [f"{uuid4()}.jpg" for _ in range(DEMO_MAX_PHOTOS)]
        await db_session.flush()
        with pytest.raises(HTTPException):
            await enforce_demo_photo_limits(db_session, upload, RekoReport.photos_json)

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_a_photo_sent_again_does_not_count_against_the_demo_cap(
        self, editor_client: AsyncClient, db_session: AsyncSession, demo_mode, shared_resources, monkeypatch, tmp_path
    ):
        monkeypatch.setattr(photo_storage, "photos_dir", tmp_path)
        monkeypatch.setattr("app.services.photo_storage.DEMO_MAX_PHOTOS", 1)
        await editor_client.post("/api/demo/sandbox")
        incident_id = await db_session.scalar(select(RekoReport.incident_id).limit(1))
        image = BytesIO()
        Image.new("RGB", (8, 8), "red").save(image, format="JPEG")

        async def send(photo_id: str):
            return await editor_client.post(
                f"/api/reko/{incident_id}/photos",
                data={"client_photo_id": photo_id},
                files={"file": ("a.jpg", image.getvalue(), "image/jpeg")},
            )

        photo_id = str(uuid4())
        first, again, new = await send(photo_id), await send(photo_id), await send(str(uuid4()))

        assert (first.status_code, again.status_code) == (200, 200), again.text
        assert again.json()["filename"] == first.json()["filename"]
        # The first one took the only place: its name counts as a visitor's upload.
        assert new.status_code == 403

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_two_calls_create_distinct_events(self, editor_client: AsyncClient, demo_mode, shared_resources):
        first = (await editor_client.post("/api/demo/sandbox")).json()
        second = (await editor_client.post("/api/demo/sandbox")).json()

        assert first["event_id"] != second["event_id"]
        assert first["name"] != second["name"]

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_cap_refuses_a_new_sandbox_and_deletes_nothing(
        self, editor_client: AsyncClient, db_session: AsyncSession, demo_mode, shared_resources
    ):
        # Renamed sandboxes count too: the owner, not the name, marks a visitor's Ereignis.
        db_session.add_all(
            Event(id=uuid4(), name=f"Umbenannt {i}", training_flag=False, demo_session=f"visitor-{i}")
            for i in range(DEMO_SANDBOX_MAX)
        )
        await db_session.commit()

        response = await editor_client.post("/api/demo/sandbox")

        assert response.status_code == 503
        assert response.json() == {
            "detail": "Die Demo ist gerade voll. Bitte später nochmals versuchen.",
            "code": "demo_full",
        }
        owned = await db_session.scalar(select(func.count(Event.id)).where(Event.demo_session.is_not(None)))
        assert owned == DEMO_SANDBOX_MAX

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_404_outside_demo_mode(self, editor_client: AsyncClient, monkeypatch):
        monkeypatch.setattr(app_settings, "demo_mode", False)
        response = await editor_client.post("/api/demo/sandbox")
        assert response.status_code == 404

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_unauthenticated(self, client: AsyncClient, demo_mode):
        response = await client.post("/api/demo/sandbox")
        assert response.status_code == 401

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_viewer_can_create_sandbox(self, viewer_client: AsyncClient, demo_mode, shared_resources):
        # Viewers get their own Demo-Lage too (not a shared base event), so the
        # sandbox endpoint must accept read-only demo users.
        response = await viewer_client.post("/api/demo/sandbox")
        assert response.status_code == 200
        assert response.json()["name"].startswith(DEMO_SANDBOX_PREFIX)


@pytest_asyncio.fixture
async def other_visitor(client: AsyncClient, test_editor: User) -> AsyncGenerator[AsyncClient, None]:
    """A second browser on the public demo: the same shared account, its own login session."""
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as other:
        response = await other.post(
            "/api/auth/login", data={"username": test_editor.username, "password": TEST_PASSWORD}
        )
        assert response.status_code == 200
        yield other


class TestDemoIsolation:
    """Two visitors share the demo account; neither may reach the other's Demo-Lage."""

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_a_visitor_cannot_reach_another_visitors_sandbox(
        self,
        editor_client: AsyncClient,
        other_visitor: AsyncClient,
        db_session: AsyncSession,
        demo_mode,
        shared_resources,
    ):
        own = (await editor_client.post("/api/demo/sandbox")).json()["event_id"]
        foreign = (await other_visitor.post("/api/demo/sandbox")).json()["event_id"]
        foreign_incident = (await other_visitor.get(f"/api/incidents/?event_id={foreign}")).json()[0]["id"]

        listed = {event["id"] for event in (await editor_client.get("/api/events/")).json()["events"]}
        assert listed == {own}
        assert (await editor_client.get(f"/api/events/{foreign}")).status_code == 404
        assert (await editor_client.get(f"/api/incidents/?event_id={foreign}")).json() == []
        assert (await editor_client.get(f"/api/incidents/{foreign_incident}")).status_code == 404
        edit = await editor_client.patch(f"/api/incidents/{foreign_incident}", json={"title": "fremd"})
        assert edit.status_code == 404
        create = await editor_client.post(
            "/api/incidents/",
            json={"event_id": foreign, "title": "fremd", "type": "brandbekaempfung", "priority": "high"},
        )
        assert create.status_code == 404
        assert (await editor_client.delete(f"/api/training/events/{foreign}/simulate/checkin")).status_code == 404
        reports = select(RekoReport.id).join(Incident).where(Incident.event_id == UUID(foreign))
        foreign_report = (await db_session.scalars(reports)).first()
        assert (await editor_client.get(f"/api/reko/{foreign_report}")).status_code == 404

        # The owner still has the whole board
        assert (await other_visitor.get(f"/api/incidents/{foreign_incident}")).status_code == 200

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_a_visitor_owns_a_few_ereignisse_at_most(
        self, editor_client: AsyncClient, other_visitor: AsyncClient, demo_mode
    ):
        for i in range(EVENTS_PER_LOGIN):
            assert (await editor_client.post("/api/events/", json={"name": f"Lage {i}"})).status_code == 201

        refused = await editor_client.post("/api/events/", json={"name": "Eine zu viel"})
        assert refused.status_code == 409
        assert refused.json() == {
            "detail": f"In der Demo sind höchstens {EVENTS_PER_LOGIN} Ereignisse pro Besuch möglich.",
            "code": "demo_event_limit",
            "params": {"max": EVENTS_PER_LOGIN},
        }
        assert (await editor_client.post("/api/demo/sandbox")).status_code == 409
        # Another visitor's own count starts at nothing.
        assert (await other_visitor.post("/api/events/", json={"name": "Meine"})).status_code == 201

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_a_foreign_feld_door_still_opens_with_its_code(
        self,
        editor_client: AsyncClient,
        other_visitor: AsyncClient,
        db_session: AsyncSession,
        demo_mode,
        shared_resources,
    ):
        await editor_client.post("/api/demo/sandbox")
        foreign = UUID((await other_visitor.post("/api/demo/sandbox")).json()["event_id"])
        code = await db_session.scalar(select(Event.feld_code).where(Event.id == foreign))
        door = f"/api/feld/unlock?token={generate_feld_token(foreign)}"

        # The link and its code are the door; the visitor's own login neither hides nor opens it.
        assert (await editor_client.post(door, json={})).json()["detail"]["error"] == "code_required"
        assert (await editor_client.post(door, json={"code": code})).status_code == 200
        assert (await other_visitor.post(door, json={})).status_code == 200

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_a_sandbox_update_reaches_only_its_visitor(
        self,
        editor_client: AsyncClient,
        other_visitor: AsyncClient,
        db_session: AsyncSession,
        demo_mode,
        shared_resources,
        monkeypatch,
    ):
        own = UUID((await editor_client.post("/api/demo/sandbox")).json()["event_id"])
        foreign = UUID((await other_visitor.post("/api/demo/sandbox")).json()["event_id"])
        logins = dict((await db_session.execute(select(Event.id, Event.demo_session))).tuples().all())
        manager = WebSocketManager()
        for sid, event_id in (("own-board", own), ("foreign-board", foreign)):
            manager.user_sessions[sid] = {"rooms": {"operations"}, "role": "editor"}
            manager.session_identities[sid] = SocketIdentity(uuid4(), sid, sid, time.time() + 60, logins[event_id])
            manager.active_connections["operations"].add(sid)
        monkeypatch.setattr(manager, "revalidate_sessions", AsyncMock())
        emit = AsyncMock()
        monkeypatch.setattr("app.websocket_manager.sio.emit", emit)

        update = {"action": "update", "data": {"id": str(uuid4()), "event_id": str(foreign), "title": "fremd"}}
        await manager.broadcast_update("incident_update", update, room="operations")
        await manager.broadcast_update("vehicle_update", {"action": "update", "data": {"id": str(uuid4())}})
        alarm = {"type": "divera_emergency_received", "emergency": {"attached_to_event_id": str(own)}}
        await manager.broadcast_update("divera_emergency_received", alarm)

        recipients = [set(call.kwargs["to"]) for call in emit.await_args_list]
        assert recipients == [{"foreign-board"}, {"own-board", "foreign-board"}, {"own-board"}]

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_a_guest_push_reaches_only_its_visitor(
        self,
        editor_client: AsyncClient,
        other_visitor: AsyncClient,
        db_session: AsyncSession,
        demo_mode,
        shared_resources,
        monkeypatch,
    ):
        own = UUID((await editor_client.post("/api/demo/sandbox")).json()["event_id"])
        foreign = UUID((await other_visitor.post("/api/demo/sandbox")).json()["event_id"])
        logins = dict((await db_session.execute(select(Event.id, Event.demo_session))).tuples().all())
        manager = WebSocketManager()
        for sid, event_id in (("own-board", own), ("foreign-board", foreign)):
            manager.user_sessions[sid] = {"rooms": {"operations"}, "role": "editor"}
            manager.session_identities[sid] = SocketIdentity(uuid4(), sid, sid, time.time() + 60, logins[event_id])
            manager.active_connections["operations"].add(sid)
        monkeypatch.setattr(manager, "revalidate_sessions", AsyncMock())
        monkeypatch.setattr("app.websocket_manager.ws_manager", manager)
        emit = AsyncMock()
        monkeypatch.setattr("app.websocket_manager.sio.emit", emit)

        walk_in = {"name": "Gast Muster", "status": "available", "guest_event_id": str(own)}
        guest = await editor_client.post("/api/personnel/", json=walk_in)
        guest_id = guest.json()["id"]
        renamed = await editor_client.put(f"/api/personnel/{guest_id}", json={"name": "Gast Neu"})
        deleted = await editor_client.delete(f"/api/personnel/{guest_id}")

        assert [guest.status_code, renamed.status_code, deleted.status_code] == [201, 200, 204]
        # An update whose person is gone before its push goes out: it may have been a guest.
        await manager.broadcast_update("personnel_update", {"action": "update", "data": {"id": guest_id}})
        # A roster person is everybody's.
        roster = await db_session.scalar(select(Personnel.id).where(Personnel.guest_event_id.is_(None)).limit(1))
        await manager.broadcast_update("personnel_update", {"action": "update", "data": {"id": str(roster)}})
        pushes = [(call.args[1]["action"], set(call.kwargs["to"])) for call in emit.await_args_list]
        assert pushes == [
            ("create", {"own-board"}),
            ("update", {"own-board"}),
            ("delete", {"own-board"}),
            ("update", {"own-board", "foreign-board"}),
        ]


class TestDemoSlotReclaim:
    """At the cap, the Ereignisse of a visitor who is away make room for a new one."""

    @pytest.fixture(autouse=True)
    def nobody_seen_yet(self, monkeypatch):
        monkeypatch.setattr(demo_activity, "_last_seen", {})
        monkeypatch.setattr(demo_activity, "_session_end", {})

    @pytest.fixture
    def after(self, monkeypatch) -> Callable[[int], None]:
        """`after(31)`: the demo's clock stands 31 minutes after the start of the test."""
        start = datetime.now(UTC)

        def move(minutes: int) -> None:
            monkeypatch.setattr(demo_activity, "_now", lambda: start + timedelta(minutes=minutes))

        return move

    @staticmethod
    async def _full_of_old_visits(db_session: AsyncSession) -> list[Event]:
        """The demo at its cap: one Ereignis per login, all left hours ago. The logins are in
        the order of their age, the oldest first.

        Nothing else says so. The first one changed last. The last one is a Demo-Lage, which
        the seed dates 185 minutes back: by `created_at` it would be the oldest.
        """
        left = datetime.now(UTC) - timedelta(hours=3)
        events = [
            Event(
                id=uuid4(),
                name=f"Lage {i}",
                training_flag=True,
                demo_session=f"visitor-{i}",
                created_at=left + timedelta(minutes=i),
                last_activity_at=left + timedelta(minutes=DEMO_SANDBOX_MAX - i),
            )
            for i in range(DEMO_SANDBOX_MAX)
        ]
        events[-1].created_at -= timedelta(minutes=185)
        in_a_week = time.time() + 7 * 24 * 3600
        demo_activity._session_end.update({f"visitor-{i}": in_a_week + i for i in range(DEMO_SANDBOX_MAX)})
        db_session.add_all(events)
        await db_session.commit()
        return events

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_the_oldest_visit_that_is_away_makes_room(
        self, editor_client: AsyncClient, db_session: AsyncSession, demo_mode, shared_resources
    ):
        oldest, *others = await self._full_of_old_visits(db_session)
        # What a visit leaves under its Ereignis: an Einsatz with its photo and its alarm, a guest,
        # a queued print.
        incident = Incident(event_id=oldest.id, title="Keller", type="elementarereignis", priority="low")
        guest = Personnel(name="Gast Anna", role="Gast", status="available", guest_event_id=oldest.id)
        db_session.add_all([incident, guest])
        await db_session.flush()
        job = PrintJob(job_type="assignment", payload={}, incident_id=incident.id)
        alarm = DiveraEmergency(title="Keller", attached_to_event_id=oldest.id, created_incident_id=incident.id)
        db_session.add_all([job, alarm])
        await db_session.commit()
        photo = photo_storage.photos_dir / str(incident.id) / "foto.jpg"
        photo.parent.mkdir(parents=True)
        photo.write_bytes(b"jpg")

        response = await editor_client.post("/api/demo/sandbox")

        assert response.status_code == 200, response.text
        left = set((await db_session.scalars(select(Event.id).where(Event.demo_session.like("visitor-%")))).all())
        assert left == {event.id for event in others}
        assert await db_session.scalar(select(func.count(Personnel.id)).where(Personnel.id == guest.id)) == 0
        assert await db_session.scalar(select(func.count(PrintJob.id)).where(PrintJob.id == job.id)) == 0
        # Not back in the Alarmeingang, which every visitor sees.
        assert await _count(db_session, DiveraEmergency) == 0
        assert not photo.parent.exists()

    @pytest.mark.asyncio
    @pytest.mark.api
    @pytest.mark.parametrize("door", ["sandbox", "neues_ereignis"])
    async def test_a_login_that_makes_an_ereignis_is_known_with_the_end_of_its_session(
        self, door: str, editor_client: AsyncClient, demo_mode, shared_resources
    ):
        """Whichever door makes it: the age of the login orders the visits that make room."""
        if door == "sandbox":
            response = await editor_client.post("/api/demo/sandbox")
        else:
            response = await editor_client.post("/api/events/", json={"name": "Eigenes"})
        assert response.is_success, response.text

        family = session_family(decode_token(editor_client.cookies["access_token"]))
        assert family is not None
        assert demo_activity._session_end == {family.jti: family.expires_at}

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_the_new_lage_is_seeded_before_the_rows_of_a_visit_are_held(
        self, editor_client: AsyncClient, db_session: AsyncSession, demo_mode, shared_resources, monkeypatch
    ):
        """Resource rows come before Ereignis rows (crud/locking.py). The seed key-shares roster
        rows, so it does not run under the row locks of the visit that makes room."""
        await self._full_of_old_visits(db_session)
        steps: list[str] = []

        def noting(step: str, call: Callable[..., Awaitable[object]]) -> Callable[..., Awaitable[object]]:
            async def noted(*args: object, **kwargs: object) -> object:
                steps.append(step)
                return await call(*args, **kwargs)

            return noted

        monkeypatch.setattr(demo_seed, "seed_demo_event_content", noting("seed", demo_seed.seed_demo_event_content))
        monkeypatch.setattr(health, "lock_events_for_delete", noting("locks", health.lock_events_for_delete))

        assert (await editor_client.post("/api/demo/sandbox")).status_code == 200
        assert steps == ["seed", "locks"]

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_a_connected_visitor_is_never_reclaimed(
        self, editor_client: AsyncClient, db_session: AsyncSession, demo_mode, shared_resources, monkeypatch
    ):
        events = await self._full_of_old_visits(db_session)
        boards = {
            f"board-{i}": SocketIdentity(uuid4(), f"jti-{i}", f"jti-{i}", time.time() + 60, str(event.demo_session))
            for i, event in enumerate(events)
        }
        monkeypatch.setattr(ws_manager, "session_identities", boards)

        response = await editor_client.post("/api/demo/sandbox")

        assert response.status_code == 503
        assert response.json()["code"] == "demo_full"
        owned = await db_session.scalar(select(func.count(Event.id)).where(Event.demo_session.is_not(None)))
        assert owned == DEMO_SANDBOX_MAX

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_a_board_that_connects_while_another_visit_is_tried_keeps_its_lage(
        self, editor_client: AsyncClient, db_session: AsyncSession, demo_mode, shared_resources, monkeypatch
    ):
        """«Away» is asked again under the rows of each visit, not once for all of them."""
        oldest, *others = await self._full_of_old_visits(db_session)
        boards = {
            f"board-{i}": SocketIdentity(uuid4(), f"jti-{i}", f"jti-{i}", time.time() + 60, str(event.demo_session))
            for i, event in enumerate(others)
        }
        really_lock = health.lock_events_for_delete

        async def in_use_while_the_others_connect(db: AsyncSession, event_ids: list[UUID]) -> bool:
            if list(event_ids) != [oldest.id]:
                return await really_lock(db, event_ids)
            monkeypatch.setattr(ws_manager, "session_identities", boards)
            return False

        monkeypatch.setattr(health, "lock_events_for_delete", in_use_while_the_others_connect)

        response = await editor_client.post("/api/demo/sandbox")

        assert response.status_code == 503
        owned = await db_session.scalar(select(func.count(Event.id)).where(Event.demo_session.is_not(None)))
        assert owned == DEMO_SANDBOX_MAX

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_a_board_that_connects_while_the_einsaetze_of_its_visit_are_read_keeps_its_lage(
        self, editor_client: AsyncClient, db_session: AsyncSession, demo_mode, shared_resources, monkeypatch
    ):
        """«Away» is asked as the last thing before the delete: after all that the delete reads."""
        events = await self._full_of_old_visits(db_session)
        boards = {
            f"board-{i}": SocketIdentity(uuid4(), f"jti-{i}", f"jti-{i}", time.time() + 60, str(event.demo_session))
            for i, event in enumerate(events)
        }

        really_lock = health.lock_events_for_delete
        held: list[bool] = []

        async def lock(db: AsyncSession, event_ids: list[UUID]) -> bool:
            held.append(await really_lock(db, event_ids))
            return held[-1]

        def the_boards_connect_at_the_read(state: ORMExecuteState) -> None:
            statement = str(state.statement)
            if held and statement.startswith("SELECT incidents.id") and "FOR UPDATE" not in statement:
                monkeypatch.setattr(ws_manager, "session_identities", boards)

        monkeypatch.setattr(health, "lock_events_for_delete", lock)
        listen(Session, "do_orm_execute", the_boards_connect_at_the_read)
        try:
            response = await editor_client.post("/api/demo/sandbox")
        finally:
            remove(Session, "do_orm_execute", the_boards_connect_at_the_read)

        assert response.status_code == 503
        owned = await db_session.scalar(select(func.count(Event.id)).where(Event.demo_session.is_not(None)))
        assert owned == DEMO_SANDBOX_MAX

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_a_board_that_connects_during_the_delete_is_told_that_its_lage_is_gone(
        self, editor_client: AsyncClient, db_session: AsyncSession, demo_mode, shared_resources, monkeypatch
    ):
        """It loaded the old cards before the commit. Without a push it would show them for good."""
        oldest, *_ = await self._full_of_old_visits(db_session)
        really_purge = health.events_crud.purge_events

        async def a_board_connects_first(db: AsyncSession, event_ids: list[UUID]) -> None:
            late = SocketIdentity(uuid4(), "jti", "jti", time.time() + 60, str(oldest.demo_session))
            ws_manager.user_sessions["late-board"] = {"rooms": set(), "role": "editor"}
            ws_manager.session_identities["late-board"] = late
            await really_purge(db, event_ids)

        monkeypatch.setattr(ws_manager, "user_sessions", {})
        monkeypatch.setattr(ws_manager, "session_identities", {})
        monkeypatch.setattr(ws_manager, "revalidate_sessions", AsyncMock())
        monkeypatch.setattr(health.events_crud, "purge_events", a_board_connects_first)
        emit = AsyncMock()
        monkeypatch.setattr("app.websocket_manager.sio.emit", emit)

        assert (await editor_client.post("/api/demo/sandbox")).status_code == 200

        told = [call.kwargs["to"] for call in emit.await_args_list if call.args[0] == "demo_reset"]
        assert told == [["late-board"]]

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_a_lage_that_gets_no_room_leaves_no_photo_files(
        self, editor_client: AsyncClient, db_session: AsyncSession, demo_mode, shared_resources, monkeypatch
    ):
        """The seed writes its illustrations before the reclaim knows whether it makes room."""
        await self._full_of_old_visits(db_session)
        monkeypatch.setattr(health, "lock_events_for_delete", AsyncMock(return_value=False))

        assert (await editor_client.post("/api/demo/sandbox")).status_code == 503
        # The request's own session rolls back on the refusal (`database.get_db`).
        await db_session.rollback()

        assert not list(photo_storage.photos_dir.iterdir())

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_a_visitor_who_comes_back_in_time_keeps_their_lage(
        self,
        editor_client: AsyncClient,
        other_visitor: AsyncClient,
        demo_mode,
        shared_resources,
        monkeypatch,
        after: Callable[[int], None],
    ):
        monkeypatch.setattr(health, "DEMO_SANDBOX_MAX", 1)
        lage = (await other_visitor.post("/api/demo/sandbox")).json()["event_id"]

        after(29)
        assert (await editor_client.post("/api/demo/sandbox")).status_code == 503
        # They come back: every request counts as being here.
        assert (await other_visitor.get(f"/api/events/{lage}")).status_code == 200
        after(29 + 29)
        assert (await editor_client.post("/api/demo/sandbox")).status_code == 503

        after(29 + 31)
        assert (await editor_client.post("/api/demo/sandbox")).status_code == 200
        assert (await other_visitor.get(f"/api/events/{lage}")).status_code == 404

    @pytest.mark.asyncio
    @pytest.mark.api
    @pytest.mark.parametrize("door", ["feld", "viewer"])
    async def test_a_phone_or_a_link_on_the_lage_keeps_its_visitor_here(
        self,
        door: str,
        editor_client: AsyncClient,
        other_visitor: AsyncClient,
        demo_mode,
        shared_resources,
        monkeypatch,
        after: Callable[[int], None],
    ):
        """/feld and the share links have no login: a request through one is a sign of the visitor."""
        monkeypatch.setattr(health, "DEMO_SANDBOX_MAX", 1)
        lage = UUID((await other_visitor.post("/api/demo/sandbox")).json()["event_id"])
        doors = {
            "feld": f"/api/feld/context?token={generate_feld_token(lage)}",
            "viewer": f"/api/viewer/data?token={generate_link_token('viewer', lage)}",
        }

        after(29)
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as phone:
            assert (await phone.get(doors[door])).status_code == 200
        after(29 + 29)
        assert (await editor_client.post("/api/demo/sandbox")).status_code == 503

        after(29 + 31)
        assert (await editor_client.post("/api/demo/sandbox")).status_code == 200

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_ereignisse_from_neues_ereignis_fill_the_demo_and_go_with_their_visit(
        self,
        editor_client: AsyncClient,
        other_visitor: AsyncClient,
        db_session: AsyncSession,
        demo_mode,
        shared_resources,
        monkeypatch,
        after: Callable[[int], None],
    ):
        monkeypatch.setattr(health, "DEMO_SANDBOX_MAX", 3)
        for name in ("Eigenes 1", "Eigenes 2", "Eigenes 3"):
            assert (await other_visitor.post("/api/events/", json={"name": name})).status_code == 201

        assert (await editor_client.post("/api/demo/sandbox")).status_code == 503

        after(31)
        created = await editor_client.post("/api/demo/sandbox")
        assert created.status_code == 200
        names = set((await db_session.scalars(select(Event.name))).all())
        assert names == {created.json()["name"]}

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_neues_ereignis_has_a_limit_per_address_in_the_demo_only(
        self, editor_client: AsyncClient, other_visitor: AsyncClient, monkeypatch
    ):
        limit = int(RateLimits.DEMO_EVENT.split("/")[0])
        limiter.reset()
        monkeypatch.setattr(limiter, "enabled", True)
        try:
            # A station is not limited …
            for i in range(limit + 1):
                assert (await editor_client.post("/api/events/", json={"name": f"Station {i}"})).status_code == 201

            # … the demo is, and a second login from the same address shares the count.
            monkeypatch.setattr(app_settings, "demo_mode", True)
            for i in range(limit):
                visitor = editor_client if i % 2 else other_visitor
                assert (await visitor.post("/api/events/", json={"name": f"Demo {i}"})).status_code != 429
            refused = await other_visitor.post("/api/events/", json={"name": "Eine zu viel"})
            assert refused.status_code == 429
        finally:
            limiter.reset()


class TestDemoIncidentCap:
    """An Ereignis of the demo holds `INCIDENTS_PER_EVENT` Einsätze at most, whichever door makes one."""

    @pytest_asyncio.fixture
    async def full_event(self, editor_client: AsyncClient, db_session: AsyncSession, demo_mode) -> UUID:
        """A visitor's Übung at the cap, with what the training generator needs to make an alarm."""
        created = await editor_client.post("/api/events/", json={"name": "Voll", "training_flag": True})
        event_id = UUID(created.json()["id"])
        db_session.add_all(
            Incident(event_id=event_id, title=f"Einsatz {i}", type="elementarereignis", priority="low")
            for i in range(INCIDENTS_PER_EVENT)
        )
        db_session.add(
            EmergencyTemplate(
                title_pattern="Wasser im Keller",
                message_pattern="Keller unter Wasser",
                category="normal",
                incident_type="elementarereignis",
            )
        )
        db_session.add(
            TrainingLocation(
                street="Hauptstrasse",
                house_number="1",
                postal_code="4104",
                city="Oberwil",
                latitude=47.51,
                longitude=7.55,
            )
        )
        await db_session.commit()
        return event_id

    @pytest.mark.asyncio
    @pytest.mark.api
    @pytest.mark.parametrize("door", ["board", "training", "feld", "intake"])
    async def test_no_door_makes_an_einsatz_past_the_cap(
        self, door: str, editor_client: AsyncClient, client: AsyncClient, db_session: AsyncSession, full_event: UUID
    ):
        report = {"title": "Ast über Zufahrt", "type": "elementarereignis", "priority": "medium"}
        match door:
            case "board":
                response = await editor_client.post("/api/incidents/", json={**report, "event_id": str(full_event)})
            case "training":
                # The category by name: left open, the generator draws one, and the pool has no critical alarm.
                response = await editor_client.post(
                    f"/api/training/events/{full_event}/generate/", json={"count": 1, "category": "normal"}
                )
            case "feld":
                person = Personnel(name="Brunner Marco", role="Feuerwehrmann", status="available")
                db_session.add(person)
                await db_session.commit()
                token = await feld_device_token(db_session, full_event, person.id)
                response = await client.post(
                    f"/api/feld/incidents?token={token}&personnel_id={person.id}",
                    json={**report, "location_address": "Rebbergweg 14, Oberwil"},
                )
            case _:
                token = generate_link_token("alarm", full_event)
                response = await client.post(
                    f"/api/intake/alarm?token={token}",
                    json={**report, "location_address": "Rebbergweg 14, Oberwil", "contact": "Hans Muster"},
                )

        assert response.status_code == 403, response.text
        assert response.json()["code"] == "demo_incident_limit"
        assert response.json()["params"] == {"max": INCIDENTS_PER_EVENT}
        held = await db_session.scalar(select(func.count(Incident.id)).where(Incident.event_id == full_event))
        assert held == INCIDENTS_PER_EVENT


#: The API modules of the station's own data: in the demo a visitor only reads there
#: (`app/demo_station.py`).
STATION_MODULES = {"auftrag_templates", "materials", "notifications", "personnel", "settings", "vehicles"}
#: The API modules that write for an Ereignis, a login or the server itself. A new module with a
#: write route goes here or above: decide whether every visitor of the demo shares what it writes.
OTHER_MODULES = {
    "admin",
    "alarms",
    "assignments",
    "auth",
    "checkin_poster",
    "closures",
    "diag",
    "divera",
    "events",
    "exports",
    "feld",
    "firehub",
    "groups",
    "health",
    "incidents",
    "intake",
    "integrations",
    "journal",
    "personnel_checkin",
    "planned_assignments",
    "print",
    "reko",
    "setup",
    "special_functions",
    "standby",
    "station_devices",
    "training",
    "training_gps_sim",
    "training_regie",
    "training_simulate",
    "users",
    "viewer",
}
STATION_DATA_REFUSAL = {
    "detail": "Im Demo-Modus nicht änderbar: Personal, Fahrzeuge, Material und Einstellungen teilen sich alle Besucher.",
    "code": "demo_station_data",
}


class TestDemoStationData:
    """The roster, the vehicles, the material and the settings are one copy for every visitor of
    the demo: a visitor reads them and writes only what `demo_station` names."""

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_no_write_route_of_the_station_data_is_open_to_a_visitor(self, editor_client: AsyncClient, demo_mode):
        walked = 0
        for route in served_routes():
            methods = (route.methods or set()) - {"GET", "HEAD", "OPTIONS"}
            if not methods or route.endpoint is None or not (route.path or "").startswith("/api/"):
                continue
            module = route.endpoint.__module__.rsplit(".", 1)[-1]
            assert module in STATION_MODULES | OTHER_MODULES, f"app.api.{module}: station data or not?"
            if module not in STATION_MODULES:
                continue
            # No row behind the id and a body that is no exception: only the guard can answer.
            url = re.sub(r"\{[^}]+\}", str(uuid4()), route.path)
            for method in methods:
                response = await editor_client.request(method, url, json={"name": "Für alle"})
                if route.endpoint.__name__ == "dismiss_notification":
                    # A notification is its Ereignis's, not the station's.
                    assert response.status_code == 404, f"{method} {route.path}"
                    continue
                assert response.status_code == 403, f"{method} {route.path}: {response.text}"
                assert response.json() == STATION_DATA_REFUSAL, f"{method} {route.path}"
                walked += 1
        assert walked > 25

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_a_visitor_changes_no_roster_person_and_no_foreign_guest(
        self,
        editor_client: AsyncClient,
        other_visitor: AsyncClient,
        db_session: AsyncSession,
        demo_mode,
        shared_resources,
    ):
        foreign = (await other_visitor.post("/api/events/", json={"name": "Drüben"})).json()["id"]
        walk_in = {"name": "Gast drüben", "status": "available", "guest_event_id": foreign}
        foreign_guest = UUID((await other_visitor.post("/api/personnel/", json=walk_in)).json()["id"])
        person = (await db_session.scalars(select(Personnel).where(Personnel.guest_event_id.is_(None)))).first()
        before = {person.id: person.name, foreign_guest: "Gast drüben"}

        refused = [
            await editor_client.post("/api/personnel/", json={"name": "Neu im Korps", "status": "available"}),
            await editor_client.put(f"/api/personnel/{person.id}", json={"name": "Für alle"}),
            await editor_client.delete(f"/api/personnel/{person.id}"),
            await editor_client.put(f"/api/personnel/{foreign_guest}", json={"name": "Für alle"}),
            await editor_client.delete(f"/api/personnel/{foreign_guest}"),
        ]
        into_foreign = await editor_client.post("/api/personnel/", json={**walk_in, "name": "Hinein"})

        assert [response.status_code for response in refused] == [403] * 5
        assert all(response.json() == STATION_DATA_REFUSAL for response in refused)
        assert into_foreign.status_code == 404
        rows = await db_session.execute(select(Personnel.id, Personnel.name).where(Personnel.id.in_(before)))
        assert dict(rows.tuples().all()) == before
        assert await db_session.scalar(select(func.count(Personnel.id)).where(Personnel.name == "Neu im Korps")) == 0

    @pytest.mark.asyncio
    @pytest.mark.api
    @pytest.mark.parametrize(("kind", "model"), [("vehicles", Vehicle), ("materials", Material)])
    async def test_readiness_is_all_a_visitor_sets_on_a_vehicle_or_material(
        self, kind: str, model, editor_client: AsyncClient, db_session: AsyncSession, demo_mode, shared_resources
    ):
        row = (await db_session.scalars(select(model))).first()
        name = row.name

        # The board's «Nicht einsatzbereit» – also the way back from the Übung's «Fahrzeug fällt aus».
        flagged = await editor_client.put(f"/api/{kind}/{row.id}", json={"out_of_service": True})
        renamed = await editor_client.put(f"/api/{kind}/{row.id}", json={"out_of_service": False, "name": "Für alle"})

        assert (flagged.status_code, flagged.json()["out_of_service"]) == (200, True)
        assert (renamed.status_code, renamed.json()) == (403, STATION_DATA_REFUSAL)
        await db_session.refresh(row)
        assert (row.name, row.out_of_service) == (name, True)

    @pytest.mark.asyncio
    @pytest.mark.api
    async def test_the_automatik_of_the_uebung_stays_a_visitors_to_set(self, editor_client: AsyncClient, demo_mode):
        automatik = await editor_client.patch("/api/settings/training_autogen_interval_min", json={"value": "3"})
        station = await editor_client.patch("/api/settings/firestation_name", json={"value": "Für alle"})

        assert (automatik.status_code, automatik.json()["value"]) == (200, "3")
        assert (station.status_code, station.json()) == (403, STATION_DATA_REFUSAL)


class TestSeedDemoEventContent:
    """Regression: the shared content function fills an event with the storm scenario."""

    @pytest_asyncio.fixture
    async def seeded_event(self, db_session: AsyncSession, shared_resources) -> Event:
        from app.seeds.demo import seed_demo_event_content

        event = Event(id=uuid4(), name=f"{DEMO_SANDBOX_PREFIX}test", training_flag=False)
        db_session.add(event)
        await db_session.commit()

        await seed_demo_event_content(db_session, event)
        await db_session.commit()
        return event

    @pytest.mark.asyncio
    async def test_full_storm_board_with_fire_and_auftrag(self, db_session: AsyncSession, seeded_event: Event):
        from app.models import EventAttendance

        incidents = (
            (await db_session.execute(select(Incident).where(Incident.event_id == seeded_event.id))).scalars().all()
        )
        assert len(incidents) == EXPECTED_INCIDENT_COUNT
        # Map view: every incident has coordinates
        assert all(i.location_lat and i.location_lng for i in incidents)
        # The board looks alive: every one of the seven columns has cards
        assert {i.status for i in incidents} == ALL_BOARD_COLUMNS

        # Exactly ONE fire Einsatz — active, staffed, not part of the Auftrag;
        # everything else is the storm story (elementarereignis-heavy).
        fires = [i for i in incidents if i.type == "brandbekaempfung"]
        assert len(fires) == 1
        assert fires[0].status == "active"
        assert fires[0].group_id is None
        assert sum(1 for i in incidents if i.type == "elementarereignis") >= 12

        # ONE Auftrag with four ordered tree-clearing stops
        groups = (
            (await db_session.execute(select(IncidentGroup).where(IncidentGroup.event_id == seeded_event.id)))
            .scalars()
            .all()
        )
        assert len(groups) == 1
        auftrag = groups[0]
        stops = [i for i in incidents if i.group_id == auftrag.id]
        assert len(stops) == 4
        assert sorted(s.group_position for s in stops) == [0, 1, 2, 3]

        # The Auftrag is fully equipped at the route (group) level:
        # a vehicle, three crew, and a Motorsäge
        group_assignments = (
            (
                await db_session.execute(
                    select(IncidentGroupAssignment).where(
                        IncidentGroupAssignment.incident_group_id == auftrag.id,
                        IncidentGroupAssignment.unassigned_at.is_(None),
                    )
                )
            )
            .scalars()
            .all()
        )
        by_type = {}
        for a in group_assignments:
            by_type[a.resource_type] = by_type.get(a.resource_type, 0) + 1
        assert by_type == {"vehicle": 1, "personnel": 3, "material": 1}

        # A large part of the roster is checked in, and every personnel that is
        # actively assigned (incident or Auftrag) must be among the checked-in.
        checked_in_ids = set(
            (
                await db_session.execute(
                    select(EventAttendance.personnel_id).where(
                        EventAttendance.event_id == seeded_event.id, EventAttendance.checked_in
                    )
                )
            ).scalars()
        )
        assert len(checked_in_ids) >= 12

        incident_ids = [i.id for i in incidents]
        active_assigned_ids = set(
            (
                await db_session.execute(
                    select(IncidentAssignment.resource_id).where(
                        IncidentAssignment.incident_id.in_(incident_ids),
                        IncidentAssignment.resource_type == "personnel",
                        IncidentAssignment.unassigned_at.is_(None),
                    )
                )
            ).scalars()
        )
        active_assigned_ids |= {a.resource_id for a in group_assignments if a.resource_type == "personnel"}
        assert active_assigned_ids <= checked_in_ids

    @pytest.mark.asyncio
    async def test_reko_slice(self, db_session: AsyncSession, seeded_event: Event):
        incidents = (
            (await db_session.execute(select(Incident).where(Incident.event_id == seeded_event.id))).scalars().all()
        )
        incident_by_id = {i.id: i for i in incidents}
        incident_ids = list(incident_by_id)

        reports = (
            (await db_session.execute(select(RekoReport).where(RekoReport.incident_id.in_(incident_ids))))
            .scalars()
            .all()
        )
        assignments = (
            (
                await db_session.execute(
                    select(IncidentAssignment).where(IncidentAssignment.incident_id.in_(incident_ids))
                )
            )
            .scalars()
            .all()
        )
        reported_incident_ids = {r.incident_id for r in reports}

        # In-progress Rekos: reko-column incidents with a reko person actively
        # on site and NO submitted report yet (they show as "open" on the dashboard).
        reko_in_progress = [i for i in incidents if i.status == "reko"]
        assert len(reko_in_progress) >= 2
        for incident in reko_in_progress:
            assert incident.id not in reported_incident_ids
            active_crew = [
                a
                for a in assignments
                if a.incident_id == incident.id and a.resource_type == "personnel" and a.unassigned_at is None
            ]
            assert active_crew, f"reko incident {incident.title} has no reko person assigned"

        # Completed reports: submitted (non-draft) reports on later-stage
        # incidents, each with a matching assignment row for its author so the
        # dashboard's open/done/total counts add up.
        completed = [r for r in reports if not r.is_draft and r.submitted_at is not None]
        assert len(completed) >= 3
        for report in completed:
            incident = incident_by_id[report.incident_id]
            assert incident.status not in ("incoming", "reko")
            assert report.submitted_by_personnel_id is not None
            assert report.summary_text
            assert report.dangers_json is not None
            assert report.effort_json is not None
            author_rows = [
                a
                for a in assignments
                if a.incident_id == report.incident_id
                and a.resource_type == "personnel"
                and a.resource_id == report.submitted_by_personnel_id
            ]
            assert author_rows, f"report on {incident.title} has no assignment row for its author"
            # Authors stay actively assigned only on reko_done incidents; on
            # later stages the row is historical so nobody is double-booked.
            if incident.status != "reko_done":
                assert all(a.unassigned_at is not None for a in author_rows)

    @pytest.mark.asyncio
    async def test_schadenplatz_rapport_slice(self, db_session: AsyncSession, seeded_event: Event):
        """The demo shows the Schadenplatz-Rapport without anybody opening /feld."""
        from app.models import SchadenplatzReport

        incidents = (
            (await db_session.execute(select(Incident).where(Incident.event_id == seeded_event.id))).scalars().all()
        )
        incident_by_id = {i.id: i for i in incidents}

        reports = (
            (
                await db_session.execute(
                    select(SchadenplatzReport).where(SchadenplatzReport.incident_id.in_(list(incident_by_id)))
                )
            )
            .scalars()
            .all()
        )
        assert len(reports) == 1
        report = reports[0]
        incident = incident_by_id[report.incident_id]

        # Filed, not a draft: the badge, the return list and the Einsätze
        # export all key on a submitted rapport.
        assert report.is_draft is False
        assert report.submitted_at is not None
        assert report.created_by_personnel_id is not None
        assert report.created_by_user_id is None, "a demo rapport comes from the field, not from the KP"
        assert incident.status == "complete"
        # The EL of record survives the completion cascade (decision 29).
        assert incident.leader_personnel_id == report.created_by_personnel_id

        # Muster names only — the owner block is citizen PII (plan 25 §9).
        assert report.owner_name.startswith("Muster")
        assert report.owner_phone

        # One unit still on site, one that came back: the Restliste/Abholliste
        # has something to show and "Material zurück – freigeben" has something
        # to offer.
        left = [row for row in report.materials_json if row["left_on_site"]]
        returned = [row for row in report.materials_json if not row["left_on_site"]]
        assert len(left) == 1
        assert len(returned) == 1

        material_assignments = {
            str(a.id): a
            for a in (
                (
                    await db_session.execute(
                        select(IncidentAssignment).where(
                            IncidentAssignment.incident_id == incident.id,
                            IncidentAssignment.resource_type == "material",
                        )
                    )
                )
                .scalars()
                .all()
            )
        }
        # "Vor Ort verblieben" keeps the assignment open (decision 15) — that
        # open row is what puts the address on the Abholliste.
        assert material_assignments[left[0]["assignment_id"]].unassigned_at is None
        assert material_assignments[returned[0]["assignment_id"]].unassigned_at is not None


@pytest.mark.asyncio
async def test_demo_seed_ensures_training_data_for_existing_database(monkeypatch):
    """Existing demo deployments must receive templates on the next seed run."""
    seed_training = AsyncMock()
    existing_users = MagicMock()
    # A MagicMock rather than a bare object(): this same session mock also serves
    # _ensure_disposable_marker(), which reads `.value` off the row it finds.
    existing_users.scalars.return_value.first.return_value = MagicMock()
    db = AsyncMock()
    db.execute.return_value = existing_users
    db_context = AsyncMock()
    db_context.__aenter__.return_value = db

    monkeypatch.setattr("app.seeds.demo.seed_training_data", seed_training)
    monkeypatch.setattr("app.seeds.demo.async_session_maker", MagicMock(return_value=db_context))

    await seed_demo_database()

    seed_training.assert_awaited_once_with(skip_geocoding=True)
