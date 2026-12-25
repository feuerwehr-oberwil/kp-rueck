"""Tests for the Einsatzleiter (incident commander) rules.

The role is derived rather than entered: the highest-ranking person currently
assigned leads, re-picked on every crew change, until an operator names someone
by hand — after which the choice is pinned and left alone.

These cover the rules that are easy to get subtly wrong, and each one here
corresponds to a bug that actually shipped in review:

- a released person must not keep the flag (completion releases the crew one at
  a time, each release promoting the next, so the record ended up claiming
  everybody had led the incident)
- a transfer must re-derive on BOTH incidents
- only personnel may hold the role (the unique index is on incident_id alone, so
  a vehicle marked leader occupies the slot and the resolver cannot clear it)
- Reko personnel are out on reconnaissance and do not lead
"""

import re
from io import BytesIO
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
import pytest_asyncio
from pypdf import PdfReader
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app import schemas
from app.crud import assignments as assignment_crud
from app.crud import incidents as incident_crud
from app.crud import print_jobs as print_job_crud
from app.crud.group_assignments import mirror_to_auftrag
from app.models import (
    Event,
    EventSpecialFunction,
    Incident,
    IncidentAssignment,
    IncidentGroup,
    IncidentGroupAssignment,
    Personnel,
    User,
    Vehicle,
)
from app.services.audit_export_service import collect_event_report_data
from app.services.lageblatt_service import _detail_rows
from app.services.pdf_report_service import build_event_report_pdf
from app.utils.error_codes import DomainError


def _mock_request() -> MagicMock:
    """A request the audit logger can read an IP and user-agent off."""
    request = MagicMock()
    request.client = MagicMock()
    request.client.host = "127.0.0.1"
    request.headers.get = MagicMock(return_value=None)
    return request


@pytest.fixture
def mock_request() -> MagicMock:
    return _mock_request()


@pytest_asyncio.fixture
async def user(db_session: AsyncSession) -> User:
    u = User(id=uuid4(), username="leader_test_editor", password_hash="x", role="editor")
    db_session.add(u)
    await db_session.commit()
    return u


@pytest_asyncio.fixture
async def event(db_session: AsyncSession) -> Event:
    e = Event(id=uuid4(), name="Leader Test Event", training_flag=False)
    db_session.add(e)
    await db_session.commit()
    return e


@pytest_asyncio.fixture
async def incident(db_session: AsyncSession, user: User, event: Event) -> Incident:
    i = Incident(
        id=uuid4(),
        title="Leader Test Incident",
        type="brandbekaempfung",
        priority="high",
        status="incoming",
        event_id=event.id,
        created_by=user.id,
    )
    db_session.add(i)
    await db_session.commit()
    return i


async def _person(db_session: AsyncSession, name: str, role: str, sort_order: int = 0) -> Personnel:
    p = Personnel(id=uuid4(), name=name, role=role, status="available", role_sort_order=sort_order)
    db_session.add(p)
    await db_session.commit()
    return p


async def _assign(db_session, incident, person, user, request=None) -> IncidentAssignment:
    return await assignment_crud.assign_resource(
        db=db_session,
        incident_id=incident.id,
        resource_type="personnel",
        resource_id=person.id,
        current_user=user,
        request=request or _mock_request(),
    )


async def _person_name(db_session: AsyncSession, personnel_id) -> str | None:
    return (await db_session.execute(select(Personnel.name).where(Personnel.id == personnel_id))).scalar_one_or_none()


async def _leaders(db_session: AsyncSession, incident_id, *, active_only: bool = True) -> list[str]:
    """Names currently flagged as Einsatzleiter, newest state from the DB."""
    stmt = (
        select(Personnel.name)
        .join(IncidentAssignment, IncidentAssignment.resource_id == Personnel.id)
        .where(IncidentAssignment.incident_id == incident_id, IncidentAssignment.is_leader.is_(True))
    )
    if active_only:
        stmt = stmt.where(IncidentAssignment.unassigned_at.is_(None))
    return sorted((await db_session.execute(stmt)).scalars().all())


