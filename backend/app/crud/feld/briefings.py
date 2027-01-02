"""What a person's `/feld` briefing shows them – the half of `/feld` that never decides access.

`get_feld_assignments_for_personnel` builds the list a crew sees for the Schadenplätze that
`visibility.py` already said are theirs: the briefing (crew, vehicles, material, the Reko
dangers, KP messages, pickup acknowledgements). Who may see which Schadenplatz is
`visibility.py`'s question, and stays there.
"""

import uuid
from typing import Any

from sqlalchemy import and_, select
from sqlalchemy import func as sa_func
from sqlalchemy.ext.asyncio import AsyncSession

from ...models import (
    AuditLog,
    Incident,
    IncidentAssignment,
    IncidentGroup,
    IncidentGroupAssignment,
    Material,
    Notification,
    Personnel,
    RekoReport,
    Vehicle,
)
from ...services.incident_dispatch import dispatched_incident_ids, rapport_applies
from ...services.kp_front_link_view import front_writes_rapport
from ..holdings import vehicles_at
from ..reko_assignment import person_reko_rows
from .reports import is_automation_user
from .requests import requests_for_incidents
from .visibility import (
    _rapport_state,
    _rapport_states,
    event_vehicle_drivers,
    get_incident_leaders,
    visible_incidents_for_personnel,
)


