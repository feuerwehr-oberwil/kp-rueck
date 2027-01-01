// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook, waitFor } from "@testing-library/react"
import { useState, type ReactNode } from "react"

import type { ApiIncident } from "@/lib/api-client"

// The save state of the detail's text fields, driven through the real
// provider: what «Synchronisiert» waits for, what a failure keeps, what a reload
// may not touch, and what a session switch must never send.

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
}))
vi.mock("@/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-client")>()),
  apiClient: api,
}))

import { ApiError, NetworkError } from "@/lib/api-client"
import { getFieldSave, resetFieldSaveForTests, resolveFieldConflict, unsavedFieldDrafts, watchFieldSave } from "@/lib/field-save"
import { OperationsProvider, useOperations } from "./operations-context"
import { MUTATION_COOLDOWN_GRACE_MS } from "./operations/board-context"
import { EDIT_DEBOUNCE_MS } from "./operations/incident-actions"

const wrapper = ({ children }: { children: ReactNode }) => <OperationsProvider>{children}</OperationsProvider>

/** What the server holds — every board load returns it. */
let serverIncidents: ApiIncident[]

/** PATCHes that hang until the test settles them, oldest first. */
let patches: Array<{ id: string; body: Record<string, unknown>; resolve: () => void; reject: (e: Error) => void }>

beforeEach(() => {
  resetFieldSaveForTests()
  authState.user = { id: "user-a" }
  authState.isAuthenticated = true
  eventState.selectedEvent = { id: EVENT_A }
  ws.reset()
  serverIncidents = [incident("1", { description: "Keller unter Wasser" })]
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
        patches.push({ id, body, resolve: () => resolve({ ...incident(id), kept_elsewhere: [] }), reject })
      }),
  )
  refreshPersonnel.mockReset().mockResolvedValue({ checkedIn: [], notCheckedIn: [] })
  refreshMaterials.mockReset().mockResolvedValue([])
  toastMock.error.mockReset()
  toastMock.info.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

async function renderLoaded() {
  const rendered = renderHook(() => useOperations(), { wrapper })
  await waitFor(() => expect(rendered.result.current.isLoaded).toBe(true))
  await waitFor(() => expect(rendered.result.current.operations).toHaveLength(1))
  return rendered
}

const notesState = () => getFieldSave("1", "notes")


