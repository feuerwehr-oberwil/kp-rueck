import { describe, expect, it, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"
import { readMapSession, writeMapSession, type MapRailEditor } from "@/lib/map-memory"
import { LEGEND_OPEN_STORAGE_KEY, useLegendOpen, useMapSession, useSpentMapLink } from "./use-map-memory"

describe("useMapSession", () => {
  const reko: MapRailEditor = { kind: "reko", personId: "p1" }

  it("hands back the editor and the search the tab left, before it writes its own", () => {
    writeMapSession({ eventId: "sturm", editor: reko, searchQuery: "Haupt" })
    const restore = vi.fn()
    const { rerender } = renderHook(({ editor, query }) => useMapSession("sturm", editor, query, restore), {
      initialProps: { editor: null as MapRailEditor | null, query: "" },
    })
    expect(restore).toHaveBeenCalledExactlyOnceWith({ eventId: "sturm", editor: reko, searchQuery: "Haupt" })

    rerender({ editor: { kind: "closures" }, query: "Bach" })
    expect(readMapSession("sturm")).toMatchObject({ editor: { kind: "closures" }, searchQuery: "Bach" })
    expect(restore).toHaveBeenCalledTimes(1)
  })

  it("restores nothing for another Ereignis", () => {
    writeMapSession({ eventId: "sturm", editor: reko, searchQuery: "Haupt" })
    const restore = vi.fn()
    renderHook(() => useMapSession("uebung", null, "", restore))
    expect(restore).not.toHaveBeenCalled()
  })
})

describe("useLegendOpen", () => {
  it("remembers the operator's press, not a layer's", () => {
    const first = renderHook(() => useLegendOpen(true))
    act(() => first.result.current.chooseOpen(false))
    act(() => first.result.current.setOpen(true))
    first.unmount()
    expect(renderHook(() => useLegendOpen(true)).result.current.open).toBe(false)
  })

  it("stores and reads nothing on the wall screen", () => {
    localStorage.setItem(LEGEND_OPEN_STORAGE_KEY, "false")
    const { result } = renderHook(() => useLegendOpen(false))
    expect(result.current.open).toBeNull()
    act(() => result.current.chooseOpen(true))
    expect(localStorage.getItem(LEGEND_OPEN_STORAGE_KEY)).toBe("false")
  })
})

describe("useSpentMapLink", () => {
  it("turns a read «auf Karte» link into the keeping one", () => {
    window.history.replaceState(null, "", "/map?highlight=inc-7")
    renderHook(() => useSpentMapLink("inc-7", false))
    expect(window.location.search).toBe("?highlight=inc-7&view=keep")
    window.history.replaceState(null, "", "/")
  })
})