async def _briefings(
    db: AsyncSession,
    event_id: uuid.UUID,
    incident_ids: list[uuid.UUID],
) -> dict[uuid.UUID, dict[str, Any]]:
    """What the board knows about these Schadenplätze, batched (§18.22).

    Crew, vehicles and material per incident in **four** queries for the whole
    list, not four per row: a storm night is forty Schadenplätze and this
    response is refetched on every window focus.

    **Released rows are filtered — with one exception.** A row the KP
    unassigned mid-incident is a correction (the wrong vehicle picked and fixed
    a second later) or a resource moved elsewhere, and showing it told a crew
    the TLF was theirs when only the Pio ever drove. The exception is the
    completion cascade: completing an incident auto-releases everything while
    the crew is physically still at the address filing, so rows whose release
    stamp is at/after ``completed_at`` stay on the briefing. Material has no
    completion cascade (it stays assigned, possibly left on site), so a
    released material row always means "returned" and is always dropped.

    The unit of a material line is its NAME per depot: two identical pumps
    from one shelf are one line with a count, because a crew reads a slip, not
    an assignment table — and the line carries WHERE the unit lives
    (``Material.location``), because the squad has to know where to fetch it.

    **Route-level resources count as this stop's.** An Auftrag owns its
    resources and shares them across every stop, so a squad the KP put on the
    route holds no row on any of them — and a briefing built from per-incident
    rows alone showed those crews an empty one: no colleagues, no vehicle, on
    the very Schadenplatz they were standing on. The fourth query folds the
    Auftrag's resources into each of its stops, which is what the Auftrag says
    they are.
    """
    briefings: dict[uuid.UUID, dict[str, Any]] = {
        incident_id: {"crew": [], "vehicles": [], "materials": []} for incident_id in incident_ids
    }
    if not incident_ids:
        return briefings

    # Which of these stops belong to an Auftrag, so its resources can be read
    # in as theirs. Only active route rows: a released one is a resource the
    # board has taken off the whole route.
    group_rows = await db.execute(
        select(Incident.id, Incident.group_id).where(Incident.id.in_(incident_ids), Incident.group_id.is_not(None))
    )
    # The `is not None` mirrors the WHERE above; it is what keeps the values a
    # plain UUID, which is what the route lookups below index with.
    group_of = {incident_id: group_id for incident_id, group_id in group_rows.tuples().all() if group_id is not None}
    # When each incident completed — the anchor for telling a completion-cascade
    # release apart from a mid-incident correction (see the docstring).
    # `completed_at` is stamped BEFORE the cascade runs (`crud/incidents.py`),
    # so every row it releases carries a stamp >= this one.
    completed_rows = await db.execute(
        select(Incident.id, Incident.completed_at).where(
            Incident.id.in_(incident_ids), Incident.completed_at.is_not(None)
        )
    )
    completed_at_of: dict[uuid.UUID, Any] = dict(completed_rows.tuples().all())

    def still_on_briefing(incident_id: uuid.UUID, unassigned_at: Any) -> bool:
        """An active row, or one the completion cascade released — never a
        mid-incident correction."""
        if unassigned_at is None:
            return True
        completed_at = completed_at_of.get(incident_id)
        return completed_at is not None and unassigned_at >= completed_at

    drivers = await event_vehicle_drivers(db, event_id)

    route: dict[uuid.UUID, dict[str, list[Any]]] = {}
    if group_of:
        route_result = await db.execute(
            select(
                IncidentGroupAssignment.incident_group_id,
                IncidentGroupAssignment.resource_type,
                IncidentGroupAssignment.resource_id,
                Personnel.name,
                Vehicle.name,
                Material.name,
            )
            .outerjoin(
                Personnel,
                and_(
                    Personnel.id == IncidentGroupAssignment.resource_id,
                    IncidentGroupAssignment.resource_type == "personnel",
                ),
            )
            .outerjoin(
                Vehicle,
                and_(
                    Vehicle.id == IncidentGroupAssignment.resource_id,
                    IncidentGroupAssignment.resource_type == "vehicle",
                ),
            )
            .outerjoin(
                Material,
                and_(
                    Material.id == IncidentGroupAssignment.resource_id,
                    IncidentGroupAssignment.resource_type == "material",
                ),
            )
            .where(
                IncidentGroupAssignment.incident_group_id.in_(set(group_of.values())),
                IncidentGroupAssignment.unassigned_at.is_(None),
            )
        )
        for (
            group_id,
            resource_type,
            resource_id,
            person_name,
            vehicle_name,
            material_name,
        ) in route_result.all():
            bucket = route.setdefault(group_id, {"crew": [], "vehicles": [], "materials": []})
            name = {"personnel": person_name, "vehicle": vehicle_name, "material": material_name}.get(resource_type)
            if not name:
                continue
            key = {"personnel": "crew", "vehicle": "vehicles", "material": "materials"}[resource_type]
            bucket[key].append(
                # `via_auftrag` is what makes "kommt das mit?" answerable: this
                # row belongs to the ROUTE and is therefore on every stop of it.
                #
                # `stays` stays None: an Auftrag vehicle's flag is settable in the
                # dispatch gate, but an untouched row is a copy (`mirror_to_auftrag`) or the
                # default, indistinguishable from a decision. Saying «fährt
                # zurück» on that basis would be the board answering a question
                # it was never asked — see `FeldVehicleLine`.
                {
                    "name": name,
                    "driver": drivers.get(resource_id),
                    "stays": None,
                    "via_auftrag": True,
                }
                if resource_type == "vehicle"
                else name
            )

    crew_result = await db.execute(
        select(IncidentAssignment.incident_id, Personnel.id, Personnel.name, IncidentAssignment.unassigned_at)
        .join(Personnel, Personnel.id == IncidentAssignment.resource_id)
        .where(
            IncidentAssignment.incident_id.in_(incident_ids),
            IncidentAssignment.resource_type == "personnel",
        )
        .order_by(Personnel.name)
    )
    for incident_id, group_id in group_of.items():
        shared = route.get(group_id)
        if not shared:
            continue
        briefings[incident_id]["crew"].extend(shared["crew"])
        briefings[incident_id]["vehicles"].extend(shared["vehicles"])

    seen_crew: set[tuple[uuid.UUID, uuid.UUID]] = set()
    for incident_id, personnel_id, name, unassigned_at in crew_result.all():
        if not still_on_briefing(incident_id, unassigned_at):
            continue
        # One person can hold several rows on one incident (assigned, released,
        # re-assigned) and is still one person on the slip.
        if (incident_id, personnel_id) in seen_crew:
            continue
        seen_crew.add((incident_id, personnel_id))
        # A resource can sit at both levels — `mirror_to_auftrag` puts it there on purpose
        # (crud/feld/melden.py). One person is one line on the slip either way.
        if name not in briefings[incident_id]["crew"]:
            briefings[incident_id]["crew"].append(name)

    vehicle_result = await db.execute(
        select(
            IncidentAssignment.incident_id,
            Vehicle.id,
            Vehicle.name,
            IncidentAssignment.driver_stay,
            IncidentAssignment.unassigned_at,
        )
        .join(Vehicle, Vehicle.id == IncidentAssignment.resource_id)
        .where(
            IncidentAssignment.incident_id.in_(incident_ids),
            IncidentAssignment.resource_type == "vehicle",
        )
        .order_by(Vehicle.display_order, Vehicle.name)
    )
    seen_vehicles: set[tuple[uuid.UUID, uuid.UUID]] = set()
    for incident_id, vehicle_id, name, driver_stay, unassigned_at in vehicle_result.all():
        if not still_on_briefing(incident_id, unassigned_at):
            continue
        if (incident_id, vehicle_id) in seen_vehicles:
            continue
        seen_vehicles.add((incident_id, vehicle_id))
        # A resource can sit at both levels (`mirror_to_auftrag`); one vehicle is one line.
        # The route's copy wins when there is one — it is the truthful answer to
        # "does this come with us to the next stop".
        if not any(line["name"] == name for line in briefings[incident_id]["vehicles"]):
            briefings[incident_id]["vehicles"].append(
                {
                    "name": name,
                    "driver": drivers.get(vehicle_id),
                    "stays": bool(driver_stay),
                    "via_auftrag": False,
                }
            )

    # Material: active rows only — a released material row means «zurück im
    # Magazin», never a completion cascade (materials are excluded from it).
    material_result = await db.execute(
        select(IncidentAssignment.incident_id, Material.name, Material.location)
        .join(Material, Material.id == IncidentAssignment.resource_id)
        .where(
            IncidentAssignment.incident_id.in_(incident_ids),
            IncidentAssignment.resource_type == "material",
            IncidentAssignment.unassigned_at.is_(None),
        )
        .order_by(Material.location_sort_order, Material.location, Material.name)
    )
    material_units = [(incident_id, name, location) for incident_id, name, location in material_result.all()]
    for incident_id, group_id in group_of.items():
        for name in route.get(group_id, {}).get("materials", []):
            # Route-level material carries no location join — the name-keyed
            # line below simply stays location-less for it.
            material_units.append((incident_id, name, None))
    for incident_id, name, location in material_units:
        lines: list[dict[str, Any]] = briefings[incident_id]["materials"]
        # One line per (name, depot): identical units from one shelf are one
        # line with a count, units living in different depots stay apart —
        # «wo holen?» is the question the line exists to answer.
        for line in lines:
            if line["name"] == name and line.get("location") == (location or None):
                line["count"] += 1
                break
        else:
            lines.append({"name": name, "count": 1, "location": location or None})

    return briefings


