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
vi.mock("@/lib/checklist-tasks", () => ({ summarizeChecklist: () => ({ completed: 2, total: 10, open: [] }) }))
vi.mock("@/lib/api-client", () => ({ apiClient: { getDemoStatus: async () => ({ demo: false }) } }))
vi.mock("@/components/alarm-inbox/alarm-inbox-store", () => ({ useAlarmInboxOpen: () => false }))

vi.mock("next-intl", () => ({ useNow: () => new Date() }))

const event = { id: "ev-1", name: "Sturm", created_at: new Date(0) } as Pick<Event, "id" | "name" | "created_at"> as Event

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
    await waitFor(() => expect(result.current.checklistProgress).toMatchObject({ completed: 2, total: 10 }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(result.current.checklistPopoverOpen).toBe(false)
  })

  // Fable hunt 11.12.2026 (kp-rueck-5): a second device over a running board saw the
  // message rows unticked – the ticks live in one browser.
  it("stays on the footer button once the Ereignis has an Einsatz", async () => {
    board.operations = [makeOperation()]
    const { result } = renderHook(() => useBoardChecklist({ selectedEvent: event, isMounted: true, footerSheetOpen: false }))
    await waitFor(() => expect(result.current.checklistProgress).toMatchObject({ completed: 2, total: 10 }))
    expect(result.current.checklistPopoverOpen).toBe(false)
  })

  // Sol review: a failed first load flips `isLoaded` with an empty list – that is no
  // «empty board». The first load that gets through decides.
  it("decides on the first load that got through, not on a failed one", async () => {
    board.paintedEventId = null
    const { result, rerender } = renderHook(() => useBoardChecklist({ selectedEvent: event, isMounted: true, footerSheetOpen: false }))
    await waitFor(() => expect(result.current.checklistProgress).toMatchObject({ completed: 2, total: 10 }))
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
    const busy: Event = { ...event, id: "ev-2", name: "Hochwasser" }
    const { result, rerender } = renderHook(({ selected }) => useBoardChecklist({ selectedEvent: selected, isMounted: true, footerSheetOpen: false }), {
      initialProps: { selected: busy },
    })
    await waitFor(() => expect(result.current.checklistProgress).toMatchObject({ completed: 2, total: 10 }))
    expect(result.current.checklistPopoverOpen).toBe(false)

    board.paintedEventId = "ev-2"
    board.operations = [makeOperation()]
    rerender({ selected: busy })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(result.current.checklistPopoverOpen).toBe(false)
  })

  it("does not open by itself over a call, and closes when the first Einsatz lands on it", async () => {
    const call = { ...event, opened_by_alarm: true }
    const inCall = renderHook(() => useBoardChecklist({ selectedEvent: call, isMounted: true, footerSheetOpen: false }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(inCall.result.current.checklistPopoverOpen).toBe(false)

    const planned = renderHook(() => useBoardChecklist({ selectedEvent: event, isMounted: true, footerSheetOpen: false }))
    await waitFor(() => expect(planned.result.current.checklistPopoverOpen).toBe(true))
    board.operations = [makeOperation()]
    planned.rerender()
    await waitFor(() => expect(planned.result.current.checklistPopoverOpen).toBe(false))
  })

  it("reminds of what is open once a call has had no new card for 15 minutes", () => {
    const call = { ...event, alarm_count: 1 }
    const reminds = (minutes: number, openedAt = new Date(0)) => {
      board.operations = [makeOperation({ dispatchTime: new Date(Date.now() - minutes * 60_000) })]
      return renderHook(() => useBoardChecklist({ selectedEvent: { ...call, created_at: openedAt }, isMounted: true, footerSheetOpen: false })).result
        .current.checklistReminds
    }
    expect(reminds(14)).toBe(false)
    expect(reminds(16)).toBe(true)
    // An old card that a new Ereignis took along has only just arrived.
    expect(reminds(16, new Date())).toBe(false)
  })

  // Fable hunt kp-rueck-4: an Übung opened under the real-callout checklist.
  it("does not open by itself in an Übung", async () => {
    const training = { ...event, training_flag: true }
    const { result } = renderHook(() => useBoardChecklist({ selectedEvent: training, isMounted: true, footerSheetOpen: false }))
    await waitFor(() => expect(result.current.checklistProgress).toMatchObject({ completed: 2, total: 10 }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(result.current.checklistPopoverOpen).toBe(false)
  })
})
