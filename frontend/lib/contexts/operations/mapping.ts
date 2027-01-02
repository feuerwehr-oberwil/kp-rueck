/**
 * The API → board mapping, pure: an `ApiIncident` becomes a card, the
 * Restliste becomes the «vor Ort» index, a Reko's danger checkboxes become
 * the chips on a card.
 *
 * Moved out of `operations-context.tsx` verbatim (2026-09-23) so it can be
 * tested without the provider; the context re-exports `rekoDangerTypes`, which
 * the display pages import from there.
 */

import type { ApiDangersAssessment, ApiEventRestliste, ApiGroupAssignment, ApiIncident, ApiIncidentGroup } from "@/lib/api-client"
import { apiCoordinatesToTuple } from "@/lib/coordinate-parser"
import { translateOutsideReact } from "@/lib/i18n-messages"
import { darkenForWhiteText } from "@/lib/map-colors"
import { noteFromApi } from "@/lib/notes"
import type { GroupAssignment, IncidentGroup } from "@/lib/types/groups"
import type { Operation } from "../operations-context"
import type { MaterialOnSiteLocation, RekoSummary } from "./types"

/** Just the checkboxes — the `/api/viewer/data` payload drops `other_notes`,
 *  so the shared derivation below must not insist on it. */
type RekoDangerFlags = Omit<ApiDangersAssessment, "other_notes">

/**
 * The danger chips a completed Reko puts on a card, in reading order.
 *
 * ONE derivation, deliberately: the board's two load paths each carried their
 * own copy and they drifted — the poll path forgot `fire_danger`, so a Reko
 * whose only danger was Brandgefahr showed its chips after a manual refresh and
 * lost them again ~5s later, on the card, the wall display and the mobile
 * warning triangle alike.
 *
 * `fire` is kept for reports written before the Reko form dropped it: the form
 * only ever writes `fire_danger` now, and hard-codes `fire: false` (a burning
 * building doesn't need a scout).
 */
export function rekoDangerTypes(dangers: RekoDangerFlags | null | undefined): string[] {
  if (!dangers) return []
  const dangerTypes: string[] = []
  if (dangers.fire) dangerTypes.push(translateOutsideReact('notifications.operations.dangerTypes.fire'))
  if (dangers.fire_danger) dangerTypes.push(translateOutsideReact('notifications.operations.dangerTypes.fireDanger'))
  if (dangers.explosion) dangerTypes.push(translateOutsideReact('notifications.operations.dangerTypes.explosion'))
  if (dangers.collapse) dangerTypes.push(translateOutsideReact('notifications.operations.dangerTypes.collapse'))
  if (dangers.chemical) dangerTypes.push(translateOutsideReact('notifications.operations.dangerTypes.chemical'))
  if (dangers.electrical) dangerTypes.push(translateOutsideReact('notifications.operations.dangerTypes.electrical'))
  return dangerTypes
}

/** All dangers of a Reko in words, the free text last: for a paper and the Funkdurchsage,
 *  where a list without it looks complete and is not. */
export function rekoDangerWords(reko: RekoSummary | null | undefined): string[] {
  if (!reko) return []
  return reko.otherDangers ? [...reko.dangerTypes, reko.otherDangers] : reko.dangerTypes
}

/** The Restliste's material half, indexed for the board.
 *
 * Untracked entries ("Weiteres Material" the crew named by hand) carry no
 * material id and are skipped: they are on the Abholliste like everything else,
 * but the sidebar has no row to mark for a thing the station never owned.
 */
export function toMaterialOnSite(
  restliste: ApiEventRestliste | null,
): Map<string, MaterialOnSiteLocation> {
  const map = new Map<string, MaterialOnSiteLocation>()
  for (const unit of restliste?.material_on_site ?? []) {
    if (!unit.material_id) continue
    map.set(unit.material_id, {
      incidentId: unit.incident_id,
      assignmentId: unit.assignment_id ?? null,
      address: unit.location_address ?? unit.incident_title ?? null,
      since: unit.since,
    })
  }
  return map
}

/** Helper to convert Incident to Operation. Assignments, crew, vehicles and the
 *  Reko summary are folded in afterwards by the board load. */