#: The ``DangersAssessment`` keys, in the order the board renders its badges.
#: Kept as an explicit tuple rather than "every truthy key": ``other_notes`` is
#: free text and must never be turned into a badge label. It goes out as ``other_dangers``.
_DANGER_KEYS = ("fire", "fire_danger", "explosion", "collapse", "chemical", "electrical")


async def _reko_briefings(
    db: AsyncSession,
    incident_ids: list[uuid.UUID],
) -> dict[uuid.UUID, dict[str, Any]]:
    """The newest SUBMITTED Reko per incident, flattened for the field.

    Drafts are excluded: a draft Reko is somebody still typing, and quoting half
    a sentence back at the next crew as fact is worse than saying nothing. This
    is the same rule the board's ``has_completed_reko`` already uses.
    """
    if not incident_ids:
        return {}

    result = await db.execute(
        select(RekoReport, Personnel.name)
        .outerjoin(Personnel, Personnel.id == RekoReport.submitted_by_personnel_id)
        .where(
            RekoReport.incident_id.in_(incident_ids),
            RekoReport.is_draft.is_(False),
        )
        .order_by(RekoReport.submitted_at)
    )
    briefings: dict[uuid.UUID, dict[str, Any]] = {}
    for report, personnel_name in result.all():
        dangers_raw = report.dangers_json or {}
        # Newest wins: the query is ordered oldest-first, so a later row simply
        # replaces an earlier one.
        briefings[report.incident_id] = {
            "summary": report.summary_text or None,
            "notes": report.additional_notes or None,
            "dangers": [key for key in _DANGER_KEYS if dangers_raw.get(key)],
            "other_dangers": (dangers_raw.get("other_notes") or "").strip() or None,
            # «Kein Einsatz nötig» feeds the rapport gate: an incident the Reko
            # declared irrelevant and the KP closed owes nobody a Rapport.
            "is_relevant": report.is_relevant,
            "submitted_at": report.submitted_at,
            "submitted_by_name": personnel_name,
        }
    return briefings


