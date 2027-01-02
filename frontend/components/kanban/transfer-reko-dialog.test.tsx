import { beforeEach, describe, expect, it, vi } from "vitest"
import { screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { renderWithIntl } from "@/test-utils/render-with-intl"
import type { Person } from "@/lib/contexts/personnel-context"

const state = vi.hoisted(() => ({ personnel: [] as Person[], notCheckedIn: [] as Person[], operations: [] as unknown[] }))
const toastSuccess = vi.hoisted(() => vi.fn())
const assignSpecialFunction = vi.hoisted(() => vi.fn())
const unassignSpecialFunction = vi.hoisted(() => vi.fn())
const getAvailableRekoPersonnel = vi.hoisted(() => vi.fn())
const assignRekoPersonnel = vi.hoisted(() => vi.fn())
const transferRekoAssignments = vi.hoisted(() => vi.fn())
const refreshOperations = vi.hoisted(() => vi.fn())

vi.mock("@/lib/contexts/event-context", () => ({
  useEvent: () => ({ selectedEvent: { id: "event-1" } }),
}))

vi.mock("@/lib/contexts/operations-context", () => ({
  useOperations: () => ({ personnel: state.personnel, notCheckedIn: state.notCheckedIn, operations: state.operations, refreshOperations, formatLocation: (address: string) => address }),
}))
vi.mock("@/lib/contexts/groups-context", () => ({ useGroups: () => ({ groups: [] }) }))

vi.mock("@/lib/api-client", () => ({
  ApiError: { isConflictError: () => false },
  apiClient: {
    assignSpecialFunction,
    unassignSpecialFunction,
    getAvailableRekoPersonnel,
    assignRekoPersonnel,
    transferRekoAssignments,
  },
}))

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: toastSuccess } }))

import { TransferRekoDialog } from "@/components/kanban/transfer-reko-dialog"
import { AssignRekoDialog } from "@/components/incidents/assign-reko-dialog"

const person = (id: string, name: string, isReko: boolean): Person => ({
  id,
  name,
  role: "AdF",
  status: "available",
  roleSortOrder: 0,
  isReko,
})

const source = person("source", "Reko Quelle", true)
const existingTarget = person("target", "Reko Ziel", true)
const checkedInCandidate = person("candidate", "Neue Reko", false)

beforeEach(() => {
  state.personnel = [source, checkedInCandidate]
  state.operations = []
  state.notCheckedIn = []
  toastSuccess.mockReset()
  assignSpecialFunction.mockReset().mockResolvedValue({})
  unassignSpecialFunction.mockReset().mockResolvedValue(undefined)
  getAvailableRekoPersonnel.mockReset().mockResolvedValue({ personnel: [], currently_assigned_id: null })
  assignRekoPersonnel.mockReset().mockResolvedValue(undefined)
  transferRekoAssignments.mockReset().mockResolvedValue({ transferred_count: 1, incident_ids: ["incident-1"] })
  refreshOperations.mockReset().mockResolvedValue(undefined)
})

