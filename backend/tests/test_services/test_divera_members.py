"""Tests for Divera member sync writing provider-neutral identities.

``personnel_external_identities`` (provider="divera") is the only place the
sync writes a person's Divera id — it is what makes a person addressable for
outbound alarms. The deprecated ``personnel.divera_user_id`` dual-write is gone.
"""

from unittest.mock import MagicMock
from uuid import uuid4

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Personnel, PersonnelExternalIdentity, User
from app.services import divera_members
from app.services.divera_members import build_sync_preview, execute_sync


@pytest.fixture
def mock_request():
    request = MagicMock()
    request.client = MagicMock()
    request.client.host = "127.0.0.1"
    request.headers.get = MagicMock(return_value=None)
    return request


@pytest_asyncio.fixture
async def sync_user(db_session: AsyncSession) -> User:
    user = User(id=uuid4(), username="sync_editor", password_hash="", role="editor")
    db_session.add(user)
    await db_session.commit()
    await db_session.refresh(user)
    return user


async def _divera_id_for(db: AsyncSession, personnel_id) -> str | None:
    row = (
        await db.execute(
            select(PersonnelExternalIdentity.external_id)
            .where(PersonnelExternalIdentity.personnel_id == personnel_id)
            .where(PersonnelExternalIdentity.provider == "divera")
        )
    ).scalar_one_or_none()
    return row


def _person(name: str) -> Personnel:
    return Personnel(id=uuid4(), name=name, status="available")


def test_preview_divera_linked_comes_from_identity_table():
    """`divera_linked` in the sync preview reflects the identity table, not any column.

    The caller passes each person's Divera id from the provider="divera" rows;
    a matched person is "linked" exactly when they have one.
    """
    linked_person = _person("Linked Lisa")
    unlinked_person = _person("Unlinked Udo")
    members = [
        {"divera_id": 1, "name": "Linked Lisa"},
        {"divera_id": 2, "name": "Unlinked Udo"},
    ]

    preview = build_sync_preview(members, [linked_person, unlinked_person], {linked_person.id: "1"})

    by_name = {item["member"]["name"]: item for item in preview["unchanged"]}
    assert by_name["Linked Lisa"]["divera_linked"] is True
    assert by_name["Unlinked Udo"]["divera_linked"] is False


def test_preview_matches_a_member_with_the_person_who_holds_its_divera_id():
    """Two people of one name, and one of them holds the id of member 1: member 1 is that
    person in either order of the roster, and member 2 is the other one."""
    holder, other = _person("Meier Alex"), _person("Meier Alex")
    members = [{"divera_id": 1, "name": "Meier Alex"}, {"divera_id": 2, "name": "Meier Alex"}]

    for roster in ([holder, other], [other, holder]):
        preview = build_sync_preview(members, roster, {holder.id: "1"})

        matches = [(item["member"]["divera_id"], item["existing_id"]) for item in preview["unchanged"]]
        assert matches == [(1, str(holder.id)), (2, str(other.id))]
        assert preview["new"] == preview["renamed"] == preview["not_in_divera"] == []


def test_preview_makes_a_second_member_of_one_name_a_new_person():
    """Two members of one name are two people: the second member does not take the person
    that the first one is."""
    person = _person("Meier Alex")
    members = [{"divera_id": 1, "name": "Meier Alex"}, {"divera_id": 2, "name": "Meier Alex"}]

    preview = build_sync_preview(members, [person], {person.id: "1"})

    assert [item["member"]["divera_id"] for item in preview["unchanged"]] == [1]
    assert [item["member"]["divera_id"] for item in preview["new"]] == [2]


def test_preview_keeps_a_person_whose_divera_id_is_not_in_the_list():
    """A member of the same name with another id is still that person (the sync writes the
    new id). Without such a member the person is «not in Divera»."""
    person = _person("Wechsel Person")
    divera_ids = {person.id: "700000"}

    same_name = build_sync_preview([{"divera_id": 700099, "name": "Wechsel Person"}], [person], divera_ids)
    other_name = build_sync_preview([{"divera_id": 700099, "name": "Andere Person"}], [person], divera_ids)

    assert [item["existing_id"] for item in same_name["unchanged"]] == [str(person.id)]
    assert [item["existing_id"] for item in other_name["not_in_divera"]] == [str(person.id)]
    assert [item["member"]["name"] for item in other_name["new"]] == ["Andere Person"]


