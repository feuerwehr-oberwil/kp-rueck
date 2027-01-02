/**
 * A load of the cards, reconciled: the fetched incidents, roster, fleet,
 * special functions, assignments, Reko summaries and Aufträge of ONE Ereignis
 * turned into the cards, the event-scoped roster and the routes the board
 * draws. `withDeployment` and `withRekoSummaries` lay the depot and the Reko
 * over cards that are there already. `reconcileEvent` is the part a share-link display
 * runs too (lib/viewer-data), so the wall and the board read alike.
 * `deriveAuftragState` then reads what the routes mean for the rest of the
 * board – on every state change, not only per load, because the Auftrag
 * actions write the routes optimistically.
 *
 * Pure — no fetches, no refs, no state. Moved out of the provider's
 * `loadData` verbatim (2026-09-23): the fetches, the stale-load and
 * mutation-epoch checks and the module-level mirrors stay in the provider,
 * in the order they always ran; only the transform between them lives here.
 */

import type {
  ApiAssignment,
  ApiEventRekoSummariesResponse,
  ApiEventSpecialFunctionResponse,
  ApiIncident,
  ApiIncidentGroup,
  ApiVehicle,
} from "@/lib/api-client"
import type { GroupResourceItem, GroupResourceType, GroupResources, IncidentGroup } from "@/lib/types/groups"
import type { Material, Operation, Person } from "../operations-context"
import { findAuftragForStop } from "@/lib/kanban-utils"
import { apiIncidentGroupToGroup, apiIncidentToOperation, rekoDangerTypes } from "./mapping"

/** What one board load fetched, as `loadData` hands it over. */
export interface EventSnapshot {
  apiIncidents: ApiIncident[]
  personnelList: Person[]
  vehiclesList: ApiVehicle[]
  specialFunctions: ApiEventSpecialFunctionResponse[]
  assignmentsByIncident: Record<string, ApiAssignment[]>
  rekoSummaries: ApiEventRekoSummariesResponse
  apiGroups: ApiIncidentGroup[]
}

export interface EventState {
  ops: Operation[]
  eventScopedPersonnel: Person[]
  /** The Aufträge, in `position` order. */
  groups: IncidentGroup[]
}

/** The rows `reconcileEvent` reads: the board's own and the share payload's narrower ones fit. */
export interface EventRows {
  personnelList: Person[]
  vehiclesList: ReadonlyArray<Pick<ApiVehicle, "id" | "name" | "radio_call_sign" | "display_order">>
  specialFunctions: ReadonlyArray<
    Pick<ApiEventSpecialFunctionResponse, "personnel_id" | "function_type" | "vehicle_id" | "vehicle_name">
  >
  assignmentsByIncident: Readonly<
    Record<
      string,
      ReadonlyArray<
        Pick<ApiAssignment, "id" | "resource_type" | "resource_id" | "driver_stay" | "is_leader"> &
          // `not_present`: the board's rows only – a share link names nobody who went home;
          // it says only `went_home` (ViewerAssignment).
          Partial<Pick<ApiAssignment, "purpose" | "reko_position" | "not_present" | "down_in_exercise">> & { went_home?: boolean }
      >
    >
  >
}

export function buildEventState({ apiIncidents, rekoSummaries, apiGroups, ...rows }: EventSnapshot): EventState {
  const ops = apiIncidents.map(apiIncidentToOperation)
  const eventScopedPersonnel = reconcileEvent(ops, rows)
  return { ops: withRekoSummaries(ops, rekoSummaries), eventScopedPersonnel, groups: apiGroups.map(apiIncidentGroupToGroup) }
}