async def _pickup_acks(
    db: AsyncSession,
    incidents: dict[uuid.UUID, Incident],
) -> dict[uuid.UUID, dict[str, Any]]:
    """What the KP actually DID about each Abholung — derived, never claimed (§P3.1).

    Three signals, all read off state real KP actions already write, so no
    operator ever clicks an "acknowledge" button:

    * ``pickup_seen`` — the `field_pickup` warning bell for the OPEN request was
      dismissed. Dismissing a warning is the KP saying "gesehen".
    * ``pickup_vehicle`` — a vehicle was put on this Schadenplatz, or on its
      Auftrag, AFTER the request. That is what dispatching a pickup looks like on the board, and
      «Mowa disponiert» is the sentence a waiting crew is actually after.
    * ``pickup_resolved_at`` — the KP cleared the flag, which its own UI words
      as «Abholung disponiert». Without this the request just vanished from the
      crew's phone. Read off the audit log (`field_pickup_cleared`, source
      `kp`) because clearing wipes the request columns; a crew's own «Wir
      fahren selbst» carries source `feld` and is deliberately no ack.
    """
    acks: dict[uuid.UUID, dict[str, Any]] = {}
    open_requests = {
        incident_id: incident.pickup_requested_at
        for incident_id, incident in incidents.items()
        if incident.pickup_needed and incident.pickup_requested_at is not None
    }
    if open_requests:
        dismissed = await db.execute(
            select(Notification.incident_id, Notification.created_at).where(
                Notification.incident_id.in_(list(open_requests)),
                Notification.type == "field_pickup",
                Notification.dismissed.is_(True),
            )
        )
        for incident_id, created_at in dismissed.all():
            requested_at = open_requests.get(incident_id)
            # Only a dismissal of THIS request counts; an older pickup's bell
            # says nothing about the one the crew is waiting on now.
            if incident_id is None or requested_at is None or created_at < requested_at:
                continue
            acks.setdefault(incident_id, {})["pickup_seen"] = True

        there = await vehicles_at(db, [incidents[incident_id] for incident_id in open_requests])
        # «Wir übernehmen» and «Übertragen» give the Auftrag a new row for a vehicle one of its
        # stops has; «Übertragen» releases the stop's row, so released ones count too.
        stop_rows = await db.execute(
            select(Incident.group_id, IncidentAssignment)
            .join(Incident, Incident.id == IncidentAssignment.incident_id)
            .where(
                Incident.group_id.in_({incidents[i].group_id for i in open_requests if incidents[i].group_id}),
                IncidentAssignment.resource_type == "vehicle",
            )
        )
        on_a_stop: dict[tuple[uuid.UUID | None, uuid.UUID], list[IncidentAssignment]] = {}
        for group_id, stop_row in stop_rows.tuples():
            on_a_stop.setdefault((group_id, stop_row.resource_id), []).append(stop_row)
        for incident_id, requested_at in open_requests.items():
            # The earliest vehicle put there after the request – not one that moved up to the
            # Auftrag from another stop, or that was with this crew when they asked.
            for vehicle, row in sorted(there[incident_id], key=lambda at: at[1].assigned_at):
                moved_up = isinstance(row, IncidentGroupAssignment) and any(
                    (before.incident_id != incident_id or before.assigned_at < requested_at)
                    and (before.unassigned_at is None or before.unassigned_at >= row.assigned_at)
                    for before in on_a_stop.get((row.incident_group_id, vehicle.id), [])
                )
                if row.assigned_at >= requested_at and not moved_up:
                    acks.setdefault(incident_id, {})["pickup_vehicle"] = vehicle.name
                    break

    cleared_candidates = [incident_id for incident_id, incident in incidents.items() if not incident.pickup_needed]
    if cleared_candidates:
        cleared = await db.execute(
            select(AuditLog.resource_id, sa_func.max(AuditLog.timestamp))
            .where(
                AuditLog.resource_type == "incident",
                AuditLog.resource_id.in_(cleared_candidates),
                AuditLog.action_type == "field_pickup_cleared",
                AuditLog.changes_json["source"].astext == "kp",
            )
            .group_by(AuditLog.resource_id)
        )
        for incident_id, at in cleared.all():
            if incident_id is None:
                continue
            acks.setdefault(incident_id, {})["pickup_resolved_at"] = at
    return acks


