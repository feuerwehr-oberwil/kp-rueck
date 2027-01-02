import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook, waitFor } from "@testing-library/react"
import { useState, type ReactNode } from "react"

import { ApiError, type ApiIncident } from "@/lib/api-client"

// The board's snapshot, golden: one fully populated incident and one bare one,
// run through the provider's load with every fetch answered, and the resulting
// cards, roster and depot compared field by field. This is what the board
// draws — the API → Operation mapping and the event-scoped reconciliation
// (crew, Reko, leader, vehicle order, danger chips, availability) — pinned
// before either is moved out of the provider.

const EVENT = "11111111-1111-1111-1111-111111111111"

// --- Mocks (same harness as operations-context.sync.test.tsx) -----------------

const authState = vi.hoisted(() => ({ isAuthenticated: true, loading: false }))
const eventState = vi.hoisted(() => ({
  selectedEvent: { id: "11111111-1111-1111-1111-111111111111" },
  isEventLoaded: true,
  rereadSelectedEvent: vi.fn(async () => true),
}))
vi.mock("./auth-context", () => ({ useAuth: () => authState }))
vi.mock("./event-context", () => ({ useEvent: () => eventState }))

const refreshPersonnel = vi.hoisted(() => vi.fn())
const refreshMaterials = vi.hoisted(() => vi.fn())
// The roster/depot loaders the provider owns: the board load calls their
// refreshers (with skipStateUpdate) and writes the reconciled lists.
const NO_GROUPS = vi.hoisted(() => [] as unknown[])
const setMaterialOutOfService = vi.hoisted(() => vi.fn())
// Stable, like the real useCallback: the board-sync effect lists it as a dependency.
const loadMaterialGroups = vi.hoisted(() => async () => [])
const setMaterialGroups = vi.hoisted(() => () => {})
vi.mock("./operations/use-resource-lists", () => ({
  // One map for every render: a fresh one would change the board value on each.
  useRosterNames: ((names: ReadonlyMap<string, string>) => () => names)(new Map()),
  usePersonnelList: () => {
    const [personnel, setPersonnel] = useState<unknown[]>([])
    const [notCheckedIn, setNotCheckedIn] = useState<unknown[]>([])
    return { personnel, setPersonnel, notCheckedIn, setNotCheckedIn, refreshPersonnel }
  },
  useMaterialList: () => {
    const [materials, setMaterials] = useState<unknown[]>([])
    return { materials, setMaterials, materialGroups: NO_GROUPS, refreshMaterials, loadMaterialGroups, setMaterialGroups, setMaterialOutOfService }
  },
}))
vi.mock("@/lib/websocket-client", () => ({
  wsClient: {
    on: () => () => {},
    onStatusChange: () => () => {},
    getStatus: () => "connected",
    connect: () => {},
    disconnect: () => {},
  },
}))
const unmutedToast = vi.hoisted(() => vi.fn())
vi.mock("@/lib/toast-lifetime", async (original) => ({
  ...(await original<typeof import("@/lib/toast-lifetime")>()),
  unmutedToast,
}))
vi.mock("@/components/ui/top-loading-bar", () => ({ topLoading: { start: () => {}, done: () => {} } }))

const api = vi.hoisted(() => ({
  getSyncVersion: vi.fn(),
  getBoardIncidents: vi.fn(),
  getAllSettings: vi.fn(),
  getVehicles: vi.fn(),
  getEventRestliste: vi.fn(),
  getEventSpecialFunctions: vi.fn(),
  getAssignmentsByEvent: vi.fn(),
  getEventRekoSummaries: vi.fn(),
  getIncidentGroups: vi.fn(),
  assignResource: vi.fn(),
  unassignResource: vi.fn(),
  unassignSpecialFunction: vi.fn(),
  transferAssignments: vi.fn(),
}))
const toast = vi.hoisted(() => ({ info: vi.fn(), error: vi.fn(), warning: vi.fn(), success: vi.fn() }))
vi.mock("sonner", () => ({ toast }))
vi.mock("@/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-client")>()),
  apiClient: api,
}))

import { OperationsProvider, useOperations } from "./operations-context"

/** A promise the test resolves when it chooses. */
function deferred<T>() {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

const wrapper = ({ children }: { children: ReactNode }) => <OperationsProvider>{children}</OperationsProvider>

// --- Fixture ------------------------------------------------------------------

const FULL: ApiIncident = {
  id: "inc-full",
  event_id: EVENT,
  number: 14,
  title: "Wasser im Keller",
  type: "elementarereignis",
  priority: "high",
  location_address: "Hauptstrasse 12, 4104 Oberwil",
  location_display: "Hauptstrasse 12",
  location_lat: "47.5150",
  location_lng: "7.5560",
  status: "active",
  position: 0,
  group_id: "grp-1",
  group_position: 2,
  source: "feld",
  from_real_alarm: true,
  description: "Keller 20 cm",
  contact: "Frau Muster",
  contact_phone: "+41 61 000 00 00",
  notes: [{ id: "note-1", text: "Hund im Haus", at: "2026-06-01T09:00:00Z", author: "Keller Max", corrected: false, origin: null }],
  nachbarhilfe: true,
  nachbarhilfe_note: "Nachbar hilft pumpen",
  am_warten: true,
  am_warten_note: "wartet auf Pumpe",
  zu_fuss: true,
  abschnitt: "Nord",
  created_at: "2026-09-23T08:00:00Z",
  updated_at: "2026-09-23T08:30:00Z",
  created_by: null,
  completed_at: null,
  status_changed_at: "2026-09-23T08:20:00Z",
  assigned_vehicles: [],
  has_completed_reko: false,
  reko_arrived_at: "2026-09-23T08:10:00Z",
  reko_arrived_by_kp: true,
  field_complete_reported_at: "2026-09-23T08:40:00Z",
  field_complete_reported_by: "p-crew",
  field_arrived_at: "2026-09-23T08:25:00Z",
  field_arrived_by: null,
  field_arrived_by_automation: true,
  has_schadenplatz_rapport: true,
  has_schadenplatz_rapport_draft: false,
  has_been_dispatched: true,
  pickup_needed: true,
  pickup_note: "4 Personen",
  pickup_requested_at: "2026-09-23T08:45:00Z",
  pickup_requested_by: "p-crew",
  kp_front_handoff_at: null,
  kp_front_status: "correction_unconfirmed",
  kp_front_radio_at: "2026-09-23T09:05:00Z",
  kp_front_link: null,
  kp_front_question: null,
  leader_name: "Leader of record",
  effective_leader_id: "p-record",
  source_ref: null,
  field_requests: [],
  possible_duplicate_of_id: null,
  new_address: "Oberwil (BL), Teststrasse 82",
  new_address_display: "Teststrasse 82",
  new_address_pin: false,
  new_address_rev: null,
}

/** The shape an older backend (or a bare row) sends: every optional absent. */
const BARE = {
  id: "inc-bare",
  event_id: EVENT,
  title: "Baum auf Strasse",
  type: "",
  priority: "low",
  location_address: null,
  location_lat: "47.5",
  location_lng: null,
  status: "incoming",
  position: 1,
  group_id: null,
  group_position: 0,
  source: "",
  description: null,
  contact: null,
  contact_phone: null,
  notes: [],
  nachbarhilfe: false,
  nachbarhilfe_note: null,
  am_warten: false,
  am_warten_note: null,
  zu_fuss: false,
  created_at: "2026-09-23T09:00:00Z",
  updated_at: "2026-09-23T09:00:00Z",
  created_by: null,
  completed_at: null,
  status_changed_at: null,
  assigned_vehicles: [],
  has_completed_reko: false,
  reko_arrived_at: null,
  field_complete_reported_at: null,
} as unknown as ApiIncident

const person = (id: string, name: string) => ({ id, name, role: "AdF", status: "available", roleSortOrder: 0 })
const PERSONNEL = [
  person("p-crew", "Anna Crew"),
  person("p-lead", "Beat Leader"),
  person("p-reko", "Claudia Reko"),
  person("p-driver", "Dario Driver"),
  person("p-mag", "Eva Magazin"),
  person("p-tel", "Fritz Telefon"),
  person("p-kp", "Gina KP"),
  person("p-other", "Hans Other"),
  person("p-free", "Ida Free"),
]

const material = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  category: "Depot",
  type: "Pumpe",
  status: "available",
  outOfService: false,
  outOfServiceSince: null,
  categorySortOrder: 0,
  consumable: false,
  groupId: null,
  ...extra,
})
const MATERIALS = [
  material("m-pump", "Tauchpumpe"),
  material("m-saw", "Motorsäge", { status: "assigned" }),
  material("m-broken", "Stromerzeuger", { outOfService: true, outOfServiceSince: "2026-09-01T00:00:00Z" }),
]

