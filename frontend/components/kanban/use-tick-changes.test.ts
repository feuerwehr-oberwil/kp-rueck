import { describe, expect, it } from "vitest"
import { act, renderHook } from "@testing-library/react"
import { useTickChanges } from "@/components/kanban/use-tick-changes"

describe("useTickChanges", () => {
  it("compares a late tick with the board as it is then, not when the handler was made", () => {
    // A confirm dialog holds the handler of an older render; meanwhile another desk released Anna.
    const { result, rerender } = renderHook(({ assigned }) => useTickChanges(assigned), {
      initialProps: { assigned: ["anna"] },
    })
    const staleSet = result.current.set
    rerender({ assigned: [] })
    act(() => staleSet(["anna"], true))
    expect(result.current.selected.has("anna")).toBe(true)
    expect(result.current.pending()).toEqual({ add: ["anna"], remove: [] })
  })

  it("drops a tick that goes back to what the board shows, so the board leads again", () => {
    const { result, rerender } = renderHook(({ assigned }) => useTickChanges(assigned), {
      initialProps: { assigned: ["anna"] },
    })
    act(() => result.current.set(["anna"], false))
    act(() => result.current.set(["anna"], true))
    rerender({ assigned: [] })
    expect(result.current.selected.has("anna")).toBe(false)
    expect(result.current.pending()).toEqual({ add: [], remove: [] })
  })

  it("keeps a confirmed tick the board already shows, should the other desk reverse it", () => {
    // «Jetzt verschieben» is open; meanwhile another desk assigns Anna here, then releases her.
    const { result, rerender } = renderHook(({ assigned }) => useTickChanges(assigned), {
      initialProps: { assigned: [] as string[] },
    })
    const confirm = result.current.set
    rerender({ assigned: ["anna"] })
    act(() => confirm(["anna"], true))
    expect(result.current.pending()).toEqual({ add: [], remove: [] })
    rerender({ assigned: [] })
    expect(result.current.selected.has("anna")).toBe(true)
    expect(result.current.pending()).toEqual({ add: ["anna"], remove: [] })
  })

  it("never takes a confirmed tick for an undo of the operator's own untick", () => {
    // Sol review: untick the pump, the other desk moves it away, «Jetzt verschieben» is asked;
    // before the confirm the other desk moves it back, after it releases it again.
    const { result, rerender } = renderHook(({ assigned }) => useTickChanges(assigned), {
      initialProps: { assigned: ["pump"] },
    })
    act(() => result.current.set(["pump"], false))
    rerender({ assigned: [] })
    const confirm = result.current.set
    rerender({ assigned: ["pump"] })
    act(() => confirm(["pump"], true, { confirmed: true }))
    rerender({ assigned: [] })
    expect(result.current.selected.has("pump")).toBe(true)
    expect(result.current.pending()).toEqual({ add: ["pump"], remove: [] })
  })
})
