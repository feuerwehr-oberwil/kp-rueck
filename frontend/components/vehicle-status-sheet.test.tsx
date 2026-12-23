/**
 * The footer «Fahrzeuge» sheet: one request for the whole fleet, the last data
 * shown at once on the next opening, and every Einsatz/Auftrag a vehicle serves.
 */
import { describe, expect, it, vi, beforeEach } from "vitest"
import { screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { renderWithIntl } from "@/test-utils/render-with-intl"
import type { ApiVehicleStatus } from "@/lib/api-client"

const api = vi.hoisted(() => ({
  getVehicleStatuses: vi.fn(),
  getEventSpecialFunctions: vi.fn(async () => []),
  updateVehicle: vi.fn(async () => ({})),
}))
const push = vi.hoisted(() => vi.fn())
vi.mock("@/lib/api-client", () => ({ apiClient: api }))
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }))
vi.mock("@/lib/contexts/operations-context", () => ({
  useOperations: () => ({ personnel: [], operations: [], removeCrew: vi.fn() }),
}))
vi.mock("@/components/ui/use-mobile", () => ({ useIsMobile: () => false }))
vi.mock("./driver-assignment-dialog", () => ({
  DriverAssignmentDialog: ({ open, vehicleName }: { open: boolean; vehicleName: string }) =>
    open ? <div>Fahrer-Dialog für {vehicleName}</div> : null,
}))

import { VehicleStatusSheet } from "./vehicle-status-sheet"

function vehicle(overrides: Partial<ApiVehicleStatus> = {}): ApiVehicleStatus {
  return {
    id: "v1", name: "TLF", type: "TLF", status: "available", out_of_service: false, out_of_service_since: null,
    radio_call_sign: "Omega 1", driver_id: null, driver_name: null, driver_assigned_at: null, deployments: [],
    ...overrides,
  }
}

function deployment(incidentId: string, label: string, minutes: number) {
  return {
    kind: "einsatz" as const, incident_id: incidentId, title: label, location_address: label, location_display: label,
    status: "active", assigned_at: "2026-11-19T09:00:00Z", duration_minutes: minutes,
  }
}

beforeEach(() => {
  api.getVehicleStatuses.mockReset()
  push.mockReset()
})

let cacheRuns = 0