const vehicle = (id: string, name: string, display_order: number, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  type: "TLF",
  status: "available",
  display_order,
  radio_call_sign: null,
  out_of_service: false,
  ...extra,
})
const VEHICLES = [
  vehicle("v-tlf", "TLF", 1, { radio_call_sign: "Omega 1" }),
  vehicle("v-mtw", "MTW", 2),
  vehicle("v-dlk", "DLK", 3, { out_of_service: true }),
]

const SPECIAL_FUNCTIONS = [
  { personnel_id: "p-reko", function_type: "reko" },
  { personnel_id: "p-driver", function_type: "driver", vehicle_id: "v-tlf", vehicle_name: "TLF" },
  { personnel_id: "p-mag", function_type: "magazin" },
  { personnel_id: "p-tel", function_type: "telefondienst" },
  { personnel_id: "p-kp", function_type: "kommandoposten" },
  { personnel_id: "p-other", function_type: "sonstiges" },
]

const assignment = (id: string, resource_type: string, resource_id: string, extra: Record<string, unknown> = {}) => ({
  id,
  resource_type,
  resource_id,
  is_leader: false,
  driver_stay: false,
  ...extra,
})
const ASSIGNMENTS = {
  "inc-full": [
    assignment("a-crew", "personnel", "p-crew"),
    assignment("a-lead", "personnel", "p-lead", { is_leader: true }),
    // The Reko officer's row makes them the card's Reko, not crew.
    assignment("a-reko", "personnel", "p-reko", { reko_position: 2, purpose: "reko" }),
    // Assigned out of display order: the card must show TLF before MTW.
    assignment("a-mtw", "vehicle", "v-mtw"),
    assignment("a-tlf", "vehicle", "v-tlf", { driver_stay: true }),
    assignment("a-pump", "material", "m-pump"),
    // Rows pointing at nothing known are not drawn. A person's row is kept apart as somebody
    // who checked out while assigned (`checkedOutCrew`, kp-rueck-8): the desk must release it.
    // The server names them and when they left (mock pick 15).
    assignment("a-ghost-p", "personnel", "p-gone", {
      not_present: { name: "Frei Daniel", checked_out_at: "2026-12-13T01:31:00Z" },
    }),
    assignment("a-ghost-v", "vehicle", "v-gone"),
  ],
}

const REKO_SUMMARIES = {
  summaries: {
    "inc-full": {
      incident_id: "inc-full",
      has_completed_reko: true,
      arrived_at: null,
      is_relevant: true,
      dangers_json: { fire: false, fire_danger: true, explosion: false, collapse: true, chemical: false, electrical: true, other_notes: "x" },
      effort_json: { personnel_count: 4, estimated_duration_hours: 2 },
      summary_text: "Pumpen nötig",
      photos_json: ["a.jpg"],
      submitted_at: null,
      submitted_by_personnel_name: null,
    },
    // A summary without a completed Reko changes nothing.
    "inc-bare": {
      incident_id: "inc-bare",
      has_completed_reko: false,
      arrived_at: null,
      is_relevant: null,
      dangers_json: null,
      effort_json: null,
      summary_text: null,
      photos_json: [],
      submitted_at: null,
      submitted_by_personnel_name: null,
    },
  },
  total: 2,
}

const RESTLISTE = {
  material_on_site: [
    { material_id: "m-pump", assignment_id: "a-pump", incident_id: "inc-full", location_address: "Hauptstrasse 12", incident_title: "Wasser im Keller", since: "2026-09-23T09:00:00Z" },
    { material_id: "m-saw", incident_id: "inc-full", location_address: null, incident_title: "Wasser im Keller", since: null },
    // Hand-named material has no id and no sidebar row.
    { material_id: null, incident_id: "inc-full", location_address: null, incident_title: null, since: null },
  ],
}