class TestAutomaticLeader:
    async def test_single_person_leads(self, db_session, incident, user, mock_request):
        p = await _person(db_session, "Solo Sarah", "Mannschaft")
        await _assign(db_session, incident, p, user, mock_request)
        assert await _leaders(db_session, incident.id) == ["Solo Sarah"]

    async def test_higher_rank_takes_over(self, db_session, incident, user, mock_request):
        await _assign(db_session, incident, await _person(db_session, "Mann Max", "Mannschaft"), user)
        await _assign(db_session, incident, await _person(db_session, "Offi Olivia", "Offizier"), user)
        assert await _leaders(db_session, incident.id) == ["Offi Olivia"]

    async def test_a_grad_from_the_roster_snapshot_ranks_by_its_tier(self, db_session, incident, user, mock_request):
        # The snapshot stores the Grad itself («Feldweibel», «Hauptmann»), not a tier word.
        await _assign(db_session, incident, await _person(db_session, "Feld Fritz", "Feldweibel"), user)
        await _assign(db_session, incident, await _person(db_session, "Haupt Hanna", "Hauptmann"), user)
        assert await _leaders(db_session, incident.id) == ["Haupt Hanna"]

    async def test_explicit_sort_order_beats_the_role_name_fallback(self, db_session, incident, user, mock_request):
        # A station that fills in role_sort_order must have it respected even
        # when the role name would say otherwise.
        await _assign(db_session, incident, await _person(db_session, "Ranked Rita", "Mannschaft", 1), user)
        await _assign(db_session, incident, await _person(db_session, "Offi Otto", "Offizier", 9), user)
        assert await _leaders(db_session, incident.id) == ["Ranked Rita"]

    async def test_reko_personnel_never_lead(self, db_session, incident, event, user, mock_request):
        reko = await _person(db_session, "Reko Rolf", "Offizier")
        db_session.add(EventSpecialFunction(id=uuid4(), event_id=event.id, personnel_id=reko.id, function_type="reko"))
        await db_session.commit()

        await _assign(db_session, incident, reko, user, mock_request)
        assert await _leaders(db_session, incident.id) == []

        await _assign(db_session, incident, await _person(db_session, "Mann Mia", "Mannschaft"), user)
        assert await _leaders(db_session, incident.id) == ["Mann Mia"]

    async def test_releasing_the_leader_hands_the_role_on_and_clears_the_released_row(
        self, db_session, incident, user, mock_request
    ):
        boss = await _person(db_session, "Offi Olga", "Offizier")
        rest = await _person(db_session, "Wacht Willi", "Wachtmeister")
        boss_assignment = await _assign(db_session, incident, boss, user, mock_request)
        await _assign(db_session, incident, rest, user, mock_request)
        assert await _leaders(db_session, incident.id) == ["Offi Olga"]

        await assignment_crud.unassign_resource(
            db_session, boss_assignment.id, user, mock_request, incident_id=incident.id
        )
        await db_session.commit()

        assert await _leaders(db_session, incident.id) == ["Wacht Willi"]
        # The crucial part: the released row must not keep the flag, or the
        # historical record shows two people having led the same incident.
        assert await _leaders(db_session, incident.id, active_only=False) == ["Wacht Willi"]

    async def test_completion_leaves_exactly_one_leader_in_the_record(self, db_session, incident, user, mock_request):
        for name, role in (("Offi Oskar", "Offizier"), ("Wacht Wanda", "Wachtmeister"), ("Mann Milo", "Mannschaft")):
            await _assign(db_session, incident, await _person(db_session, name, role), user)

        await assignment_crud.auto_release_incident_resources(
            db=db_session, incident_id=incident.id, current_user=user, request=mock_request
        )
        await db_session.commit()

        # Releases happen one at a time and each promotes the next person; if the
        # flag stuck to released rows the whole crew would read as leaders.
        assert await _leaders(db_session, incident.id, active_only=False) == []