async def get_feld_assignments_for_personnel(
    db: AsyncSession,
    event_id: uuid.UUID,
    personnel_id: uuid.UUID,
) -> list[dict[str, Any]]:
    """ "Meine Einsatzstellen" — every Schadenplatz this event holds for them.

    Released crew and Reko assignments stay in the list (decision 4 / §2): the
    rapport is filed after the crew leaves, so dropping them would hide exactly
    the rows the page exists for. Driver rows behave the other way round and
    disappear with their vehicle — see the module docstring.

    Each row carries the ``source`` that put it there, because the field surface
    has to be able to say *why* an incident nobody assigned you to is in your
    list, and because only a ``crew`` row may be asked for a Rapport.
    """
    mine_sources = await visible_incidents_for_personnel(db, event_id, personnel_id)
    if not mine_sources:
        return []
    mine = {incident_id: source.is_active for incident_id, source in mine_sources.items()}

    mine_ids = list(mine)
    # Only this person's rows, not the Ereignis again: the visibility rule above already read
    # every incident once, and this runs on every phone's poll.
    incidents = {
        incident.id: incident
        for incident in (await db.execute(select(Incident).where(Incident.id.in_(mine_ids)))).scalars()
    }
    reports = await _rapport_states(db, mine_ids)
    # No rapport before the Schadenplatz was disponiert (§18.27) — one query for
    # the whole list, so a crew with fourteen rows still costs one round trip.
    dispatched = await dispatched_incident_ids(db, [incidents[incident_id] for incident_id in mine_ids])
    front_writes = await front_writes_rapport(db, [incidents[incident_id] for incident_id in mine_ids])
    leaders = await get_incident_leaders(db, mine_ids)
    # The Auftrag each stop belongs to. A route-assigned crew holds no row on
    # any stop, so without the name their Schadenplätze look like unrelated
    # jobs — and the order is the whole point of grouping them. The colour is
    # the route's own, so the phone draws the Auftrag in the colour the map does.
    group_rows = await db.execute(
        select(IncidentGroup.id, IncidentGroup.name, IncidentGroup.color).where(
            IncidentGroup.id.in_({incidents[i].group_id for i in mine_ids if incidents[i].group_id})
        )
    )
    group_info = {row[0]: (row[1], row[2]) for row in group_rows.all()}
    briefings = await _briefings(db, event_id, mine_ids)
    rekos = await _reko_briefings(db, mine_ids)
    # The KP's side of the loop (sweep 27 §P3): what it did about an Abholung,
    # and what it sent the squad. Lazy import — `crud.incidents` imports this
    # package, and `crud.kp_messages` sits next to it.
    from .. import kp_messages as kp_messages_crud

    pickup_acks = await _pickup_acks(db, {incident_id: incidents[incident_id] for incident_id in mine_ids})
    kp_messages = await kp_messages_crud.messages_for_incidents(db, mine_ids)
    # What the field asked for and where it stands (R13). The Abholung has its
    # own standing box on the phone, so its work item is not repeated here.
    field_requests = await requests_for_incidents(db, mine_ids, include_pickup=False)
    # A Reko person's open Rekos in the order the KP gave them (Reko-Modus on the map).
    reko_order = {
        row.incident_id: index for index, row in enumerate(await person_reko_rows(db, event_id, personnel_id))
    }

    rows: list[dict[str, Any]] = []
    for incident_id, is_active in mine.items():
        incident = incidents[incident_id]
        report = reports.get(incident_id)
        leader = leaders.get(incident_id)
        briefing = briefings.get(incident_id, {})
        source = mine_sources[incident_id]
        acks = pickup_acks.get(incident_id, {})
        rows.append(
            {
                "incident_id": incident.id,
                "incident_title": incident.title or incident.location_address or "Unbekannt",
                "incident_type": incident.type,
                "incident_status": incident.status,
                # Number + priority mark before the address, like every other surface.
                "number": incident.number,
                "priority": incident.priority,
                # The briefing (§18.22): what a crew standing at the address
                # needs before it opens a form.
                "description": incident.description,
                "contact": incident.contact,
                "contact_phone": incident.contact_phone,
                "crew": briefing.get("crew", []),
                "vehicles": briefing.get("vehicles", []),
                "materials": briefing.get("materials", []),
                "reko": rekos.get(incident_id),
                "location_address": incident.location_address,
                "location_lat": str(incident.location_lat) if incident.location_lat is not None else None,
                "location_lng": str(incident.location_lng) if incident.location_lng is not None else None,
                "is_active_assignment": is_active,
                # Why this row is here: "crew" | "reko" | "driver" | "magazin".
                # The phone labels only the unusual ones — an own assignment
                # needs no explanation, its absence is the explanation.
                "source": source.kind,
                "source_vehicle": source.vehicle_name,
                "rapport_state": _rapport_state(report),
                "has_been_dispatched": incident_id in dispatched,
                "rapport_in_front": incident_id in front_writes,
                "arrived_at": report.arrived_at if report else None,
                # Who said so: the crew's own tap, or the GPS automation having
                # watched an assigned vehicle reach the address (§18.24). The
                # phone has to be able to word it — a crew that never tapped
                # "Angekommen" must not read its own name off that line.
                "arrived_by_automation": bool(
                    report and report.arrived_at and is_automation_user(report.arrived_by_user_id)
                ),
                "field_complete_reported_at": incident.field_complete_reported_at,
                # The crew must see an open pickup when it comes back to the
                # page, not only in the response of the tap that set it.
                "pickup_needed": incident.pickup_needed,
                "pickup_note": incident.pickup_note,
                "pickup_requested_at": incident.pickup_requested_at,
                # Acks derived from real KP actions (§P3.1) — see `_pickup_acks`.
                "pickup_seen": acks.get("pickup_seen", False),
                "pickup_vehicle": acks.get("pickup_vehicle"),
                "pickup_resolved_at": acks.get("pickup_resolved_at"),
                # «Meldungen vom KP» (§P3.2), oldest first — thread order.
                "kp_messages": kp_messages.get(incident_id, []),
                "field_requests": field_requests.get(incident_id, []),
                "leader_personnel_id": leader[0] if leader else None,
                "leader_name": leader[1] if leader else None,
                "group_id": incident.group_id,
                "group_name": group_info[incident.group_id][0] if incident.group_id in group_info else None,
                "group_color": group_info[incident.group_id][1] if incident.group_id in group_info else None,
                "group_position": incident.group_position if incident.group_id else None,
                # Sort-only, stripped below. "Owes a rapport" rather than "has
                # none": a Schadenplatz that was never disponiert owes nothing,
                # so it must not be sorted up as if it were the crew's homework.
                # Nor does one somebody only drove to or recced — that is what
                # `source.owes_rapport` is guarding (decision 11).
                "_owes_rapport": source.owes_rapport
                and _rapport_state(report) != "submitted"
                and rapport_applies(
                    dispatched=incident_id in dispatched,
                    has_report=report is not None,
                    reko_not_relevant=bool((reko := rekos.get(incident_id)) and reko.get("is_relevant") is False),
                    status=incident.status,
                    front_writes=incident_id in front_writes,
                ),
                "_reko_order": reko_order.get(incident_id) if source.kind == "reko" and is_active else None,
                "_position": incident.position,
                "_created_at": incident.created_at,
            }
        )

    # Where each Auftrag sits in the list: at its earliest stop.
    #
    # Without this, the stops of one route sorted by their own kanban position —
    # which is where the operator happened to drop each card in its status
    # column, and has nothing to do with the order they are to be driven in.
    # A crew read «Stopp 2» above «Stopp 1» and the numbers were the only thing
    # saying otherwise. The route order IS the reason the KP grouped them.
    #
    # A Reko person's open Rekos are one such block too, in the order the KP gave them
    # (feedback 19.11.2026, #19) – the same order as the numbered pins on the map.
    group_rank: dict[uuid.UUID, int] = {}
    reko_rank: int | None = None
    for row in rows:
        if row["_reko_order"] is not None:
            reko_rank = row["_position"] if reko_rank is None else min(reko_rank, row["_position"])
            continue
        group_id = row["group_id"]
        if group_id is None:
            continue
        group_rank[group_id] = min(group_rank.get(group_id, row["_position"]), row["_position"])

    def block(row: dict[str, Any]) -> tuple[int, int]:
        """Where the row's block sits, and the row's place inside it."""
        if row["_reko_order"] is not None and reko_rank is not None:
            return reko_rank, row["_reko_order"]
        if row["group_id"] in group_rank:
            return group_rank[row["group_id"]], row["group_position"]
        return row["_position"], 0

    # Same priority order the operator arranged on the board: still-assigned
    # first, then the ones still missing a rapport, then the kanban order — with
    # a whole Auftrag (or the Rekos) travelling as one block, internally in order.
    rows.sort(
        key=lambda row: (
            not row["is_active_assignment"],
            not row["_owes_rapport"],
            *block(row),
            row["_position"],
            row["_created_at"],
        )
    )
    for row in rows:
        row.pop("_reko_order", None)
        row.pop("_owes_rapport", None)
        row.pop("_position", None)
        row.pop("_created_at", None)

    return rows