beforeEach(() => {
  api.getSyncVersion.mockReset().mockResolvedValue({ version: "v1" })
  api.getBoardIncidents.mockReset().mockResolvedValue([FULL, BARE])
  api.getAllSettings.mockReset().mockResolvedValue({ home_city: "Oberwil" })
  api.getVehicles.mockReset().mockResolvedValue(VEHICLES)
  api.getEventRestliste.mockReset().mockResolvedValue(RESTLISTE)
  api.getEventSpecialFunctions.mockReset().mockResolvedValue(SPECIAL_FUNCTIONS)
  api.getAssignmentsByEvent.mockReset().mockResolvedValue(ASSIGNMENTS)
  api.getEventRekoSummaries.mockReset().mockResolvedValue(REKO_SUMMARIES)
  api.getIncidentGroups.mockReset().mockResolvedValue([])
  refreshPersonnel.mockReset().mockResolvedValue({ checkedIn: PERSONNEL, notCheckedIn: [] })
  refreshMaterials.mockReset().mockResolvedValue(MATERIALS)
})

async function loaded() {
  const rendered = renderHook(() => useOperations(), { wrapper })
  await waitFor(() => expect(rendered.result.current.operations).toHaveLength(2))
  return rendered.result.current
}

describe("OperationsProvider — the board snapshot (golden)", () => {
  it("maps a fully populated incident and folds its assignments onto the card", async () => {
    const board = await loaded()
    expect(board.operations[0]).toEqual({
      id: "inc-full",
      number: 14,
      location: "Hauptstrasse 12, 4104 Oberwil",
      locationDisplay: "Hauptstrasse 12",
      vehicles: [
        { vehicleId: "v-tlf", assignmentId: "a-tlf", name: "TLF", callsign: "Omega 1", driverStay: true },
        { vehicleId: "v-mtw", assignmentId: "a-mtw", name: "MTW", callsign: null, driverStay: false },
      ],
      incidentType: "elementarereignis",
      dispatchTime: new Date("2026-09-23T08:00:00Z"),
      crew: [
        { personnelId: "p-crew", assignmentId: "a-crew", name: "Anna Crew" },
        { personnelId: "p-lead", assignmentId: "a-lead", name: "Beat Leader" },
      ],
      priority: "high",
      status: "active",
      coordinates: [47.515, 7.556],
      materials: ["m-pump"],
      notes: "Keller 20 cm",
      contact: "Frau Muster",
      contactPhone: "+41 61 000 00 00",
      noteEntries: [{ id: "note-1", text: "Hund im Haus", at: new Date("2026-06-01T09:00:00Z"), author: "Keller Max", corrected: false, origin: null }],
      nachbarhilfe: true,
      nachbarhilfeNote: "Nachbar hilft pumpen",
      amWarten: true,
      amWartenNote: "wartet auf Pumpe",
      zuFuss: true,
      abschnitt: "Nord",
      groupId: "grp-1",
      groupPosition: 2,
      // No Auftrag in this snapshot: the route the incident names is not loaded.
      auftragResources: null,
      checkedOutCrew: [
        {
          personnelId: "p-gone",
          assignmentId: "a-ghost-p",
          isLeader: false,
          name: "Frei Daniel",
          checkedOutAt: new Date("2026-12-13T01:31:00Z"),
          wentHome: true,
        },
      ],
      source: "feld",
      fromRealAlarm: true,
      statusChangedAt: new Date("2026-09-23T08:20:00Z"),
      hasCompletedReko: true,
      rekoArrivedAt: new Date("2026-09-23T08:10:00Z"),
      rekoArrivedByKp: true,
      fieldCompleteReportedAt: new Date("2026-09-23T08:40:00Z"),
      fieldCompleteReportedBy: "p-crew",
      fieldArrivedAt: new Date("2026-09-23T08:25:00Z"),
      fieldArrivedBy: null,
      fieldArrivedByAutomation: true,
      pickupNeeded: true,
      pickupNote: "4 Personen",
      pickupRequestedAt: new Date("2026-09-23T08:45:00Z"),
      pickupRequestedBy: "p-crew",
      kpFrontHandoffAt: null,
      kpFrontStatus: "correction_unconfirmed",
      kpFrontRadioAt: new Date("2026-09-23T09:05:00Z"),
      kpFrontLink: null,
      kpFrontQuestion: null,
      possibleDuplicateOf: null,
      newAddress: { address: "Oberwil (BL), Teststrasse 82", label: "Teststrasse 82", pin: false, rev: null },
      fieldRequests: [],
      hasSchadenplatzRapport: true,
      hasSchadenplatzRapportDraft: false,
      hasBeenDispatched: true,
      rekoSummary: {
        isRelevant: true,
        hasDangers: true,
        dangerTypes: ["Brandgefahr", "Einsturz", "Elektrisch"],
        otherDangers: "x",
        personnelCount: 4,
        estimatedDuration: 2,
        summaryText: "Pumpen nötig",
        photos: ["a.jpg"],
      },
      assignedReko: { id: "p-reko", name: "Claudia Reko", assignmentId: "a-reko", purpose: "reko" },
      rekoPosition: 2,
      // The live `is_leader` row beats the leader of record.
      leaderId: "p-lead",
      leaderName: "Beat Leader",
      materialAssignments: new Map([["m-pump", "a-pump"]]),
    })
  })

  it("fills a bare incident with the board's defaults, never with undefined", async () => {
    const board = await loaded()
    expect(board.operations[1]).toEqual({
      id: "inc-bare",
      // An older backend sends no number: null, never undefined.
      number: null,
      location: "Baum auf Strasse",
      locationDisplay: undefined,
      vehicles: [],
      incidentType: "elementarereignis",
      dispatchTime: new Date("2026-09-23T09:00:00Z"),
      crew: [],
      priority: "low",
      status: "incoming",
      // Half a coordinate is no coordinate.
      coordinates: null,
      materials: [],
      notes: "",
      contact: "",
      contactPhone: "",
      noteEntries: [],
      nachbarhilfe: false,
      nachbarhilfeNote: "",
      amWarten: false,
      amWartenNote: "",
      zuFuss: false,
      abschnitt: null,
      groupId: null,
      groupPosition: 0,
      auftragResources: null,
      source: "operator",
      fromRealAlarm: false,
      statusChangedAt: null,
      hasCompletedReko: false,
      rekoArrivedAt: null,
      rekoArrivedByKp: false,
      fieldCompleteReportedAt: null,
      fieldCompleteReportedBy: null,
      fieldArrivedAt: null,
      fieldArrivedBy: null,
      fieldArrivedByAutomation: false,
      pickupNeeded: false,
      pickupNote: "",
      pickupRequestedAt: null,
      pickupRequestedBy: null,
      kpFrontHandoffAt: null,
      kpFrontStatus: null,
      kpFrontRadioAt: null,
      kpFrontLink: null,
      kpFrontQuestion: null,
      possibleDuplicateOf: null,
      newAddress: null,
      fieldRequests: [],
      hasSchadenplatzRapport: false,
      hasSchadenplatzRapportDraft: false,
      hasBeenDispatched: false,
      rekoSummary: null,
      assignedReko: null,
      leaderId: null,
      leaderName: null,
      materialAssignments: new Map(),
    })
  })

  it("scopes the roster to this Ereignis: who is bound, and by what", async () => {
    const board = await loaded()
    const byId = new Map(board.personnel.map((p) => [p.id, p]))
    const flags = (id: string) => {
      const p = byId.get(id)!
      return {
        status: p.status,
        isReko: p.isReko,
        isDriver: p.isDriver,
        driverVehicleId: p.driverVehicleId,
        driverVehicleName: p.driverVehicleName,
        isMagazin: p.isMagazin,
        isTelefondienst: p.isTelefondienst,
        isKommandoposten: p.isKommandoposten,
      }
    }
    const none = { isReko: false, isDriver: false, driverVehicleId: undefined, driverVehicleName: undefined, isMagazin: false, isTelefondienst: false, isKommandoposten: false }
    expect(flags("p-crew")).toEqual({ ...none, status: "assigned" })
    expect(flags("p-lead")).toEqual({ ...none, status: "assigned" })
    // A Reko officer is flagged, but not «assigned» by the function alone —
    // and their Reko row on a card does not make them crew either.
    expect(flags("p-reko")).toEqual({ ...none, status: "available", isReko: true })
    expect(flags("p-driver")).toEqual({ ...none, status: "assigned", isDriver: true, driverVehicleId: "v-tlf", driverVehicleName: "TLF" })
    expect(flags("p-mag")).toEqual({ ...none, status: "assigned", isMagazin: true })
    expect(flags("p-tel")).toEqual({ ...none, status: "assigned", isTelefondienst: true })
    expect(flags("p-kp")).toEqual({ ...none, status: "assigned", isKommandoposten: true })
    expect(flags("p-other")).toEqual({ ...none, status: "assigned" })
    expect(flags("p-free")).toEqual({ ...none, status: "available" })
    // Order and the rest of each row are the roster's own.
    expect(board.personnel.map((p) => p.id)).toEqual(PERSONNEL.map((p) => p.id))
    expect(byId.get("p-crew")).toMatchObject({ name: "Anna Crew", role: "AdF", roleSortOrder: 0 })
  })

  it("derives material deployment from this Ereignis and leaves readiness alone", async () => {
    const board = await loaded()
    expect(board.materials.map((m) => [m.id, m.status, m.outOfService])).toEqual([
      ["m-pump", "assigned", false],
      // «assigned» from the API but on no card here: free on this board.
      ["m-saw", "available", false],
      ["m-broken", "available", true],
    ])
    expect(board.materials[2].outOfServiceSince).toBe("2026-09-01T00:00:00Z")
  })

  it("indexes what is still on site, the fleet's readiness and the raw lists", async () => {
    const board = await loaded()
    expect(board.materialOnSite).toEqual(
      new Map([
        ["m-pump", { incidentId: "inc-full", assignmentId: "a-pump", address: "Hauptstrasse 12", since: "2026-09-23T09:00:00Z" }],
        ["m-saw", { incidentId: "inc-full", assignmentId: null, address: "Wasser im Keller", since: null }],
      ]),
    )
    expect(board.outOfServiceVehicleIds).toEqual(new Set(["v-dlk"]))
    expect(board.homeCity).toBe("Oberwil")
    expect(board.settings).toEqual({ home_city: "Oberwil" })
    expect(board.vehicles).toBe(VEHICLES)
    expect(board.specialFunctions).toBe(SPECIAL_FUNCTIONS)
  })
})

