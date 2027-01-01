// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook, waitFor } from "@testing-library/react"
import { useState, type ReactNode } from "react"

import type { ApiIncident } from "@/lib/api-client"

// The board's sync path against a fake socket and a fake API: how many reloads
// a burst of events costs, whether two reloads can overlap, and which result
// wins when they could have.

const EVENT_A = "11111111-1111-1111-1111-111111111111"
const EVENT_B = "22222222-2222-2222-2222-222222222222"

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

// --- Mocks ------------------------------------------------------------------

// Stable objects; the sync effect keys off the selected Ereignis ID.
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
const loadMaterialGroups = vi.hoisted(() => vi.fn())
const setMaterialGroups = vi.hoisted(() => vi.fn())
// The roster/depot loaders the provider owns: the board load calls their
// refreshers (with skipStateUpdate) and writes the reconciled lists.
const NO_GROUPS = vi.hoisted(() => [] as unknown[])
const setMaterialOutOfService = vi.hoisted(() => vi.fn())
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

// A socket that reports "connected" (so the polling fallback never arms) and
// lets the test emit events.
const ws = vi.hoisted(() => {
  const handlers = new Map<string, Set<(payload?: unknown) => void>>()
  const statusListeners = new Set<(status: string) => void>()
  const state = { status: "connected" }
  // Who claims the socket and who only re-dials it: see «a tab that wakes».
  const claims = { connect: vi.fn(), ensureConnected: vi.fn() }
  return {
    reset: () => {
      handlers.clear()
      statusListeners.clear()
      state.status = "connected"
      claims.connect.mockClear()
      claims.ensureConnected.mockClear()
    },
    /** The socket goes up or down: every `onStatusChange` subscriber hears it. */
    setStatus(status: string) {
      state.status = status
      statusListeners.forEach((cb) => cb(status))
    },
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
      onStatusChange(cb: (status: string) => void) {
        statusListeners.add(cb)
        return () => statusListeners.delete(cb)
      },
      getStatus: () => state.status,
      ...claims,
      disconnect: () => {},
    },
  }
})
vi.mock("@/lib/websocket-client", () => ({ wsClient: ws.client }))
const ringAlert = vi.hoisted(() => vi.fn())
vi.mock("./operations/use-alert-audio", () => ({
  useAlertAudio: ((audio: unknown) => () => audio)({ alertAudioRef: { current: null }, alertAudioPreload: "none", ringAlert }),
}))
// A demo tab that was hidden for ten minutes lets go of the server (lib/tab-release.ts).
const tab = vi.hoisted(() => ({ released: false, reloadWhenSeen: vi.fn() }))
vi.mock("@/lib/tab-release", () => ({ isTabReleased: () => tab.released, reloadWhenSeen: tab.reloadWhenSeen }))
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
  updateIncident: vi.fn(),
  updateAssignment: vi.fn(),
  reorderIncidents: vi.fn(),
}))
vi.mock("@/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-client")>()),
  apiClient: api,
}))

import { NetworkError } from "@/lib/api-client"
import { REMOTE_UPDATE_MAX_WAIT_MS } from "@/lib/reload-scheduler"
import { OperationsProvider, useBoardSyncStatus, useOperations } from "./operations-context"

const wrapper = ({ children }: { children: ReactNode }) => <OperationsProvider>{children}</OperationsProvider>

/** Incident fetches that hang until the test answers them, oldest first. */
let incidentCalls: Array<{
  eventId: string
  resolve: (incidents: ApiIncident[]) => void
  reject: (error: Error) => void
}>
let maxConcurrentIncidentFetches: number
let openIncidentFetches: number

let visibility: DocumentVisibilityState