export function apiIncidentToOperation(incident: ApiIncident): Operation {

  return {
    id: incident.id,
    number: incident.number ?? null,
    location: incident.location_address || incident.title,
    locationDisplay: incident.location_display ?? undefined,
    vehicles: [],
    incidentType: incident.type || "elementarereignis",
    dispatchTime: new Date(incident.created_at),
    crew: [],
    priority: incident.priority,
    status: incident.status,
    coordinates: apiCoordinatesToTuple(incident.location_lat, incident.location_lng),
    materials: [],
    notes: incident.description || "",
    contact: incident.contact || "",
    contactPhone: incident.contact_phone || "",
    noteEntries: (incident.notes ?? []).map(noteFromApi),
    nachbarhilfe: incident.nachbarhilfe || false,
    nachbarhilfeNote: incident.nachbarhilfe_note || "",
    amWarten: incident.am_warten || false,
    amWartenNote: incident.am_warten_note || "",
    zuFuss: incident.zu_fuss || false,
    abschnitt: incident.abschnitt ?? null,
    groupId: incident.group_id ?? null,
    groupPosition: incident.group_position ?? 0,
    auftragResources: null,
    source: incident.source || "operator",
    fromRealAlarm: incident.from_real_alarm ?? false,
    possibleDuplicateOf: incident.possible_duplicate_of_id ?? null,
    newAddress: incident.new_address
      ? { address: incident.new_address, label: incident.new_address_display || incident.new_address, pin: incident.new_address_pin ?? false, rev: incident.new_address_rev ?? null }
      : null,
    statusChangedAt: incident.status_changed_at ? new Date(incident.status_changed_at) : null,
    hasCompletedReko: incident.has_completed_reko || false,
    rekoArrivedAt: incident.reko_arrived_at ? new Date(incident.reko_arrived_at) : null,
    rekoArrivedByKp: incident.reko_arrived_by_kp ?? false,
    fieldCompleteReportedAt: incident.field_complete_reported_at ? new Date(incident.field_complete_reported_at) : null,
    fieldCompleteReportedBy: incident.field_complete_reported_by ?? null,
    fieldArrivedAt: incident.field_arrived_at ? new Date(incident.field_arrived_at) : null,
    fieldArrivedBy: incident.field_arrived_by ?? null,
    fieldArrivedByAutomation: incident.field_arrived_by_automation ?? false,
    pickupNeeded: incident.pickup_needed ?? false,
    pickupNote: incident.pickup_note || "",
    pickupRequestedAt: incident.pickup_requested_at ? new Date(incident.pickup_requested_at) : null,
    pickupRequestedBy: incident.pickup_requested_by ?? null,
    kpFrontHandoffAt: incident.kp_front_handoff_at ? new Date(incident.kp_front_handoff_at) : null,
    kpFrontStatus: incident.kp_front_status ?? null,
    kpFrontRadioAt: incident.kp_front_radio_at ? new Date(incident.kp_front_radio_at) : null,
    kpFrontLink: incident.kp_front_link ?? null,
    kpFrontQuestion: incident.kp_front_question ?? null,
    fieldRequests: incident.field_requests ?? [],
    hasSchadenplatzRapport: incident.has_schadenplatz_rapport ?? false,
    hasSchadenplatzRapportDraft: incident.has_schadenplatz_rapport_draft ?? false,
    hasBeenDispatched: incident.has_been_dispatched ?? false,
    rekoSummary: null,
    assignedReko: null,
    // The backend's effective leader (live `is_leader` row, else the leader
    // of record), by id and by name; the assignment loop re-confirms the live one.
    leaderId: incident.effective_leader_id ?? null,
    leaderName: incident.leader_name ?? null,
    materialAssignments: new Map(),
  }
}

/** An Auftrag as the board holds it (camelCase, dates parsed). The colour is the one drawn: a
 *  route stored with an older, lighter swatch comes in darkened for white text. */
export function apiIncidentGroupToGroup(g: ApiIncidentGroup): IncidentGroup {
  return {
    id: String(g.id),
    eventId: String(g.event_id),
    name: g.name,
    color: g.color ? darkenForWhiteText(g.color) : null,
    notes: g.notes ?? null,
    position: g.position,
    createdAt: new Date(g.created_at),
    updatedAt: new Date(g.updated_at),
    createdBy: g.created_by ? String(g.created_by) : null,
    stopIds: g.stop_ids.map(String),
    assignments: (g.assignments ?? []).map(apiGroupAssignmentToAssignment),
    progress: { total: g.progress?.total ?? 0, done: g.progress?.done ?? 0 },
    // Both the timestamp and the fingerprint have to be there for the record to mean anything –
    // a half-written one would silently force the full announcement forever.
    lastAnnounced: g.last_announced_at && g.last_announced_fingerprint
      ? {
          at: new Date(g.last_announced_at),
          fingerprint: g.last_announced_fingerprint,
          stopId: g.last_announced_stop_id ? String(g.last_announced_stop_id) : null,
          full: Boolean(g.last_announced_full),
        }
      : null,
  }
}

/** One route-owned resource row as the board holds it. */
export function apiGroupAssignmentToAssignment(a: ApiGroupAssignment): GroupAssignment {
  return {
    id: String(a.id),
    resourceType: a.resource_type,
    resourceId: String(a.resource_id),
    driverStay: a.driver_stay,
    isLeader: a.is_leader,
  }
}