describe("OperationsProvider — assignment work that may still ask (⌘K waits on it)", () => {
  it("a resolved Doppelbelegung settles only after the transfer and its driver check", async () => {
    const rendered = renderHook(() => useOperations(), { wrapper })
    await waitFor(() => expect(rendered.result.current.operations).toHaveLength(2))
    const transfer = deferred<unknown>()
    api.transferAssignments.mockReset().mockReturnValue(transfer.promise)
    // Answered in a later task, as a fetch is: the reloaded board has rendered by then.
    // `lastAnswered` says whether the newest call has answered (Sol review: a driver check
    // that is not awaited would end the settling before it).
    let lastAnswered = true
    api.getEventSpecialFunctions.mockImplementation(() => {
      lastAnswered = false
      return new Promise((done) =>
        setTimeout(() => {
          lastAnswered = true
          done(SPECIAL_FUNCTIONS)
        }),
      )
    })

    // MTW is on inc-full: assigning it to inc-bare asks first.
    await act(async () => {
      await rendered.result.current.assignVehicleToOperation("v-mtw", "MTW", "inc-bare")
    })
    expect(rendered.result.current.resourceConflict).not.toBeNull()
    expect(rendered.result.current.isAssignmentSettling()).toBe(false)

    // «Jetzt verschieben»: the prompt closes at once, the work goes on.
    let resolving: Promise<void> = Promise.resolve()
    let answeredWhenDone: boolean | undefined
    act(() => {
      resolving = Promise.resolve(rendered.result.current.resolveResourceConflict("move")).then(() => {
        answeredWhenDone = lastAnswered
      })
    })
    await waitFor(() => expect(api.transferAssignments).toHaveBeenCalledWith("inc-full", "inc-bare", ["a-mtw"], { exclusive: true }))
    expect(rendered.result.current.resourceConflict).toBeNull()
    expect(rendered.result.current.isAssignmentSettling()).toBe(true)

    // The server moved the row; the reload shows MTW on inc-bare, without a driver.
    const { "inc-full": full } = ASSIGNMENTS
    api.getAssignmentsByEvent.mockResolvedValue({
      "inc-full": full.filter((row) => row.id !== "a-mtw"),
      "inc-bare": [assignment("a-mtw-2", "vehicle", "v-mtw")],
    })
    transfer.resolve({ transferred_count: 1, assignment_ids: ["a-mtw-2"] })
    await waitFor(() =>
      expect(rendered.result.current.vehicleNeedingDriver).toEqual({ vehicleId: "v-mtw", vehicleName: "MTW", incidentId: "inc-bare" })
    )
    await act(() => resolving)
    expect(answeredWhenDone).toBe(true)
    expect(rendered.result.current.isAssignmentSettling()).toBe(false)
  })
})