beforeEach(() => {
  eventState.selectedEvent = { id: EVENT_A }
  ws.reset()
  tab.released = false
  tab.reloadWhenSeen.mockClear()
  ringAlert.mockClear()
  visibility = "visible"
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility)
  incidentCalls = []
  maxConcurrentIncidentFetches = 0
  openIncidentFetches = 0
  api.getBoardIncidents.mockReset().mockImplementation(
    (eventId: string) =>
      new Promise((resolve, reject) => {
        openIncidentFetches++
        maxConcurrentIncidentFetches = Math.max(maxConcurrentIncidentFetches, openIncidentFetches)
        incidentCalls.push({
          eventId,
          resolve: (incidents) => {
            openIncidentFetches--
            resolve(incidents)
          },
          reject: (error) => {
            openIncidentFetches--
            reject(error)
          },
        })
      }),
  )
  api.getSyncVersion.mockReset().mockResolvedValue({ version: "v1" })
  api.getAllSettings.mockReset().mockResolvedValue({ home_city: "" })
  api.getVehicles.mockReset().mockResolvedValue([])
  api.getEventRestliste.mockReset().mockResolvedValue(null)
  api.getEventSpecialFunctions.mockReset().mockResolvedValue([])
  api.getAssignmentsByEvent.mockReset().mockResolvedValue({})
  api.getEventRekoSummaries.mockReset().mockResolvedValue({ summaries: {} })
  api.getIncidentGroups.mockReset().mockResolvedValue([])
  api.updateIncident.mockReset().mockResolvedValue({})
  refreshPersonnel.mockReset().mockResolvedValue({ checkedIn: [], notCheckedIn: [] })
  refreshMaterials.mockReset().mockResolvedValue([])
  loadMaterialGroups.mockReset().mockResolvedValue([])
  setMaterialGroups.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

/** Let `ms` of board time pass on the fake clock: a timer the code moves later cannot slip past the check. */
async function pass(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

/** Answer the oldest open incident fetch and let the reload finish. */
async function answer(incidents: ApiIncident[]) {
  const call = incidentCalls.shift()
  if (!call) throw new Error("no incident fetch is waiting")
  await act(async () => {
    call.resolve(incidents)
  })
}

async function renderLoaded(initial: ApiIncident[] = [incident("1")]) {
  const rendered = renderHook(() => useOperations(), { wrapper })
  await waitFor(() => expect(incidentCalls).toHaveLength(1))
  await answer(initial)
  await waitFor(() => expect(rendered.result.current.isLoaded).toBe(true))
  return rendered
}

describe("OperationsProvider — reload scheduling", () => {
  it("keeps refreshOperations stable when a load hands out a fresh object of the same Ereignis", async () => {
    const { result, rerender } = await renderLoaded()
    const before = result.current.refreshOperations
    eventState.selectedEvent = { id: EVENT_A }
    rerender()
    expect(result.current.refreshOperations).toBe(before)
  })

  it("turns a burst of socket events into one reload", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await renderLoaded()
    expect(api.getBoardIncidents).toHaveBeenCalledTimes(1)

    // A Reko submit: incident + assignment + personnel within milliseconds.
    act(() => {
      ws.emit("incident_update")
      ws.emit("assignment_update", { action: "create" })
      ws.emit("personnel_update")
      ws.emit("incident_update")
    })

    await waitFor(() => expect(api.getBoardIncidents).toHaveBeenCalledTimes(2))
    await answer([incident("1")])
    await pass(REMOTE_UPDATE_MAX_WAIT_MS) // the longest a second reload could be held back
    expect(api.getBoardIncidents).toHaveBeenCalledTimes(2)
  })

  it("never overlaps two reloads, and the NEWEST fetch is what the board shows", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { result } = await renderLoaded()

    act(() => ws.emit("incident_update"))
    await waitFor(() => expect(incidentCalls).toHaveLength(1))

    // More news while that reload is still out: it must queue, not start a
    // second request that could come back first.
    act(() => ws.emit("incident_update"))
    await pass(REMOTE_UPDATE_MAX_WAIT_MS)
    expect(incidentCalls).toHaveLength(1)

    await answer([incident("1"), incident("2")])
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1"), incident("2"), incident("3")])

    await waitFor(() => expect(result.current.operations.map((o) => o.id)).toEqual(["1", "2", "3"]))
    expect(maxConcurrentIncidentFetches).toBe(1)
  })

  // Fable hunt 11.12.2026 (kp-rueck-8): the board page mounted during the provider's first
  // load and queued a second one – every snapshot endpoint twice on each open.
  it("the board page's first open joins the first load instead of queueing a second", async () => {
    const rendered = renderHook(() => useOperations(), { wrapper })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    let opened = false
    void rendered.result.current.refreshOperationsOnOpen().then(() => {
      opened = true
    })
    await answer([incident("1")])
    await waitFor(() => expect(opened).toBe(true))
    expect(api.getBoardIncidents).toHaveBeenCalledTimes(1)

    // Every later open refreshes: a change made elsewhere (Einstellungen) sends no board event.
    void rendered.result.current.refreshOperationsOnOpen()
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1")])
    expect(api.getBoardIncidents).toHaveBeenCalledTimes(2)
  })

  it("a later open refreshes even while a first load is out (an Ereignis switch)", async () => {
    const rendered = renderHook(() => useOperations(), { wrapper })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    void rendered.result.current.refreshOperationsOnOpen()
    void rendered.result.current.refreshOperationsOnOpen()
    await answer([incident("1")])
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1")])
    expect(api.getBoardIncidents).toHaveBeenCalledTimes(2)
  })

  // Same hunt: the socket's resync was the other half of the second load.
  it("the board's first room join checks the version; a rejoin after an outage reloads", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    ws.setStatus("connecting")
    const { result } = renderHook(() => ({ ops: useOperations(), sync: useBoardSyncStatus() }), { wrapper })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    // «connected» is not yet the join: a change before the join is in no event.
    act(() => ws.setStatus("connected"))
    await answer([incident("1")])
    await pass(1_000)
    expect(api.getSyncVersion).toHaveBeenCalledTimes(1)

    act(() => ws.emit("joined", { room: "operations" }))
    await waitFor(() => expect(api.getSyncVersion).toHaveBeenCalledTimes(2))
    await pass(1_000)
    expect(api.getBoardIncidents).toHaveBeenCalledTimes(1)

    // After an outage the version's blind spots would matter: a full load, which also
    // confirms the board for the new connection.
    act(() => ws.setStatus("disconnected"))
    await pass(1_000)
    act(() => ws.setStatus("connected"))
    act(() => ws.emit("joined", { room: "operations" }))
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1")])
    await waitFor(() =>
      expect(result.current.sync.lastSyncAt!.getTime()).toBeGreaterThanOrEqual(result.current.sync.liveSince!.getTime()),
    )
  })

  // Sol review, round 3: an outage before the first join is an outage.
  it("a socket that drops before its first join reloads in full when it joins", async () => {
    ws.setStatus("connecting")
    renderHook(() => useOperations(), { wrapper })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1")])
    act(() => ws.setStatus("connected"))
    act(() => ws.setStatus("disconnected"))
    act(() => ws.setStatus("connected"))
    act(() => ws.emit("joined", { room: "operations" }))
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
  })

  it("a version read of a connection that dropped confirms nothing", async () => {
    ws.setStatus("connecting")
    const { result } = renderHook(() => ({ ops: useOperations(), sync: useBoardSyncStatus() }), { wrapper })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1")])
    await waitFor(() => expect(result.current.sync.lastSyncAt).not.toBeNull())
    const loadedAt = result.current.sync.lastSyncAt

    let answerVersion: (value: { version: string }) => void = () => {}
    api.getSyncVersion.mockImplementationOnce(() => new Promise((resolve) => (answerVersion = resolve)))
    act(() => ws.setStatus("connected"))
    act(() => ws.emit("joined", { room: "operations" }))
    await waitFor(() => expect(api.getSyncVersion).toHaveBeenCalledTimes(2))
    act(() => ws.setStatus("disconnected"))
    const afterDrop = result.current.sync.lastSyncAt
    await act(async () => answerVersion({ version: "v1" }))

    expect(result.current.sync.lastSyncAt).toBe(afterDrop)
    expect(afterDrop).toBe(loadedAt)
  })

  it("an explicit refresh waits for a reload that started after it was asked for", async () => {
    const { result } = await renderLoaded()

    act(() => ws.emit("incident_update"))
    await waitFor(() => expect(incidentCalls).toHaveLength(1))

    let refreshed = false
    act(() => {
      void result.current.refreshOperations().then(() => {
        refreshed = true
      })
    })
    await answer([incident("1")]) // fetched before the refresh was asked for
    expect(refreshed).toBe(false)

    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1"), incident("9")])
    await waitFor(() => expect(refreshed).toBe(true))
    expect(result.current.operations.map((o) => o.id)).toEqual(["1", "9"])
    expect(maxConcurrentIncidentFetches).toBe(1)
  })

  it("a load whose version read outlives the Ereignis reads nothing more – not the Module either", async () => {
    const { rerender } = await renderLoaded()

    // A's next load waits on /sync-version while the operator switches to B.
    let answerVersion = (_: { version: string }) => {}
    api.getSyncVersion.mockClear().mockImplementationOnce(() => new Promise((resolve) => { answerVersion = resolve }))
    act(() => ws.emit("incident_update"))
    await waitFor(() => expect(api.getSyncVersion).toHaveBeenCalledOnce())
    eventState.selectedEvent = { id: EVENT_B }
    rerender()
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    expect(incidentCalls[0].eventId).toBe(EVENT_B)
    loadMaterialGroups.mockClear()

    await act(async () => answerVersion({ version: "v2" }))
    expect(incidentCalls).toHaveLength(1)
    expect(loadMaterialGroups).not.toHaveBeenCalled()
  })

  it("keeps the Reko mark of a holder who is not checked in", async () => {
    refreshPersonnel.mockResolvedValue({ checkedIn: [], notCheckedIn: [{ id: "p-home", name: "Daheim", notCheckedIn: true }] })
    api.getEventSpecialFunctions.mockResolvedValue([{ personnel_id: "p-home", function_type: "reko", vehicle_id: null }])
    const { result } = await renderLoaded()

    expect(result.current.notCheckedIn).toEqual([expect.objectContaining({ id: "p-home", isReko: true })])
  })

  it("drops a reload for the previous Ereignis that lands after the switch", async () => {
    const { result, rerender } = await renderLoaded()

    act(() => ws.emit("incident_update"))
    await waitFor(() => expect(incidentCalls).toHaveLength(1))

    eventState.selectedEvent = { id: EVENT_B }
    rerender()
    await waitFor(() => expect(incidentCalls).toHaveLength(2))
    expect(incidentCalls[1].eventId).toBe(EVENT_B)

    // Event B answers first; A's late answer must not paint over it.
    const stale = incidentCalls.shift()!
    await answer([incident("b1", { event_id: EVENT_B })])
    await act(async () => {
      stale.resolve([incident("a-late")])
    })

    await waitFor(() => expect(result.current.operations.map((o) => o.id)).toEqual(["b1"]))
  })

  it("keeps an optimistic edit when a reload that was already in flight lands", async () => {
    const { result } = await renderLoaded([incident("1", { description: "alt" })])

    // The reload's roster read belongs to its snapshot: «Nicht eingecheckt» follows the board.
    refreshPersonnel.mockResolvedValue({ checkedIn: [], notCheckedIn: [{ id: "p-home", name: "Daheim", notCheckedIn: true }] })
    act(() => ws.emit("incident_update"))
    await waitFor(() => expect(incidentCalls).toHaveLength(1))

    act(() => { void result.current.updateOperation("1", { notes: "neu" }) })
    expect(result.current.operations[0].notes).toBe("neu")

    // The in-flight reload was fetched before the edit: discarded, not applied.
    await answer([incident("1", { description: "alt" })])
    expect(result.current.operations[0].notes).toBe("neu")
    expect(result.current.notCheckedIn).toEqual([])

    // Once the PATCH settles and the cooldown clears, the replay reconciles.
    await waitFor(() => expect(api.updateIncident).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(incidentCalls).toHaveLength(1), { timeout: 2000 })
    await answer([incident("1", { description: "neu" })])
    expect(result.current.operations[0].notes).toBe("neu")
    expect(result.current.notCheckedIn.map((person) => person.id)).toEqual(["p-home"])
    expect(maxConcurrentIncidentFetches).toBe(1)
  })
})

