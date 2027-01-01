// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Event } from "@/lib/types/incidents"
import { useStartPanel } from "./use-start-panel"

const board = vi.hoisted(() => ({ paintedEventId: null as string | null }))
const updateEvent = vi.hoisted(() => vi.fn(async () => {}))
vi.mock("@/lib/contexts/operations-context", () => ({ useOperations: () => board }))
vi.mock("@/lib/contexts/event-context", () => ({ useEvent: () => ({ updateEvent }) }))

const call = { id: "ev-1", training_flag: false, alarm_count: 1, archived_at: null, start_panel_closed: false } as Event
const render = (event: Event) =>
  renderHook(({ shown }) => useStartPanel({ event: shown, enabled: true }), { initialProps: { shown: event } })

describe("useStartPanel", () => {
  beforeEach(() => {
    board.paintedEventId = "ev-1"
    updateEvent.mockClear()
  })

  it("comes up over a call until «Später», which the server remembers; the footer brings it back", () => {
    const { result } = render(call)
    expect(result.current.open).toBe(true)
    act(() => result.current.close())
    expect(result.current.open).toBe(false)
    expect(updateEvent).toHaveBeenCalledWith("ev-1", { start_panel_closed: true })
    act(() => result.current.show())
    expect(result.current.open).toBe(true)
  })

  it("hides on this desk only for the material list", () => {
    const { result } = render(call)
    act(() => result.current.hide())
    expect(result.current.open).toBe(false)
    expect(updateEvent).not.toHaveBeenCalled()
  })

  it("closes an open panel when another desk says «Später»", () => {
    const { result, rerender } = render(call)
    expect(result.current.open).toBe(true)
    rerender({ shown: { ...call, start_panel_closed: true } })
    expect(result.current.open).toBe(false)
  })

  it.each([
    ["somebody said «Später»", { start_panel_closed: true }, true],
    ["a planned Ereignis", { alarm_count: 0 }, false],
    ["an Übung", { training_flag: true }, false],
    ["an archived one", { archived_at: new Date() }, false],
  ])("stays away: %s", (_, more, available) => {
    const { result } = render({ ...call, ...more })
    expect(result.current).toMatchObject({ open: false, available })
  })

  it("does not push into a board that was open before the alarm", () => {
    const { result, rerender } = render({ ...call, alarm_count: 0 })
    rerender({ shown: call })
    expect(result.current).toMatchObject({ open: false, available: true })
  })
})