describe("OperationsProvider — driver check after a vehicle lands", () => {
  /** The MTW lands on inc-bare while the driver list does not arrive; returns the toast's action. */
  async function assignWithoutDriverList() {
    unmutedToast.mockReset()
    const rendered = renderHook(() => useOperations(), { wrapper })
    await waitFor(() => expect(rendered.result.current.operations).toHaveLength(2))
    api.assignResource.mockResolvedValue({ id: "as-new", driver_stay: false })
    api.unassignResource.mockReset().mockResolvedValue(undefined)
    // The list fails only once the board shows the MTW on the card, as over a real network.
    let fail!: () => void
    const offline = new Promise<never>((_, reject) => (fail = () => reject(new Error("offline"))))
    api.getEventSpecialFunctions.mockReset().mockReturnValue(offline)

    await act(async () => {
      await rendered.result.current.assignVehicleToOperation("v-mtw", "MTW", "inc-bare")
    })
    await act(async () => {
      void rendered.result.current.resolveResourceConflict("move")
    })
    await waitFor(() => expect(api.getEventSpecialFunctions).toHaveBeenCalled())
    await act(async () => fail())

    // Unmuted (a phone mutes `toast.warning`), so it is a bare toast with the amber glyph.
    await waitFor(() => expect(unmutedToast).toHaveBeenCalledOnce())
    const [title, options] = unmutedToast.mock.calls[0]
    expect(title).toBe("Fahrer von MTW nicht geprüft")
    expect(options?.description).toBe("Die Fahrerliste kam nicht an – Fahrer jetzt wählen.")
    expect(rendered.result.current.vehicleNeedingDriver).toBeNull()
    expect(options.action.label).toBe("Fahrer prüfen")
    return { rendered, check: options.action.onClick as () => void }
  }

  it("a driver list that does not arrive says so; «Fahrer prüfen» looks again and asks", async () => {
    const { rendered, check } = await assignWithoutDriverList()
    api.getEventSpecialFunctions.mockResolvedValue([])

    act(() => check())

    await waitFor(() =>
      expect(rendered.result.current.vehicleNeedingDriver).toEqual({
        vehicleId: "v-mtw",
        vehicleName: "MTW",
        incidentId: "inc-bare",
      }),
    )
  })

  // Sol review M5 r1: a prompt for a vehicle that has a driver would end in «nobody drives it –
  // release?».
  it("«Fahrer prüfen» asks nothing when the vehicle has a driver by now", async () => {
    const { rendered, check } = await assignWithoutDriverList()
    api.getEventSpecialFunctions.mockResolvedValue([{ function_type: "driver", vehicle_id: "v-mtw", personnel_id: "p-1" }])

    const lookups = api.getEventSpecialFunctions.mock.calls.length

    await act(async () => check())

    expect(api.getEventSpecialFunctions).toHaveBeenCalledTimes(lookups + 1)
    expect(rendered.result.current.vehicleNeedingDriver).toBeNull()
  })

  // Sol review #498 r2: the retry's answer must not replace another vehicle's open prompt.
  it("«Fahrer prüfen» leaves a driver prompt that is already open", async () => {
    const { rendered, check } = await assignWithoutDriverList()
    api.getEventSpecialFunctions.mockResolvedValue([])
    const open = { vehicleId: "v-tlf", vehicleName: "TLF", incidentId: "inc-full" }
    act(() => rendered.result.current.requestVehicleDriver(open))
    const lookups = api.getEventSpecialFunctions.mock.calls.length

    await act(async () => check())

    await waitFor(() => expect(api.getEventSpecialFunctions).toHaveBeenCalledTimes(lookups + 1))
    await act(async () => {})
    expect(rendered.result.current.vehicleNeedingDriver).toEqual(open)
  })

  it("«Fahrer prüfen» after the vehicle left the card looks nothing up", async () => {
    const { rendered, check } = await assignWithoutDriverList()
    await act(async () => {
      await rendered.result.current.removeVehicle("inc-bare", "v-mtw")
    })
    const lookups = api.getEventSpecialFunctions.mock.calls.length

    await act(async () => check())

    expect(api.getEventSpecialFunctions).toHaveBeenCalledTimes(lookups)
    expect(rendered.result.current.vehicleNeedingDriver).toBeNull()
  })
})

