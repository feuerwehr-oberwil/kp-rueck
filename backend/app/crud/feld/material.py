"""Die Restliste — what is still out there, and who takes it back.

Reads across the whole Ereignis rather than one Schadenplatz: material left on
site, return units, and the attribution that says which crew owes which item.
"""

import hashlib
import json
import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import false as sa_false
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ...models import (
    EventAttendance,
    Incident,
    Material,
    MaterialGroup,
    SchadenplatzReport,
)
from ...schemas.feld import RapportMaterialDecision
from ...services.incident_dispatch import dispatched_incident_ids, rapport_applies, reko_not_relevant_ids
from ...services.incident_display import get_home_city, location_display
from ...services.journal import event_open_pendenzen
from ...services.kp_front_link_view import front_writes_rapport
from ...services.rapport_rows import left_on_site_assignment_ids
from ..holdings import Holding, open_holdings
from .rapport import _board_material_units, _lock_live_incident, _names, _stored_assignment_ids
from .rapport_reconcile import (
    _is_answered,
    _jsonable_materials,
    normalize_extra_materials,
    reconcile_materials,
)
from .reports import _broadcast
from .visibility import _rapport_state

# ============================================
# Die Restliste (phase 3, §6 / V-8)
# ============================================
#
# Three counts on the events page, all clickable through to the incidents:
# Schadenplätze without a rapport, units still on site, Trupps waiting for a
# pickup. This is where somebody at 02:00 finds the gaps, because nobody clicks
# twenty-three cards individually — it is the operational counterpart of there
# being no acceptance step (decision 10).
#
# The material half is deliberately a *different day's* job (decision 25) and
# stays separate from the Trupp-Abholung flag: a pump running in a cellar and
# three people standing in the rain are not the same problem and must never be
# merged into one number.