describe("OperationsProvider — render cost", () => {
  it("hands out the same value when the provider re-renders with nothing new", async () => {
    const { result, rerender } = await renderLoaded()
    const before = result.current
    rerender()
    expect(result.current).toBe(before)
  })

  it("keeps its actions stable across a reload — and they act on the latest board", async () => {
    const { result } = await renderLoaded([incident("1")])
    const updateOperation = result.current.updateOperation

    act(() => ws.emit("incident_update"))
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1"), incident("2")])
    await waitFor(() => expect(result.current.operations).toHaveLength(2))

    expect(result.current.updateOperation).toBe(updateOperation)
    // The wrapper captured before the reload still sees incident 2.
    act(() => { void updateOperation("2", { notes: "neu" }) })
    expect(result.current.operations.find((o) => o.id === "2")?.notes).toBe("neu")
  })

  it("keeps the sync timestamp off the main context", async () => {
    const { result } = await renderLoaded()
    expect("lastSyncAt" in result.current).toBe(false)
  })
})

describe("OperationsProvider — switching Ereignis", () => {
  it("starts the new Ereignis unloaded: a failed first load there never shows the previous board as stale", async () => {
    const { result, rerender } = renderHook(() => ({ ops: useOperations(), sync: useBoardSyncStatus() }), { wrapper })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("a1")])
    await waitFor(() => expect(result.current.ops.operations.map((o) => o.id)).toEqual(["a1"]))
    expect(result.current.sync.lastSyncAt).not.toBeNull()

    eventState.selectedEvent = { id: EVENT_B }
    rerender()

    // Nothing of A survives the switch, not even for the length of B's fetch.
    expect(result.current.ops.operations).toEqual([])
    expect(result.current.ops.isLoaded).toBe(false)
    expect(result.current.sync.lastSyncAt).toBeNull()

    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    expect(incidentCalls[0].eventId).toBe(EVENT_B)
    await act(async () => incidentCalls.shift()!.reject(new NetworkError()))

    // B never loaded — that is what the board must say, not «A's board, stale».
    await waitFor(() => expect(result.current.sync.loadError).not.toBeNull())
    expect(result.current.sync.lastSyncAt).toBeNull()
    expect(result.current.ops.operations).toEqual([])
    expect(result.current.ops.isLoaded).toBe(true)
    // …which the board page reads as its error panel.
    expect(result.current.ops.boardNeverLoaded).toBe(true)
  })

  it("keeps the board when the effect re-runs for the SAME Ereignis", async () => {
    const { result, rerender } = await renderLoaded([incident("a1")])
    // A fresh object with the same id (the event list refetched).
    eventState.selectedEvent = { id: EVENT_A }
    rerender()
    expect(result.current.operations.map((o) => o.id)).toEqual(["a1"])
    expect(result.current.isLoaded).toBe(true)
    // …and keeps its socket: a re-dial would read the Ereignis again on connect, which hands
    // out the next fresh object (Sol review of #501).
    expect(ws.client.connect).toHaveBeenCalledOnce()
    expect(incidentCalls).toHaveLength(0)
  })
})

