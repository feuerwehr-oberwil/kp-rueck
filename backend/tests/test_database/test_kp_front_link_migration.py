"""Migration d8b3f6a1c9e2: going back gives each card the Einsatzleiter it had before the link."""

import runpy
from pathlib import Path
from uuid import uuid4

from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Incident, IncidentAssignment, KpFrontLink, Personnel, User
from app.services.kp_front_link_view import Answers, SetLeader

VERSIONS = Path(__file__).resolve().parents[2] / "alembic/versions"
MIGRATION = runpy.run_path(str(VERSIONS / "d8b3f6a1c9e2_kp_front_links.py"))
PHOTOS = runpy.run_path(str(VERSIONS / "e5a9c3d7b1f4_kp_front_photos.py"))


async def test_the_downgrade_gives_back_the_leader_unless_somebody_picked_another_one(
    db_session: AsyncSession, test_incident: Incident, test_user: User
):
    before, named, picked = (Personnel(id=uuid4(), name=name, status="available") for name in ("A", "B", "C"))
    other = Incident(
        id=uuid4(), title="Rauch", type="brandbekaempfung", priority="low", status="active",
        event_id=test_incident.event_id, created_by=test_user.id, leader_personnel_id=picked.id, leader_manual=True,
    )  # fmt: skip
    db_session.add_all([before, named, picked])
    await db_session.flush()
    db_session.add(other)
    test_incident.leader_personnel_id, test_incident.leader_manual = named.id, True
    crew = [
        IncidentAssignment(
            incident_id=test_incident.id, resource_type="personnel", resource_id=person.id,
            is_leader=person is named, assigned_by=test_user.id,
        )
        for person in (before, named)
    ]  # fmt: skip
    db_session.add_all(crew)
    for card in (test_incident, other):
        answers = Answers(on_card=card.id, leader=SetLeader(personnel_id=named.id, before=before.id))
        db_session.add(KpFrontLink(front_id=uuid4(), incident_id=card.id, answers=answers.model_dump(mode="json")))
    await db_session.commit()

    def downgrade(connection):
        with Operations.context(MigrationContext.configure(connection)):
            PHOTOS["downgrade"]()  # its table names this one
            MIGRATION["downgrade"]()

    await (await db_session.connection()).run_sync(downgrade)
    for row in (test_incident, other, *crew):
        await db_session.refresh(row)
    assert (test_incident.leader_personnel_id, test_incident.leader_manual) == (before.id, False)
    assert [row.is_leader for row in crew] == [True, False]
    assert (other.leader_personnel_id, other.leader_manual) == (picked.id, True)