async def event_restliste(db: AsyncSession, event_id: uuid.UUID) -> dict[str, Any]:
    """What is still open in this Ereignis, in three lists.

    The Ereignis stays open until the material list is empty; that is a feature,
    not an oversight, and it is why the list is printable as the Abholliste.
    """
    incidents_result = await db.execute(
        select(Incident)
        .where(Incident.event_id == event_id, Incident.deleted_at.is_(None))
        .order_by(Incident.created_at)
    )
    incidents = list(incidents_result.scalars().all())

    reports_result = await db.execute(
        select(SchadenplatzReport).where(SchadenplatzReport.incident_id.in_([i.id for i in incidents]))
        if incidents
        else select(SchadenplatzReport).where(sa_false())
    )
    reports = {report.incident_id: report for report in reports_result.scalars().all()}

    # A Schadenplatz that was never disponiert owes no rapport (§18.27), so it
    # is neither a missing-rapport row nor part of the denominator: "4 von 23"
    # has to count the same population on both sides of the "von", or the
    # sentence quietly lies about how much is left.
    dispatched = await dispatched_incident_ids(db, incidents)
    # …and neither does one the Reko declared irrelevant and the KP closed
    # without work (§P2.7) — same rule as every other rapport surface.
    not_relevant = await reko_not_relevant_ids(db, [incident.id for incident in incidents])
    front_writes = await front_writes_rapport(db, incidents)
    rapport_relevant = {
        incident.id
        for incident in incidents
        if rapport_applies(
            dispatched=incident.id in dispatched,
            has_report=incident.id in reports,
            reko_not_relevant=incident.id in not_relevant,
            status=incident.status,
            front_writes=incident.id in front_writes,
        )
    }

    # Every material assignment in the event that is STILL open, a stop's own and its
    # Auftrag's. An assignment the board has already released is not "vor Ort" any more, no
    # matter what the checklist says — the board is the authority on where a
    # unit is, the rapport only on what the crew did with it.
    holdings = await open_holdings(db, event_id, "material")
    materials = {
        material.id: material
        for material in await db.scalars(
            select(Material).where(Material.id.in_({holding.row.resource_id for holding in holdings}))
        )
    }
    active_units: dict[uuid.UUID, tuple[Holding, Material]] = {
        holding.row.id: (holding, materials[holding.row.resource_id])
        for holding in holdings
        if holding.row.resource_id in materials
    }
    last_stops = _last_stop_answering(incidents, reports)

    # How every row names its Schadenplatz on screen – number + short address, the
    # board's «12 · Hauptstrasse 8» (`getIncidentRefLabel`). `location_address`
    # stays the full one: the printed Abholliste is a driving list.
    home_city = await get_home_city(db)

    def ref(incident: Incident) -> dict[str, Any]:
        return {
            "number": incident.number,
            "location_address": incident.location_address,
            "location_display": location_display(incident.location_address, home_city),
        }

    missing_rapport: list[dict[str, Any]] = []
    open_pickups: list[dict[str, Any]] = []
    material_on_site: list[dict[str, Any]] = []

    for incident in incidents:
        report = reports.get(incident.id)
        if (report is None or report.is_draft) and incident.id in rapport_relevant:
            missing_rapport.append(
                {
                    "incident_id": incident.id,
                    "title": incident.title,
                    **ref(incident),
                    "status": incident.status,
                    # 'draft' reads differently from 'none' at 02:00: somebody
                    # started and walked away, versus nobody has touched it.
                    "rapport_state": _rapport_state(report),
                }
            )

        if incident.pickup_needed:
            open_pickups.append(
                {
                    "incident_id": incident.id,
                    "title": incident.title,
                    **ref(incident),
                    "status": incident.status,
                    "pickup_note": incident.pickup_note,
                    "since": incident.pickup_requested_at,
                }
            )

        if report is None or report.is_draft:
            continue
        for raw in report.extra_materials_json or []:
            # "Weiteres gebrauchtes Material" that stayed (§18.35). No assignment
            # exists to cross-check against the board — that is the whole nature
            # of this list — so the crew's word is the only source there is, and
            # it stands until somebody amends the rapport.
            if not isinstance(raw, dict) or not raw.get("left_on_site"):
                continue
            name = str(raw.get("name") or "").strip()
            if not name:
                continue
            material_on_site.append(
                {
                    "incident_id": incident.id,
                    "incident_title": incident.title,
                    **ref(incident),
                    "assignment_id": None,
                    "material_id": None,
                    "name": name,
                    "location": None,
                    # There is no assignment to read "seit wann" from, so the
                    # honest answer is when the crew filed the rapport that says
                    # the thing stayed — the moment the board learned of it. The
                    # Restliste only ever reads submitted rapports, so this is
                    # never null in practice.
                    "since": report.submitted_at,
                    "tracked": False,
                }
            )
        for assignment_id in left_on_site_assignment_ids(report):
            unit = active_units.get(assignment_id)
            if unit is None:
                continue
            holding, material = unit
            if holding.incident is not None and holding.incident.id != incident.id:
                # An undone merge gave the unit back to its own Einsatz; the answer stayed here.
                continue
            if holding.group is not None and last_stops.get(assignment_id) != incident.id:
                continue
            if material.consumable:
                # A consumable that was used is gone (decision 26); nobody drives
                # out to collect it.
                continue
            material_on_site.append(
                {
                    "incident_id": incident.id,
                    "incident_title": incident.title,
                    **ref(incident),
                    "assignment_id": assignment_id,
                    "material_id": material.id,
                    "name": material.name,
                    "location": material.location or None,
                    # When the unit went to that address — the honest answer to
                    # "seit wann steht das dort", and the column the Abholliste
                    # prints. The submit time would only say when somebody got
                    # round to writing it down.
                    "since": holding.row.assigned_at,
                }
            )

    # For the archive dialog (field test 07.09.): incidents short of «Abschluss»
    # and the people still checked in — what closing the Ereignis would cut off.
    open_incidents = [
        {
            "incident_id": incident.id,
            "title": incident.title,
            **ref(incident),
            "status": incident.status,
        }
        for incident in incidents
        if incident.status != "complete"
    ]
    attendees_result = await db.execute(
        select(EventAttendance.id).where(EventAttendance.event_id == event_id, EventAttendance.checked_in)
    )
    attendee_ids = list(attendees_result.scalars().all())
    open_pendenzen = await event_open_pendenzen(db, event_id)

    return {
        "event_id": event_id,
        "incident_total": len(rapport_relevant),
        "missing_rapport": missing_rapport,
        "material_on_site": material_on_site,
        "open_pickups": open_pickups,
        "open_incidents": open_incidents,
        "attendees_present": len(attendee_ids),
        "open_pendenzen": open_pendenzen,
        "revision": _restliste_revision(
            # Which cards, not their column: the dialog lists the cards, and Reko → Anfahrt is no
            # new open work (Sol review).
            open_incidents=[row["incident_id"] for row in open_incidents],
            # What the dialog counts: the Rapporte of closed cards (a running card is open anyway),
            # a pickup by when it was asked for (cleared and asked again is a new one), a tracked
            # unit by its assignment (a rename is no new work), an untracked one by its name.
            missing_rapport=[
                (row["incident_id"], row["rapport_state"]) for row in missing_rapport if row["status"] == "complete"
            ],
            open_pickups=[(row["incident_id"], row["since"]) for row in open_pickups],
            material_on_site=[(row["incident_id"], row["assignment_id"] or row["name"]) for row in material_on_site],
            attendees=attendee_ids,
            open_pendenzen=[entry.id for entry in open_pendenzen],
        ),
    }


