import { act, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { IncidentStatusWorkflowDialogs } from "@/components/kanban/incident-status/incident-status-dialogs"
import {
  useIncidentStatusWorkflow,
  type IncidentStatusWorkflowController,
} from "@/components/kanban/incident-status/use-incident-status-workflow"
import type { Operation, OperationStatus } from "@/lib/contexts/operations-context"
import type { GroupResources, IncidentGroup } from "@/lib/types/groups"
import { renderWithIntl } from "@/test-utils/render-with-intl"
import { crewMember, makeOperation } from "@/test-utils/operation-fixtures"
import { withAuftragResources } from "@/lib/contexts/operations/reconcile"

/**
 * «Abschliessen & nächsten Stopp» (hunt follow-up 25.11.): the completion is written first. Only
 * once the server took it is the stop's material booked and the next stop started; a refused
 * completion books nothing and starts nothing.
 */

// The crew's rapport sent the stop's own pump back to the Magazin: the gate needs no click.
const applyRapportMaterialDecisions = vi.hoisted(() => vi.fn(async () => ({ applied: true })))
const pumpe = { assignment_id: "a-pumpe", material_id: "pumpe", name: "Pumpe", location: null, used: true, answered: true }
const rapport = { returned: [pumpe], left_on_site: [] as object[], rapport_by: "Muster Hans", rapport_submitted_at: null, rapport_is_draft: false }
const getRapportMaterialReturn = vi.hoisted(() => vi.fn())
vi.mock("@/lib/api-client", () => ({
  apiClient: {
    getRapportMaterialReturn,
    applyRapportMaterialDecisions,
  },
}))
const toastError = vi.hoisted(() => vi.fn())
const toastWarning = vi.hoisted(() => vi.fn())
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: toastError, warning: toastWarning }) }))
// The gate's neighbours need the board's contexts; this file is about the completion gate.
vi.mock("@/components/kanban/disponiert-transition-dialog", () => ({ DisponierTransitionDialog: () => null }))
vi.mock("@/components/incidents/assign-reko-dialog", () => ({ AssignRekoDialog: () => null }))

// The route's squad with its Geräte: its next stop goes out without the dispatch gate. Stop 1
// does not close the route, so the Schlauch is not asked about.
const squad: GroupResources = {
  personnel: [{ assignmentId: "sq-p", resourceId: "p-squad", name: "Roth Til" }],
  vehicles: [{ assignmentId: "sq-v", resourceId: "v-squad", name: "TLF" }],
  materials: [{ assignmentId: "sq-m", resourceId: "m-squad", name: "Schlauch" }],
}

function stop(id: string, index: number, status: OperationStatus, overrides: Partial<Operation> = {}): Operation {
  return makeOperation({
    id,
    location: `Hauptstrasse ${index + 1}`,
    locationDisplay: `Hauptstrasse ${index + 1}`,
    dispatchTime: new Date("2026-11-25T18:00:00Z"),
    status,
    groupId: "g1",
    groupPosition: index,
    ...overrides,
  })
}

const at = new Date("2026-11-25T18:00:00Z")
const route: IncidentGroup = {
  id: "g1", eventId: "e1", name: "Auftrag 1", color: null, notes: null, position: 0, createdAt: at, updatedAt: at,
  createdBy: null, stopIds: ["stop-1", "stop-2"], assignments: [], progress: { total: 2, done: 0 }, lastAnnounced: null,
}

/** The gate for stop 1 of two, with its own pump; the completion write is held open until `settle`. */
function renderRoute() {
  let settle: (ok: boolean) => void = () => {}
  const changeStatusToTop = vi.fn((_id: string, status: OperationStatus) =>
    status === "complete" ? new Promise<boolean>((resolve) => { settle = resolve }) : Promise.resolve(true),
  )
  const removeMaterial = vi.fn()
  const ref: { controller: IncidentStatusWorkflowController | null } = { controller: null }
  const board = withAuftragResources(
    [stop("stop-1", 0, "returning", { crew: [crewMember("AdF Eins")], materials: ["pumpe"] }), stop("stop-2", 1, "incoming")],
    [route],
    new Map([["g1", squad]]),
  )

  function Harness() {
    const controller = useIncidentStatusWorkflow({
      operations: board,
      materials: [],
      groups: [route],
      changeStatusToTop,
      removeMaterial,
      unassignGroupResource: vi.fn(),
    })
    ref.controller = controller
    return (
      <IncidentStatusWorkflowDialogs
        controller={controller}
        printerEnabled={false}
        funkrufname=""
        diveraEnabled={false}
        onOpenAssignment={vi.fn()}
        onToggleZuFuss={vi.fn()}
        onSendDivera={vi.fn()}
        onRefresh={vi.fn()}
      />
    )
  }

  renderWithIntl(<Harness />)
  act(() => ref.controller!.requestCompletion("stop-1"))
  return { changeStatusToTop, removeMaterial, settle: (ok: boolean) => settle(ok) }
}

