"""`crud.divera.known_divera_ids`: the poll's one query for the alarms already in the pool."""

from uuid import uuid4

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.crud import divera as divera_crud
from app.models import DiveraEmergency


@pytest.mark.asyncio
async def test_names_only_the_listed_alarms_in_the_pool(db_session: AsyncSession):
    db_session.add_all(
        [
            DiveraEmergency(id=uuid4(), divera_id=7, title="Im Pool"),
            DiveraEmergency(id=uuid4(), divera_id=9, title="Nicht gefragt"),
        ]
    )
    await db_session.flush()

    assert await divera_crud.known_divera_ids(db_session, [7, 8]) == {7}


@pytest.mark.asyncio
async def test_a_page_past_the_bind_parameter_limit_still_answers(db_session: AsyncSession):
    """Sol review r2: one parameter per id, and asyncpg takes at most 32767 – a big answer
    aborted the poll before its intake."""
    db_session.add(DiveraEmergency(id=uuid4(), divera_id=39_999, title="Im Pool"))
    await db_session.flush()

    assert await divera_crud.known_divera_ids(db_session, range(40_000)) == {39_999}
