// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest"
import { renderHook, waitFor } from "@testing-library/react"

import { makeOperation } from "@/test-utils/operation-fixtures"
import type { Operation } from "@/lib/contexts/operations-context"
import type { Event } from "@/lib/types/incidents"
import { useBoardChecklist } from "./use-board-checklist"

const board = vi.hoisted(() => ({ operations: [] as Operation[], paintedEventId: null as string | null }))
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
    board.paintedEventId = "ev-1"
  })

  it("opens an unfinished checklist on a board that has no Einsatz yet", async () => {
    const { result } = renderHook(() => useBoardChecklist({ selectedEvent: event, isMounted: true, footerSheetOpen: false }))
    await waitFor(() => expect(result.current.checklistPopoverOpen).toBe(true))
  })

  // Sol review: «Im Verlauf zeigen» opens the board with the Verlauf – no Checkliste over it.
  it("does not open over a footer sheet that is already open", async () => {
    const { result } = renderHook(() => useBoardChecklist({ selectedEvent: event, isMounted: true, footerSheetOpen: true }))
    await waitFor(() => expect(result.current.checklistProgress).toEqual({ completed: 2, total: 10 }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(result.current.checklistPopoverOpen).toBe(false)
  })

  // Fable hunt 11.12.2026 (kp-rueck-5): a second device over a running board saw the
  // message rows unticked – the ticks live in one browser.
  it("stays on the footer button once the Ereignis has an Einsatz", async () => {
    board.operations = [makeOperation()]
    const { result } = renderHook(() => useBoardChecklist({ selectedEvent: event, isMounted: true, footerSheetOpen: false }))
    await waitFor(() => expect(result.current.checklistProgress).toEqual({ completed: 2, total: 10 }))
    expect(result.current.checklistPopoverOpen).toBe(false)
  })

  // Sol review: a failed first load flips `isLoaded` with an empty list – that is no
  // «empty board». The first load that gets through decides.
  it("decides on the first load that got through, not on a failed one", async () => {
    board.paintedEventId = null
    const { result, rerender } = renderHook(() => useBoardChecklist({ selectedEvent: event, isMounted: true, footerSheetOpen: false }))
    await waitFor(() => expect(result.current.checklistProgress).toEqual({ completed: 2, total: 10 }))
    expect(result.current.checklistPopoverOpen).toBe(false)

    board.paintedEventId = "ev-1"
    board.operations = [makeOperation()]
    rerender()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(result.current.checklistPopoverOpen).toBe(false)
  })

  // Sol review, round 2: right after a switch the previous Ereignis's empty board is still in
  // state – it must not open the checklist over the new one's running board.
  it("does not decide on the previous Ereignis's board after a switch", async () => {
    const busy = { id: "ev-2", name: "Hochwasser" } as Pick<Event, "id" | "name"> as Event
    const { result, rerender } = renderHook(({ selected }) => useBoardChecklist({ selectedEvent: selected, isMounted: true, footerSheetOpen: false }), {
      initialProps: { selected: busy },
    })
    await waitFor(() => expect(result.current.checklistProgress).toEqual({ completed: 2, total: 10 }))
    expect(result.current.checklistPopoverOpen).toBe(false)

    board.paintedEventId = "ev-2"
    board.operations = [makeOperation()]
    rerender({ selected: busy })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(result.current.checklistPopoverOpen).toBe(false)
  })

  // Fable hunt kp-rueck-4: an Übung opened under the real-callout checklist.
  it("does not open by itself in an Übung", async () => {
    const training = { ...event, training_flag: true }
    const { result } = renderHook(() => useBoardChecklist({ selectedEvent: training, isMounted: true, footerSheetOpen: false }))
    await waitFor(() => expect(result.current.checklistProgress).toEqual({ completed: 2, total: 10 }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(result.current.checklistPopoverOpen).toBe(false)
  })
})