/** The cards with their filed Reko on them, as the summaries of the Ereignis say it. */
export function withRekoSummaries(ops: readonly Operation[], { summaries }: ApiEventRekoSummariesResponse): Operation[] {
  return ops.map((op) => {
    const summary = summaries[op.id]
    if (!summary?.has_completed_reko) return op.rekoSummary ? { ...op, rekoSummary: null } : op
    const dangerTypes = rekoDangerTypes(summary.dangers_json)
    return {
      ...op,
      hasCompletedReko: true,
      rekoSummary: {
        isRelevant: summary.is_relevant ?? null,
        hasDangers: dangerTypes.length > 0,
        dangerTypes,
        otherDangers: summary.dangers_json?.other_notes?.trim() || null,
        personnelCount: summary.effort_json?.personnel_count ?? null,
        estimatedDuration: summary.effort_json?.estimated_duration_hours ?? null,
        summaryText: summary.summary_text ?? null,
        photos: summary.photos_json ?? [],
      },
    }
  })
}

/**
 * The depot with its deployment: what stands on one of these cards is «assigned». Only the
 * deployment – a unit's readiness (`outOfService`) passes through and beats this field wherever
 * the state is read (see `materialResourceState`).
 */
export function withDeployment(materials: readonly Material[], ops: readonly Operation[]): Material[] {
  const deployed = new Set(ops.flatMap((op) => op.materials))
  return materials.map((material) => ({ ...material, status: deployed.has(material.id) ? "assigned" : "available" }))
}

/** The Ereignis functions on a person row. */
type FunctionFlags = Pick<Person, "isReko" | "isDriver" | "driverVehicleId" | "driverVehicleName" | "isMagazin" | "isTelefondienst" | "isKommandoposten">

/**
 * Which functions a person holds, by id – the same answer for the people checked in and for the
 * ones who are not: a function outlives a check-out.
 */
export function functionFlags(specialFunctions: EventRows["specialFunctions"]): (personId: string) => FunctionFlags {
  const held = new Map<string, FunctionFlags>()
  for (const func of specialFunctions) {
    const flags = held.get(func.personnel_id) ?? {}
    held.set(func.personnel_id, flags)
    if (func.function_type === "reko") flags.isReko = true
    else if (func.function_type === "magazin") flags.isMagazin = true
    else if (func.function_type === "telefondienst") flags.isTelefondienst = true
    else if (func.function_type === "kommandoposten") flags.isKommandoposten = true
    else if (func.function_type === "driver") {
      flags.isDriver = true
      flags.driverVehicleId = func.vehicle_id || undefined
      flags.driverVehicleName = func.vehicle_name || undefined
    }
  }
  const none: FunctionFlags = { isReko: false, isDriver: false, driverVehicleId: undefined, driverVehicleName: undefined, isMagazin: false, isTelefondienst: false, isKommandoposten: false }
  return (personId) => ({ ...none, ...held.get(personId) })
}

/**
 * Fills `ops` (in place) with their crew, Reko, leader, material and vehicles from the
 * assignments, in the fleet's display order, and returns the roster scoped to this Ereignis:
 * who is assigned and who holds which special function.
 */