describe("VehicleStatusSheet", () => {
  it("loads the fleet in one request and opens on the last data without a loading line", async () => {
    // The sheet keeps the last fleet per Ereignis for the life of the page: an Ereignis of its
    // own for each run, so the first mount is a first load also when the test runs again.
    const eventId = `e-cache-${++cacheRuns}`
    api.getVehicleStatuses.mockResolvedValue([vehicle()])
    const first = renderWithIntl(<VehicleStatusSheet open onOpenChange={() => {}} eventId={eventId} />)
    expect(screen.getByText("Fahrzeuge werden geladen …")).toBeInTheDocument()
    expect(await screen.findByText("TLF")).toBeInTheDocument()
    expect(api.getVehicleStatuses).toHaveBeenCalledTimes(1)
    expect(api.getVehicleStatuses).toHaveBeenCalledWith(eventId)
    first.unmount()

    // Reopened (a fresh mount): the TLF is there before the refresh answers.
    api.getVehicleStatuses.mockReturnValue(new Promise(() => {}))
    renderWithIntl(<VehicleStatusSheet open onOpenChange={() => {}} eventId={eventId} />)
    expect(screen.getByText("TLF")).toBeInTheDocument()
    expect(screen.queryByText("Fahrzeuge werden geladen …")).not.toBeInTheDocument()
    await waitFor(() => expect(api.getVehicleStatuses).toHaveBeenCalledTimes(2))
  })

  it("lists every Auftrag and Einsatz the server names for a vehicle, each opening its own card", async () => {
    // The endpoint is the one source (Sol review S4): Aufträge first, then the Einsätze.
    api.getVehicleStatuses.mockResolvedValue([vehicle({
      deployments: [
        {
          kind: "auftrag", group_id: "g1", name: "Nord", color: null, incident_id: "stop-1",
          assigned_at: "2026-11-19T09:00:00Z", duration_minutes: 90,
        },
        deployment("i-old", "Hauptstrasse 1", 40),
        deployment("i-new", "Blumenweg 21", 5),
      ],
    })])
    renderWithIntl(<VehicleStatusSheet open onOpenChange={() => {}} eventId="e-multi" />)

    const links = await screen.findAllByRole("button", { name: /Auftrag «Nord»|Hauptstrasse 1|Blumenweg 21/ })
    expect(links.map((link) => link.textContent)).toEqual(["Auftrag «Nord»", "Hauptstrasse 1", "Blumenweg 21"])
    // The clock follows the oldest Einsatz.
    expect(screen.getByText("40'")).toBeInTheDocument()

    await userEvent.click(screen.getByRole("button", { name: /Blumenweg 21/ }))
    expect(push).toHaveBeenCalledWith("/?highlight=i-new&detail=1&tab=overview&section=resources")
    await userEvent.click(screen.getByRole("button", { name: "Auftrag «Nord»" }))
    // An Auftrag's stop opens at its top: the route, not the stop, holds the vehicle.
    expect(push).toHaveBeenLastCalledWith("/?highlight=stop-1&detail=1&tab=overview")
  })

  it("shows a vehicle that only drives an Auftrag as bound, not «Frei»", async () => {
    api.getVehicleStatuses.mockResolvedValue([vehicle({
      deployments: [{
        kind: "auftrag", group_id: "g1", name: "Nord", color: "#336699", incident_id: null,
        assigned_at: "2026-11-19T09:00:00Z", duration_minutes: 5,
      }],
    })])
    renderWithIntl(<VehicleStatusSheet open onOpenChange={() => {}} eventId="e-route-only" />)

    expect(await screen.findByRole("button", { name: "Auftrag «Nord»" })).toBeDisabled()
    expect(screen.queryByText("Frei")).not.toBeInTheDocument()
  })

  it("lets a focused deployment link answer Enter after the arrows picked its row", async () => {
    api.getVehicleStatuses.mockResolvedValue([vehicle({
      deployments: [deployment("i-old", "Hauptstrasse 1", 40), deployment("i-new", "Blumenweg 21", 5)],
    })])
    const user = userEvent.setup()
    renderWithIntl(<VehicleStatusSheet open onOpenChange={() => {}} eventId="e-keys" />)

    const second = await screen.findByRole("button", { name: /Blumenweg 21/ })
    await user.keyboard("{ArrowDown}")
    second.focus()
    await user.keyboard("{Enter}")

    expect(push).toHaveBeenCalledTimes(1)
    expect(push).toHaveBeenCalledWith("/?highlight=i-new&detail=1&tab=overview&section=resources")
  })

  it("moves the focus onto the row the arrows pick, and Enter there opens its first place", async () => {
    api.getVehicleStatuses.mockResolvedValue([vehicle({
      deployments: [deployment("i-old", "Hauptstrasse 1", 40), deployment("i-new", "Blumenweg 21", 5)],
    })])
    const user = userEvent.setup()
    renderWithIntl(<VehicleStatusSheet open onOpenChange={() => {}} eventId="e-keys-header" />)

    await screen.findByRole("button", { name: /Blumenweg 21/ })
    screen.getByRole("button", { name: /Aktualisieren/ }).focus()
    await user.keyboard("{ArrowDown}")
    expect(document.activeElement?.getAttribute("data-fleet-row")).toBe("0")
    await user.keyboard("{Enter}")

    expect(push).toHaveBeenCalledWith("/?highlight=i-old&detail=1&tab=overview&section=resources")
  })

  it("leaves Enter on a focused control outside the list to it («Aktualisieren», the phone's ✕)", async () => {
    api.getVehicleStatuses.mockResolvedValue([vehicle({ deployments: [deployment("i-old", "Hauptstrasse 1", 40)] })])
    const user = userEvent.setup()
    renderWithIntl(<VehicleStatusSheet open onOpenChange={() => {}} eventId="e-keys-close" />)

    await screen.findByRole("button", { name: /Hauptstrasse 1/ })
    await user.keyboard("{ArrowDown}")
    screen.getByRole("button", { name: /Aktualisieren/ }).focus()
    await user.keyboard("{Enter}")

    expect(push).not.toHaveBeenCalled()
  })

  it("opens the first place with a card on Enter, past an Auftrag without stops", async () => {
    api.getVehicleStatuses.mockResolvedValue([vehicle({
      deployments: [
        {
          kind: "auftrag", group_id: "g1", name: "Nord", color: null, incident_id: null,
          assigned_at: "2026-11-19T09:00:00Z", duration_minutes: 5,
        },
        deployment("i-old", "Hauptstrasse 1", 40),
      ],
    })])
    const user = userEvent.setup()
    renderWithIntl(<VehicleStatusSheet open onOpenChange={() => {}} eventId="e-keys-empty-route" />)

    await screen.findByRole("button", { name: /Hauptstrasse 1/ })
    await user.keyboard("{ArrowDown}{Enter}")

    expect(push).toHaveBeenCalledWith("/?highlight=i-old&detail=1&tab=overview&section=resources")
  })
})