class TestLeaderOnTheBoard:
    async def test_the_board_gets_the_leaders_id_not_just_a_name(self, db_session, incident, event, user, mock_request):
        # Two people may share a name; the board marks the leader by id (F04).
        twin = await _person(db_session, "Meier Alex", "Mannschaft")
        leader = await _person(db_session, "Meier Alex", "Offizier")
        await _assign(db_session, incident, twin, user, mock_request)
        await _assign(db_session, incident, leader, user, mock_request)

        listed = await incident_crud.get_incidents(db_session, event_id=event.id)

        assert [i.effective_leader_id for i in listed] == [leader.id]


class TestManualLeader:
    async def test_manual_pick_pins_and_survives_a_higher_rank_arriving(self, db_session, incident, user, mock_request):
        mann = await _person(db_session, "Mann Mara", "Mannschaft")
        assignment = await _assign(db_session, incident, mann, user, mock_request)

        await assignment_crud.update_assignment(db_session, assignment.id, schemas.AssignmentUpdate(is_leader=True))
        await db_session.refresh(incident)
        assert incident.leader_manual is True

        await _assign(db_session, incident, await _person(db_session, "Offi Ida", "Offizier"), user)
        assert await _leaders(db_session, incident.id) == ["Mann Mara"]

    async def test_explicit_demote_hands_the_choice_back_to_the_board(self, db_session, incident, user, mock_request):
        mann = await _person(db_session, "Mann Nils", "Mannschaft")
        assignment = await _assign(db_session, incident, mann, user, mock_request)
        await assignment_crud.update_assignment(db_session, assignment.id, schemas.AssignmentUpdate(is_leader=True))

        await assignment_crud.update_assignment(db_session, assignment.id, schemas.AssignmentUpdate(is_leader=False))
        await db_session.refresh(incident)
        assert incident.leader_manual is False
        # Automatic selection resumes immediately rather than leaving nobody.
        assert await _leaders(db_session, incident.id) == ["Mann Nils"]

    async def test_non_personnel_cannot_be_marked_leader(self, db_session, incident, user, mock_request):
        vehicle = Vehicle(id=uuid4(), name="TLF Test", type="TLF", status="available")
        db_session.add(vehicle)
        await db_session.commit()

        va = await assignment_crud.assign_resource(
            db=db_session,
            incident_id=incident.id,
            resource_type="vehicle",
            resource_id=vehicle.id,
            current_user=user,
            request=mock_request,
        )

        with pytest.raises(DomainError, match="Einsatzleiter"):
            await assignment_crud.update_assignment(db_session, va.id, schemas.AssignmentUpdate(is_leader=True))

    async def test_update_rejects_an_assignment_from_another_incident(
        self, db_session, incident, user, event, mock_request
    ):
        other = Incident(
            id=uuid4(),
            title="Other",
            type="brandbekaempfung",
            priority="low",
            status="incoming",
            event_id=event.id,
            created_by=user.id,
        )
        db_session.add(other)
        await db_session.commit()

        assignment = await _assign(db_session, incident, await _person(db_session, "Cross Chris", "Mannschaft"), user)
        result = await assignment_crud.update_assignment(
            db_session, assignment.id, schemas.AssignmentUpdate(is_leader=True), incident_id=other.id
        )
        assert result is None


