import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook, waitFor } from "@testing-library/react"
import { useState, type ReactNode } from "react"

import type { ApiIncident, ApiKeptElsewhere } from "@/lib/api-client"

// Two operators, seconds apart: a status move says which status this board
// showed, a refusal opens «Gerade geändert» and puts the card back, and
// «Trotzdem» resends with the override (lib/status-conflict.ts).

const EVENT_A = "11111111-1111-1111-1111-111111111111"

const incident = (id: string, overrides: Partial<ApiIncident> = {}): ApiIncident =>
  ({
    id,
    event_id: EVENT_A,
    title: `Einsatz ${id}`,
    type: "elementarereignis",
    priority: "medium",
    location_address: `Hauptstrasse ${id}`,
    location_lat: null,
    location_lng: null,
    status: "incoming",
    description: "",
    created_at: "2026-09-23T08:00:00Z",
    updated_at: "2026-09-23T08:00:00Z",
    ...overrides,
  }) as ApiIncident

const authState = vi.hoisted((): { isAuthenticated: boolean; loading: boolean; user: { id: string } | null } => ({
  isAuthenticated: true,
  loading: false,
  user: { id: "user-a" },
}))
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

const ws = vi.hoisted(() => {
  const handlers = new Map<string, Set<(payload?: unknown) => void>>()
  return {
    reset: () => handlers.clear(),
    emit(event: string, payload?: unknown) {
      handlers.get(event)?.forEach((cb) => cb(payload))
    },
    client: {
      on(event: string, cb: (payload?: unknown) => void) {
        const set = handlers.get(event) ?? new Set()
        set.add(cb)
        handlers.set(event, set)
        return () => set.delete(cb)
      },
      onStatusChange: () => () => {},
      getStatus: () => "connected",
      connect: () => {},
      disconnect: () => {},
    },
  }
})
vi.mock("@/lib/websocket-client", () => ({ wsClient: ws.client }))
vi.mock("@/components/ui/top-loading-bar", () => ({ topLoading: { start: () => {}, done: () => {} } }))

const reopenKeptToast = vi.hoisted(() => vi.fn())
vi.mock("@/lib/reopen-kept-toast", () => ({ reopenKeptToast }))

const toastMock = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn(), success: vi.fn() }))
vi.mock("sonner", () => ({ toast: toastMock }))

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
  updateIncident: vi.fn(),
  reorderIncidents: vi.fn(),
}))
vi.mock("@/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-client")>()),
  apiClient: api,
}))

import { ApiError } from "@/lib/api-client"
import { resetFieldSaveForTests } from "@/lib/field-save"
import { dismissStatusConflict, useStatusConflict } from "@/lib/status-conflict"
import { OperationsProvider, useOperations } from "./operations-context"

const wrapper = ({ children }: { children: ReactNode }) => <OperationsProvider>{children}</OperationsProvider>

/** What the server holds — every board load returns it. */
let serverIncidents: ApiIncident[]

/** PATCHes that hang until the test settles them, oldest first. */
let patches: Array<{ id: string; body: Record<string, unknown>; resolve: (kept?: ApiKeptElsewhere[]) => void; reject: (e: Error) => void }>

beforeEach(() => {
  resetFieldSaveForTests()
  authState.user = { id: "user-a" }
  authState.isAuthenticated = true
  eventState.selectedEvent = { id: EVENT_A }
  ws.reset()
  serverIncidents = [incident("1", { status: "reko_done" })]
  patches = []
  api.getBoardIncidents.mockReset().mockImplementation(async () => serverIncidents)
  api.getSyncVersion.mockReset().mockResolvedValue({ version: "v1" })
  api.getAllSettings.mockReset().mockResolvedValue({ home_city: "" })
  api.getVehicles.mockReset().mockResolvedValue([])
  api.getEventRestliste.mockReset().mockResolvedValue(null)
  api.getEventSpecialFunctions.mockReset().mockResolvedValue([])
  api.getAssignmentsByEvent.mockReset().mockResolvedValue({})
  api.getEventRekoSummaries.mockReset().mockResolvedValue({ summaries: {} })
  api.getIncidentGroups.mockReset().mockResolvedValue([])
  api.updateIncident.mockReset().mockImplementation(
    (id: string, body: Record<string, unknown>) =>
      // The edit's answer: the card, and nothing a reopen left elsewhere.
      new Promise((resolve, reject) => {
        patches.push({ id, body, resolve: (kept = []) => resolve({ ...incident(id), kept_elsewhere: kept }), reject })
      }),
  )
  api.reorderIncidents.mockReset().mockResolvedValue(undefined)
  refreshPersonnel.mockReset().mockResolvedValue({ checkedIn: [], notCheckedIn: [] })
  refreshMaterials.mockReset().mockResolvedValue([])
  toastMock.error.mockReset()
  toastMock.info.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
  act(() => dismissStatusConflict())
})