describe("VehicleStatusSheet – the row's ⋯ menu (owner pick 3B)", () => {
  it("only for editors", async () => {
    api.getVehicleStatuses.mockResolvedValue([vehicle()])
    renderWithIntl(<VehicleStatusSheet open onOpenChange={() => {}} eventId="e-menu-viewer" />)
    expect(await screen.findByText("TLF")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Aktionen für TLF" })).not.toBeInTheDocument()
  })

  it("«Nicht einsatzbereit» shows the flag and writes the same field as Einstellungen; the row does not open", async () => {
    api.getVehicleStatuses.mockResolvedValue([vehicle({ deployments: [deployment("i1", "Poststrasse 6", 30)] })])
    api.updateVehicle.mockClear()
    renderWithIntl(<VehicleStatusSheet open onOpenChange={() => {}} eventId="e-menu-oos" canEdit />)
    await userEvent.click(await screen.findByRole("button", { name: "Aktionen für TLF" }))
    const notReady = await screen.findByRole("menuitemcheckbox", { name: "Nicht einsatzbereit" })
    expect(notReady).toHaveAttribute("aria-checked", "false")
    await userEvent.click(notReady)
    expect(api.updateVehicle).toHaveBeenCalledWith("v1", { out_of_service: true })
    expect(push).not.toHaveBeenCalled()
  })

  it("a flagged vehicle says since when, and the box is ticked", async () => {
    api.getVehicleStatuses.mockResolvedValue([
      // Late evening LOCAL time: «seit 23.11.» is the device's day in any test machine's zone
      // (21:51 UTC is already the 24th east of UTC+2).
      vehicle({ status: "unavailable", out_of_service: true, out_of_service_since: new Date(2026, 10, 23, 21, 51).toISOString() }),
    ])
    renderWithIntl(<VehicleStatusSheet open onOpenChange={() => {}} eventId="e-menu-flagged" canEdit />)
    expect(await screen.findByText("Nicht einsatzbereit · seit 23.11.")).toBeInTheDocument()
    await userEvent.click(screen.getByRole("button", { name: "Aktionen für TLF" }))
    expect(await screen.findByRole("menuitemcheckbox", { name: "Nicht einsatzbereit" })).toHaveAttribute("aria-checked", "true")
  })

  it("«Fahrer ändern …» opens the row's driver dialog, «Einsatz öffnen» opens the Einsatz", async () => {
    api.getVehicleStatuses.mockResolvedValue([vehicle({ deployments: [deployment("i1", "Poststrasse 6", 30)] })])
    renderWithIntl(<VehicleStatusSheet open onOpenChange={() => {}} eventId="e-menu-driver" canEdit />)
    await userEvent.click(await screen.findByRole("button", { name: "Aktionen für TLF" }))
    await userEvent.click(await screen.findByRole("menuitem", { name: "Fahrer ändern …" }))
    expect(await screen.findByText("Fahrer-Dialog für TLF")).toBeInTheDocument()

    await userEvent.click(screen.getByRole("button", { name: "Aktionen für TLF" }))
    await userEvent.click(await screen.findByRole("menuitem", { name: "Einsatz öffnen" }))
    expect(push).toHaveBeenCalledTimes(1)
  })
})