/** Let `ms` of board time pass on the fake clock: a timer the code moves later cannot slip past the check. */
async function pass(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

describe("text field save state", () => {
  it("is «pending» through the debounce and «saving» until the server answers — then «saved»", async () => {
    const { result } = await renderLoaded()

    act(() => { void result.current.updateOperation("1", { notes: "Keller unter Wasser, 40 cm" }) })
    expect(notesState()?.status).toBe("pending")
    expect(notesState()?.draft).toBe("Keller unter Wasser, 40 cm")

    // The debounce fires; the PATCH is out but not answered.
    await waitFor(() => expect(patches).toHaveLength(1))
    // It names the text it was typed over, so somebody else's newer text is not overwritten.
    expect(patches[0].body).toEqual({ description: "Keller unter Wasser, 40 cm", text_base: { description: "Keller unter Wasser" } })
    expect(notesState()?.status).toBe("saving")

    // Typing on while it is in flight keeps the field away from «saved» even
    // when the older request is confirmed.
    act(() => { void result.current.updateOperation("1", { notes: "Keller unter Wasser, 40 cm, Pumpe läuft" }) })
    await act(async () => patches[0].resolve())
    expect(notesState()?.status).toBe("pending")

    // The newer batch waits for the older one, then is confirmed.
    await waitFor(() => expect(patches).toHaveLength(2))
    // Its base is the text the first PATCH got confirmed, not the start of the run.
    expect(patches[1].body).toEqual({
      description: "Keller unter Wasser, 40 cm, Pumpe läuft",
      text_base: { description: "Keller unter Wasser, 40 cm" },
    })
    await act(async () => patches[1].resolve())
    expect(notesState()?.status).toBe("saved")
    expect(notesState()?.draft).toBeNull()
    expect(notesState()?.savedAt).toBeInstanceOf(Date)
  })

  it("a failure keeps the text as a draft and never says «saved»", async () => {
    const { result } = await renderLoaded()
    const unwatch = watchFieldSave("1")

    act(() => { void result.current.updateOperation("1", { notes: "Pumpe läuft" }) })
    await waitFor(() => expect(patches).toHaveLength(1))
    await act(async () => patches[0].reject(new NetworkError()))

    expect(notesState()).toMatchObject({ status: "failed", draft: "Pumpe läuft", reason: "network" })
    expect(unsavedFieldDrafts()).toEqual([{ incidentId: "1", field: "notes" }])
    // Said at the field, which is on screen — not a second time as a toast.
    expect(toastMock.error).not.toHaveBeenCalled()
    unwatch()
  })

  it("still toasts when no field is on screen to say it", async () => {
    const { result } = await renderLoaded()
    act(() => { void result.current.updateOperation("1", { notes: "Pumpe läuft" }) })
    await waitFor(() => expect(patches).toHaveLength(1))
    await act(async () => patches[0].reject(new NetworkError()))
    expect(toastMock.error).toHaveBeenCalled()
  })

  it("a background reload does not replace the kept draft", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { result } = await renderLoaded()

    act(() => { void result.current.updateOperation("1", { notes: "Pumpe läuft" }) })
    await waitFor(() => expect(patches).toHaveLength(1))
    await act(async () => patches[0].reject(new NetworkError()))

    // Somebody else's change arrives; the board reloads.
    serverIncidents = [incident("1", { description: "Keller unter Wasser (Nachtrag KP)" })]
    const loadsBefore = api.getBoardIncidents.mock.calls.length
    await pass(MUTATION_COOLDOWN_GRACE_MS) // past the failed write's cooldown
    act(() => ws.emit("incident_update"))
    await waitFor(() => expect(api.getBoardIncidents.mock.calls.length).toBeGreaterThan(loadsBefore))
    await waitFor(() => expect(result.current.operations[0].notes).toBe("Keller unter Wasser (Nachtrag KP)"))

    // The board shows the server; the draft is still held for the field.
    expect(notesState()).toMatchObject({ status: "failed", draft: "Pumpe läuft", base: "Keller unter Wasser" })
  })

  // Astra hunt 2026-12-12, kp-rueck-10: the board kept the refused optimistic text until a
  // refresh succeeded, and «Diese Fassung übernehmen» showed exactly that text.
  it("a text conflict puts the server's text on the board, even when the refresh fails", async () => {
    const { result } = await renderLoaded()
    act(() => { void result.current.updateOperation("1", { notes: "Pumpe läuft" }) })
    await waitFor(() => expect(patches).toHaveLength(1))
    expect(result.current.operations[0].notes).toBe("Pumpe läuft")

    api.getBoardIncidents.mockRejectedValue(new NetworkError())
    const conflict = new ApiError("Inzwischen geändert", 409, true, "text_conflict", {
      field: "description",
      current: "Keller unter Wasser (Nachtrag KP)",
      changed_by: "Anna Crew",
    })
    await act(async () => patches[0].reject(conflict))

    expect(notesState()).toMatchObject({ status: "failed", draft: "Pumpe läuft" })
    expect(result.current.operations[0].notes).toBe("Keller unter Wasser (Nachtrag KP)")
    act(() => resolveFieldConflict("1", "notes", "theirs"))
    expect(notesState()).toBeUndefined()
  })

  const textConflict = () =>
    new ApiError("Inzwischen geändert", 409, true, "text_conflict", {
      field: "description",
      current: "Keller unter Wasser (Nachtrag KP)",
      changed_by: "Anna Crew",
    })

  // Sol review: the 409 of an older PATCH answers a text the operator has typed past.
  it("an older request's conflict does not replace a newer text on the board", async () => {
    const { result } = await renderLoaded()
    act(() => { void result.current.updateOperation("1", { notes: "Pumpe läuft" }) })
    await waitFor(() => expect(patches).toHaveLength(1))
    act(() => { void result.current.updateOperation("1", { notes: "Pumpe läuft, 2. Pumpe" }) })
    expect(result.current.operations[0].notes).toBe("Pumpe läuft, 2. Pumpe")

    api.getBoardIncidents.mockRejectedValue(new NetworkError())
    await act(async () => patches[0].reject(textConflict()))

    expect(result.current.operations[0].notes).toBe("Pumpe läuft, 2. Pumpe")
  })

  // Sol review: a board reload that read the old text before the 409 must not put it back.
  it("a reload that started before the conflict does not undo its text", async () => {
    const { result } = await renderLoaded()
    act(() => { void result.current.updateOperation("1", { notes: "Pumpe läuft" }) })
    await waitFor(() => expect(patches).toHaveLength(1))

    let answerReload: (incidents: ApiIncident[]) => void = () => {}
    api.getBoardIncidents
      .mockImplementationOnce(() => new Promise<ApiIncident[]>((done) => (answerReload = done)))
      .mockRejectedValue(new NetworkError())
    const staleReload = result.current.refreshOperations()
    await waitFor(() => expect(api.getBoardIncidents).toHaveBeenCalledTimes(2))
    await act(async () => patches[0].reject(textConflict()))
    await act(async () => {
      answerReload([incident("1", { description: "Keller unter Wasser", internal_notes: "" })])
      await staleReload
    })

    expect(result.current.operations[0].notes).toBe("Keller unter Wasser (Nachtrag KP)")
  })

  // Sol review: the `pagehide` flush is a keepalive request, and the browser refuses one over
  // 64 KiB – a long note in the debounce would be lost without a word.
  it("asks before unload while a text too long for the pagehide flush is in the debounce", async () => {
    const { result } = await renderLoaded()
    const unloadAsks = () => {
      const event = new Event("beforeunload", { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }

    act(() => { void result.current.updateOperation("1", { notes: "x".repeat(61_000) }) })

    expect(unloadAsks()).toBe(true)
  })

  // Astra hunt 2026-12-12, kp-rueck-11: a text queued behind a PATCH in flight dies with the page.
  it("asks before unload while a text waits behind a save in flight", async () => {
    const { result } = await renderLoaded()
    const unloadAsks = () => {
      const event = new Event("beforeunload", { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }

    act(() => { void result.current.updateOperation("1", { notes: "Pumpe läuft" }) })
    // Only in the debounce: `pagehide` flushes it.
    expect(unloadAsks()).toBe(false)
    await waitFor(() => expect(patches).toHaveLength(1))
    // In flight: a 409 after the page is gone would have nobody to show the conflict to.
    expect(unloadAsks()).toBe(true)

    act(() => { void result.current.updateOperation("1", { notes: "Pumpe läuft, 2. Pumpe" }) })
    expect(unloadAsks()).toBe(true)

    await act(async () => patches[0].resolve())
    await waitFor(() => expect(patches).toHaveLength(2))
    await act(async () => patches[1].resolve())
    expect(unloadAsks()).toBe(false)
  })

  // Sol review: the reload after one field's 409 read the board before the other field's
  // PATCH committed, painted its old text back and then said «Synchronisiert».
  it("a conflict on one field reloads only once the other field's save has settled", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { result } = await renderLoaded()
    act(() => { void result.current.updateOperation("1", { notes: "Pumpe läuft" }) })
    await waitFor(() => expect(patches).toHaveLength(1))
    act(() => { void result.current.updateOperation("1", { internalNotes: "Strom aus" }) })
    await pass(EDIT_DEBOUNCE_MS.text)

    const loadsBefore = api.getBoardIncidents.mock.calls.length
    await act(async () => patches[0].reject(textConflict()))
    await waitFor(() => expect(patches).toHaveLength(2))
    await pass(MUTATION_COOLDOWN_GRACE_MS)
    expect(api.getBoardIncidents.mock.calls.length).toBe(loadsBefore)
    expect(result.current.operations[0].internalNotes).toBe("Strom aus")

    serverIncidents = [incident("1", { description: "Keller unter Wasser (Nachtrag KP)", internal_notes: "Strom aus" })]
    await act(async () => patches[1].resolve())
    await pass(MUTATION_COOLDOWN_GRACE_MS)
    await waitFor(() => expect(api.getBoardIncidents.mock.calls.length).toBeGreaterThan(loadsBefore))
    expect(result.current.operations[0].internalNotes).toBe("Strom aus")
    expect(getFieldSave("1", "internalNotes")).toMatchObject({ status: "saved" })
  })

  it("«Erneut synchronisieren» sends exactly the kept field, and only that", async () => {
    const { result } = await renderLoaded()

    act(() => { void result.current.updateOperation("1", { notes: "Pumpe läuft", contact: "Frau Meier" }) })
    await waitFor(() => expect(patches).toHaveLength(1))
    await act(async () => patches[0].reject(new NetworkError()))
    expect(getFieldSave("1", "contact")?.status).toBe("failed")

    const draft = notesState()!.draft!
    act(() => { void result.current.updateOperation("1", { notes: draft }) })
    await waitFor(() => expect(patches).toHaveLength(2))
    expect(patches[1].body).toEqual({ description: "Pumpe läuft", text_base: { description: "Keller unter Wasser" } })
    await act(async () => patches[1].resolve())

    expect(notesState()?.status).toBe("saved")
    // The other failed field is untouched — not resent behind the operator's back.
    expect(getFieldSave("1", "contact")).toMatchObject({ status: "failed", draft: "Frau Meier" })
  })

  // Sol review r3: the reload after a 409 waited for the board's cooldowns, and a drag flag left
  // on (its card unmounted mid-drag) held it for good.
  it("reloads after a conflict even while a drag flag is left on", async () => {
    const { result } = await renderLoaded()
    act(() => { void result.current.updateOperation("1", { notes: "Pumpe läuft" }) })
    await waitFor(() => expect(patches).toHaveLength(1))
    act(() => result.current.setBoardDragging(true))

    const loadsBefore = api.getBoardIncidents.mock.calls.length
    await act(async () => patches[0].reject(textConflict()))

    await waitFor(() => expect(api.getBoardIncidents.mock.calls.length).toBeGreaterThan(loadsBefore))
  })

  // Sol review r3: a note queued behind a slow PATCH went out after a sign-out and back in as the
  // same user – without its `text_base`, so it could overwrite a newer text.
  it("does not send a text queued before a sign-out and back in", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { result, rerender } = await renderLoaded()
    act(() => { void result.current.updateOperation("1", { location: "Hauptstrasse 9" }) })
    await waitFor(() => expect(patches).toHaveLength(1))
    act(() => { void result.current.updateOperation("1", { notes: "Pumpe läuft" }) })
    await pass(EDIT_DEBOUNCE_MS.text)

    authState.user = null
    authState.isAuthenticated = false
    rerender()
    authState.user = { id: "user-a" }
    authState.isAuthenticated = true
    rerender()
    await act(async () => patches[0].resolve())
    await pass(EDIT_DEBOUNCE_MS.text)

    expect(patches).toHaveLength(1)
  })

  // Sol review: the 409 of a card in the previous Ereignis discarded the next Ereignis's first load.
  it("a conflict from the previous Ereignis leaves the next Ereignis's first load alone", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { result, rerender } = await renderLoaded()
    act(() => { void result.current.updateOperation("1", { notes: "Pumpe läuft" }) })
    await waitFor(() => expect(patches).toHaveLength(1))

    const EVENT_B = "22222222-2222-2222-2222-222222222222"
    let answerB: (incidents: ApiIncident[]) => void = () => {}
    api.getBoardIncidents.mockImplementationOnce(() => new Promise<ApiIncident[]>((done) => (answerB = done)))
    eventState.selectedEvent = { id: EVENT_B }
    rerender()
    await waitFor(() => expect(api.getBoardIncidents).toHaveBeenLastCalledWith(EVENT_B))

    await act(async () => patches[0].reject(textConflict()))
    await act(async () => answerB([incident("2", { event_id: EVENT_B })]))

    await waitFor(() => expect(result.current.operations.map((op) => op.id)).toEqual(["2"]))
  })

  it("a user switch drops the previous operator's drafts and never sends their queued write", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { result, rerender } = await renderLoaded()

    // A failed draft…
    act(() => { void result.current.updateOperation("1", { contact: "Frau Meier" }) })
    await waitFor(() => expect(patches).toHaveLength(1))
    await act(async () => patches[0].reject(new NetworkError()))
    expect(getFieldSave("1", "contact")?.status).toBe("failed")

    // …and an edit still in the debounce when the session changes hands.
    act(() => { void result.current.updateOperation("1", { notes: "Text von A" }) })
    authState.user = { id: "user-b" }
    rerender()

    await waitFor(() => expect(getFieldSave("1", "contact")).toBeUndefined())
    expect(getFieldSave("1", "notes")).toBeUndefined()
    expect(unsavedFieldDrafts()).toEqual([])
    await pass(EDIT_DEBOUNCE_MS.text) // when the queued write would have gone out
    expect(patches).toHaveLength(1)
  })
})