describe("OperationsProvider — the alert for a new «Hoch»", () => {
  const urgent = (id: string) => incident(id, { priority: "high" })
  const reload = async (incidents: ApiIncident[]) => {
    act(() => ws.emit("incident_update"))
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer(incidents)
  }

  it("rings for the first Einsatz of an Ereignis that was empty until then", async () => {
    await renderLoaded([])
    expect(ringAlert).not.toHaveBeenCalled()

    await reload([urgent("1")])
    await waitFor(() => expect(ringAlert).toHaveBeenCalledOnce())

    // …and once per Einsatz, not on every reload that still has it.
    await reload([urgent("1"), incident("2")])
    expect(ringAlert).toHaveBeenCalledOnce()
  })

  it("the first list of an Ereignis is silent: on opening it, after a switch, after a failed load", async () => {
    const { rerender } = renderHook(() => useOperations(), { wrapper })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await act(async () => incidentCalls.shift()!.reject(new NetworkError()))
    await reload([urgent("a1")])

    eventState.selectedEvent = { id: EVENT_B }
    rerender()
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([urgent("b1"), urgent("b2")])

    expect(ringAlert).not.toHaveBeenCalled()
  })
})

describe("OperationsProvider — a failed load is not an empty board", () => {
  async function renderBoard(initial: ApiIncident[] = [incident("1"), incident("2")]) {
    const rendered = renderHook(() => ({ ops: useOperations(), sync: useBoardSyncStatus() }), { wrapper })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer(initial)
    await waitFor(() => expect(rendered.result.current.ops.isLoaded).toBe(true))
    return rendered
  }

  async function reloadFailing(fail: () => void) {
    act(() => ws.emit("incident_update"))
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    fail()
  }

  it("keeps the last good board when the incident fetch dies, and says so", async () => {
    const { result } = await renderBoard()
    const syncedAt = result.current.sync.lastSyncAt
    expect(syncedAt).not.toBeNull()
    expect(result.current.sync.loadError).toBeNull()

    await reloadFailing(() => incidentCalls.shift()!.reject(new NetworkError()))

    await waitFor(() => expect(result.current.sync.loadError).toBeInstanceOf(NetworkError))
    expect(result.current.ops.operations.map((o) => o.id)).toEqual(["1", "2"])
    expect(result.current.sync.lastSyncAt).toBe(syncedAt)
    // Stale, not «never loaded»: the board keeps its columns.
    expect(result.current.ops.boardNeverLoaded).toBe(false)
  })

  it.each([
    ["assignments", () => api.getAssignmentsByEvent.mockRejectedValueOnce(new NetworkError())],
    ["special functions", () => api.getEventSpecialFunctions.mockRejectedValueOnce(new Error("500"))],
    ["reko summaries", () => api.getEventRekoSummaries.mockRejectedValueOnce(new NetworkError())],
    ["vehicles", () => api.getVehicles.mockRejectedValueOnce(new NetworkError())],
    ["personnel", () => refreshPersonnel.mockRejectedValueOnce(new Error("500"))],
  ])("does not paint a partial snapshot when %s fail", async (_what, breakIt) => {
    const { result } = await renderBoard()
    const before = result.current.ops.operations

    breakIt()
    await reloadFailing(() => void answer([incident("1")]))

    await waitFor(() => expect(result.current.sync.loadError).not.toBeNull())
    expect(result.current.ops.operations).toBe(before)
  })

  it("a failed FIRST load reports the error instead of passing for an empty Ereignis", async () => {
    const { result } = renderHook(() => ({ ops: useOperations(), sync: useBoardSyncStatus() }), { wrapper })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await act(async () => incidentCalls.shift()!.reject(new NetworkError()))

    await waitFor(() => expect(result.current.sync.loadError).not.toBeNull())
    expect(result.current.sync.lastSyncAt).toBeNull()
    expect(result.current.ops.operations).toEqual([])
    // `isLoaded` flips anyway (mutations key off it) — this is what tells the
    // board page to show the error panel instead of empty columns.
    expect(result.current.ops.isLoaded).toBe(true)
    expect(result.current.ops.boardNeverLoaded).toBe(true)
  })

  it("keeps the previous home city and Restliste when only those fail", async () => {
    api.getAllSettings.mockResolvedValue({ home_city: "Oberwil" })
    const { result } = await renderBoard()
    expect(result.current.ops.homeCity).toBe("Oberwil")

    api.getAllSettings.mockRejectedValueOnce(new Error("500"))
    act(() => ws.emit("incident_update"))
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1"), incident("2"), incident("3")])

    await waitFor(() => expect(result.current.ops.operations).toHaveLength(3))
    expect(result.current.ops.homeCity).toBe("Oberwil")
    expect(result.current.sync.loadError).toBeNull()
  })

  it("polls again after a load that kept the old settings, though the socket is up", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    api.getAllSettings.mockRejectedValueOnce(new Error("500"))
    const { result } = renderHook(() => ({ ops: useOperations(), sync: useBoardSyncStatus() }), { wrapper })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1")])
    await waitFor(() => expect(result.current.ops.operations).toHaveLength(1))
    expect(result.current.ops.homeCity).toBe("")

    // No socket event is coming: only the poll can fetch the settings again.
    api.getAllSettings.mockResolvedValue({ home_city: "Oberwil" })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_500)
    })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1")])

    await waitFor(() => expect(result.current.ops.homeCity).toBe("Oberwil"))
  })

  it("every board load reads the Module; one that could not neither fails the board nor stays unread (hunt follow-up 25.11.)", async () => {
    // A Modul renamed in Einstellungen moves the sync version; the load it starts must bring
    // the new name. A failed read keeps the old Module and the board's «Aktualisiert», and the
    // poll reads them again – with the socket up and no other change on the way.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    loadMaterialGroups.mockResolvedValueOnce(null)
    const { result } = renderHook(() => ({ ops: useOperations(), sync: useBoardSyncStatus() }), { wrapper })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1")])
    await waitFor(() => expect(result.current.ops.operations).toHaveLength(1))
    expect(result.current.sync.lastSyncAt).not.toBeNull()
    expect(loadMaterialGroups).toHaveBeenCalledTimes(1)
    expect(setMaterialGroups).not.toHaveBeenCalled()

    // Same version: the poll reads the Module alone, not the board.
    await pass(6_500)
    await waitFor(() => expect(setMaterialGroups).toHaveBeenCalledWith([]))
    expect(loadMaterialGroups).toHaveBeenCalledTimes(2)
    expect(incidentCalls).toHaveLength(0)

    // Read: the next tick hands back to the socket, and no poll follows.
    await pass(6_500)
    api.getSyncVersion.mockClear()
    await pass(30_000)
    expect(api.getSyncVersion).not.toHaveBeenCalled()
  })

  it("a Modul read that hangs holds up no board load, and R / F5 says «Aktualisiert»", async () => {
    const { result } = await renderLoaded()
    loadMaterialGroups.mockImplementation(() => new Promise(() => {}))

    let outcome: Promise<boolean> = Promise.resolve(false)
    act(() => {
      outcome = result.current.refreshOperations()
    })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1"), incident("2")])

    await expect(outcome).resolves.toBe(true)
    expect(result.current.operations).toHaveLength(2)
  })

  it("retries by polling even with the socket up, and a good load clears the error", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { result } = renderHook(() => ({ ops: useOperations(), sync: useBoardSyncStatus() }), { wrapper })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await act(async () => incidentCalls.shift()!.reject(new NetworkError()))
    await waitFor(() => expect(result.current.sync.loadError).not.toBeNull())
    expect(result.current.ops.boardNeverLoaded).toBe(true)

    // No socket event is coming: the poll (~5 s ± jitter) has to try again.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_500)
    })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1")])

    await waitFor(() => expect(result.current.sync.loadError).toBeNull())
    expect(result.current.ops.operations.map((o) => o.id)).toEqual(["1"])
    expect(result.current.sync.lastSyncAt).not.toBeNull()
    expect(result.current.ops.boardNeverLoaded).toBe(false)
  })
})

