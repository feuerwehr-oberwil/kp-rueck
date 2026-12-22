import { act, renderHook } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Operation } from "@/lib/contexts/operations-context"

const transferAssignments = vi.hoisted(() => vi.fn())
const transferToAuftrag = vi.hoisted(() => vi.fn())
const getBoardIncidents = vi.hoisted(() => vi.fn())
const refreshOperations = vi.hoisted(() => vi.fn())
const operations = vi.hoisted(() => [] as Operation[])
const groups = vi.hoisted(() => [] as { id: string; stopIds: string[] }[])

vi.mock("@/lib/api-client", () => ({ apiClient: { transferAssignments, transferToAuftrag, getBoardIncidents } }))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))
vi.mock("next-intl", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next-intl")>()),
  useTranslations: () => (key: string) => key,
}))
vi.mock("@/lib/contexts/auth-context", () => ({ useAuth: () => ({ isEditor: true }) }))
vi.mock("@/lib/contexts/event-context", () => ({ useEvent: () => ({ selectedEvent: { id: "event-1" } }) }))
vi.mock("@/lib/contexts/operations-context", () => ({
  useOperations: () => ({
    operations,
    materials: [],
    changeStatusToTop: vi.fn(),
    removeMaterial: vi.fn(),
    formatLocation: (address: string) => address,
    refreshOperations,
  }),
}))
vi.mock("@/lib/contexts/groups-context", () => ({
  useGroups: () => ({
    groups,
    getGroupResources: () => ({ personnel: [], vehicles: [], materials: [] }),
    unassignResource: vi.fn(),
  }),
}))

import { useIncidentDialogs, type IncidentDialogsController } from "@/components/kanban/use-incident-dialogs"
import { makeOperation } from "@/test-utils/operation-fixtures"

const stop = makeOperation({ id: "incident-1", groupId: null, status: "incoming" })

beforeEach(() => {
  operations.splice(0, operations.length, stop)
  groups.splice(0, groups.length)
  transferAssignments.mockReset().mockResolvedValue(undefined)
  transferToAuftrag.mockReset().mockResolvedValue({ group_assignment_ids: [], released_assignment_ids: [] })
  getBoardIncidents.mockReset().mockResolvedValue([])
  refreshOperations.mockReset().mockResolvedValue(undefined)
})

describe("useIncidentDialogs", () => {
  it("opens the Auftrag's resources for a stop, even before its groupId arrived", () => {
    groups.push({ id: "g1", stopIds: ["incident-1"] })
    const { result } = renderHook(() => useIncidentDialogs())

    act(() => result.current.openAssignment("crew", "incident-1"))

    expect(result.current.assignmentOpen).toBe(true)
    expect(result.current.view.assignment).toMatchObject({ resourceType: "crew", routeGroupId: "g1" })
  })

  it("keeps an incident's own assignment, search included, and drops the route on close", () => {
    const { result } = renderHook(() => useIncidentDialogs())

    act(() => result.current.openAssignment("materials", "incident-1", "Tauchpumpe"))
    expect(result.current.view.assignment).toMatchObject({ operationId: "incident-1", routeGroupId: null, search: "Tauchpumpe" })

    act(() => result.current.view.closeAssignment())
    expect(result.current.assignmentOpen).toBe(false)
  })

  it("transfers, reloads the board and closes – one flow for card menu and detail", async () => {
    const { result } = renderHook(() => useIncidentDialogs())

    await act(() => result.current.openTransfer("incident-1"))
    expect(getBoardIncidents).toHaveBeenCalledWith("event-1")
    expect(result.current.view.transfer?.sourceId).toBe("incident-1")

    await act(() => result.current.view.runTransfer({ kind: "incident", id: "incident-2" }))
    expect(transferAssignments).toHaveBeenCalledWith("incident-1", "incident-2")
    expect(refreshOperations).toHaveBeenCalledOnce()
    expect(result.current.view.transfer).toBeNull()
  })

  it("transfers onto an Auftrag and reloads the board (its Aufträge with it)", async () => {
    const { result } = renderHook(() => useIncidentDialogs())

    await act(() => result.current.openTransfer("incident-1"))
    await act(() => result.current.view.runTransfer({ kind: "auftrag", id: "g1" }))

    expect(transferToAuftrag).toHaveBeenCalledWith("g1", "incident-1")
    expect(transferAssignments).not.toHaveBeenCalled()
    expect(refreshOperations).toHaveBeenCalledOnce()
    expect(result.current.view.transfer).toBeNull()
  })

  // Before the lazy dialogs are in, the loading window reads `asked` and cancels with it.
  it.each([
    ["an assignment", (dialogs: IncidentDialogsController) => dialogs.openAssignment("crew", "incident-1")],
    ["the Auftrag picker", (dialogs: IncidentDialogsController) => dialogs.openAuftragPicker("incident-1")],
    ["a transfer", (dialogs: IncidentDialogsController) => dialogs.openTransfer("incident-1")],
    ["a status gate", (dialogs: IncidentDialogsController) => dialogs.statusWorkflow.requestStatusChange("incident-1", "enroute")],
    ["the Funkdurchsage", (dialogs: IncidentDialogsController) => dialogs.statusWorkflow.openDisponiert("incident-1")],
  ])("says that %s is asked for, and cancels it", async (_, open) => {
    const { result } = renderHook(() => useIncidentDialogs())
    const askedFor = () => result.current.asked.filter(([asked]) => asked)
    expect(askedFor()).toEqual([])

    await act(async () => open(result.current))
    expect(askedFor()).toHaveLength(1)
    act(() => askedFor()[0][1]())
    expect(askedFor()).toEqual([])
  })

  it("opens no assignment dialog for a closed Einsatz – not through its Auftrag either", () => {
    operations.splice(0, operations.length, { ...stop, status: "complete" })
    groups.push({ id: "g1", stopIds: ["incident-1"] })
    const { result } = renderHook(() => useIncidentDialogs())

    act(() => result.current.openAssignment("crew", "incident-1"))

    expect(result.current.assignmentOpen).toBe(false)
  })
})
