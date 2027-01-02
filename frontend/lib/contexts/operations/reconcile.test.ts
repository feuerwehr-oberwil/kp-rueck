import { describe, expect, it } from "vitest"
import { buildEventState, functionFlags, withAuftragResources, withDeployment, withRekoSummaries, type EventSnapshot } from "./reconcile"
import type { GroupResources, IncidentGroup } from "@/lib/types/groups"
import type { Operation } from "@/lib/contexts/operations-context"
import { makeOperation } from "@/test-utils/operation-fixtures"

// The provider-level golden (operations-context.snapshot.test.tsx) covers the
// whole load; this pins the transform on its own, and that it is pure.

const person = (id: string, name: string) => ({ id, name, role: "AdF", status: "available" as const, roleSortOrder: 0 })
const material = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: id,
  category: "Depot",
  type: "Pumpe",
  status: "assigned" as const,
  outOfService: false,
  outOfServiceSince: null,
  categorySortOrder: 0,
  consumable: false,
  groupId: null,
  ...extra,
})
const incident = (id: string) =>
  ({ id, title: id, location_address: id, priority: "medium", status: "active", created_at: "2026-09-23T08:00:00Z" }) as EventSnapshot["apiIncidents"][number]
const row = (id: string, resource_type: string, resource_id: string, extra: Record<string, unknown> = {}) =>
  ({ id, resource_type, resource_id, is_leader: false, driver_stay: false, ...extra }) as EventSnapshot["assignmentsByIncident"][string][number]

function snapshot(overrides: Partial<EventSnapshot> = {}): EventSnapshot {
  return {
    apiIncidents: [incident("i-1"), incident("i-2")],
    personnelList: [person("p-1", "Anna"), person("p-2", "Beat"), person("p-reko", "Reko"), person("p-3", "Frei")],
    vehiclesList: [
      { id: "v-2", name: "MTW", display_order: 2, radio_call_sign: null },
      { id: "v-1", name: "TLF", display_order: 1, radio_call_sign: "Omega 1" },
    ] as EventSnapshot["vehiclesList"],
    specialFunctions: [{ personnel_id: "p-reko", function_type: "reko" }] as EventSnapshot["specialFunctions"],
    apiGroups: [],
    assignmentsByIncident: {
      "i-1": [
        row("a-1", "personnel", "p-1"),
        row("a-2", "personnel", "p-2", { is_leader: true }),
        row("a-r", "personnel", "p-reko", { purpose: "reko" }),
        row("a-mtw", "vehicle", "v-2"),
        row("a-tlf", "vehicle", "v-1", { driver_stay: true }),
        row("a-m", "material", "m-1"),
      ],
    },
    rekoSummaries: { summaries: {}, total: 0 },
    ...overrides,
  }
}

describe("functionFlags", () => {
  it("answers for anybody by id, checked in or not, and says no for the rest", () => {
    const held = (personnel_id: string, function_type: string, vehicle?: string) => ({
      personnel_id, function_type, vehicle_id: vehicle ? "v1" : null, vehicle_name: vehicle ?? null,
    })
    const flagsOf = functionFlags([held("a", "magazin"), held("a", "driver", "TLF"), held("b", "reko")] as Parameters<typeof functionFlags>[0])

    expect(flagsOf("a")).toMatchObject({ isMagazin: true, isDriver: true, driverVehicleId: "v1", driverVehicleName: "TLF", isReko: false })
    expect(flagsOf("b")).toMatchObject({ isReko: true, isMagazin: false, isDriver: false })
    expect(flagsOf("c")).toEqual({
      isReko: false, isDriver: false, driverVehicleId: undefined, driverVehicleName: undefined,
      isMagazin: false, isTelefondienst: false, isKommandoposten: false,
    })
  })
})

describe("withRekoSummaries", () => {
  const filed = { "i-1": { has_completed_reko: true, summary_text: "Keller 40 cm" } } as unknown as EventSnapshot["rekoSummaries"]["summaries"]

  it("lays a filed Reko over cards that are there, and leaves the others as they are", () => {
    const ops = [makeOperation({ id: "i-1" }), makeOperation({ id: "i-2" })]
    const [first, second] = withRekoSummaries(ops, { summaries: filed, total: 1 })
    expect(first.rekoSummary?.summaryText).toBe("Keller 40 cm")
    expect(first.hasCompletedReko).toBe(true)
    expect(second).toBe(ops[1])
  })

  it("takes a summary off again that the Ereignis no longer has", () => {
    const withIt = withRekoSummaries([makeOperation({ id: "i-1" })], { summaries: filed, total: 1 })
    expect(withRekoSummaries(withIt, { summaries: {}, total: 0 })[0].rekoSummary).toBeNull()
  })
})