// KP hunt 2026-11-24 (state-sync F1, F3; ux-flows F6): the board never presents a board it
// did not load as current.
describe("OperationsProvider — the board never looks current when it is not", () => {
  it("a failed reload is never certified by the next «same version» poll", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { result } = renderHook(() => ({ ops: useOperations(), sync: useBoardSyncStatus() }), { wrapper })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1")])
    await waitFor(() => expect(result.current.ops.isLoaded).toBe(true))

    // A reload fails: the warning is up and the fallback poll starts.
    act(() => ws.emit("incident_update"))
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await act(async () => incidentCalls.shift()!.reject(new NetworkError()))
    await waitFor(() => expect(result.current.sync.loadError).not.toBeNull())

    // Another desk changed something: the poll reads v2 and loads – and that load fails too.
    api.getSyncVersion.mockResolvedValue({ version: "v2" })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_500)
    })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await act(async () => incidentCalls.shift()!.reject(new NetworkError()))

    // The next tick still reads v2, but the board on screen is v1: load again, keep the warning.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_500)
    })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    expect(result.current.sync.loadError).not.toBeNull()
  })

  it("every load reads the open Ereignis – a failed read leaves the version open for the next tick", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    eventState.rereadSelectedEvent.mockClear()
    eventState.rereadSelectedEvent.mockResolvedValueOnce(false)
    const { result } = renderHook(() => ({ ops: useOperations(), sync: useBoardSyncStatus() }), { wrapper })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1")])
    await waitFor(() => expect(result.current.ops.isLoaded).toBe(true))
    expect(eventState.rereadSelectedEvent).toHaveBeenCalledOnce()
    act(() => ws.setStatus("disconnected")) // the fallback poll carries the board

    // Same version, but the Ereignis read failed: the tick loads – and reads – again.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_500)
    })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1")])
    await waitFor(() => expect(eventState.rereadSelectedEvent).toHaveBeenCalledTimes(2))

    // Now the board and its Ereignis are the version's: the next tick reads nothing.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_500)
    })
    expect(incidentCalls).toHaveLength(0)
    expect(eventState.rereadSelectedEvent).toHaveBeenCalledTimes(2)
  })

  it("an explicit refresh (R / F5) says whether it got through", async () => {
    const { result } = await renderLoaded()

    let outcome: Promise<boolean> = Promise.resolve(true)
    act(() => {
      outcome = result.current.refreshOperations()
    })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await act(async () => incidentCalls.shift()!.reject(new NetworkError()))
    await expect(outcome).resolves.toBe(false)

    act(() => {
      outcome = result.current.refreshOperations()
    })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1")])
    await expect(outcome).resolves.toBe(true)
  })

  it("a refresh that kept the old Restliste is not «Aktualisiert» and does not move the sync time", async () => {
    const { result } = renderHook(() => ({ ops: useOperations(), sync: useBoardSyncStatus() }), { wrapper })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1")])
    await waitFor(() => expect(result.current.sync.lastSyncAt).not.toBeNull())
    const syncedAt = result.current.sync.lastSyncAt

    api.getEventRestliste.mockRejectedValueOnce(new Error("500"))
    let outcome: Promise<boolean> = Promise.resolve(true)
    act(() => {
      outcome = result.current.ops.refreshOperations()
    })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1"), incident("2")])

    await expect(outcome).resolves.toBe(false)
    expect(result.current.ops.operations).toHaveLength(2)
    expect(result.current.sync.lastSyncAt).toBe(syncedAt)
  })

  it("a failed load after a partial first one keeps the cards, not the «never loaded» panel", async () => {
    api.getEventRestliste.mockRejectedValueOnce(new Error("500"))
    const { result } = renderHook(() => ({ ops: useOperations(), sync: useBoardSyncStatus() }), { wrapper })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1")])
    await waitFor(() => expect(result.current.ops.operations).toHaveLength(1))

    act(() => ws.emit("incident_update"))
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await act(async () => incidentCalls.shift()!.reject(new NetworkError()))

    await waitFor(() => expect(result.current.sync.loadError).not.toBeNull())
    expect(result.current.ops.boardNeverLoaded).toBe(false)
    expect(result.current.ops.operations).toHaveLength(1)
  })

  it("a first room join after a partial load loads again, though the version did not move", async () => {
    api.getEventRestliste.mockRejectedValueOnce(new Error("500"))
    ws.setStatus("connecting")
    renderHook(() => useOperations(), { wrapper })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1")])
    act(() => ws.setStatus("connected"))
    act(() => ws.emit("joined", { room: "operations" }))
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
  })

  it("a socket that drops after a partial load does not stamp the board as current", async () => {
    const { result } = renderHook(() => ({ ops: useOperations(), sync: useBoardSyncStatus() }), { wrapper })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    // The socket comes up while the first load is out and another desk changed the board:
    // its resync loads behind it and keeps the old Restliste: partial.
    api.getEventRestliste.mockRejectedValueOnce(new Error("500"))
    api.getSyncVersion.mockResolvedValue({ version: "v2" })
    act(() => ws.setStatus("connected"))
    act(() => ws.emit("joined", { room: "operations" }))
    await answer([incident("1")])
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1")])
    await waitFor(() => expect(result.current.sync.lastSyncAt).not.toBeNull())
    const syncedAt = result.current.sync.lastSyncAt

    act(() => ws.setStatus("disconnected"))

    expect(result.current.sync.lastSyncAt).toBe(syncedAt)
  })

  it("a refresh whose snapshot a newer edit dropped waits for the snapshot that lands", async () => {
    const { result } = await renderLoaded()

    let settled = false
    let outcome: Promise<boolean> = Promise.resolve(false)
    act(() => {
      outcome = result.current.refreshOperations().then((ok) => {
        settled = true
        return ok
      })
    })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    // Another desk's «bleibt vor Ort» lands while the refresh fetches: its snapshot is dropped.
    act(() => ws.emit("assignment_update", { action: "driver_stay", data: { id: "a1", incident_id: "1", driver_stay: true } }))
    await answer([incident("1")])
    expect(settled).toBe(false)

    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1")])
    await expect(outcome).resolves.toBe(true)
  })

  it("a «bleibt vor Ort» from another desk is not turned back by a reload that read before it", async () => {
    const tlf = { id: "v1", name: "TLF", radio_call_sign: null, display_order: 1, out_of_service: false }
    const assignment = (driverStay: boolean) => ({
      "1": [{ id: "a1", resource_type: "vehicle", resource_id: "v1", driver_stay: driverStay }],
    })
    api.getVehicles.mockResolvedValue([tlf])
    api.getAssignmentsByEvent.mockResolvedValue(assignment(false))
    const { result } = await renderLoaded()
    const stays = () => result.current.operations[0].vehicles[0]?.driverStay
    expect(stays()).toBe(false)

    // A reload is out and has already read «kehrt zurück».
    act(() => ws.emit("incident_update"))
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    act(() =>
      ws.emit("assignment_update", { action: "driver_stay", data: { id: "a1", incident_id: "1", driver_stay: true } }),
    )
    expect(stays()).toBe(true)

    api.getAssignmentsByEvent.mockResolvedValue(assignment(true))
    await answer([incident("1")])
    expect(stays()).toBe(true)
    // The outdated snapshot is replaced by a fresh one, which knows.
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1")])
    expect(stays()).toBe(true)
  })

  it("a «bleibt vor Ort» set here is not turned back by a reload that read before it", async () => {
    const tlf = { id: "v1", name: "TLF", radio_call_sign: null, display_order: 1, out_of_service: false }
    api.getVehicles.mockResolvedValue([tlf])
    api.getAssignmentsByEvent.mockResolvedValue({
      "1": [{ id: "a1", resource_type: "vehicle", resource_id: "v1", driver_stay: false }],
    })
    let settlePatch = () => {}
    api.updateAssignment.mockImplementation(() => new Promise<void>((resolve) => (settlePatch = resolve)))
    const { result } = await renderLoaded()
    const stays = () => result.current.operations[0].vehicles[0]?.driverStay

    // A reload is out and has already read «kehrt zurück».
    act(() => ws.emit("incident_update"))
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    act(() => result.current.toggleDriverStay("1", "v1"))
    expect(stays()).toBe(true)

    await answer([incident("1")])
    expect(stays()).toBe(true)
    await act(async () => settlePatch())
  })
})