class TestTransfer:
    async def test_transfer_re_derives_on_both_incidents(self, db_session, incident, user, event, mock_request):
        target = Incident(
            id=uuid4(),
            title="Transfer Target",
            type="brandbekaempfung",
            priority="low",
            status="incoming",
            event_id=event.id,
            created_by=user.id,
        )
        db_session.add(target)
        await db_session.commit()

        await _assign(db_session, incident, await _person(db_session, "Offi Ove", "Offizier"), user)
        assert await _leaders(db_session, incident.id) == ["Offi Ove"]

        await assignment_crud.transfer_assignments(
            db=db_session,
            source_incident_id=incident.id,
            target_incident_id=target.id,
            current_user=user,
            request=mock_request,
        )

        assert await _leaders(db_session, incident.id) == []
        assert await _leaders(db_session, target.id) == ["Offi Ove"]


class TestEinsatzzettelCrewOrder:
    """The Einsatzleiter sorts first on the printed slip (plan 25, decision 23).

    The slip has no board behind it: whoever reads it off the printer needs the
    name to call on the first line, not somewhere in a column of eight.
    """

    async def _payload_crew(self, db_session, incident) -> list[dict]:
        # build_assignment_payload reads incident.assignments, so re-load the
        # incident with the relationship populated after the assignments were made.
        loaded = (
            await db_session.execute(
                select(Incident).options(selectinload(Incident.assignments)).where(Incident.id == incident.id)
            )
        ).scalar_one()
        payload = await print_job_crud.build_assignment_payload(db_session, loaded)
        return payload["crew"]

    async def test_leader_is_the_first_crew_row(self, db_session, incident, user, mock_request):
        # Mannschaft assigned first, the Offizier second — so without the sort the
        # EL would land below the person who was assigned before him.
        await _assign(db_session, incident, await _person(db_session, "Mann Max", "Mannschaft"), user)
        await _assign(db_session, incident, await _person(db_session, "Offi Olivia", "Offizier"), user)
        await _assign(db_session, incident, await _person(db_session, "Mann Mia", "Mannschaft"), user)

        crew = await self._payload_crew(db_session, incident)
        assert crew[0]["name"] == "Offi Olivia"
        assert crew[0]["is_leader"] is True
        assert {c["name"] for c in crew} == {"Mann Max", "Offi Olivia", "Mann Mia"}
        assert [c["is_leader"] for c in crew[1:]] == [False, False]

    async def test_crew_without_a_leader_keeps_its_order(self, db_session, incident, user, event, mock_request):
        # Reko personnel are out on reconnaissance: they never lead and never
        # appear on the slip's crew list, so an incident staffed only by them has
        # a crew list with no EL in it — the sort has to be a no-op there.
        reko = await _person(db_session, "Reko Rolf", "Offizier")
        db_session.add(EventSpecialFunction(id=uuid4(), event_id=event.id, personnel_id=reko.id, function_type="reko"))
        await db_session.commit()
        await _assign(db_session, incident, reko, user)

        assert await self._payload_crew(db_session, incident) == []

    async def test_the_rest_of_the_crew_is_not_reshuffled(self, db_session, incident, user, mock_request):
        # The slip lists the crew in roster order (role_sort_order, then the rank
        # label, then the name – the one order every roster surface shares), and
        # the EL-first sort is stable: exactly one row moves. Assigned out of
        # alphabetical order, with nobody's role_sort_order set (the common case),
        # so the Offizier sorts LAST by label ("Mannschaft" < "Offizier") and has
        # to be lifted to the top, while the rest must come out by name rather
        # than in assignment order.
        for name, role in (
            ("Mann Dora", "Mannschaft"),
            ("Mann Bea", "Mannschaft"),
            ("Offi Olivia", "Offizier"),
            ("Mann Anna", "Mannschaft"),
            ("Mann Cara", "Mannschaft"),
        ):
            await _assign(db_session, incident, await _person(db_session, name, role), user)

        crew = [c["name"] for c in await self._payload_crew(db_session, incident)]

        assert crew == ["Offi Olivia", "Mann Anna", "Mann Bea", "Mann Cara", "Mann Dora"]