async function renderLoaded() {
  const rendered = renderHook(() => ({ ...useOperations(), conflict: useStatusConflict() }), { wrapper })
  await waitFor(() => expect(rendered.result.current.isLoaded).toBe(true))
  await waitFor(() => expect(rendered.result.current.operations).toHaveLength(1))
  return rendered
}

const refusal = () =>
  new ApiError("Status geändert", 409, true, "incident_status_changed", {
    status: "complete",
    changed_by: "Fischer Thomas",
    seconds_ago: 4,
    released: "Suter Beat",
  })

describe("status moves from a stale board", () => {
  it("a move says which status the board showed – the first one, when two quick moves merge", async () => {
    const { result } = await renderLoaded()

    act(() => { void result.current.updateOperation("1", { status: "enroute" }) })
    act(() => { void result.current.updateOperation("1", { status: "active" }) })

    await waitFor(() => expect(patches).toHaveLength(1))
    expect(patches[0].body).toMatchObject({ status: "active", from_status: "reko_done" })
    expect(patches[0].body).not.toHaveProperty("override_status")
  })

  it("a refusal opens «Gerade geändert» and the card goes back to where the server has it", async () => {
    const { result } = await renderLoaded()

    act(() => { void result.current.updateOperation("1", { status: "enroute" }) })
    await waitFor(() => expect(patches).toHaveLength(1))
    expect(result.current.operations[0].status).toBe("enroute")

    serverIncidents = [incident("1", { status: "complete" })]
    await act(async () => patches[0].reject(refusal()))

    await waitFor(() => expect(result.current.operations[0].status).toBe("complete"))
    expect(result.current.conflict).toMatchObject({
      operationId: "1",
      seen: "reko_done",
      wanted: "enroute",
      current: "complete",
      changedBy: "Fischer Thomas",
      secondsAgo: 4,
      released: "Suter Beat",
    })
    // The dialog says it; no second, generic voice.
    expect(toastMock.error).not.toHaveBeenCalled()
    expect(toastMock.info).not.toHaveBeenCalled()
  })

  it("a move answers whether the server took it", async () => {
    // The completion gate books material and starts the next stop only on `true`
    // (incident-status-workflow `resolveMaterialDecision`).
    const { result } = await renderLoaded()

    let refused: Promise<boolean> = Promise.resolve(true)
    act(() => { refused = result.current.changeStatusToTop("1", "complete") })
    await waitFor(() => expect(patches).toHaveLength(1))
    await act(async () => patches[0].reject(refusal()))
    await expect(refused).resolves.toBe(false)

    let accepted: Promise<boolean> = Promise.resolve(false)
    act(() => { accepted = result.current.changeStatusToTop("1", "active") })
    await waitFor(() => expect(patches).toHaveLength(2))
    await act(async () => patches[1].resolve())
    await expect(accepted).resolves.toBe(true)
  })

  it("a move before the first load stays local and is not reported as made", async () => {
    api.getBoardIncidents.mockImplementation(() => new Promise(() => {}))
    const { result } = renderHook(() => useOperations(), { wrapper })
    expect(result.current.isLoaded).toBe(false)

    let local: Promise<boolean> = Promise.resolve(true)
    act(() => { local = result.current.changeStatusToTop("1", "complete") })
    await expect(local).resolves.toBe(false)
    expect(api.updateIncident).not.toHaveBeenCalled()
  })

  it("a move replaced by a later one in the same PATCH is not reported as made", async () => {
    const { result } = await renderLoaded()

    let replaced: Promise<boolean> = Promise.resolve(true)
    let latest: Promise<boolean> = Promise.resolve(false)
    act(() => { replaced = result.current.updateOperation("1", { status: "complete" }) })
    act(() => { latest = result.current.updateOperation("1", { status: "active" }) })
    await waitFor(() => expect(patches).toHaveLength(1))
    await act(async () => patches[0].resolve())
    await expect(replaced).resolves.toBe(false)
    await expect(latest).resolves.toBe(true)
  })

  it("«Trotzdem» sends the stale view it was made from and the state it overrides", async () => {
    serverIncidents = [incident("1", { status: "complete" })]
    const { result } = await renderLoaded()

    act(() => { void result.current.updateOperation("1", { status: "enroute" }, { seen: "reko_done", override: "complete" }) })

    await waitFor(() => expect(patches).toHaveLength(1))
    expect(patches[0].body).toMatchObject({ status: "enroute", from_status: "reko_done", override_status: "complete" })
  })

  it("an edit without a status says nothing about one", async () => {
    const { result } = await renderLoaded()
    act(() => { void result.current.updateOperation("1", { contact: "Frau Meier" }) })
    await waitFor(() => expect(patches).toHaveLength(1))
    expect(patches[0].body).toEqual({ contact: "Frau Meier", text_base: { contact: "" } })
  })
})