@pytest.mark.parametrize(
    ("stored", "in_divera", "is_a_change"),
    [("Muller Hans", "Müller Hans", True), ("meier anna", "Meier Anna", True), ("Meier  Anna", "Meier Anna", False)],
    ids=["an accent", "a capital letter", "only a space"],
)
def test_preview_takes_a_corrected_spelling_as_a_new_name_of_the_person_who_holds_the_id(
    stored: str, in_divera: str, is_a_change: bool
):
    """The holder of the id takes the name of Divera as it is written there. A person who is
    matched by the name alone keeps the spelling they have, as before."""
    holder, by_name = _person(stored), _person(stored)
    members = [{"divera_id": 1, "name": in_divera}]

    linked = build_sync_preview(members, [holder], {holder.id: "1"})
    unlinked = build_sync_preview(members, [by_name], {})

    assert [item["existing_name"] for item in linked["renamed"]] == ([stored] if is_a_change else [])
    assert len(linked["unchanged"]) == (0 if is_a_change else 1)
    assert (len(unlinked["renamed"]), len(unlinked["unchanged"])) == (0, 1)


@pytest.mark.asyncio
async def test_sync_new_person_writes_identity(db_session: AsyncSession, sync_user: User, mock_request):
    """A newly created person gets an identity row."""
    preview = {
        "new": [{"member": {"divera_id": 800001, "name": "Neu Person"}, "status": "new"}],
        "renamed": [],
        "unchanged": [],
        "not_in_divera": [],
    }

    result = await execute_sync(db_session, preview, remove_stale=False, current_user=sync_user, request=mock_request)
    assert result["created"] == 1
    assert result["linked"] == 1

    person = (await db_session.execute(select(Personnel).where(Personnel.name == "Neu Person"))).scalar_one()
    assert await _divera_id_for(db_session, person.id) == "800001"


@pytest.mark.asyncio
async def test_sync_backfills_identity_for_existing_match(db_session: AsyncSession, sync_user: User, mock_request):
    """An existing person without a link gets an identity row on sync."""
    person = Personnel(id=uuid4(), name="Bestand Person", status="available")
    db_session.add(person)
    await db_session.commit()
    await db_session.refresh(person)

    preview = {
        "new": [],
        "renamed": [],
        "unchanged": [
            {
                "member": {"divera_id": 800002, "name": "Bestand Person"},
                "status": "unchanged",
                "existing_id": str(person.id),
                "divera_linked": False,
            }
        ],
        "not_in_divera": [],
    }

    result = await execute_sync(db_session, preview, remove_stale=False, current_user=sync_user, request=mock_request)
    assert result["linked"] == 1

    assert await _divera_id_for(db_session, person.id) == "800002"


@pytest.mark.asyncio
async def test_sync_updates_identity_when_divera_id_changes(db_session: AsyncSession, sync_user: User, mock_request):
    """Re-linking a person to a new Divera id updates the identity row (upsert)."""
    person = Personnel(id=uuid4(), name="Wechsel Person", status="available")
    db_session.add(person)
    await db_session.commit()
    await db_session.refresh(person)
    db_session.add(PersonnelExternalIdentity(personnel_id=person.id, provider="divera", external_id="700000"))
    await db_session.commit()

    preview = {
        "new": [],
        "renamed": [],
        "unchanged": [
            {
                "member": {"divera_id": 700099, "name": "Wechsel Person"},
                "status": "unchanged",
                "existing_id": str(person.id),
                "divera_linked": True,
            }
        ],
        "not_in_divera": [],
    }

    await execute_sync(db_session, preview, remove_stale=False, current_user=sync_user, request=mock_request)

    assert await _divera_id_for(db_session, person.id) == "700099"
    # Still exactly one identity row for this person+provider (upsert, not insert)
    count = len(
        (
            await db_session.execute(
                select(PersonnelExternalIdentity).where(PersonnelExternalIdentity.personnel_id == person.id)
            )
        )
        .scalars()
        .all()
    )
    assert count == 1