class TestOneLeaderOnEveryPaper:
    """After «Wir übernehmen» the crew is on the Einsatz and on its Auftrag, and each has its own
    leader flag. On paper there is one Einsatzleiter, the one of the board: the Auftrag's, and the
    Einsatz's own only when the Auftrag has none.
    """

    CREW = {"Offi Olivia": "Offizier", "Mann Max": "Mannschaft"}

    async def _take_over(self, db_session, incident, event, user, *names: str) -> None:
        """``names`` are on the Einsatz and on its Auftrag, Max in any case on the Auftrag."""
        crew = {name: await _person(db_session, name, role) for name, role in self.CREW.items()}
        for name in names:
            await _assign(db_session, incident, crew[name], user)
        route = IncidentGroup(id=uuid4(), event_id=event.id, name="Nord")
        db_session.add(route)
        await db_session.flush()
        incident.group_id = route.id
        await mirror_to_auftrag(db_session, route.id, incident.id)
        if "Mann Max" not in names:
            max_id = crew["Mann Max"].id
            db_session.add(
                IncidentGroupAssignment(incident_group_id=route.id, resource_type="personnel", resource_id=max_id)
            )
        await db_session.commit()

    async def _lead_the_auftrag(self, db_session, name: str | None) -> None:
        rows = (
            await db_session.execute(
                select(IncidentGroupAssignment, Personnel.name).join(
                    Personnel, Personnel.id == IncidentGroupAssignment.resource_id
                )
            )
        ).all()
        for leads in (False, True):  # the old one first: the index allows one at a time
            for row, person in rows:
                if leads == (person == name):
                    row.is_leader = leads
            await db_session.flush()
        await db_session.commit()

    def _order_in_the_report(self, data) -> list[str]:
        pdf = PdfReader(BytesIO(build_event_report_pdf(data, "editor")))
        text = "\n".join(page.extract_text() for page in pdf.pages)
        # With the time of the assignment, so not the overview table.
        return re.findall(rf"({'|'.join(self.CREW)}) \((?:Auftrag «Nord», )?(?:seit|\d)", text)

    @pytest.mark.parametrize(
        ("on_the_einsatz", "leads_the_auftrag", "leader", "other"),
        [
            (["Offi Olivia", "Mann Max"], "Mann Max", "Mann Max", "Offi Olivia"),
            (["Offi Olivia"], "Mann Max", "Mann Max", "Offi Olivia"),
            (["Offi Olivia", "Mann Max"], None, "Offi Olivia", "Mann Max"),
        ],
        ids=["another one of the crew", "one who is only on the Auftrag", "the Auftrag has none"],
    )
    async def test_it_is_the_leader_of_the_auftrag(
        self, db_session, incident, event, user, on_the_einsatz, leads_the_auftrag, leader, other
    ):
        await self._take_over(db_session, incident, event, user, *on_the_einsatz)
        await self._lead_the_auftrag(db_session, leads_the_auftrag)
        assert await _leaders(db_session, incident.id) == ["Offi Olivia"]

        incident = await db_session.scalar(
            select(Incident).options(selectinload(Incident.assignments)).where(Incident.id == incident.id)
        )
        slip = (await print_job_crud.build_assignment_payload(db_session, incident))["crew"]
        board = (await print_job_crud.build_board_payload(db_session, event))["incidents"][0]["crew"]
        data = await collect_event_report_data(db_session, event.id)
        assert {
            "Einsatzzettel": [member["name"] for member in slip if member["is_leader"]],
            "board slip": [member["name"] for member in board if member["is_leader"]],
            # These two name the leader first.
            "Lageblatt": sorted(self.CREW, key=dict(_detail_rows(data, incident, ""))["Personal"].index),
            "Einsatzbericht": self._order_in_the_report(data),
        } == {
            "Einsatzzettel": [leader],
            "board slip": [leader],
            "Lageblatt": [leader, other],
            "Einsatzbericht": [leader, other],
        }

    async def test_a_finished_stop_keeps_the_leader_on_record(self, db_session, incident, event, user, mock_request):
        await self._take_over(db_session, incident, event, user, "Mann Max", "Offi Olivia")
        next_stop = Incident(
            id=uuid4(),
            title="Next stop",
            type="elementarereignis",
            priority="medium",
            status="incoming",
            event_id=event.id,
            group_id=incident.group_id,
            group_position=1,
        )
        db_session.add(next_stop)
        await db_session.commit()
        await incident_crud.update_incident_status(
            db=db_session, incident_id=incident.id, new_status="complete", current_user=user, request=mock_request
        )
        # The Auftrag drives on with another leader.
        await self._lead_the_auftrag(db_session, "Mann Max")

        data = await collect_event_report_data(db_session, event.id)
        data.incidents = [stop for stop in data.incidents if stop.id == incident.id]
        assert self._order_in_the_report(data)[0] == "Offi Olivia"