const filedReko = (summaryText: string) => ({
  summaries: {
    "1": {
      incident_id: "1",
      has_completed_reko: true,
      arrived_at: null,
      is_relevant: true,
      dangers_json: null,
      effort_json: null,
      summary_text: summaryText,
      photos_json: [],
      submitted_at: "2026-11-25T20:00:00Z",
      submitted_by_personnel_name: null,
    },
  },
  total: 1,
})

describe("OperationsProvider — column order", () => {
  it("moves several cards to the top before a render: the last one moved is on top", async () => {
    api.reorderIncidents.mockResolvedValue(undefined)
    const { result } = await renderLoaded([incident("1"), incident("2"), incident("3")])

    // «Ganzen Auftrag disponieren»: every stop moves in one go.
    act(() => {
      result.current.changeStatusToTop("1", "enroute")
      result.current.changeStatusToTop("2", "enroute")
    })
    const enroute = result.current.operations.filter((op) => op.status === "enroute").map((op) => op.id)
    expect(enroute).toEqual(["2", "1"])
  })
})

describe("OperationsProvider — demo reset", () => {
  it("asks for a new page where somebody sees it: the reset gave every Einsatz and the Ereignis new ids", async () => {
    await renderLoaded()
    act(() => ws.emit("demo_reset"))
    // In front it loads the page, hidden it lets go and loads later: lib/tab-release.test.ts.
    expect(tab.reloadWhenSeen).toHaveBeenCalledOnce()
  })
})