// Block 17 (mock picks 13.12.): a reopen says what stayed on another Einsatz or Auftrag.
describe("a reopen out of «Abgeschlossen»", () => {
  const tlf: ApiKeptElsewhere = {
    resource_type: "vehicle",
    resource_id: "v-tlf",
    name: "TLF",
    holder_kind: "group",
    holder_id: "g-keller",
    holder_label: "Keller Süd",
  }

  it("names what the answer kept elsewhere, under the card's place", async () => {
    serverIncidents = [incident("1", { status: "complete", location_address: "Konsumstrasse 22" })]
    reopenKeptToast.mockReset()
    const { result } = await renderLoaded()

    act(() => { void result.current.updateOperation("1", { status: "active" }) })
    await waitFor(() => expect(patches).toHaveLength(1))
    serverIncidents = [incident("1", { status: "active", location_address: "Konsumstrasse 22" })]
    await act(async () => patches[0].resolve([tlf]))

    await waitFor(() => expect(reopenKeptToast).toHaveBeenCalledExactlyOnceWith("Konsumstrasse 22", [tlf], expect.any(Function)))
  })

  // Sol review r1: a contact typed right after the drag merges into the same PATCH and brings its
  // own callback – the reopen is decided on the batch, so the toast still comes.
  it("still names it when a later edit merged into the reopen's PATCH", async () => {
    serverIncidents = [incident("1", { status: "complete", location_address: "Konsumstrasse 22" })]
    reopenKeptToast.mockReset()
    const { result } = await renderLoaded()

    act(() => { void result.current.updateOperation("1", { status: "active" }) })
    act(() => { void result.current.updateOperation("1", { contact: "Frau Meier" }) })
    await waitFor(() => expect(patches).toHaveLength(1))
    expect(patches[0].body).toMatchObject({ status: "active", contact: "Frau Meier" })
    await act(async () => patches[0].resolve([tlf]))

    await waitFor(() => expect(reopenKeptToast).toHaveBeenCalledExactlyOnceWith("Konsumstrasse 22", [tlf], expect.any(Function)))
  })

  // Sol review r2: the answer lands after a switch to another Ereignis – its board has neither the
  // card nor the Auftrag the toast would open.
  it("says nothing on the board of an Ereignis switched to meanwhile", async () => {
    serverIncidents = [incident("1", { status: "complete", location_address: "Konsumstrasse 22" })]
    reopenKeptToast.mockReset()
    const rendered = await renderLoaded()

    act(() => { void rendered.result.current.updateOperation("1", { status: "active" }) })
    await waitFor(() => expect(patches).toHaveLength(1))
    eventState.selectedEvent = { id: "22222222-2222-2222-2222-222222222222" }
    rendered.rerender()
    await act(async () => patches[0].resolve([tlf]))

    await act(async () => {})
    expect(reopenKeptToast).not.toHaveBeenCalled()
  })

  it("an ordinary move asks nothing of it", async () => {
    reopenKeptToast.mockReset()
    const { result } = await renderLoaded()

    act(() => { void result.current.updateOperation("1", { status: "enroute" }) })
    await waitFor(() => expect(patches).toHaveLength(1))
    await act(async () => patches[0].resolve())

    await waitFor(() => expect(result.current.operations[0].status).toBe("enroute"))
    expect(reopenKeptToast).not.toHaveBeenCalled()
  })
})

describe("a card edit the server did not take", () => {
  const pin = { coordinates: [47.51, 7.56] as [number, number], location: "Baumgasse 7" }

  it("an address and pin that were not saved go back to the server's, and the toast says so", async () => {
    const { result } = await renderLoaded()

    act(() => { void result.current.updateOperation("1", pin) })
    await waitFor(() => expect(patches).toHaveLength(1))
    expect(result.current.operations[0].location).toBe("Baumgasse 7")
    await act(async () => patches[0].reject(new ApiError("Bad Gateway", 502)))

    await waitFor(() => expect(result.current.operations[0].location).toBe("Hauptstrasse 1"))
    expect(toastMock.error).toHaveBeenLastCalledWith(
      "Nicht gespeichert",
      expect.objectContaining({ description: "Der Einsatz wurde auf den letzten Stand zurückgesetzt." }),
    )
  })

  it("does not say it went back when the reload failed too", async () => {
    const { result } = await renderLoaded()

    act(() => { void result.current.updateOperation("1", pin) })
    await waitFor(() => expect(patches).toHaveLength(1))
    api.getBoardIncidents.mockRejectedValue(new ApiError("Bad Gateway", 502))
    await act(async () => patches[0].reject(new ApiError("Bad Gateway", 502)))

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenLastCalledWith(
        "Nicht gespeichert",
        expect.objectContaining({ description: expect.stringContaining("Neu laden fehlgeschlagen") }),
      ),
    )
  })
})