class TestLeaderOfRecord:
    """`Incident.leader_personnel_id` — who led it, after everyone has gone home.

    `is_leader` answers "who leads it now" and is cleared on release, which means
    a finished incident has the role on nobody at all. That is the state /feld,
    the event report PDF and the Lageblatt see it in. The column carries the
    answer past the release; these tests exist so a later "simplification" of the
    promotion guard is a red build rather than a silent loss (plan 25,
    decision 29).
    """

    async def _record(self, db_session, incident_id):
        return (
            await db_session.execute(select(Incident.leader_personnel_id).where(Incident.id == incident_id))
        ).scalar_one()

    async def test_completion_records_the_leader_not_whoever_was_released_last(
        self, db_session, incident, user, mock_request
    ):
        # THE case. Completion releases the crew one at a time and every release
        # promotes the next person, so a record written by those promotions ends
        # up on whoever happened to leave last.
        crew = []
        for name, role in (
            ("Mann Anna", "Mannschaft"),
            ("Mann Bea", "Mannschaft"),
            ("Offi Olivia", "Offizier"),
            ("Mann Cara", "Mannschaft"),
            ("Mann Dora", "Mannschaft"),
        ):
            person = await _person(db_session, name, role)
            crew.append(person)
            await _assign(db_session, incident, person, user)
        assert await _leaders(db_session, incident.id) == ["Offi Olivia"]

        await incident_crud.update_incident_status(
            db=db_session,
            incident_id=incident.id,
            new_status="complete",
            current_user=user,
            request=mock_request,
        )
        await db_session.commit()

        leader = next(p for p in crew if p.name == "Offi Olivia")
        assert await self._record(db_session, incident.id) == leader.id
        # And the assignment side is untouched by all this: nobody keeps the flag.
        assert await _leaders(db_session, incident.id, active_only=False) == []

    async def test_completion_through_update_incident_records_the_leader_too(
        self, db_session, incident, user, mock_request
    ):
        # The board has two ways into `complete` (the status endpoint and a plain
        # incident update); both run the same release cascade.
        await _assign(db_session, incident, await _person(db_session, "Mann Milo", "Mannschaft"), user)
        boss = await _person(db_session, "Offi Oskar", "Offizier")
        await _assign(db_session, incident, boss, user)

        await incident_crud.update_incident(
            db=db_session,
            incident_id=incident.id,
            incident_update=schemas.IncidentUpdate(status="complete"),
            current_user=user,
            request=mock_request,
        )
        await db_session.commit()

        assert await self._record(db_session, incident.id) == boss.id

    async def test_a_mid_incident_leader_change_moves_the_record(self, db_session, incident, user, mock_request):
        # A single release IS a leader change — the EL drives off, the next
        # person takes over — and the record has to follow it. Only the
        # completion cascade is exempt.
        boss = await _person(db_session, "Offi Olga", "Offizier")
        rest = await _person(db_session, "Wacht Willi", "Wachtmeister")
        boss_assignment = await _assign(db_session, incident, boss, user, mock_request)
        await _assign(db_session, incident, rest, user, mock_request)
        assert await self._record(db_session, incident.id) == boss.id

        await assignment_crud.unassign_resource(
            db_session, boss_assignment.id, user, mock_request, incident_id=incident.id
        )
        await db_session.commit()

        assert await _leaders(db_session, incident.id) == ["Wacht Willi"]
        assert await self._record(db_session, incident.id) == rest.id

    async def test_a_manual_pick_moves_the_record_and_still_pins(self, db_session, incident, user, mock_request):
        mann = await _person(db_session, "Mann Mia", "Mannschaft")
        offi = await _person(db_session, "Offi Otto", "Offizier")
        mann_assignment = await _assign(db_session, incident, mann, user, mock_request)
        await _assign(db_session, incident, offi, user, mock_request)
        assert await self._record(db_session, incident.id) == offi.id

        await assignment_crud.update_assignment(
            db_session, mann_assignment.id, schemas.AssignmentUpdate(is_leader=True), incident_id=incident.id
        )

        assert await _leaders(db_session, incident.id) == ["Mann Mia"]
        assert await self._record(db_session, incident.id) == mann.id
        # leader_manual behaviour unchanged: the pin holds against a new arrival.
        await _assign(db_session, incident, await _person(db_session, "Offi Olaf", "Offizier"), user)
        assert await _leaders(db_session, incident.id) == ["Mann Mia"]
        assert await self._record(db_session, incident.id) == mann.id

    async def test_releasing_the_whole_crew_without_completing_never_clears_it(
        self, db_session, incident, user, mock_request
    ):
        # Releasing is not "there was no leader". The last person to hold the
        # role keeps the record even when the incident is left empty.
        solo = await _person(db_session, "Solo Sarah", "Mannschaft")
        solo_assignment = await _assign(db_session, incident, solo, user, mock_request)
        assert await self._record(db_session, incident.id) == solo.id

        await assignment_crud.unassign_resource(
            db_session, solo_assignment.id, user, mock_request, incident_id=incident.id
        )
        await db_session.commit()

        assert await _leaders(db_session, incident.id) == []
        assert await self._record(db_session, incident.id) == solo.id

    async def test_bulk_release_without_completing_keeps_the_leader(self, db_session, incident, user, mock_request):
        # The release cascade on its own (completion's half) keeps the same guard —
        # the record must not walk down the crew list to the last row.
        for name, role in (("Offi Oskar", "Offizier"), ("Wacht Wanda", "Wachtmeister"), ("Mann Milo", "Mannschaft")):
            await _assign(db_session, incident, await _person(db_session, name, role), user)
        boss_id = await self._record(db_session, incident.id)

        await assignment_crud.auto_release_incident_resources(
            db=db_session, incident_id=incident.id, current_user=user, request=mock_request
        )
        await db_session.commit()

        assert await self._record(db_session, incident.id) == boss_id
        assert (await _person_name(db_session, boss_id)) == "Offi Oskar"

    async def test_deleting_the_person_nulls_the_record_and_keeps_the_incident(
        self, db_session, incident, user, mock_request
    ):
        # ON DELETE SET NULL: retiring somebody from the roster must never take an
        # incident with it.
        solo = await _person(db_session, "Solo Sarah", "Mannschaft")
        await _assign(db_session, incident, solo, user, mock_request)
        assert await self._record(db_session, incident.id) == solo.id

        await db_session.execute(delete(IncidentAssignment).where(IncidentAssignment.resource_id == solo.id))
        await db_session.execute(delete(Personnel).where(Personnel.id == solo.id))
        await db_session.commit()

        still_there = (
            await db_session.execute(select(Incident).where(Incident.id == incident.id))
        ).scalar_one_or_none()
        assert still_there is not None
        assert await self._record(db_session, incident.id) is None