// Astra hunt 2026-12-12, kp-rueck-6: «Jetzt verschieben» released the resource, said
// «verschoben», and only then assigned it – a target closed in between left it on no card.
describe("OperationsProvider — «Jetzt verschieben» moves in one step", () => {
  async function askedToMoveTheMtw() {
    api.assignResource.mockReset()
    api.unassignResource.mockReset().mockResolvedValue(undefined)
    toast.info.mockReset()
    toast.error.mockReset()
    const rendered = renderHook(() => useOperations(), { wrapper })
    await waitFor(() => expect(rendered.result.current.operations).toHaveLength(2))
    await act(async () => {
      await rendered.result.current.assignVehicleToOperation("v-mtw", "MTW", "inc-bare")
    })
    return rendered
  }
  const conflict409 = (code: string, detail: string) => new ApiError(detail, 409, true, code)

  it.each([
    ["the crew row of a person", (board: ReturnType<typeof useOperations>) => board.assignPersonToOperation("p-crew", "Anna Crew", "inc-bare"), "a-crew"],
    ["the row of a pump", (board: ReturnType<typeof useOperations>) => board.assignMaterialToOperation("m-pump", "inc-bare"), "a-pump"],
  ])("moves %s through the transfer", async (_what, assign, row) => {
    api.transferAssignments.mockReset().mockResolvedValue({ transferred_count: 1, assignment_ids: ["new"] })
    api.unassignResource.mockReset()
    const rendered = renderHook(() => useOperations(), { wrapper })
    await waitFor(() => expect(rendered.result.current.operations).toHaveLength(2))
    await act(async () => {
      await assign(rendered.result.current)
    })
    await act(async () => {
      await rendered.result.current.resolveResourceConflict("move")
    })
    expect(api.transferAssignments).toHaveBeenCalledWith("inc-full", "inc-bare", [row], { exclusive: true })
    expect(api.unassignResource).not.toHaveBeenCalled()
  })

  it("leaves the vehicle where it was when the target refuses, and says why", async () => {
    const rendered = await askedToMoveTheMtw()
    api.transferAssignments.mockReset().mockRejectedValue(conflict409("resource_not_assignable", "Der Einsatz ist abgeschlossen."))

    await act(async () => {
      await rendered.result.current.resolveResourceConflict("move")
    })

    expect(api.unassignResource).not.toHaveBeenCalled()
    expect(api.assignResource).not.toHaveBeenCalled()
    expect(toast.info).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith("MTW nicht verschoben", { description: "Der Einsatz ist abgeschlossen." })
  })

  // Sol review: the row the board named is gone (another desk moved the MTW meanwhile). The
  // fallback released nothing real and then claimed the MTW was on no Einsatz.
  it("moves nothing when the row has changed, and says so", async () => {
    const rendered = await askedToMoveTheMtw()
    api.transferAssignments.mockReset().mockRejectedValue(conflict409("transfer_changed", "Nicht mehr rückgängig machbar – inzwischen geändert."))

    await act(async () => {
      await rendered.result.current.resolveResourceConflict("move")
    })

    expect(api.unassignResource).not.toHaveBeenCalled()
    expect(api.assignResource).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledExactlyOnceWith("MTW nicht verschoben", {
      description: "MTW wurde gerade von jemand anderem geändert – nichts zugewiesen.",
    })
  })

  // Sol review: the transfer committed, but the board's reload failed – the MTW still gets its
  // driver question, and the board shows it where the server put it.
  it("asks for a driver after a committed move even when the board could not reload", async () => {
    const rendered = await askedToMoveTheMtw()
    api.transferAssignments.mockReset().mockResolvedValue({ transferred_count: 1, assignment_ids: ["a-mtw-2"] })
    api.getEventSpecialFunctions.mockResolvedValue(SPECIAL_FUNCTIONS)
    api.getAssignmentsByEvent.mockRejectedValue(new Error("offline"))

    await act(async () => {
      await rendered.result.current.resolveResourceConflict("move")
    })

    expect(rendered.result.current.vehicleNeedingDriver).toEqual({ vehicleId: "v-mtw", vehicleName: "MTW", incidentId: "inc-bare" })
    const vehiclesOf = (id: string) => rendered.result.current.operations.find((op) => op.id === id)?.vehicles.map((v) => v.vehicleId)
    expect(vehiclesOf("inc-bare")).toEqual(["v-mtw"])
    expect(vehiclesOf("inc-full")).not.toContain("v-mtw")
  })

  // Sol review r3: only the Restliste failed, and the reload showed a newer MTW row on the
  // source (another desk moved it back). The fallback took that row to the target and asked there.
  it("leaves a newer row of the vehicle alone when the reload got through in part", async () => {
    const rendered = await askedToMoveTheMtw()
    api.transferAssignments.mockReset().mockResolvedValue({ transferred_count: 1, assignment_ids: ["a-mtw-2"] })
    api.getEventSpecialFunctions.mockResolvedValue(SPECIAL_FUNCTIONS)
    api.getEventRestliste.mockRejectedValue(new Error("offline"))
    const { "inc-full": full } = ASSIGNMENTS
    api.getAssignmentsByEvent.mockResolvedValue({
      "inc-full": [...full.filter((row) => row.resource_id !== "v-mtw"), assignment("a-mtw-3", "vehicle", "v-mtw")],
    })

    await act(async () => {
      await rendered.result.current.resolveResourceConflict("move")
    })

    const vehiclesOf = (id: string) => rendered.result.current.operations.find((op) => op.id === id)?.vehicles.map((v) => v.vehicleId)
    expect(vehiclesOf("inc-full")).toContain("v-mtw")
    expect(vehiclesOf("inc-bare")).not.toContain("v-mtw")
    expect(rendered.result.current.vehicleNeedingDriver).toBeNull()
  })

  // Sol review r2: the operator switched Ereignis while the driver check ran – the prompt would
  // write to the new Ereignis, so it does not open.
  it("asks for no driver once the operator is on another Ereignis", async () => {
    const rendered = await askedToMoveTheMtw()
    api.transferAssignments.mockReset().mockResolvedValue({ transferred_count: 1, assignment_ids: ["a-mtw-2"] })
    const functions = deferred<unknown>()
    api.getEventSpecialFunctions.mockReset().mockReturnValue(functions.promise)
    const before = eventState.selectedEvent
    try {
      let resolving: Promise<void> = Promise.resolve()
      act(() => {
        resolving = Promise.resolve(rendered.result.current.resolveResourceConflict("move"))
      })
      await waitFor(() => expect(api.getEventSpecialFunctions).toHaveBeenCalled())
      act(() => {
        eventState.selectedEvent = { id: "22222222-2222-2222-2222-222222222222" }
        rendered.rerender()
      })
      await act(async () => {
        functions.resolve(SPECIAL_FUNCTIONS)
        await resolving
      })
      expect(rendered.result.current.vehicleNeedingDriver).toBeNull()
    } finally {
      eventState.selectedEvent = before
    }
  })

  it("releases and assigns when the source is closed, and says when the assign fails", async () => {
    const rendered = await askedToMoveTheMtw()
    api.transferAssignments.mockReset().mockRejectedValue(conflict409("transfer_source_closed", "Der Einsatz ist abgeschlossen …"))
    api.assignResource.mockRejectedValue(conflict409("resource_not_assignable", "Der Einsatz ist abgeschlossen."))

    await act(async () => {
      await rendered.result.current.resolveResourceConflict("move")
    })

    expect(api.unassignResource).toHaveBeenCalledWith("inc-full", "a-mtw")
    expect(api.assignResource).toHaveBeenCalledWith("inc-bare", expect.objectContaining({ resource_id: "v-mtw" }))
    expect(toast.info).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith("MTW freigegeben, aber nicht zugewiesen", {
      description: "MTW ist auf keinem Einsatz – bitte neu zuweisen.",
    })
  })
})

