/**
 * The driver prompt now also follows a vehicle put on an AUFTRAG: dismissing it
 * asks — like the Einsatz path — whether the vehicle comes back off the route.
 */
import { describe, expect, it, vi, beforeEach } from "vitest"
import { act, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { NextIntlClientProvider } from "next-intl"
import de from "@/messages/de.json"

const ops = vi.hoisted(() => ({
  vehicleNeedingDriver: null as null | { vehicleId: string; vehicleName: string; groupId?: string; incidentId?: string },
  clearVehicleNeedingDriver: vi.fn(),
  personnel: [],
  operations: [],
  removeCrew: vi.fn(),
  removeVehicle: vi.fn(),
  refreshOperations: vi.fn(async () => {}),
  formatLocation: (s: string) => s,
}))
const routes = vi.hoisted(() => ({
  groups: [{ id: "g1", name: "Route West", assignments: [{ id: "ga1", resourceType: "vehicle", resourceId: "v1" }] }],
  unassignResource: vi.fn(async () => true),
}))
vi.mock("@/lib/contexts/operations-context", () => ({ useOperations: () => ops }))
vi.mock("@/lib/contexts/groups-context", () => ({ useGroups: () => routes }))
vi.mock("@/lib/contexts/event-context", () => ({ useEvent: () => ({ selectedEvent: { id: "e1" } }) }))
const api = vi.hoisted(() => ({ getEventSpecialFunctions: vi.fn(async (): Promise<unknown[]> => []) }))
vi.mock("@/lib/api-client", () => ({ apiClient: api }))
vi.mock("./driver-assignment-dialog", () => ({
  DriverAssignmentDialog: ({ onOpenChange, vehicleName, currentDriverName, driversPending, onAssignFailed }: {
    onOpenChange: (o: boolean) => void
    vehicleName: string
    currentDriverName: string | null
    driversPending?: { status: "loading" } | { status: "failed"; busy?: boolean; retry: () => void }
    onAssignFailed: () => void
  }) => (
    <>
      <button onClick={() => onOpenChange(false)}>close picker for {vehicleName}</button>
      <button onClick={onAssignFailed}>assignment fails</button>
      <span>current driver: {currentDriverName ?? "none"}</span>
      <span>drivers: {driversPending?.status ?? "loaded"}{driversPending?.status === "failed" && driversPending.busy && ", again"}</span>
      {driversPending?.status === "failed" && <button onClick={driversPending.retry}>retry</button>}
    </>
  ),
}))

import { VehicleDriverPrompt } from "./vehicle-driver-prompt"

function renderPrompt() {
  return render(
    <NextIntlClientProvider locale="de" messages={de} timeZone="Europe/Zurich">
      <VehicleDriverPrompt />
    </NextIntlClientProvider>,
  )
}

beforeEach(() => {
  api.getEventSpecialFunctions.mockClear()
  routes.unassignResource.mockClear()
  ops.clearVehicleNeedingDriver.mockClear()
})

describe("VehicleDriverPrompt on an Auftrag", () => {
  it("dismissing asks whether the vehicle comes off the Auftrag, and «entfernen» releases it there", async () => {
    ops.vehicleNeedingDriver = { vehicleId: "v1", vehicleName: "TLF", groupId: "g1" }
    const view = renderPrompt()
    await userEvent.click(screen.getByText("close picker for TLF"))
    ops.vehicleNeedingDriver = null
    view.rerender(
      <NextIntlClientProvider locale="de" messages={de} timeZone="Europe/Zurich">
        <VehicleDriverPrompt />
      </NextIntlClientProvider>,
    )
    expect(await screen.findByText(/ist dem Auftrag «Route West» zugewiesen, aber niemand fährt/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole("button", { name: "Fahrzeug freigeben" }))
    expect(routes.unassignResource).toHaveBeenCalledWith("g1", "ga1")
  })

  it("a failed assignment reads the drivers again, and closing still asks", async () => {
    ops.vehicleNeedingDriver = { vehicleId: "v1", vehicleName: "TLF", groupId: "g1" }
    renderPrompt()
    await screen.findByText("drivers: loaded")
    await userEvent.click(screen.getByText("assignment fails"))
    await waitFor(() => expect(api.getEventSpecialFunctions).toHaveBeenCalledTimes(2))
    await userEvent.click(screen.getByText("close picker for TLF"))
    expect(await screen.findByText(/aber niemand fährt/)).toBeInTheDocument()
  })

  it("opened from «Fahrer wählen» (no target), closing asks nothing back", async () => {
    ops.vehicleNeedingDriver = { vehicleId: "v1", vehicleName: "TLF" }
    renderPrompt()
    await userEvent.click(screen.getByText("close picker for TLF"))
    expect(ops.clearVehicleNeedingDriver).toHaveBeenCalled()
    expect(screen.queryByText(/aber niemand fährt/)).not.toBeInTheDocument()
  })
})

// Sol review #498 r2: a driver set on another desk while the prompt was open – closing it must not
// offer to release a vehicle somebody drives.
describe("VehicleDriverPrompt for a vehicle that has a driver by now", () => {
  it("closing asks nothing back", async () => {
    api.getEventSpecialFunctions.mockResolvedValueOnce([
      { function_type: "driver", vehicle_id: "v1", personnel_id: "p1", personnel_name: "Meier Hans" },
    ])
    ops.vehicleNeedingDriver = { vehicleId: "v1", vehicleName: "TLF", groupId: "g1" }
    const view = renderPrompt()
    expect(await screen.findByText("current driver: Meier Hans")).toBeInTheDocument()
    await userEvent.click(screen.getByText("close picker for TLF"))
    ops.vehicleNeedingDriver = null
    view.rerender(
      <NextIntlClientProvider locale="de" messages={de} timeZone="Europe/Zurich">
        <VehicleDriverPrompt />
      </NextIntlClientProvider>,
    )
    expect(screen.queryByText(/aber niemand fährt/)).not.toBeInTheDocument()
  })
})

describe("VehicleDriverPrompt when a driver arrives while it is open", () => {
  it("looks again before it asks, and asks nothing once somebody drives", async () => {
    api.getEventSpecialFunctions.mockResolvedValueOnce([])
    ops.vehicleNeedingDriver = { vehicleId: "v1", vehicleName: "TLF", groupId: "g1" }
    const view = renderPrompt()
    expect(await screen.findByText("current driver: none")).toBeInTheDocument()
    // Another desk sets Meier Hans meanwhile.
    api.getEventSpecialFunctions.mockResolvedValueOnce([
      { function_type: "driver", vehicle_id: "v1", personnel_id: "p1", personnel_name: "Meier Hans" },
    ])
    await userEvent.click(screen.getByText("close picker for TLF"))
    ops.vehicleNeedingDriver = null
    view.rerender(
      <NextIntlClientProvider locale="de" messages={de} timeZone="Europe/Zurich">
        <VehicleDriverPrompt />
      </NextIntlClientProvider>,
    )
    await waitFor(() => expect(api.getEventSpecialFunctions).toHaveBeenCalledTimes(2))
    await act(async () => {})
    expect(screen.queryByText(/aber niemand fährt/)).not.toBeInTheDocument()
  })
})

describe("VehicleDriverPrompt from «Fahrer ändern …»", () => {
  it("starts on the vehicle's current driver", async () => {
    api.getEventSpecialFunctions.mockResolvedValueOnce([
      { function_type: "driver", vehicle_id: "v1", personnel_id: "p1", personnel_name: "Meier Hans" },
      { function_type: "driver", vehicle_id: "v2", personnel_id: "p2", personnel_name: "Wyss Fabio" },
    ])
    ops.vehicleNeedingDriver = { vehicleId: "v1", vehicleName: "TLF" }
    renderPrompt()
    expect(await screen.findByText("current driver: Meier Hans")).toBeInTheDocument()
  })
})

describe("VehicleDriverPrompt waits for the driver data", () => {
  it("says loading until the rows are in, then hands them over", async () => {
    let answer: (rows: unknown[]) => void = () => {}
    api.getEventSpecialFunctions.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    ops.vehicleNeedingDriver = { vehicleId: "v1", vehicleName: "TLF" }
    renderPrompt()
    expect(screen.getByText("drivers: loading")).toBeInTheDocument()
    answer([{ function_type: "driver", vehicle_id: "v1", personnel_id: "p1", personnel_name: "Meier Hans" }])
    expect(await screen.findByText("drivers: loaded")).toBeInTheDocument()
    expect(screen.getByText("current driver: Meier Hans")).toBeInTheDocument()
  })

  it("a failed load offers a retry that loads again", async () => {
    let answer: (rows: unknown[]) => void = () => {}
    api.getEventSpecialFunctions
      .mockRejectedValueOnce(new Error("offline"))
      .mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    ops.vehicleNeedingDriver = { vehicleId: "v1", vehicleName: "TLF" }
    renderPrompt()
    await userEvent.click(await screen.findByRole("button", { name: "retry" }))
    expect(screen.getByText("drivers: failed, again")).toBeInTheDocument()
    answer([])
    expect(await screen.findByText("drivers: loaded")).toBeInTheDocument()
    expect(api.getEventSpecialFunctions).toHaveBeenCalledTimes(2)
  })
})
