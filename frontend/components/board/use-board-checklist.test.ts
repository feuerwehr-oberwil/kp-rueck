// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest"
import { renderHook, waitFor } from "@testing-library/react"

import { makeOperation } from "@/test-utils/operation-fixtures"
import type { Operation } from "@/lib/contexts/operations-context"
import type { Event } from "@/lib/types/incidents"
import { useBoardChecklist } from "./use-board-checklist"

const board = vi.hoisted(() => ({ operations: [] as Operation[] }))
vi.mock("@/lib/contexts/operations-context", () => ({ useOperations: () => board }))
vi.mock("@/lib/hooks/use-checklist-facts", () => ({ useChecklistFacts: () => ({}) }))
vi.mock("@/lib/checklist-tasks", () => ({ summarizeChecklist: () => ({ completed: 2, total: 10 }) }))
vi.mock("@/lib/api-client", () => ({ apiClient: { getDemoStatus: async () => ({ demo: false }) } }))
vi.mock("@/components/alarm-inbox/alarm-inbox-store", () => ({ useAlarmInboxOpen: () => false }))

const event = { id: "ev-1", name: "Sturm" } as Pick<Event, "id" | "name"> as Event

describe("useBoardChecklist auto-open", () => {
  beforeEach(() => {
    localStorage.clear()
    board.operations = []
  })

  it("opens an unfinished checklist on a board that has no Einsatz yet", async () => {
    const { result } = renderHook(() => useBoardChecklist({ selectedEvent: event, isMounted: true }))
    await waitFor(() => expect(result.current.checklistPopoverOpen).toBe(true))
  })

  // Fable hunt 11.12.2026 (kp-rueck-5): a second device over a running board saw the
  // message rows unticked – the ticks live in one browser.
  it("stays on the footer button once the Ereignis has an Einsatz", async () => {
    board.operations = [makeOperation()]
    const { result } = renderHook(() => useBoardChecklist({ selectedEvent: event, isMounted: true }))
    await waitFor(() => expect(result.current.checklistProgress).toEqual({ completed: 2, total: 10 }))
    expect(result.current.checklistPopoverOpen).toBe(false)
  })
})
