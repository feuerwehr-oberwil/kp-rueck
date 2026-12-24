import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { renderWithIntl } from "@/test-utils/render-with-intl"

const remove = vi.hoisted(() => vi.fn(async () => true))
const planned = vi.hoisted(() => ({ gone: false }))
vi.mock("@/lib/contexts/planned-context", () => ({
  usePlanned: () => ({
    plannedFor: () => planned.gone ? [] : [{ id: "plan-1", resource_type: "personnel", resource_id: "p-1", ready: false, position: 1 }],
    promote: vi.fn(),
    remove,
  }),
}))
vi.mock("@/lib/contexts/auth-context", () => ({ useAuth: () => ({ isEditor: true }) }))
vi.mock("@/lib/contexts/operations-context", () => ({
  useOperations: () => ({ personnel: [{ id: "p-1", name: "Meier Tim" }], vehicles: [], materials: [] }),
}))

import { DanachBand } from "@/components/kanban/danach-band"

// The list is back before each test: the test below empties it (`planned.gone`), and a second
// run in the same module would start on an empty band.
beforeEach(() => {
  planned.gone = false
})

describe("DanachBand", () => {
  it("asks before the ✕ gives up the place in the queue", async () => {
    const list = () => <div data-testid="list" data-focus-home tabIndex={-1}><DanachBand holderId="op-1" /></div>
    const view = renderWithIntl(list())
    // As in the app: the list is read again before the answer comes back.
    remove.mockImplementation(async () => {
      planned.gone = true
      act(() => view.rerender(list()))
      return true
    })
    const x = screen.getByRole("button", { name: "Vormerkung löschen: Meier Tim" })

    await userEvent.click(x)
    expect(screen.getByText("Vormerkung von Meier Tim löschen?")).toBeInTheDocument()
    await userEvent.click(screen.getByRole("button", { name: "Abbrechen" }))
    expect(remove).not.toHaveBeenCalled()

    await userEvent.click(x)
    await userEvent.click(screen.getByRole("button", { name: "Löschen" }))
    expect(remove).toHaveBeenCalledWith("plan-1")
    // The band went with its ✕ and the question: the focus stays in the list around it.
    await waitFor(() => expect(screen.getByTestId("list")).toHaveFocus())
  })
})