@pytest.mark.asyncio
async def test_sync_keeps_two_new_members_with_the_same_name(db_session: AsyncSession, sync_user: User, mock_request):
    """Divera names are real names: a same-name pair is created, not refused (F04 Kennung rule)."""
    preview = {
        "new": [
            {"member": {"divera_id": 800101, "name": "Meier Alex"}, "status": "new"},
            {"member": {"divera_id": 800102, "name": "Meier Alex"}, "status": "new"},
        ],
        "renamed": [],
        "unchanged": [],
        "not_in_divera": [],
    }

    result = await execute_sync(db_session, preview, remove_stale=False, current_user=sync_user, request=mock_request)

    assert result["created"] == 2


@pytest.mark.asyncio
async def test_sync_gives_a_renamed_person_the_name_of_divera(db_session: AsyncSession, sync_user: User, mock_request):
    """Also when somebody else has that name already: a same-name pair is kept, as for a new person."""
    person, namesake = _person("Muster Anna"), _person("Beispiel Anna")
    db_session.add_all([person, namesake])
    await db_session.commit()
    db_session.add(PersonnelExternalIdentity(personnel_id=person.id, provider="divera", external_id="800201"))
    await db_session.commit()
    members = [{"divera_id": 800201, "name": "Beispiel Anna"}]
    preview = build_sync_preview(members, [person, namesake], {person.id: "800201"})

    result = await execute_sync(db_session, preview, remove_stale=False, current_user=sync_user, request=mock_request)

    assert (result["renamed"], result["created"]) == (1, 0)
    await db_session.refresh(person)
    assert person.name == "Beispiel Anna"
    assert await _divera_id_for(db_session, person.id) == "800201"


@pytest.mark.asyncio
async def test_sync_counts_no_rename_of_a_person_who_is_gone(db_session: AsyncSession, sync_user: User, mock_request):
    person = _person("Muster Anna")
    db_session.add(person)
    await db_session.commit()
    preview = build_sync_preview([{"divera_id": 800201, "name": "Beispiel Anna"}], [person], {person.id: "800201"})
    await db_session.delete(person)
    await db_session.commit()

    result = await execute_sync(db_session, preview, remove_stale=False, current_user=sync_user, request=mock_request)

    assert result["renamed"] == 0


@pytest.mark.asyncio
async def test_a_member_name_the_roster_cannot_hold_does_not_stop_the_sync(
    db_session: AsyncSession, sync_user: User, mock_request, monkeypatch: pytest.MonkeyPatch
):
    """A name over the 100 characters of the column is cut, one that is only a comma is left out."""
    consumer = {
        "800301": {"stdformat_name": f"{'Langname ' * 12}, Anna"},
        "800302": {"stdformat_name": "Muster, Reto"},
        "800303": {"stdformat_name": ","},
    }
    answer = httpx.Response(200, json={"success": True, "data": {"cluster": {"consumer": consumer}}})
    client = httpx.AsyncClient
    monkeypatch.setattr(
        httpx, "AsyncClient", lambda **kw: client(**kw, transport=httpx.MockTransport(lambda _: answer))
    )
    monkeypatch.setattr(divera_members.settings, "divera_access_key", "key")
    members = await divera_members.fetch_divera_members()

    preview = build_sync_preview(members, [], {})
    result = await execute_sync(db_session, preview, remove_stale=False, current_user=sync_user, request=mock_request)

    assert result["created"] == 2
    people = (await db_session.scalars(select(Personnel).order_by(Personnel.name))).all()
    assert [len(p.name) <= 100 for p in people] == [True, True]
    assert people[1].name == "Muster Reto"
    # The next sync finds the cut name again: no rename each time.
    again = build_sync_preview(members, people, {p.id: await _divera_id_for(db_session, p.id) or "" for p in people})
    assert (again["new"], again["renamed"], len(again["unchanged"])) == ([], [], 2)