describe("OperationsProvider – a tab that wakes, a tab that let go", () => {
  it("a wake re-dials the socket and claims it no second time", async () => {
    await renderLoaded()
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"))
      document.dispatchEvent(new Event("visibilitychange"))
    })
    // One claim for one release at unmount: a claim per wake kept the socket open for good.
    expect(ws.client.connect).toHaveBeenCalledOnce()
    expect(ws.client.ensureConnected).toHaveBeenCalledTimes(2)
  })

  it("a hidden tab with a dead socket polls on – until it is released, then it asks nothing more", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    visibility = "hidden"
    await renderLoaded()

    // A station's board in a background tab, a wall that reports «hidden» for good: the poll
    // is all that brings a new Einsatz in, so hidden alone never stops it.
    act(() => ws.setStatus("disconnected"))
    await pass(12_000)
    expect(api.getSyncVersion.mock.calls.length).toBeGreaterThan(1)

    // The demo's release: the flag, then the socket goes – and its «disconnected» is what
    // starts this poll on a board whose socket was up.
    tab.released = true
    act(() => ws.setStatus("disconnected"))
    api.getSyncVersion.mockClear()
    await pass(120_000)
    expect(api.getSyncVersion).not.toHaveBeenCalled()
  })

  it("a version check that was under way at the release loads no board", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    visibility = "hidden"
    await renderLoaded()
    act(() => ws.setStatus("disconnected"))

    // The poll asks; the tab is released before the answer – and another desk changed something.
    let answerVersion = (_: { version: string }) => {}
    api.getSyncVersion.mockClear().mockResolvedValue({ version: "v2" })
    api.getSyncVersion.mockImplementationOnce(() => new Promise((resolve) => { answerVersion = resolve }))
    await pass(6_500)
    expect(api.getSyncVersion).toHaveBeenCalledOnce()
    tab.released = true
    await act(async () => answerVersion({ version: "v2" }))
    await pass(60_000)

    expect(incidentCalls).toHaveLength(0) // no board load
    expect(api.getSyncVersion).toHaveBeenCalledOnce() // and no further check
  })

  it("a board load that was under way at the release sends none of its reads", async () => {
    await renderLoaded()

    // Another desk changes something: the load starts with its version read, and the tab is
    // released before the answer.
    let answerVersion = (_: { version: string }) => {}
    api.getSyncVersion.mockClear().mockImplementationOnce(() => new Promise((resolve) => { answerVersion = resolve }))
    api.getAssignmentsByEvent.mockClear()
    act(() => ws.emit("incident_update"))
    await waitFor(() => expect(api.getSyncVersion).toHaveBeenCalledOnce())
    tab.released = true
    await act(async () => answerVersion({ version: "v2" }))

    expect(incidentCalls).toHaveLength(0)
    expect(api.getAssignmentsByEvent).not.toHaveBeenCalled()
  })
})

describe("OperationsProvider — Reko summaries", () => {
  it("a reko_update reloads the board, so every page shows the new summary", async () => {
    api.getEventRekoSummaries.mockResolvedValue(filedReko("Keller 10 cm"))
    const { result } = await renderLoaded()
    expect(result.current.operations[0].rekoSummary?.summaryText).toBe("Keller 10 cm")

    api.getEventRekoSummaries.mockResolvedValue(filedReko("Keller 40 cm"))
    act(() => ws.emit("reko_update"))
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1")])

    expect(result.current.operations[0].rekoSummary?.summaryText).toBe("Keller 40 cm")
  })
})