export function reconcileEvent(
  ops: Operation[],
  { personnelList, vehiclesList, specialFunctions, assignmentsByIncident }: EventRows,
): Person[] {
  const rekoPersonnelIds = new Set<string>()
  const assignedPersonIds = new Set<string>()
  const flagsOf = functionFlags(specialFunctions)

  // Every function but Reko binds the person; a Reko is bound by the Einsatz they hold.
  for (const func of specialFunctions) {
    if (func.function_type === 'reko') rekoPersonnelIds.add(func.personnel_id)
    else assignedPersonIds.add(func.personnel_id)
  }

  // Process assignments. Identity is the resource id throughout — two people
  // (or vehicles) may share a name, and both must show as assigned.
  const personById = new Map(personnelList.map(p => [p.id, p]))
  const vehicleById = new Map(vehiclesList.map(v => [v.id, v]))
  ops.forEach((operation) => {
    const assignments = assignmentsByIncident[operation.id] || []
    for (const assignment of assignments) {
      if (assignment.resource_type === "personnel") {
        // The row's own word wins over the roster: a check-out between the two reads leaves the
        // person in the roster but marks the row – it is the newer fact (and on a share link the
        // roster's name must not show for somebody who went home).
        const person = assignment.not_present || assignment.went_home ? undefined : personById.get(assignment.resource_id)
        if (person) {
          if (rekoPersonnelIds.has(person.id)) {
            // Every row of a Reko-function person is drawn as their Reko – a crew row too.
            // The row and its persisted purpose go along, so a release names exactly it.
            operation.assignedReko = {
              id: person.id,
              name: person.name,
              assignmentId: assignment.id,
              purpose: assignment.purpose ?? "crew",
            }
            operation.rekoPosition = assignment.reko_position ?? null
            continue
          }
          operation.crew.push({ personnelId: person.id, assignmentId: assignment.id, name: person.name })
          assignedPersonIds.add(person.id)
          if (assignment.is_leader) {
            operation.leaderId = person.id
            operation.leaderName = person.name
          }
        } else {
          // Not in the checked-in roster: gone home while still assigned (kp-rueck-8).
          const away = assignment.not_present
          ;(operation.checkedOutCrew ??= []).push({
            personnelId: assignment.resource_id,
            assignmentId: assignment.id,
            isLeader: assignment.is_leader,
            name: away?.name ?? null,
            checkedOutAt: away?.checked_out_at ? new Date(away.checked_out_at) : null,
            wentHome: away ? away.checked_out_at != null : assignment.went_home === true,
          })
        }
      } else if (assignment.resource_type === "material") {
        operation.materials.push(assignment.resource_id)
        operation.materialAssignments.set(assignment.resource_id, assignment.id)
      } else if (assignment.resource_type === "vehicle") {
        const vehicle = vehicleById.get(assignment.resource_id)
        if (vehicle) {
          operation.vehicles.push({
            vehicleId: vehicle.id,
            assignmentId: assignment.id,
            name: vehicle.name,
            callsign: vehicle.radio_call_sign || null,
            driverStay: assignment.driver_stay || false,
            downInExercise: assignment.down_in_exercise,
          })
        }
      }
    }
  })

  // Show vehicles in their configured display order everywhere (radio text,
  // Divera/WhatsApp messages, cards) instead of assignment order.
  {
    const vehicleOrder = new Map(vehiclesList.map(v => [v.id, v.display_order]))
    ops.forEach(op => op.vehicles.sort((a, b) => (vehicleOrder.get(a.vehicleId) ?? 0) - (vehicleOrder.get(b.vehicleId) ?? 0)))
  }

  return personnelList.map((person): Person => ({
    ...person,
    status: assignedPersonIds.has(person.id) ? "assigned" : "available",
    ...flagsOf(person.id),
  }))
}

/** What names a route's resources: the fleet, the depot and everybody who could be on a route. */
export interface AuftragNames {
  vehicles: readonly ApiVehicle[]
  /** id → name, checked-out people too: a route assignment outlives a check-out. */
  personnelNames: ReadonlyMap<string, string>
  materials: readonly Material[]
  /** The name of a resource none of the lists knows – never its id. */
  unknown: string
}

/** What the Aufträge mean for the rest of the board. */
export interface AuftragState {
  /** Auftrag id → its route-owned resources, named and split by kind. */
  resourcesByGroup: ReadonlyMap<string, GroupResources>
  /** Every resource that stands on some Auftrag, by kind. */
  occupiedResourceIds: Record<GroupResourceType, ReadonlySet<string>>
}

/**
 * The routes' resources, named once for every surface. A route holds its crew, vehicles and
 * material itself (the stops carry none), so this is the only place they are read off it.
 */