/** Presses «Abschliessen & nächsten Stopp» for the stop the gate offers: while the completion
 *  is unanswered, it is the only thing written. */
async function pressCompleteAndNext({ changeStatusToTop, removeMaterial }: ReturnType<typeof renderRoute>) {
  expect(screen.getByText("Weiter zu: Hauptstrasse 2")).toBeInTheDocument()
  await userEvent.setup().click(await screen.findByRole("button", { name: "Abschliessen & nächsten Stopp auf «Im Einsatz»" }))
  expect(changeStatusToTop).toHaveBeenCalledExactlyOnceWith("stop-1", "complete")
  expect(removeMaterial).not.toHaveBeenCalled()
  expect(applyRapportMaterialDecisions).not.toHaveBeenCalled()
}

beforeEach(() => {
  applyRapportMaterialDecisions.mockClear()
  getRapportMaterialReturn.mockReset().mockResolvedValue(rapport)
})

describe("«Abschliessen & nächsten Stopp»", () => {
  it("books the material and starts the next stop once the completion landed", async () => {
    const gate = renderRoute()
    await pressCompleteAndNext(gate)

    await act(async () => gate.settle(true))
    await waitFor(() => expect(gate.changeStatusToTop).toHaveBeenLastCalledWith("stop-2", "active"))
    expect(gate.removeMaterial).toHaveBeenCalledExactlyOnceWith("stop-1", "pumpe")
    expect(applyRapportMaterialDecisions).toHaveBeenCalledWith("stop-1", [{ material_id: "pumpe", left_on_site: false }])
  })

  it("names the units when their answer did not reach the rapport, and sends it again", async () => {
    applyRapportMaterialDecisions.mockRejectedValueOnce(new Error("offline"))
    const gate = renderRoute()
    await pressCompleteAndNext(gate)
    await act(async () => gate.settle(true))

    await waitFor(() => expect(toastError).toHaveBeenCalledOnce())
    const [, options] = toastError.mock.calls[0] as [string, { description: string; action: { onClick: () => void } }]
    expect(options.description).toMatch(/pumpe/i)
    options.action.onClick()
    await waitFor(() => expect(applyRapportMaterialDecisions).toHaveBeenCalledTimes(2))
    expect(applyRapportMaterialDecisions).toHaveBeenLastCalledWith("stop-1", [{ material_id: "pumpe", left_on_site: false }])
  })

  it("leaves an answer somebody gave before the second try", async () => {
    applyRapportMaterialDecisions.mockRejectedValueOnce(new Error("offline"))
    toastError.mockClear()
    const gate = renderRoute()
    await pressCompleteAndNext(gate)
    await act(async () => gate.settle(true))
    await waitFor(() => expect(toastError).toHaveBeenCalledOnce())

    getRapportMaterialReturn.mockResolvedValue({ ...rapport, returned: [], left_on_site: [pumpe] })
    const [, options] = toastError.mock.calls[0] as [string, { action: { onClick: () => void } }]
    options.action.onClick()
    await waitFor(() => expect(toastWarning).toHaveBeenCalledOnce())
    expect(applyRapportMaterialDecisions).toHaveBeenCalledOnce()
  })

  it("books nothing and starts nothing when the completion was refused", async () => {
    const gate = renderRoute()
    await pressCompleteAndNext(gate)

    await act(async () => gate.settle(false))
    await act(async () => {})
    expect(gate.changeStatusToTop).toHaveBeenCalledTimes(1)
    expect(gate.removeMaterial).not.toHaveBeenCalled()
    expect(applyRapportMaterialDecisions).not.toHaveBeenCalled()
  })
})
