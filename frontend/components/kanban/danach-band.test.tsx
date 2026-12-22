import { describe, expect, it, vi } from "vitest"
import { screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { renderWithIntl } from "@/test-utils/render-with-intl"

const remove = vi.hoisted(() => vi.fn(async () => true))
vi.mock("@/lib/contexts/planned-context", () => ({
  usePlanned: () => ({
    plannedFor: () => [{ id: "plan-1", resource_type: "personnel", resource_id: "p-1", ready: false, position: 1 }],
    promote: vi.fn(),
    remove,
  }),
}))
vi.mock("@/lib/contexts/auth-context", () => ({ useAuth: () => ({ isEditor: true }) }))
vi.mock("@/lib/contexts/operations-context", () => ({
  useOperations: () => ({ personnel: [{ id: "p-1", name: "Meier Tim" }], vehicles: [], materials: [] }),
}))

import { DanachBand } from "@/components/kanban/danach-band"

describe("DanachBand", () => {
  it("asks before the ✕ gives up the place in the queue", async () => {
    renderWithIntl(<DanachBand holderId="op-1" />)
    const x = screen.getByRole("button", { name: "Vormerkung löschen: Meier Tim" })

    await userEvent.click(x)
    expect(screen.getByText("Vormerkung von Meier Tim löschen?")).toBeInTheDocument()
    await userEvent.click(screen.getByRole("button", { name: "Abbrechen" }))
    expect(remove).not.toHaveBeenCalled()

    await userEvent.click(x)
    await userEvent.click(screen.getByRole("button", { name: "Löschen" }))
    await waitFor(() => expect(remove).toHaveBeenCalledWith("plan-1"))
  })
})