export function deriveAuftragState(groups: readonly IncidentGroup[], names: AuftragNames): AuftragState {
  const vehicleById = new Map(names.vehicles.map((v) => [String(v.id), v]))
  const materialById = new Map(names.materials.map((m) => [m.id, m]))
  const resourcesByGroup = new Map<string, GroupResources>()
  for (const group of groups) {
    const resources: GroupResources = { vehicles: [], personnel: [], materials: [] }
    // `|| unknown` on a TRIMMED name: an empty name would render as a blank chip, which looks
    // like nothing is assigned at all. The name also goes into the Funkspruch and the printout.
    for (const a of group.assignments) {
      if (a.resourceType === "vehicle") {
        const v = vehicleById.get(a.resourceId)
        resources.vehicles.push({
          assignmentId: a.id,
          resourceId: a.resourceId,
          name: v?.name?.trim() || names.unknown,
          callsign: v?.radio_call_sign?.trim() || null,
          driverStay: a.driverStay,
        })
      } else if (a.resourceType === "personnel") {
        resources.personnel.push({
          assignmentId: a.id,
          resourceId: a.resourceId,
          name: names.personnelNames.get(a.resourceId)?.trim() || names.unknown,
          isLeader: a.isLeader,
        })
      } else {
        const m = materialById.get(a.resourceId)
        resources.materials.push({
          assignmentId: a.id,
          resourceId: a.resourceId,
          name: m?.name?.trim() || names.unknown,
          location: m?.category?.trim() || undefined,
        })
      }
    }
    resourcesByGroup.set(group.id, resources)
  }
  return { resourcesByGroup, occupiedResourceIds: auftragOccupancy(groups) }
}

/**
 * The cards with their Auftrag's resources on them (`Operation.auftragResources`): the board
 * store runs it on every change, the share-link wall on its payload. Membership follows
 * `findAuftragForStop` – the route's stopIds count before the incident's `group_id` arrives.
 *
 * `previous` maps a stored card to the card this pass made from it last time. That card is
 * handed out again while the stored card is the same object and its route resources read the
 * same – so a card nobody touched keeps its identity across unrelated edits, whatever
 * `deriveAuftragState` rebuilt. The store keeps one map for its lifetime.
 */
export function withAuftragResources(
  operations: Operation[],
  groups: readonly IncidentGroup[],
  resourcesByGroup: ReadonlyMap<string, GroupResources>,
  previous: WeakMap<Operation, Operation> = new WeakMap(),
): Operation[] {
  return operations.map((operation) => {
    const auftrag = findAuftragForStop(groups, operation)
    const auftragResources = auftrag ? resourcesByGroup.get(auftrag.id) ?? null : null
    const last = previous.get(operation)
    if (last && sameGroupResources(last.auftragResources, auftragResources)) return last
    const card = operation.auftragResources === auftragResources ? operation : { ...operation, auftragResources }
    previous.set(operation, card)
    return card
  })
}

/** Same route resources, field by field: what a card draws from them. */
function sameGroupResources(a: GroupResources | null, b: GroupResources | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  const sameItems = (x: readonly GroupResourceItem[], y: readonly GroupResourceItem[]) =>
    x.length === y.length &&
    x.every((item, i) => {
      const other = y[i]
      return (
        item.assignmentId === other.assignmentId &&
        item.resourceId === other.resourceId &&
        item.name === other.name &&
        item.driverStay === other.driverStay &&
        item.callsign === other.callsign &&
        item.isLeader === other.isLeader &&
        item.location === other.location
      )
    })
  return sameItems(a.vehicles, b.vehicles) && sameItems(a.personnel, b.personnel) && sameItems(a.materials, b.materials)
}

/** Every resource that stands on some Auftrag, by kind. */
export function auftragOccupancy(groups: readonly IncidentGroup[]): Record<GroupResourceType, ReadonlySet<string>> {
  const occupied = { vehicle: new Set<string>(), personnel: new Set<string>(), material: new Set<string>() }
  for (const group of groups) for (const a of group.assignments) occupied[a.resourceType].add(a.resourceId)
  return occupied
}

/** The roster with «steht auf einem Auftrag» folded in (`isOnAuftrag`): the event-scoped
 *  reconciliation reads incident rows only, and a route's crew is held on the route. */
export function withAuftragCrew(personnel: Person[], onAuftrag: ReadonlySet<string>): Person[] {
  if (onAuftrag.size === 0) return personnel
  return personnel.map((person) => (onAuftrag.has(person.id) ? { ...person, isOnAuftrag: true } : person))
}