def _last_stop_answering(
    incidents: list[Incident], reports: dict[uuid.UUID, SchadenplatzReport]
) -> dict[uuid.UUID, uuid.UUID]:
    """Per assignment on a filed checklist: the Einsatz closed last of those that list it – only its
    answer says where an Auftrag's unit is now. That unit is one row for all stops, and a route
    reopened and closed again can end at another stop. A reopened stop comes before the closed
    ones: its answer counts again once it is closed."""
    stops: dict[uuid.UUID, uuid.UUID] = {}
    closed_last = sorted(incidents, key=lambda i: (i.completed_at is not None, i.completed_at or i.created_at))
    for incident in closed_last:
        report = reports.get(incident.id)
        if report is not None and not report.is_draft:
            stops.update(dict.fromkeys(_stored_assignment_ids(report.materials_json), incident.id))
    return stops


def _restliste_revision(**facts: list[Any]) -> str:
    """A short fingerprint of what the archive dialog decides on: which cards are open, the rapports, pickups and units still out, who is checked in, which Pendenzen
    are open. Titles and texts are left out – an edit there is no new open work. The archive
    sends the fingerprint it was shown and the server compares it again (Astra hunt
    2026-12-12, kp-rueck-13)."""
    canonical = json.dumps({key: sorted(map(str, rows)) for key, rows in facts.items()}, sort_keys=True)
    return hashlib.sha256(canonical.encode()).hexdigest()[:16]


