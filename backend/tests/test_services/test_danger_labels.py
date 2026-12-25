"""Every danger that a Reko can store reaches everything that prints or sends dangers.

A place with its own list of dangers loses the next one in silence: the Einsatzzettel had no
«Brandgefahr» and no «Weitere Gefahren», so its line looked complete and was not. The cases
come from the stored schema, so a danger added there fails here until each place names it.
"""

from uuid import uuid4

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.crud.feld.briefings import _reko_briefings
from app.crud.print_jobs import build_assignment_payload
from app.crud.reko import escalate_for_dangers
from app.models import Event, Incident, RekoReport
from app.schemas import DangersAssessment
from app.services.lageblatt_service import _dangers_text
from app.services.notification_params import DANGER_LABELS_DE

FREE_TEXT = "other_notes"
FLAGS = [key for key in DangersAssessment.model_fields if key != FREE_TEXT]


def test_every_danger_flag_has_a_label():
    assert set(DANGER_LABELS_DE) == set(FLAGS)


@pytest.mark.asyncio
@pytest.mark.parametrize("key", DangersAssessment.model_fields)
async def test_a_danger_of_the_reko_is_printed_and_sent(db_session: AsyncSession, test_event: Event, key: str):
    """One danger per case, alone: nothing else on the slip can hide that it is missing."""
    value, words = (True, DANGER_LABELS_DE[key]) if key != FREE_TEXT else ("Gasflaschen im Keller",) * 2
    incident = Incident(id=uuid4(), title="Rauch im Lager", type="brandbekaempfung", priority="low", status="reko_done")
    incident.event_id = test_event.id
    report = RekoReport(incident_id=incident.id, token="t", is_draft=False, dangers_json={key: value})
    db_session.add_all([incident, report])
    await db_session.commit()
    await db_session.refresh(incident, ["assignments"])

    slip = await build_assignment_payload(db_session, incident)
    assert slip["reko_summary"]["dangers"] == [words]

    assert _dangers_text(report.dangers_json) == words

    briefing = (await _reko_briefings(db_session, [incident.id]))[incident.id]
    if key == FREE_TEXT:
        assert briefing["dangers"] == [] and briefing.get("other_dangers") == words
    else:
        assert briefing["dangers"] == [key] and briefing.get("other_dangers") is None
        assert await escalate_for_dangers(db_session, incident, report)