// UX-DESKTOP-04: the Fahrer is wherever the vehicle they drive stands. «Hierher
// verschieben» used to take them off the crew only and leave them driving it on
// the old Einsatz – still 2× straight after the operator chose «move».
describe("OperationsProvider — Doppelbelegung of a Fahrer", () => {
  it("asks about the Einsatz the driven vehicle stands on, and «verschieben» releases the role", async () => {
    const rendered = renderHook(() => useOperations(), { wrapper })
    await waitFor(() => expect(rendered.result.current.operations).toHaveLength(2))
    const driver = rendered.result.current.personnel.find((p) => p.id === "p-driver")!
    api.assignResource.mockResolvedValue({ id: "as-new" })
    api.unassignSpecialFunction.mockReset().mockResolvedValue(undefined)

    // p-driver is no crew anywhere, but drives the TLF, which stands on inc-full.
    await act(async () => {
      await rendered.result.current.assignPersonToOperation("p-driver", driver.name, "inc-bare")
    })
    expect(rendered.result.current.resourceConflict?.conflicts.map((c) => c.operationId)).toEqual(["inc-full"])

    await act(async () => {
      await rendered.result.current.resolveResourceConflict("move")
    })
    expect(api.unassignSpecialFunction).toHaveBeenCalledWith(EVENT, {
      personnel_id: "p-driver",
      function_type: "driver",
      vehicle_id: "v-tlf",
    })
    expect(api.assignResource).toHaveBeenCalledWith("inc-bare", expect.objectContaining({ resource_id: "p-driver" }))
  })

  // Sol review P1: the Fahrer of the TLF on inc-full, also on its crew. The role went before the
  // move; a refused move left the TLF without its Fahrer.
  async function askedToMoveTheDrivingCrewMember() {
    api.getAssignmentsByEvent.mockResolvedValue({
      ...ASSIGNMENTS,
      "inc-full": [...ASSIGNMENTS["inc-full"], assignment("a-driver", "personnel", "p-driver")],
    })
    api.unassignSpecialFunction.mockReset().mockResolvedValue(undefined)
    const rendered = renderHook(() => useOperations(), { wrapper })
    await waitFor(() => expect(rendered.result.current.operations).toHaveLength(2))
    const driver = rendered.result.current.personnel.find((p) => p.id === "p-driver")!
    await act(async () => {
      await rendered.result.current.assignPersonToOperation("p-driver", driver.name, "inc-bare")
    })
    return rendered
  }

  it("keeps the role when the move is refused", async () => {
    const rendered = await askedToMoveTheDrivingCrewMember()
    api.transferAssignments.mockReset().mockRejectedValue(new ApiError("Der Einsatz ist abgeschlossen.", 409, true, "resource_not_assignable"))

    await act(async () => {
      await rendered.result.current.resolveResourceConflict("move")
    })

    expect(api.transferAssignments).toHaveBeenCalledWith("inc-full", "inc-bare", ["a-driver"], { exclusive: true })
    expect(api.unassignSpecialFunction).not.toHaveBeenCalled()
  })

  it("releases the role once the move went through", async () => {
    const rendered = await askedToMoveTheDrivingCrewMember()
    api.transferAssignments.mockReset().mockResolvedValue({ transferred_count: 1, assignment_ids: ["new"] })

    await act(async () => {
      await rendered.result.current.resolveResourceConflict("move")
    })

    expect(api.unassignSpecialFunction).toHaveBeenCalledWith(EVENT, {
      personnel_id: "p-driver",
      function_type: "driver",
      vehicle_id: "v-tlf",
    })
    expect(api.transferAssignments.mock.invocationCallOrder[0]).toBeLessThan(api.unassignSpecialFunction.mock.invocationCallOrder[0])
  })

  // CodeRabbit: the toast named no person – the message needs `name` too, and showed its key.
  it("names the person when the role could not be released after the move", async () => {
    const rendered = await askedToMoveTheDrivingCrewMember()
    api.transferAssignments.mockReset().mockResolvedValue({ transferred_count: 1, assignment_ids: ["new"] })
    api.unassignSpecialFunction.mockReset().mockRejectedValue(new Error("offline"))
    const driver = rendered.result.current.personnel.find((p) => p.id === "p-driver")!

    await act(async () => {
      await rendered.result.current.resolveResourceConflict("move")
    })

    expect(toast.error).toHaveBeenCalledWith(`Fahrer-Rolle von ${driver.name} nicht entfernt`, {
      description: `${driver.name} ist verschoben, gilt aber noch als Fahrer von TLF – dort den Fahrer neu wählen.`,
    })
  })

  // CodeRabbit: on a board that could not reload, the TLF may have reached the target meanwhile.
  it("keeps the role while the board could not reload after the move", async () => {
    const rendered = await askedToMoveTheDrivingCrewMember()
    api.transferAssignments.mockReset().mockResolvedValue({ transferred_count: 1, assignment_ids: ["new"] })
    api.getAssignmentsByEvent.mockRejectedValue(new Error("offline"))

    await act(async () => {
      await rendered.result.current.resolveResourceConflict("move")
    })

    expect(api.unassignSpecialFunction).not.toHaveBeenCalled()
  })

  // CodeRabbit: a Fahrer with no crew row loses nothing in the release step. When the assign is
  // refused, «freigegeben … auf keinem Einsatz» was wrong on both counts.
  it("says «nicht verschoben» when a Fahrer without a crew row cannot be assigned", async () => {
    const rendered = renderHook(() => useOperations(), { wrapper })
    await waitFor(() => expect(rendered.result.current.operations).toHaveLength(2))
    const driver = rendered.result.current.personnel.find((p) => p.id === "p-driver")!
    api.unassignSpecialFunction.mockReset().mockResolvedValue(undefined)
    await act(async () => {
      await rendered.result.current.assignPersonToOperation("p-driver", driver.name, "inc-bare")
    })
    api.assignResource.mockReset().mockRejectedValue(new ApiError("Der Einsatz ist abgeschlossen.", 409, true, "resource_not_assignable"))
    vi.mocked(toast.error).mockClear()

    await act(async () => {
      await rendered.result.current.resolveResourceConflict("move")
    })

    expect(toast.error).toHaveBeenLastCalledWith(`${driver.name} nicht verschoben`, expect.anything())
    expect(api.unassignSpecialFunction).not.toHaveBeenCalled()
  })

  // Sol review r2: another desk moved the TLF to inc-bare while this move ran – the Fahrer
  // drives it there now, and the role stays.
  it("keeps the role when the vehicle reached the target meanwhile", async () => {
    const rendered = await askedToMoveTheDrivingCrewMember()
    api.transferAssignments.mockReset().mockResolvedValue({ transferred_count: 1, assignment_ids: ["new"] })
    const { "inc-full": full } = ASSIGNMENTS
    api.getAssignmentsByEvent.mockResolvedValue({
      "inc-full": full.filter((row) => row.resource_id !== "v-tlf"),
      "inc-bare": [assignment("a-tlf-2", "vehicle", "v-tlf"), assignment("new", "personnel", "p-driver")],
    })

    await act(async () => {
      await rendered.result.current.resolveResourceConflict("move")
    })

    expect(api.unassignSpecialFunction).not.toHaveBeenCalled()
  })
})