describe("OperationsProvider — a push reloads only what it touched", () => {
  const CREW = { "1": [{ id: "a-1", resource_type: "personnel", resource_id: "p-1", is_leader: false, driver_stay: false }] }
  const PUMP = { "1": [{ id: "a-2", resource_type: "material", resource_id: "m-1", is_leader: false, driver_stay: false }] }
  const pump = (name: string) => ({ id: "m-1", name, status: "available" })
  const update = (event: string, data: object, action = "update") => act(() => ws.emit(event, { action, data }))

  /** A loaded board whose first load is off the books. */
  async function renderQuiet() {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    refreshPersonnel.mockResolvedValue({ checkedIn: [{ id: "p-1", name: "Anna" }], notCheckedIn: [] })
    const { result } = renderHook(() => ({ ops: useOperations(), sync: useBoardSyncStatus() }), { wrapper })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1")])
    await waitFor(() => expect(result.current.ops.operations).toHaveLength(1))
    for (const read of [...Object.values(api), refreshPersonnel, refreshMaterials, loadMaterialGroups, eventState.rereadSelectedEvent]) read.mockClear()
    return result
  }

  it("a changed Einsatz: the cards with everything that must agree with them, nothing else", async () => {
    api.getEventRekoSummaries.mockResolvedValue(filedReko("Keller 10 cm"))
    refreshMaterials.mockResolvedValue([pump("Pumpe")])
    const result = await renderQuiet()

    api.getAssignmentsByEvent.mockResolvedValue({ "1": [...CREW["1"], ...PUMP["1"]] })
    update("incident_update", { id: "1" })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1", { status: "active" })])

    const agree = [refreshPersonnel, api.getVehicles, api.getAssignmentsByEvent, api.getEventSpecialFunctions, api.getIncidentGroups, api.getEventRestliste]
    agree.forEach((read) => expect(read).toHaveBeenCalledTimes(1))
    const others = [api.getSyncVersion, api.getAllSettings, api.getEventRekoSummaries, refreshMaterials, loadMaterialGroups, eventState.rereadSelectedEvent]
    others.forEach((read) => expect(read).not.toHaveBeenCalled())

    const [card] = result.current.ops.operations
    expect(card.status).toBe("active")
    expect(card.crew.map((member) => member.name)).toEqual(["Anna"])
    expect(card.rekoSummary?.summaryText).toBe("Keller 10 cm")
    expect(result.current.ops.personnel[0].status).toBe("assigned")
    expect(result.current.ops.materials[0].status).toBe("assigned")
  })

  it("a Reko and a unit of material: the cards keep their crew, the depot its deployment", async () => {
    api.getAssignmentsByEvent.mockResolvedValue({ "1": [...CREW["1"], ...PUMP["1"]] })
    refreshMaterials.mockResolvedValue([pump("Pumpe")])
    const result = await renderQuiet()

    api.getEventRekoSummaries.mockResolvedValue(filedReko("Keller 40 cm"))
    refreshMaterials.mockResolvedValue([pump("Tauchpumpe")])
    update("reko_update", { incident_id: "1" })
    update("material_update", { id: "m-1" })
    await waitFor(() => expect(result.current.ops.materials[0].name).toBe("Tauchpumpe"))

    expect(result.current.ops.materials[0].status).toBe("assigned")
    expect(result.current.ops.operations[0].rekoSummary?.summaryText).toBe("Keller 40 cm")
    expect(result.current.ops.operations[0].crew).toHaveLength(1)
    expect(api.getBoardIncidents).not.toHaveBeenCalled()
  })

  it("after a load that failed, the next push reads the whole board", async () => {
    await renderQuiet()
    api.getAssignmentsByEvent.mockRejectedValueOnce(new Error("500"))
    update("incident_update", { id: "1" })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1")])
    expect(api.getAllSettings).not.toHaveBeenCalled()

    update("reko_update", { incident_id: "1" })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    expect(api.getAllSettings).toHaveBeenCalledTimes(1)
    await answer([incident("1")])
  })

  it("a card new to the board brings its Reko, and the Ereignis with the new count", async () => {
    const result = await renderQuiet()
    const filed = filedReko("Keller 40 cm").summaries["1"]
    api.getEventRekoSummaries.mockResolvedValue({ summaries: { "2": { ...filed, incident_id: "2" } } })
    update("incident_update", { id: "2" })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1"), incident("2")])
    await waitFor(() => expect(result.current.ops.operations[1]?.rekoSummary?.summaryText).toBe("Keller 40 cm"))
    expect(eventState.rereadSelectedEvent).toHaveBeenCalledTimes(1)
    expect(api.getAllSettings).not.toHaveBeenCalled()
  })

  it("a restored card keeps its Reko when a «bleibt vor Ort» drops the load that brought it", async () => {
    const result = await renderQuiet()
    const filed = filedReko("Keller 40 cm").summaries["1"]
    api.getEventRekoSummaries.mockResolvedValue({ summaries: { "2": { ...filed, incident_id: "2" } } })
    update("incident_update", { id: "2" })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    update("assignment_update", { id: "a-9", incident_id: "1", driver_stay: true }, "driver_stay")
    await answer([incident("1"), incident("2")])

    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1"), incident("2")])
    await waitFor(() => expect(result.current.ops.operations[1]?.rekoSummary?.summaryText).toBe("Keller 40 cm"))
  })

  it("a dropped load whose read of the Ereignis failed asks for it again", async () => {
    await renderQuiet()
    eventState.rereadSelectedEvent.mockResolvedValueOnce(false)
    update("incident_update", { id: "2" })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    update("assignment_update", { id: "a-9", incident_id: "1", driver_stay: true }, "driver_stay")
    await answer([incident("1"), incident("2")])

    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1"), incident("2")])
    await waitFor(() => expect(eventState.rereadSelectedEvent).toHaveBeenCalledTimes(2))
  })

  it("a load of some parts that outlives a drop of the socket confirms nothing", async () => {
    const result = await renderQuiet()
    update("incident_update", { id: "1" })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    act(() => ws.setStatus("disconnected"))
    await pass(10)
    act(() => ws.setStatus("connected"))
    await answer([incident("1")])
    const { lastSyncAt, liveSince } = result.current.sync
    expect(lastSyncAt!.getTime()).toBeLessThan(liveSince!.getTime())
  })

  it("after the socket was away, the next push reads the whole board", async () => {
    await renderQuiet()
    act(() => ws.setStatus("disconnected"))
    act(() => ws.setStatus("connected"))
    update("reko_update", { incident_id: "1" })
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    expect(api.getAllSettings).toHaveBeenCalledTimes(1)
    await answer([incident("1")])
  })

  it("the version check after a load of some parts loads in full: they stand for no version", async () => {
    const result = await renderQuiet()
    update("reko_update", { incident_id: "1" })
    await waitFor(() => expect(api.getEventRekoSummaries).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(result.current.sync.lastSyncAt).not.toBeNull())

    act(() => ws.setStatus("disconnected"))
    await pass(6_500)
    await waitFor(() => expect(incidentCalls).toHaveLength(1))
    await answer([incident("1")])
  })
})
