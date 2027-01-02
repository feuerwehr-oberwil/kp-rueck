import { beforeEach, describe, expect, it, vi } from "vitest"
import { renderHook } from "@testing-library/react"
import { useRef } from "react"
import type { Map as MlMap } from "maplibre-gl"
import type { MapIncident } from "@/lib/map-incident"
import { useRememberCamera } from "@/lib/hooks/use-map-memory"
import { readMapCamera } from "@/lib/map-memory"
import { pad, useFitBoundsOnce, usePanToSelected } from "./use-map-camera"

beforeEach(() => localStorage.clear())

type MoveEnd = (event: { originalEvent?: unknown }) => void

/** The slice of MapLibre the camera hooks call. `fitBounds` and `flyTo` move the view and end
 *  the move at once, as a fit without a duration does; `move()` is any other move's end. */
function fakeMap() {
  const listeners = new Set<MoveEnd>()
  const once = new Set<MoveEnd>()
  const view = { lng: 7.5, lat: 47.5, zoom: 13 }
  const move = (to: Partial<typeof view> = {}, event: { originalEvent?: unknown } = {}) => {
    Object.assign(view, to)
    for (const listener of [...listeners, ...once]) listener(event)
    once.clear()
  }
  const map = {
    fitBounds: vi.fn(() => move({ lng: 7.55, lat: 47.51, zoom: 15 })),
    flyTo: vi.fn(() => move({ zoom: 16 })),
    jumpTo: vi.fn(),
    getZoom: () => view.zoom,
    getCenter: () => ({ lng: view.lng, lat: view.lat }),
    on: (_: string, listener: MoveEnd) => listeners.add(listener),
    off: (_: string, listener: MoveEnd) => listeners.delete(listener),
    once: (_: string, listener: MoveEnd) => once.add(listener),
  }
  return { map: map as unknown as MlMap, spies: map, move }
}

const incidents = [
  { id: "a", location_lat: 47.51, location_lng: 7.55 },
  { id: "b", location_lat: 47.52, location_lng: 7.56 },
] as MapIncident[]

/** The two hooks as MapView calls them: the listener before the fit. */
function useOpeningView(map: MlMap, shown: MapIncident[], restored: boolean) {
  const settled = useRef(restored)
  useRememberCamera(map, "sturm", settled)
  useFitBoundsOnce(map, shown, pad, settled)
}

describe("the map's opening view", () => {
  it("remembers the first fit itself, so leaving without a pan does not fit again", () => {
    const { map, spies } = fakeMap()
    renderHook(() => useOpeningView(map, incidents, false))
    expect(spies.fitBounds).toHaveBeenCalledTimes(1)
    expect(readMapCamera("sturm")).toEqual({ longitude: 7.55, latitude: 47.51, zoom: 15 })
  })

  it("waits for the Einsätze, but keeps a view the operator set by hand meanwhile", () => {
    const { map, move } = fakeMap()
    renderHook(() => useOpeningView(map, [], false))
    // A move that is not the operator's – the station view arriving – is not a view to remember.
    move({ lat: 47.6 })
    expect(readMapCamera("sturm")).toBeNull()
    move({ zoom: 17 }, { originalEvent: {} })
    expect(readMapCamera("sturm")).toMatchObject({ zoom: 17 })
  })

  it("does not fit over a remembered view, and a resize alone writes nothing", () => {
    const { map, spies, move } = fakeMap()
    renderHook(() => useOpeningView(map, incidents, true))
    expect(spies.fitBounds).not.toHaveBeenCalled()
    // `map.resize()` ends in a `moveend` with the view unchanged.
    move()
    expect(readMapCamera("sturm")).toBeNull()
    move({ zoom: 14 })
    expect(readMapCamera("sturm")).toMatchObject({ zoom: 14 })
  })
})

describe("usePanToSelected", () => {
  const select = ({ quietId = null as string | null, shown = incidents, waitForTarget = true } = {}) => {
    const { map, spies } = fakeMap()
    const hook = renderHook(
      ({ selected, trigger, quiet, on }) => usePanToSelected(map, selected, on, trigger, false, pad, quiet, waitForTarget),
      { initialProps: { selected: "a", trigger: 0, quiet: quietId, on: shown } },
    )
    return { spies, ...hook }
  }

  it("flies to an Einsatz opened with «auf Karte»", () => {
    expect(select().spies.flyTo).toHaveBeenCalledTimes(1)
  })

  it("waits for an Einsatz that is selected before the Einsätze have loaded, then flies once", () => {
    const { spies, rerender } = select({ shown: [] })
    expect(spies.flyTo).not.toHaveBeenCalled()
    rerender({ selected: "a", trigger: 0, quiet: null, on: incidents })
    expect(spies.flyTo).toHaveBeenCalledTimes(1)
    // Hidden by a status filter and back: no second flight.
    rerender({ selected: "a", trigger: 0, quiet: null, on: [] })
    rerender({ selected: "a", trigger: 0, quiet: null, on: incidents })
    expect(spies.flyTo).toHaveBeenCalledTimes(1)
  })

  it("leaves the wall screen's camera alone when the selected pin appears later", () => {
    const { spies, rerender } = select({ shown: [], waitForTarget: false })
    rerender({ selected: "a", trigger: 0, quiet: null, on: incidents })
    expect(spies.flyTo).not.toHaveBeenCalled()
    // A new selection whose pin is there flies, as before.
    rerender({ selected: "b", trigger: 0, quiet: null, on: incidents })
    expect(spies.flyTo).toHaveBeenCalledTimes(1)
  })

  it("keeps the view for the Einsatz the header link brought along, and flies on the next pick", () => {
    const { spies, rerender } = select({ quietId: "a" })
    expect(spies.flyTo).not.toHaveBeenCalled()
    // The page lets the quiet id go when the selection moves on.
    rerender({ selected: "b", trigger: 0, quiet: null, on: incidents })
    expect(spies.flyTo).toHaveBeenCalledTimes(1)
    rerender({ selected: "a", trigger: 0, quiet: null, on: incidents })
    expect(spies.flyTo).toHaveBeenCalledTimes(2)
  })
})
