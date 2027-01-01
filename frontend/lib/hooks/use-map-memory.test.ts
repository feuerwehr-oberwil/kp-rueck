import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"
import { EMPTY_MAP_SESSION, readMapSession, writeMapSession, type MapRailEditor, type MapSession } from "@/lib/map-memory"
import { LEGEND_OPEN_STORAGE_KEY, useLegendOpen, useMapSession, useSpentMapLink } from "./use-map-memory"

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
})

describe("useMapSession", () => {
  const reko: MapRailEditor = { kind: "reko", personId: "p1" }
  const session = (restore: (session: MapSession) => void, ready = true) =>
    renderHook(({ id, editor, query }) => useMapSession(id, editor, query, restore), {
      initialProps: { id: ready ? "sturm" : undefined, editor: null as MapRailEditor | null, query: "" },
    })

  it("hands back the editor and the search the tab left, before it writes its own", () => {
    writeMapSession("sturm", { editor: reko, searchQuery: "Haupt" })
    const restore = vi.fn()
    const { rerender } = session(restore)
    expect(restore).toHaveBeenCalledExactlyOnceWith({ editor: reko, searchQuery: "Haupt" })

    rerender({ id: "sturm", editor: { kind: "closures" }, query: "Bach" })
    expect(readMapSession("sturm")).toEqual({ editor: { kind: "closures" }, searchQuery: "Bach" })
    expect(restore).toHaveBeenCalledTimes(1)
  })

  it("clears the rail for another Ereignis without a session, and leaves the first one's stored", () => {
    writeMapSession("sturm", { editor: reko, searchQuery: "Haupt" })
    const restore = vi.fn()
    const { rerender } = session(restore)
    // The page has applied what it got back.
    rerender({ id: "sturm", editor: reko, query: "Haupt" })
    rerender({ id: "uebung", editor: reko, query: "Haupt" })
    expect(restore).toHaveBeenLastCalledWith(EMPTY_MAP_SESSION)
    expect(readMapSession("sturm")).toEqual({ editor: reko, searchQuery: "Haupt" })
  })

  it("reads and writes nothing until it is ready", () => {
    writeMapSession("sturm", { editor: reko, searchQuery: "Haupt" })
    const restore = vi.fn()
    const { rerender } = session(restore, false)
    expect(restore).not.toHaveBeenCalled()
    expect(readMapSession("sturm")).toEqual({ editor: reko, searchQuery: "Haupt" })
    rerender({ id: "sturm", editor: null, query: "" })
    expect(restore).toHaveBeenCalledTimes(1)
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
  it("turns an «auf Karte» link into the keeping one, but only once the map has flown", () => {
    window.history.replaceState(null, "", "/map?highlight=inc-7")
    const { rerender } = renderHook(({ spent }) => useSpentMapLink(spent), { initialProps: { spent: null as string | null } })
    expect(window.location.search).toBe("?highlight=inc-7")
    rerender({ spent: "inc-7" })
    expect(window.location.search).toBe("?highlight=inc-7&view=keep")
    window.history.replaceState(null, "", "/")
  })
})