describe("buildEventState", () => {
  it("folds the assignments onto the cards: crew, leader, Reko, vehicles in display order, material", () => {
    const { ops } = buildEventState(snapshot())
    const [first, second] = ops
    expect(first.crew).toEqual([
      { personnelId: "p-1", assignmentId: "a-1", name: "Anna" },
      { personnelId: "p-2", assignmentId: "a-2", name: "Beat" },
    ])
    expect(first.leaderId).toBe("p-2")
    expect(first.leaderName).toBe("Beat")
    expect(first.assignedReko).toEqual({ id: "p-reko", name: "Reko", assignmentId: "a-r", purpose: "reko" })
    expect(first.vehicles).toEqual([
      { vehicleId: "v-1", assignmentId: "a-tlf", name: "TLF", callsign: "Omega 1", driverStay: true },
      { vehicleId: "v-2", assignmentId: "a-mtw", name: "MTW", callsign: null, driverStay: false },
    ])
    expect(first.materials).toEqual(["m-1"])
    expect(second.crew).toEqual([])
  })

  // Astra hunt 2026-12-12, kp-rueck-8: a check-out keeps the assignment; the chip vanished.
  it("keeps the rows of people who checked out while assigned, apart from the crew", () => {
    const base = snapshot()
    const { ops } = buildEventState({
      ...base,
      assignmentsByIncident: {
        "i-1": [
          ...base.assignmentsByIncident["i-1"],
          row("a-gone", "personnel", "p-gone", {
            is_leader: true,
            not_present: { name: "Frei Daniel", checked_out_at: "2026-12-13T01:31:00Z" },
          }),
          row("a-never", "personnel", "p-never", { not_present: { name: "Imhof Beat", checked_out_at: null } }),
        ],
      },
    })
    // Named and timed from the row, for the card's «Frei Daniel ausgecheckt 02:31» (mock pick 15B).
    expect(ops[0].checkedOutCrew).toEqual([
      { personnelId: "p-gone", assignmentId: "a-gone", isLeader: true, name: "Frei Daniel", checkedOutAt: new Date("2026-12-13T01:31:00Z"), wentHome: true },
      { personnelId: "p-never", assignmentId: "a-never", isLeader: false, name: "Imhof Beat", checkedOutAt: null, wentHome: false },
    ])
    expect(ops[0].crew.map((member) => member.personnelId)).toEqual(["p-1", "p-2"])
    expect(ops[0].leaderId).toBe("p-2")
    expect(ops[1].checkedOutCrew).toBeUndefined()
  })

  it("on a share link, knows who went home from the row's flag alone – no name, no time", () => {
    const base = snapshot()
    const { ops } = buildEventState({
      ...base,
      assignmentsByIncident: {
        "i-1": [...base.assignmentsByIncident["i-1"], row("a-gone", "personnel", "p-gone", { went_home: true })],
      },
    })
    expect(ops[0].checkedOutCrew).toEqual([
      { personnelId: "p-gone", assignmentId: "a-gone", isLeader: false, name: null, checkedOutAt: null, wentHome: true },
    ])
  })

  // Sol r3: a check-out between the roster read and the assignment read.
  it("trusts the row over the roster when both still came, so a share link shows no name", () => {
    const base = snapshot()
    const { ops } = buildEventState({
      ...base,
      assignmentsByIncident: { "i-1": [row("a-3", "personnel", "p-3", { went_home: true })] },
    })
    expect(ops[0].crew).toEqual([])
    expect(ops[0].checkedOutCrew).toEqual([
      { personnelId: "p-3", assignmentId: "a-3", isLeader: false, name: null, checkedOutAt: null, wentHome: true },
    ])

    // On the board the row names the departure itself.
    const board = buildEventState({
      ...base,
      assignmentsByIncident: {
        "i-1": [row("a-3", "personnel", "p-3", { not_present: { name: "Frei", checked_out_at: "2026-12-13T01:31:00Z" } })],
      },
    })
    expect(board.ops[0].crew).toEqual([])
    expect(board.ops[0].checkedOutCrew?.[0]).toMatchObject({ name: "Frei", wentHome: true })
  })

  it("keeps two people who share a name apart: two crew entries, both assigned", () => {
    const { ops, eventScopedPersonnel } = buildEventState(
      snapshot({
        personnelList: [person("p-1", "Meier Alex"), person("p-2", "Meier Alex"), person("p-3", "Meier Alex")],
        specialFunctions: [],
        assignmentsByIncident: {
          "i-1": [row("a-1", "personnel", "p-1"), row("a-2", "personnel", "p-2", { is_leader: true })],
        },
      }),
    )
    expect(ops[0].crew).toEqual([
      { personnelId: "p-1", assignmentId: "a-1", name: "Meier Alex" },
      { personnelId: "p-2", assignmentId: "a-2", name: "Meier Alex" },
    ])
    expect(ops[0].leaderId).toBe("p-2")
    expect(eventScopedPersonnel.map((p) => [p.id, p.status])).toEqual([
      ["p-1", "assigned"],
      ["p-2", "assigned"],
      ["p-3", "available"],
    ])
  })

  it("keeps two vehicles that share a name apart", () => {
    const { ops } = buildEventState(
      snapshot({
        vehiclesList: [
          { id: "v-1", name: "MTW", display_order: 1, radio_call_sign: "Omega 1" },
          { id: "v-2", name: "MTW", display_order: 2, radio_call_sign: "Omega 2" },
        ] as EventSnapshot["vehiclesList"],
        assignmentsByIncident: {
          "i-1": [row("a-2", "vehicle", "v-2", { driver_stay: true }), row("a-1", "vehicle", "v-1")],
        },
      }),
    )
    expect(ops[0].vehicles).toEqual([
      { vehicleId: "v-1", assignmentId: "a-1", name: "MTW", callsign: "Omega 1", driverStay: false },
      { vehicleId: "v-2", assignmentId: "a-2", name: "MTW", callsign: "Omega 2", driverStay: true },
    ])
  })

  it("scopes the roster and the depot to this Ereignis", () => {
    const { ops, eventScopedPersonnel } = buildEventState(snapshot())
    expect(eventScopedPersonnel.map((p) => [p.id, p.status, p.isReko])).toEqual([
      ["p-1", "assigned", false],
      ["p-2", "assigned", false],
      ["p-reko", "available", true],
      ["p-3", "available", false],
    ])
    const depot = withDeployment([material("m-1"), material("m-2", { outOfService: true })], ops)
    expect(depot.map((m) => [m.id, m.status, m.outOfService])).toEqual([
      ["m-1", "assigned", false],
      ["m-2", "available", true],
    ])
  })

  it("keeps the row and its purpose on a crew row it draws as Reko, so a release names that row", () => {
    const { ops } = buildEventState(
      snapshot({ assignmentsByIncident: { "i-2": [row("a-crew", "personnel", "p-reko", { purpose: "crew" })] } }),
    )
    expect(ops[1].assignedReko).toEqual({ id: "p-reko", name: "Reko", assignmentId: "a-crew", purpose: "crew" })
  })

  it("puts a completed Reko's summary and danger chips on its card", () => {
    const { ops } = buildEventState(
      snapshot({
        rekoSummaries: {
          total: 1,
          summaries: {
            "i-2": {
              incident_id: "i-2",
              has_completed_reko: true,
              arrived_at: null,
              is_relevant: null,
              dangers_json: { fire: false, fire_danger: false, explosion: false, collapse: false, chemical: true, electrical: false, other_notes: " Gasflaschen im Keller " },
              effort_json: null,
              summary_text: null,
              photos_json: [],
              submitted_at: null,
              submitted_by_personnel_name: null,
            },
          },
        },
      }),
    )
    expect(ops[1].hasCompletedReko).toBe(true)
    expect(ops[1].rekoSummary).toEqual({
      // Unanswered stays unanswered – «Kein Einsatz nötig» only from an explicit «Nein».
      isRelevant: null,
      hasDangers: true,
      dangerTypes: ["Gefahrstoffe"],
      otherDangers: "Gasflaschen im Keller",
      personnelCount: null,
      estimatedDuration: null,
      summaryText: null,
      photos: [],
    })
  })

  it("is pure: the fetched lists come out untouched, and a second run gives the same answer", () => {
    const input = snapshot()
    const before = JSON.stringify(input)
    const first = buildEventState(input)
    expect(JSON.stringify(input)).toBe(before)
    const second = buildEventState(input)
    expect(second).toEqual(first)
    expect(second.ops[0]).not.toBe(first.ops[0])
    expect(first.eventScopedPersonnel[0]).not.toBe(input.personnelList[0])
  })
})