async def material_return_units(
    db: AsyncSession,
    incident: Incident,
    *,
    include_draft: bool = False,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """ "Material zurück – freigeben" (decision 17): (returned, left_on_site).

    Consumables are in neither list: a consumable that was used is gone
    (decision 26). Units the board has already released are gone too — there is
    nothing left to free.

    The board does the releasing through the existing per-assignment release.
    `/feld` never writes an assignment, and this function does not either; it
    only says which units the crew did not mark as left on site.

    Each unit carries ``answered``: did the crew settle this one, or is it merely
    in ``returned`` because *vor Ort verblieben* went unticked? The release list
    treats the two the same — a unit nobody claimed is on site is a unit that
    comes back — but the completion gate must not: it prefills from the rapport
    and has to know which questions the crew already settled and which it still
    needs to ask (§18). Since §18.32 that verdict comes from the rapport's state
    rather than from a third value in the row (see below).

    **``include_draft`` — two callers, two different actions (§18.23).** One
    function, and until the field test one rule, which was wrong for exactly one
    of them:

    * **The release list** in the incident detail stays submitted-only, the
      default. One click there *releases assignments* — it frees a pump against
      a checklist. Doing that off a half-typed draft is how a pump gets freed
      while it is still running in a cellar, so the strong action keeps the
      strict rule and cannot reach a draft by accident.
    * **The completion gate** passes ``include_draft=True``. It only *prefills*
      a dialog the operator still confirms, and the thing being fixed is that a
      crew which filled the checklist and never pressed *Rapport abschliessen*
      had its answers thrown away and its operator asked the same question from
      scratch. On `/feld` the submit is a manual tap on a phone in the rain;
      "they typed it but did not file it" is the normal case, not the edge one.
      The caller renders the attribution as *Rapport-Entwurf* so an operator can
      weigh a half-finished answer — see ``material_return_attribution``.

    Nothing is auto-applied either way. The operator's click is still what
    decides, which is what makes the looser rule safe on that call site.
    """
    result = await db.execute(select(SchadenplatzReport).where(SchadenplatzReport.incident_id == incident.id))
    report = result.scalar_one_or_none()
    if report is None or (report.is_draft and not include_draft):
        return [], []

    holdings = await open_holdings(db, incident.event_id, "material")
    still_assigned = {h.row.id for h in holdings if h.incident is not None and h.incident.id == incident.id}
    # An Auftrag's unit is never this stop's to release; left behind here, it is named.
    of_auftrag = {h.row.id for h in holdings if h.group is not None}

    board_units, board_by_assignment = await _board_material_units(db, incident.id, report.materials_json)
    rows = reconcile_materials(report.materials_json, board_units, board_by_assignment)

    returned: list[dict[str, Any]] = []
    left: list[dict[str, Any]] = []
    for row in rows:
        if row["consumable"]:
            continue
        if row["assignment_id"] not in still_assigned and not (
            row["left_on_site"] and row["assignment_id"] in of_auftrag
        ):
            continue
        unit = {
            "assignment_id": row["assignment_id"],
            "material_id": row["material_id"],
            "name": row["name"],
            "location": row["location"],
            "used": row["used"],
            # "Did the crew settle this unit?" Since §18.32 removed the
            # three-state `used`, an untouched material row is no longer
            # distinguishable from a deliberate "ja, gebraucht" — so the honest
            # answer comes from the rapport's own state instead of from the row:
            # a **filed** rapport settled every unit on its checklist (that is
            # what filing means), a **draft** settled only the ones where the
            # crew contradicted the defaults. The gate never auto-applies
            # anything either way; it only decides which rows arrive prefilled.
            "answered": not report.is_draft or _is_answered(row),
        }
        (left if row["left_on_site"] else returned).append(unit)
    return returned, left


async def apply_material_decisions(
    db: AsyncSession,
    incident: Incident,
    *,
    decisions: list[RapportMaterialDecision],
) -> bool:
    """Write the KP's confirmed «Vor Ort / Magazin» answers back into the rapport.

    The completion gate asks where every unit stays; until now «Vor Ort» changed
    nothing, so the Restliste kept showing whatever the crew's checklist said —
    or nothing at all when the crew never ticked it. This makes the operator's
    click the recorded answer: ``left_on_site`` on the matching checklist row
    (by ``material_id``) or "Weiteres Material" entry (by ``name``). At the last stop of an
    Auftrag the gate asks about the Auftrag's units too: one left there gets a row of its own on
    this stop's checklist, naming the Auftrag's assignment.

    Deliberately narrow:

    * No rapport row, no write (``False``; an incident that was never dispatched
      has nothing to record). But a row that EXISTS is reconciled against the
      board first, exactly like ``save_rapport`` — a rapport created without its
      checklist (a KP save that only carried the Kurzbericht, a photo-only row)
      has ``materials_json`` still null, and answering into the void would drop
      the operator's «Vor Ort» while reporting ``applied: true``.
    * Consumables never change: a used consumable is gone (decision 26) and
      ``reconcile_materials`` would strip the flag again anyway.
    * The rapport's draft/filed state stays as it is — confirming material
      whereabouts is not filing a rapport on the crew's behalf.
    """
    await _lock_live_incident(db, incident.id)
    report = await db.scalar(
        select(SchadenplatzReport)
        .where(SchadenplatzReport.incident_id == incident.id)
        .execution_options(populate_existing=True)
    )
    if report is None:
        return False

    by_material = {str(d.material_id): d.left_on_site for d in decisions if d.material_id is not None}
    by_name = {d.name.strip().lower(): d.left_on_site for d in decisions if d.material_id is None and d.name}

    changed = False

    # Reconcile FIRST, then answer — same order as `save_rapport`, for the same
    # reason: the board's units have to exist as rows before a decision can land
    # on them. A stored checklist keeps every answer it already carries.
    board_units, board_by_assignment = await _board_material_units(db, incident.id, report.materials_json)
    rows = reconcile_materials(report.materials_json, board_units, board_by_assignment)
    held = await _units_held_here(db, incident)
    rows += await _missing_rows_left_here(db, held, by_material, rows)
    for row in rows:
        if row.get("consumable") or not row.get("material_id"):
            continue
        if held.get(row["material_id"], row["assignment_id"]) != row["assignment_id"]:
            continue  # an ended assignment of a unit that is here through another one
        wanted = by_material.get(str(row["material_id"]))
        if wanted is not None and bool(row.get("left_on_site")) != wanted:
            row["left_on_site"] = wanted
            changed = True

    extras = normalize_extra_materials(report.extra_materials_json)
    for entry in extras:
        wanted = by_name.get(entry["name"].lower())
        if wanted is not None and entry["left_on_site"] != wanted:
            entry["left_on_site"] = wanted
            changed = True

    if changed:
        # Reassigned (not mutated in place) so SQLAlchemy sees the JSONB change.
        report.materials_json = _jsonable_materials(rows)
        report.extra_materials_json = extras
        await db.flush()
        # The Restliste / material-on-site panel reads these flags — tell the
        # boards to refetch instead of waiting out the poll.
        _broadcast(db, incident)
    # True whenever a rapport row was there to answer to — a decision that
    # matches what the rapport already said is applied, not skipped.
    return True


async def _units_held_here(db: AsyncSession, incident: Incident) -> dict[uuid.UUID, uuid.UUID]:
    """Material id → its open assignment at this stop: the stop's own, else its Auftrag's."""
    holdings = await open_holdings(db, incident.event_id, "material")
    of_auftrag = {h.row.resource_id: h.row.id for h in holdings if h.group and h.group.id == incident.group_id}
    own = {h.row.resource_id: h.row.id for h in holdings if h.incident and h.incident.id == incident.id}
    return of_auftrag | own


async def _missing_rows_left_here(
    db: AsyncSession,
    held: dict[uuid.UUID, uuid.UUID],
    by_material: dict[str, bool],
    rows: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Checklist rows for the ``held`` units that ``by_material`` leaves here and ``rows`` does not
    have yet – the Auftrag's; the stop's own are on every checklist."""
    listed = {row["assignment_id"] for row in rows}
    missing = [m for m, assignment_id in held.items() if by_material.get(str(m)) and assignment_id not in listed]
    if not missing:
        return []
    units = await db.scalars(select(Material).where(Material.id.in_(missing)).order_by(Material.name))
    return [
        {
            "assignment_id": held[unit.id],
            "material_id": unit.id,
            "name": unit.name,
            "consumable": unit.consumable,
            "used": True,
            "left_on_site": False,
        }
        for unit in units
    ]


async def material_left_on_site_named(
    db: AsyncSession,
    incident: Incident,
    *,
    include_draft: bool = False,
) -> list[str]:
    """The "Weiteres Material" the crew left at the address, by name (§18.35).

    Deliberately NOT part of ``material_return_units``: nothing here can be
    released, because nothing here is an assignment. The release list still
    *shows* these names — an operator who has just freed four pumps must not
    read the empty rest of the dialog as "the address is clear" — and the
    Abholliste is what actually sends somebody to fetch them.

    ``include_draft`` mirrors the two functions next to it so a call site cannot
    accidentally mix a filed rapport's units with a draft's names.
    """
    result = await db.execute(select(SchadenplatzReport).where(SchadenplatzReport.incident_id == incident.id))
    report = result.scalar_one_or_none()
    if report is None or (report.is_draft and not include_draft):
        return []
    return [row["name"] for row in normalize_extra_materials(report.extra_materials_json) if row["left_on_site"]]


async def material_return_attribution(
    db: AsyncSession,
    incident: Incident,
    *,
    include_draft: bool = False,
) -> tuple[str | None, datetime | None, bool]:
    """Who filed the rapport the material answers come from, when, and whether
    it is still a draft.

    The completion gate says "Aus dem Rapport von Muster Hans" over the answers
    it prefilled. Without the name the operator sees a dialog that decided by
    itself; with it, they know whose word they are confirming — and whether to
    trust it, which is the whole reason the provenance columns exist.

    The third element is what keeps that honest once drafts prefill too
    (§18.23): a half-finished checklist must not be quoted as a filed rapport,
    so the caller says *Rapport-Entwurf* instead. ``include_draft`` mirrors
    ``material_return_units`` exactly — the two are always called as a pair, or
    the gate would show answers with no name over them.

    The *last* editor rather than the creator: several crews amend one report,
    and the material checklist is whatever the most recent one left behind.
    Falls back to the creator when nobody has amended it.
    """
    result = await db.execute(select(SchadenplatzReport).where(SchadenplatzReport.incident_id == incident.id))
    report = result.scalar_one_or_none()
    if report is None or (report.is_draft and not include_draft):
        return None, None, False
    names = await _names(db, report)
    return names["updated_by_name"] or names["created_by_name"], report.submitted_at, report.is_draft


async def material_overview(db: AsyncSession, event_id: uuid.UUID) -> list[dict[str, Any]]:
    """Every material in the station, and where it is right now.

    The Magazin person's own view (plan 26). They used to be handed the list of
    *Schadenplätze* their material happened to be attached to, which answers the
    wrong question — they are looking after the material, not the incidents, and
    "wo ist die zweite Tauchpumpe?" was unanswerable from a list of addresses.

    Three states, and they come from two different authorities:

    * ``out``  — an open assignment on a Schadenplatz or an Auftrag. The *board*
      says so, and the board is the authority on where a unit is. A unit on an
      Auftrag is at no single address, so it reads the Auftrag's name.
    * ``left`` — the crew's rapport says it stayed behind. **Either** a tracked
      unit whose rapport row is ticked *vor Ort verblieben* (its assignment is
      still open, which is exactly what keeps it on the Abholliste), **or** a
      name the crew typed into "weiteres gebrauchtes Material" with no
      assignment to cross-check against at all (§18.35).
    * ``in``   — neither: it is in the Magazin.

    The tracked half used to be missing: ``left`` was derived only from the
    untracked names, so a pump the crew had reported as left behind still read
    *Im Einsatz* here — indistinguishable from one running in a cellar, on the
    one screen whose job is to say what has to be fetched. It is the same set
    the Restliste and the Abholliste already print.

    Sorted by name, because this list is read to find one thing.
    """
    out_by_material: dict[uuid.UUID, tuple[uuid.UUID | None, str | None, datetime]] = {}
    for holding in await open_holdings(db, event_id, "material"):
        if holding.incident is not None:
            at = holding.incident.location_address or holding.incident.title
            out_by_material[holding.row.resource_id] = (holding.incident.id, at, holding.row.assigned_at)
        elif holding.group is not None:
            # A stop's own row names an address; the route's copy of it does not replace that.
            out_by_material.setdefault(
                holding.row.resource_id, (None, holding.group.name or "Auftrag", holding.row.assigned_at)
            )

    # Which of those open assignments the crew's rapport says stayed BEHIND
    # rather than being in use. Same source as the Restliste, so the Magazin's
    # list and the Abholliste can never disagree about what has to be fetched.
    restliste = await event_restliste(db, event_id)
    left_material_ids: set[uuid.UUID] = set()
    for row in restliste["material_on_site"]:
        if (material_id := row.get("material_id")) is not None:
            left_material_ids.add(material_id)
            out_by_material[material_id] = (
                row["incident_id"],
                row["location_address"] or row["incident_title"],
                row["since"],
            )

    all_materials = await db.execute(
        select(Material, MaterialGroup.name)
        .outerjoin(MaterialGroup, MaterialGroup.id == Material.group_id)
        .order_by(Material.name)
    )
    items: list[dict[str, Any]] = []
    for material, group_name in all_materials.all():
        placed = out_by_material.get(material.id)
        items.append(
            {
                "material_id": material.id,
                "name": material.name,
                "type": material.type or None,
                "home_location": material.location or None,
                "group": group_name,
                "incident_id": placed[0] if placed else None,
                "at": placed[1] if placed else None,
                "since": placed[2] if placed else None,
                "state": ("left" if material.id in left_material_ids else "out") if placed else "in",
            }
        )

    # Consumables and anything else a crew wrote into "weiteres gebrauchtes
    # Material" and left behind. These have no Material row at all — that is the
    # nature of the field, and why the Restliste carries them separately too.
    for row in restliste["material_on_site"]:
        if row.get("material_id") is not None:
            continue
        items.append(
            {
                "material_id": None,
                "name": row["name"],
                "type": None,
                "home_location": None,
                "group": None,
                "incident_id": row["incident_id"],
                "at": row.get("location_address") or row.get("incident_title"),
                "since": None,
                "state": "left",
            }
        )

    items.sort(key=lambda item: item["name"].lower())
    return items


async def request_material_names(db: AsyncSession) -> list[str]:
    """The names a crew picks from for «Material nötig» (R13).

    Distinct names of the live inventory, sorted — «Tauchpumpe Gr.» once, not
    once per unit. Names only: where each unit is and whether it is free is the
    KP's question to answer, and the request is what makes them ask it.
    """
    result = await db.execute(select(Material.name).where(Material.archived_at.is_(None)).distinct())
    return sorted({name.strip() for name in result.scalars().all() if name and name.strip()}, key=str.casefold)