// Sol review r3: the operator switched Ereignis while the move ran. The role check read the
// new Ereignis's board and deleted the Fahrer role in the original one.
describe("OperationsProvider — driver role after an Ereignis switch", () => {
  it("keeps the role once the operator is on another Ereignis", async () => {
    api.getAssignmentsByEvent.mockResolvedValue({
      ...ASSIGNMENTS,
      "inc-full": [...ASSIGNMENTS["inc-full"], assignment("a-driver", "personnel", "p-driver")],
    })
    api.unassignSpecialFunction.mockReset().mockResolvedValue(undefined)
    const rendered = renderHook(() => useOperations(), { wrapper })
    await waitFor(() => expect(rendered.result.current.operations).toHaveLength(2))
    const driver = rendered.result.current.personnel.find((p) => p.id === "p-driver")!
    await act(async () => {
      await rendered.result.current.assignPersonToOperation("p-driver", driver.name, "inc-bare")
    })
    const transfer = deferred<{ transferred_count: number; assignment_ids: string[] }>()
    api.transferAssignments.mockReset().mockReturnValue(transfer.promise)
    const before = eventState.selectedEvent
    try {
      let resolving: Promise<void> = Promise.resolve()
      act(() => {
        resolving = Promise.resolve(rendered.result.current.resolveResourceConflict("move"))
      })
      await waitFor(() => expect(api.transferAssignments).toHaveBeenCalled())
      act(() => {
        eventState.selectedEvent = { id: "22222222-2222-2222-2222-222222222222" }
        rendered.rerender()
      })
      await act(async () => {
        transfer.resolve({ transferred_count: 1, assignment_ids: ["new"] })
        await resolving
      })
      expect(api.unassignSpecialFunction).not.toHaveBeenCalled()
    } finally {
      eventState.selectedEvent = before
    }
  })
})

// F04: identity is the id. Two people called «Anna Crew» (and two MTW) on one
// Einsatz are two crew rows, both spoken for — and releasing one releases
// exactly that one's assignment.
describe("OperationsProvider — namesakes on one Einsatz", () => {
  async function loadedWithNamesakes() {
    refreshPersonnel.mockResolvedValue({ checkedIn: [...PERSONNEL, person("p-twin", "Anna Crew")], notCheckedIn: [] })
    api.getVehicles.mockResolvedValue([...VEHICLES, vehicle("v-mtw2", "MTW", 4)])
    api.getAssignmentsByEvent.mockResolvedValue({
      "inc-full": [
        ...ASSIGNMENTS["inc-full"],
        assignment("a-twin", "personnel", "p-twin"),
        assignment("a-mtw2", "vehicle", "v-mtw2"),
      ],
    })
    api.unassignResource.mockReset().mockResolvedValue(undefined)
    const rendered = renderHook(() => useOperations(), { wrapper })
    await waitFor(() => expect(rendered.result.current.operations).toHaveLength(2))
    return rendered
  }
  const card = (board: ReturnType<typeof useOperations>) => board.operations.find((op) => op.id === "inc-full")!
  const status = (board: ReturnType<typeof useOperations>, id: string) => board.personnel.find((p) => p.id === id)?.status

  it("keeps two people of one name apart, and releases the right one", async () => {
    const rendered = await loadedWithNamesakes()
    expect(card(rendered.result.current).crew.map((m) => [m.personnelId, m.name])).toEqual([
      ["p-crew", "Anna Crew"],
      ["p-lead", "Beat Leader"],
      ["p-twin", "Anna Crew"],
    ])
    expect(status(rendered.result.current, "p-crew")).toBe("assigned")
    expect(status(rendered.result.current, "p-twin")).toBe("assigned")

    await act(async () => {
      await rendered.result.current.removeCrew("inc-full", "p-twin")
    })
    expect(api.unassignResource).toHaveBeenCalledExactlyOnceWith("inc-full", "a-twin")
    expect(card(rendered.result.current).crew.map((m) => m.personnelId)).toEqual(["p-crew", "p-lead"])
    expect(status(rendered.result.current, "p-twin")).toBe("available")
    expect(status(rendered.result.current, "p-crew")).toBe("assigned")
  })

  it("keeps two vehicles of one name apart, and releases the right one", async () => {
    const rendered = await loadedWithNamesakes()
    expect(card(rendered.result.current).vehicles.map((v) => [v.vehicleId, v.name])).toEqual([
      ["v-tlf", "TLF"],
      ["v-mtw", "MTW"],
      ["v-mtw2", "MTW"],
    ])

    await act(async () => {
      await rendered.result.current.removeVehicle("inc-full", "v-mtw2")
    })
    expect(api.unassignResource).toHaveBeenCalledExactlyOnceWith("inc-full", "a-mtw2")
    expect(card(rendered.result.current).vehicles.map((v) => v.vehicleId)).toEqual(["v-tlf", "v-mtw"])
  })
})

describe("OperationsProvider — somebody who went home while assigned", () => {
  it("«Freigeben» takes the amber line off the card before the server answers", async () => {
    const rendered = renderHook(() => useOperations(), { wrapper })
    await waitFor(() => expect(rendered.result.current.operations).toHaveLength(2))
    let answer: () => void = () => {}
    api.unassignResource.mockReset().mockImplementation(() => new Promise<void>((resolve) => (answer = resolve)))

    let releasing: Promise<boolean> = Promise.resolve(true)
    act(() => {
      releasing = rendered.result.current.removeCrew("inc-full", "p-gone")
    })

    expect(api.unassignResource).toHaveBeenCalledExactlyOnceWith("inc-full", "a-ghost-p")
    expect(rendered.result.current.operations[0]?.checkedOutCrew).toEqual([])
    await act(async () => {
      answer()
      await releasing
    })
  })
})

describe("OperationsProvider — two releases on one card", () => {
  it("a failed release brings back only its own person, not one released meanwhile", async () => {
    const rendered = renderHook(() => useOperations(), { wrapper })
    await waitFor(() => expect(rendered.result.current.operations).toHaveLength(2))
    let refuse: (error: Error) => void = () => {}
    api.unassignResource
      .mockReset()
      .mockImplementationOnce(() => new Promise<void>((_, reject) => (refuse = reject)))
      .mockResolvedValueOnce(undefined)

    let first: Promise<boolean> = Promise.resolve(true)
    act(() => {
      first = rendered.result.current.removeCrew("inc-full", "p-gone")
    })
    await act(async () => {
      await rendered.result.current.removeCrew("inc-full", "p-crew")
    })
    await act(async () => {
      refuse(new Error("offline"))
      await first
    })

    const card = rendered.result.current.operations[0]
    expect(card.checkedOutCrew?.map((m) => m.personnelId)).toEqual(["p-gone"])
    expect(card.crew.map((m) => m.personnelId)).not.toContain("p-crew")
  })
})
