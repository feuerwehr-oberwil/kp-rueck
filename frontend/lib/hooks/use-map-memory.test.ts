import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"
import { mapHrefKeepingView, readMapSession, writeMapSession, type MapRailEditor, type MapSession } from "@/lib/map-memory"
import { LEGEND_OPEN_STORAGE_KEY, useLegendOpen, useMapSelection, useMapSession } from "./use-map-memory"

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
})

describe("useMapSession", () => {
  const session = (restore: (session: MapSession, firstRead: boolean) => void, ready = true) =>
    renderHook(({ id, editor, query }) => useMapSession(id, editor, query, restore), {
      initialProps: { id: ready ? "sturm" : undefined, editor: null as MapRailEditor | null, query: "" },
    })

  it("hands back the editor and the search the tab left, before it writes its own", () => {
    writeMapSession("sturm", { editor: "reko", searchQuery: "Haupt" })
    const restore = vi.fn()
    const { rerender } = session(restore)
    expect(restore).toHaveBeenCalledExactlyOnceWith({ editor: "reko", searchQuery: "Haupt" }, true)

    rerender({ id: "sturm", editor: "closures", query: "Bach" })
    expect(readMapSession("sturm")).toEqual({ editor: "closures", searchQuery: "Bach" })
    expect(restore).toHaveBeenCalledTimes(1)
  })

  it("keeps each Ereignis' session apart on a switch", () => {
    writeMapSession("uebung", { editor: "closures", searchQuery: "" })
    const restore = vi.fn()
    const { rerender } = session(restore)
    rerender({ id: "sturm", editor: "reko", query: "Haupt" })
    // The page clears its rail for the new Ereignis in the render that switches.
    rerender({ id: "uebung", editor: null, query: "" })
    expect(restore).toHaveBeenCalledExactlyOnceWith({ editor: "closures", searchQuery: "" }, false)
    expect(readMapSession("sturm")).toEqual({ editor: "reko", searchQuery: "Haupt" })
  })

  it("reads and writes nothing until it is ready", () => {
    writeMapSession("sturm", { editor: "reko", searchQuery: "Haupt" })
    const restore = vi.fn()
    const { rerender } = session(restore, false)
    expect(restore).not.toHaveBeenCalled()
    expect(readMapSession("sturm")).toEqual({ editor: "reko", searchQuery: "Haupt" })
    rerender({ id: "sturm", editor: null, query: "" })
    expect(restore).toHaveBeenCalledTimes(1)
  })
})

describe("useMapSelection", () => {
  const at = (href: string) => new URL(href, "http://kp").searchParams
  const open = (href: string) => renderHook(({ params }) => useMapSelection(params), { initialProps: { params: at(href) } })

  it("selects without a flight for the header link, and flies for «auf Karte»", () => {
    expect(open(mapHrefKeepingView("a")).result.current).toMatchObject({ selectedIncidentId: "a", quietSelectionId: "a" })
    expect(open("/map?highlight=a").result.current).toMatchObject({ selectedIncidentId: "a", quietSelectionId: null })
  })

  it("takes selection and intent together from every later link", () => {
    const { result, rerender } = open("/map?highlight=a")
    // A header link to another Einsatz: selected, and quiet.
    rerender({ params: at(mapHrefKeepingView("b")) })
    expect(result.current).toMatchObject({ selectedIncidentId: "b", quietSelectionId: "b", panTrigger: 0 })
    // «Auf Karte» on the Einsatz that is selected already: it flies all the same.
    rerender({ params: at("/map?highlight=b") })
    expect(result.current).toMatchObject({ selectedIncidentId: "b", quietSelectionId: null, panTrigger: 1 })
  })

  it("drops the flight a link still waits for when the address loses its highlight", () => {
    const { result, rerender } = open("/map?highlight=a")
    rerender({ params: at("/map") })
    expect(result.current).toMatchObject({ selectedIncidentId: "a", quietSelectionId: "a", panTrigger: 0 })
  })

  it("is quiet only while the Einsatz the link brought stays selected", () => {
    const { result } = open(mapHrefKeepingView("a"))
    act(() => result.current.setSelectedIncidentId(null))
    act(() => result.current.setSelectedIncidentId("a"))
    expect(result.current.quietSelectionId).toBeNull()
  })
})

describe("useLegendOpen", () => {
  it("remembers the operator's press, not a layer's", () => {
    const first = renderHook(() => useLegendOpen(true, "priority"))
    act(() => first.result.current.chooseOpen(false))
    act(() => first.result.current.setOpen(true))
    first.unmount()
    expect(renderHook(() => useLegendOpen(true, "priority")).result.current.open).toBe(false)
  })

  it("opens for a colouring picked live, but not for one that arrives while the view restores", () => {
    localStorage.setItem(LEGEND_OPEN_STORAGE_KEY, "false")
    const { result, rerender } = renderHook(({ colorBy, restored }) => useLegendOpen(true, colorBy, restored), {
      initialProps: { colorBy: "priority", restored: false },
    })
    // The remembered options, then a remembered editor in the step that ends the restore.
    rerender({ colorBy: "auftrag", restored: false })
    rerender({ colorBy: "reko", restored: true })
    expect(result.current.open).toBe(false)
    rerender({ colorBy: "vehicle", restored: true })
    expect(result.current.open).toBe(true)
  })

  it("stores and reads nothing on the wall screen", () => {
    localStorage.setItem(LEGEND_OPEN_STORAGE_KEY, "false")
    const { result } = renderHook(() => useLegendOpen(false, "priority"))
    expect(result.current.open).toBeNull()
    act(() => result.current.chooseOpen(true))
    expect(localStorage.getItem(LEGEND_OPEN_STORAGE_KEY)).toBe("false")
  })
})