describe("withAuftragResources", () => {
  const route = { id: "g1", stopIds: ["stop"] } as IncidentGroup
  // `deriveAuftragState` builds a new object on every pass, also when nothing changed.
  const resources = (vehicle: string): Map<string, GroupResources> =>
    new Map([["g1", { vehicles: [{ assignmentId: "a1", resourceId: "v1", name: vehicle }], personnel: [], materials: [] }]])

  it("hands an untouched stop out as the same object after an unrelated edit", () => {
    const cache = new WeakMap<Operation, Operation>()
    const stop = makeOperation({ id: "stop", groupId: "g1" })
    const other = makeOperation({ id: "other" })
    const [first] = withAuftragResources([stop, other], [route], resources("TLF"), cache)

    const edited = { ...other, notes: "neu" }
    const [again] = withAuftragResources([stop, edited], [route], resources("TLF"), cache)

    expect(again).toBe(first)
    expect(again.auftragResources?.vehicles[0].name).toBe("TLF")
  })

  it("makes a new card when the route's resources change", () => {
    const cache = new WeakMap<Operation, Operation>()
    const stop = makeOperation({ id: "stop", groupId: "g1" })
    const [first] = withAuftragResources([stop], [route], resources("TLF"), cache)
    const [renamed] = withAuftragResources([stop], [route], resources("MTF"), cache)

    expect(renamed).not.toBe(first)
    expect(renamed.auftragResources?.vehicles[0].name).toBe("MTF")
  })
})
