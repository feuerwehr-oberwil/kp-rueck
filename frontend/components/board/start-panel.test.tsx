// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import { renderWithIntl } from "@/test-utils/render-with-intl"
import type { Event } from "@/lib/types/incidents"

const updateEvent = vi.hoisted(() => vi.fn<(id: string, changes: { name: string }) => Promise<void>>())
vi.mock("@/lib/contexts/event-context", () => ({ useEvent: () => ({ updateEvent }) }))
vi.mock("@/lib/contexts/operations-context", () => ({ useOperations: () => ({ vehicles: [], refreshOperations: vi.fn() }) }))
vi.mock("@/lib/hooks/use-person-matcher", () => ({ usePersonMatcher: () => () => true }))
vi.mock("@/lib/hooks/use-vehicle-drivers", () => ({ useVehicleDriverState: () => ({ drivers: new Map(), loaded: true }) }))
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => "/" }))
vi.mock("@/lib/query/reader", () => ({ useReader: () => "reader" }))
vi.mock("@/lib/api-client", () => ({
  apiClient: { getEventCheckInList: async () => ({ personnel: [{ id: "p-1", name: "Muster Eva", checked_in: false }] }) },
}))

import { StartPanel } from "./start-panel"

const event = { id: "ev-1", name: "Brand, 1. Januar", created_at: new Date() } as Event

it("keeps a name typed while the first rename is on its way, and saves it after that one", async () => {
  let done = () => {}
  updateEvent.mockReturnValueOnce(new Promise((resolve) => (done = resolve))).mockResolvedValue(undefined)
  renderWithIntl(<StartPanel event={event} onLater={vi.fn()} onOpenAttendance={vi.fn()} onPrinted={vi.fn()} printer={null} />)
  const field = screen.getByDisplayValue("Brand, 1. Januar")
  fireEvent.change(field, { target: { value: "Sturm" } })
  fireEvent.blur(field)
  fireEvent.change(field, { target: { value: "Sturm West" } })
  fireEvent.blur(field)
  await act(async () => done())
  await waitFor(() => expect(updateEvent.mock.calls.map(([, changes]) => changes.name)).toEqual(["Sturm", "Sturm West"]))
  expect(await screen.findByTitle("Muster Eva")).toBeTruthy()
})

it("does not clear a name that is still being typed when the rename lands", async () => {
  let done = () => {}
  updateEvent.mockReset().mockReturnValueOnce(new Promise((resolve) => (done = resolve)))
  renderWithIntl(<StartPanel event={event} onLater={vi.fn()} onOpenAttendance={vi.fn()} onPrinted={vi.fn()} printer={null} />)
  const field = screen.getByDisplayValue("Brand, 1. Januar")
  fireEvent.change(field, { target: { value: "Sturm" } })
  fireEvent.blur(field)
  fireEvent.change(field, { target: { value: "Sturm We" } })
  await act(async () => done())
  expect(field).toHaveProperty("value", "Sturm We")
})