describe("TransferRekoDialog", () => {
  it("marks a checked-in person as event Reko and hands over in one request", async () => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()
    const onTransferred = vi.fn()

    renderWithIntl(
      <TransferRekoDialog
        open
        onOpenChange={onOpenChange}
        fromPerson={source}
        rekoPersonnel={[source]}
        onTransferred={onTransferred}
      />,
    )

    expect(screen.getByText("Keine anderen Reko-Personen verfügbar")).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Person als Reko markieren" }))
    await user.click(screen.getByRole("radio", { name: /Neue Reko/ }))
    await user.click(screen.getByRole("button", { name: "Übernehmen" }))

    await waitFor(() => expect(transferRekoAssignments).toHaveBeenCalledTimes(1))
    expect(assignSpecialFunction).not.toHaveBeenCalled()
    expect(transferRekoAssignments).toHaveBeenCalledWith("source", "candidate", "event-1", { markAsReko: true, checkIn: false })
    expect(onTransferred).toHaveBeenCalledOnce()
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it("offers marking a non-Reko person even when an existing Reko target is available", () => {
    renderWithIntl(
      <TransferRekoDialog
        open
        onOpenChange={vi.fn()}
        fromPerson={source}
        rekoPersonnel={[source, existingTarget]}
        onTransferred={vi.fn()}
      />,
    )

    expect(screen.getByRole("radio", { name: /Reko Ziel/ })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Person als Reko markieren" })).toBeInTheDocument()
  })

  // #6 (19.11.2026): a candidate's tile says where they are and what else they hold, like the
  // Fahrer picker – and stays choosable.
  it("shows a candidate's Einsatz and roles on the one tile line, as a single choice", async () => {
    const user = userEvent.setup()
    state.personnel = [source, { ...checkedInCandidate, isMagazin: true }]
    state.operations = [{ id: "op-1", number: 7, location: "Hauptstrasse 5", locationDisplay: "Hauptstrasse 5", crew: [{ personnelId: "candidate" }] }]
    renderWithIntl(
      <TransferRekoDialog open onOpenChange={vi.fn()} fromPerson={source} rekoPersonnel={[source]} onTransferred={vi.fn()} />,
    )

    await user.click(screen.getByRole("button", { name: "Person als Reko markieren" }))
    const tile = screen.getByRole("radio", { name: /Neue Reko/ })
    expect(tile).toHaveTextContent("7 · Hauptstrasse 5")
    expect(tile).toHaveTextContent("Magazin")
    expect(screen.getByRole("radiogroup", { name: "Person als Reko markieren" })).toContainElement(tile)
    await user.click(tile)
    expect(tile).toHaveAttribute("aria-checked", "true")
  })

  it("preserves direct transfer to an existing Reko target", async () => {
    const user = userEvent.setup()

    renderWithIntl(
      <TransferRekoDialog
        open
        onOpenChange={vi.fn()}
        fromPerson={source}
        rekoPersonnel={[source, existingTarget]}
        onTransferred={vi.fn()}
      />,
    )

    await user.click(screen.getByRole("radio", { name: /Reko Ziel/ }))
    await user.click(screen.getByRole("button", { name: "Übernehmen" }))

    await waitFor(() => expect(transferRekoAssignments).toHaveBeenCalledWith("source", "target", "event-1", { checkIn: false }))
    expect(assignSpecialFunction).not.toHaveBeenCalled()
  })

  it("checks in, marks and hands over to somebody from «Nicht eingecheckt» in one request", async () => {
    const user = userEvent.setup()
    state.notCheckedIn = [{ ...person("home", "Daheim Dora", false), notCheckedIn: true }]
    renderWithIntl(
      <TransferRekoDialog open onOpenChange={vi.fn()} fromPerson={source} rekoPersonnel={[source]} onTransferred={vi.fn()} />,
    )

    await user.click(screen.getByRole("button", { name: "Person als Reko markieren" }))
    await user.click(screen.getByRole("radio", { name: /Daheim Dora/ }))
    await user.click(screen.getByRole("button", { name: "Übernehmen" }))

    await waitFor(() =>
      expect(transferRekoAssignments).toHaveBeenCalledWith("source", "home", "event-1", { markAsReko: true, checkIn: true }),
    )
    expect(toastSuccess).toHaveBeenCalledWith("Daheim Dora eingecheckt und zugewiesen")
  })

  it("lists a checked-out Reko holder once, last, finds them by search and checks them in with the handover", async () => {
    const user = userEvent.setup()
    state.notCheckedIn = [
      { ...person("gone", "Reko Weg", true), notCheckedIn: true },
      { ...person("home", "Daheim Dora", false), notCheckedIn: true },
    ]
    renderWithIntl(
      <TransferRekoDialog open onOpenChange={vi.fn()} fromPerson={source} rekoPersonnel={[source, existingTarget]} onTransferred={vi.fn()} />,
    )

    expect(screen.getAllByRole("radio").map((tile) => tile.textContent)).toEqual([
      expect.stringContaining("Reko Ziel"),
      expect.stringContaining("Reko Weg"),
    ])
    expect(screen.getByText("Nicht eingecheckt · 1")).toBeInTheDocument()
    await user.type(screen.getByPlaceholderText("Person suchen …"), "weg")
    expect(screen.getAllByRole("radio")).toHaveLength(1)
    await user.click(screen.getByRole("radio", { name: /Reko Weg/ }))
    await user.click(screen.getByRole("button", { name: "Übernehmen" }))
    await waitFor(() =>
      expect(transferRekoAssignments).toHaveBeenCalledWith("source", "gone", "event-1", { checkIn: true }),
    )

    // Under «Person als Reko markieren» they do not stand a second time.
    await user.click(screen.getByRole("button", { name: "Person als Reko markieren" }))
    expect(screen.queryByRole("radio", { name: /Reko Weg/ })).not.toBeInTheDocument()
    expect(screen.getByRole("radio", { name: /Daheim Dora/ })).toBeInTheDocument()
  })

  it("reports no success and writes nothing else when the handover fails", async () => {
    const user = userEvent.setup()
    const onTransferred = vi.fn()
    const onOpenChange = vi.fn()
    state.notCheckedIn = [{ ...person("home", "Daheim Dora", false), notCheckedIn: true }]
    transferRekoAssignments.mockRejectedValueOnce(new Error("transfer failed"))

    renderWithIntl(
      <TransferRekoDialog open onOpenChange={onOpenChange} fromPerson={source} rekoPersonnel={[source]} onTransferred={onTransferred} />,
    )

    await user.click(screen.getByRole("button", { name: "Person als Reko markieren" }))
    await user.click(screen.getByRole("radio", { name: /Daheim Dora/ }))
    await user.click(screen.getByRole("button", { name: "Übernehmen" }))

    await waitFor(() => expect(transferRekoAssignments).toHaveBeenCalledOnce())
    expect(assignSpecialFunction).not.toHaveBeenCalled()
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(onTransferred).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
  })
})

const rekoRow = (personnel_id: string, name: string, open_count = 0) => ({
  personnel_id,
  name,
  role: "Wm",
  assignment_count: open_count,
  open_count,
  done_count: 0,
  open_assignments: [],
  distance_m: null,
  distance_source: null,
})

describe("AssignRekoDialog", () => {
  // The Reko already on the Einsatz is the ticked tile; «Übernehmen» on it keeps it –
  // the status gate's way forward – and writes nothing.
  it("keeps the current Reko on «Übernehmen» and assigns another only once ticked", async () => {
    const user = userEvent.setup()
    const onAssigned = vi.fn()
    state.personnel = [person("current", "Reko Jetzt", true), person("other", "Reko Anders", true)]
    getAvailableRekoPersonnel.mockResolvedValue({
      personnel: [rekoRow("current", "Reko Jetzt", 1), rekoRow("other", "Reko Anders")],
      currently_assigned_id: "current",
    })

    renderWithIntl(
      <AssignRekoDialog open onOpenChange={vi.fn()} incidentId="incident-1" incidentTitle="Hauptstrasse 1" onAssigned={onAssigned} />,
    )

    const current = await screen.findByRole("radio", { name: /Reko Jetzt/ })
    expect(current).toHaveAttribute("aria-checked", "true")
    expect(current).toHaveTextContent("aktuell")
    await user.click(screen.getByRole("button", { name: "Übernehmen" }))
    expect(onAssigned).toHaveBeenCalledOnce()
    expect(assignRekoPersonnel).not.toHaveBeenCalled()

    await user.click(screen.getByRole("radio", { name: /Reko Anders/ }))
    await user.click(screen.getByRole("button", { name: "Übernehmen" }))
    await waitFor(() => expect(assignRekoPersonnel).toHaveBeenCalledWith("incident-1", "other", { checkIn: false }))
  })

  it("lists a Reko person who is not checked in under «Nicht eingecheckt», and the pick checks them in", async () => {
    const user = userEvent.setup()
    state.personnel = [person("here", "Reko Hier", true)]
    state.notCheckedIn = [{ ...person("gone", "Reko Weg", true), notCheckedIn: true }]
    getAvailableRekoPersonnel.mockResolvedValue({
      personnel: [rekoRow("gone", "Reko Weg"), rekoRow("here", "Reko Hier", 1)],
      currently_assigned_id: null,
    })

    renderWithIntl(<AssignRekoDialog open onOpenChange={vi.fn()} incidentId="incident-1" incidentTitle="Hauptstrasse 1" />)

    const tiles = await screen.findAllByRole("radio")
    expect(tiles.map((tile) => tile.textContent?.includes("wird eingecheckt"))).toEqual([false, true])
    expect(screen.getByText("Nicht eingecheckt · 1")).toBeInTheDocument()
    await user.click(screen.getByRole("radio", { name: /Reko Weg/ }))
    await user.click(screen.getByRole("button", { name: "Übernehmen" }))

    await waitFor(() => expect(assignRekoPersonnel).toHaveBeenCalledWith("incident-1", "gone", { checkIn: true }))
    expect(toastSuccess).toHaveBeenCalledWith("Reko Weg eingecheckt und zugewiesen")
  })

  // Who holds Reko comes from the board's functions alone, for the Reko list and for the
  // candidates: a function given or taken while the dialog is open moves the person over.
  it("follows a function change while it is open: nobody stands twice, nobody disappears", async () => {
    const user = userEvent.setup()
    state.personnel = [person("a", "Reko Alt", true), person("b", "Noch Keine", false)]
    getAvailableRekoPersonnel.mockResolvedValue({ personnel: [rekoRow("a", "Reko Alt")], currently_assigned_id: null })
    const onOpenChange = vi.fn()
    const dialog = () => (
      <AssignRekoDialog open onOpenChange={onOpenChange} incidentId="incident-1" incidentTitle="Hauptstrasse 1" />
    )
    const { rerender } = renderWithIntl(dialog())
    await user.click(await screen.findByRole("radio", { name: /Reko Alt/ }))

    state.personnel = [person("a", "Reko Alt", false), person("b", "Noch Keine", true)]
    rerender(dialog())

    expect(screen.getAllByRole("radio").map((tile) => tile.textContent)).toEqual([expect.stringContaining("Noch Keine")])
    // The tick went with the person it stood for.
    await user.click(screen.getByRole("button", { name: "Übernehmen" }))
    expect(screen.getByText("Keine Person gewählt.")).toBeInTheDocument()
    expect(assignRekoPersonnel).not.toHaveBeenCalled()
    await user.click(screen.getByRole("button", { name: "Person als Reko markieren" }))
    expect(screen.getAllByRole("radio").map((tile) => tile.textContent)).toEqual([expect.stringContaining("Reko Alt")])
  })

  it("checks the current Reko in when the operator picks them, not when the dialog only opened on them", async () => {
    const user = userEvent.setup()
    const onAssigned = vi.fn()
    state.personnel = []
    state.notCheckedIn = [{ ...person("current", "Reko Jetzt", true), notCheckedIn: true }]
    getAvailableRekoPersonnel.mockResolvedValue({ personnel: [rekoRow("current", "Reko Jetzt", 1)], currently_assigned_id: "current" })
    const dialog = <AssignRekoDialog open onOpenChange={vi.fn()} incidentId="incident-1" incidentTitle="Hauptstrasse 1" onAssigned={onAssigned} />
    renderWithIntl(dialog)

    const current = await screen.findByRole("radio", { name: /Reko Jetzt/ })
    await user.click(screen.getByRole("button", { name: "Übernehmen" }))
    expect(onAssigned).toHaveBeenCalledOnce()
    expect(assignRekoPersonnel).not.toHaveBeenCalled()

    await user.click(current)
    expect(current).toHaveAttribute("aria-checked", "true")
    await user.click(screen.getByRole("button", { name: "Übernehmen" }))
    await waitFor(() => expect(assignRekoPersonnel).toHaveBeenCalledWith("incident-1", "current", { checkIn: true }))
    expect(toastSuccess).toHaveBeenCalledWith("Reko Jetzt eingecheckt und zugewiesen")
  })

  it("finds a Reko person who is not checked in by their tag", async () => {
    const user = userEvent.setup()
    state.personnel = [person("here", "Reko Hier", true)]
    state.notCheckedIn = [{ ...person("gone", "Reko Weg", true), tags: ["Atemschutz"], notCheckedIn: true }]
    getAvailableRekoPersonnel.mockResolvedValue({
      personnel: [rekoRow("gone", "Reko Weg"), rekoRow("here", "Reko Hier")],
      currently_assigned_id: null,
    })
    renderWithIntl(<AssignRekoDialog open onOpenChange={vi.fn()} incidentId="incident-1" incidentTitle="Hauptstrasse 1" />)

    await screen.findByRole("radio", { name: /Reko Weg/ })
    await user.type(screen.getByPlaceholderText("Person suchen …"), "Atemschutz")
    expect(screen.getAllByRole("radio").map((tile) => tile.textContent)).toEqual([expect.stringContaining("Reko Weg")])
  })

  it("marks, checks in and assigns in one request, and a refusal reports no success", async () => {
    const user = userEvent.setup()
    const onAssigned = vi.fn()
    state.notCheckedIn = [{ ...person("home", "Daheim Dora", false), notCheckedIn: true }]
    assignRekoPersonnel.mockRejectedValueOnce(new Error("assignment failed"))

    renderWithIntl(
      <AssignRekoDialog open onOpenChange={vi.fn()} incidentId="incident-1" incidentTitle="Hauptstrasse 1" onAssigned={onAssigned} />,
    )

    await user.click(await screen.findByRole("button", { name: "Person als Reko markieren" }))
    await user.click(screen.getByRole("radio", { name: /Daheim Dora/ }))
    await user.click(screen.getByRole("button", { name: "Übernehmen" }))

    await waitFor(() =>
      expect(assignRekoPersonnel).toHaveBeenCalledWith("incident-1", "home", { markAsReko: true, checkIn: true }),
    )
    expect(assignSpecialFunction).not.toHaveBeenCalled()
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(onAssigned).not.toHaveBeenCalled()
  })
})
