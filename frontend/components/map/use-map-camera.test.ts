import { describe, expect, it, vi } from "vitest"
import { renderHook } from "@testing-library/react"
import type { Map as MlMap } from "maplibre-gl"
import type { MapIncident } from "@/lib/map-incident"
import { useRememberCamera } from "@/lib/hooks/use-map-memory"
import { readMapCamera } from "@/lib/map-memory"
import { pad, useFitBoundsOnce, usePanToSelected } from "./use-map-camera"

/** The slice of MapLibre the camera hooks call; `move()` ends a move as the operator's drag does. */
function fakeMap() {
  const listeners = new Set<() => void>()
  const map = {
    fitBounds: vi.fn(),
    flyTo: vi.fn(),
    jumpTo: vi.fn(),
    getZoom: () => 15,
    getCenter: () => ({ lng: 7.55, lat: 47.51 }),
    on: (_: string, listener: () => void) => listeners.add(listener),
    off: (_: string, listener: () => void) => listeners.delete(listener),
  }
  return { map: map as unknown as MlMap, spies: map, move: () => listeners.forEach((listener) => listener()) }
}

const incidents = [
  { id: "a", location_lat: 47.51, location_lng: 7.55 },
  { id: "b", location_lat: 47.52, location_lng: 7.56 },
] as MapIncident[]

describe("the map's opening view", () => {
  it("fits all Einsätze on the first visit and remembers the view from then on", () => {
    const { map, spies, move } = fakeMap()
    const { rerender } = renderHook(
      ({ shown }) => {
        const settled = useFitBoundsOnce(map, shown, pad)
        useRememberCamera(map, "sturm", settled)
      },
      { initialProps: { shown: [] as MapIncident[] } },
    )
    // Still waiting for the Einsätze: the default view is not a view to remember.
    move()
    expect(readMapCamera("sturm")).toBeNull()

    rerender({ shown: incidents })
    expect(spies.fitBounds).toHaveBeenCalledTimes(1)
    move()
    expect(readMapCamera("sturm")).toEqual({ longitude: 7.55, latitude: 47.51, zoom: 15 })
  })

  it("does not fit again over a remembered view", () => {
    const { map, spies } = fakeMap()
    renderHook(() => useFitBoundsOnce(map, incidents, pad, true))
    expect(spies.fitBounds).not.toHaveBeenCalled()
  })
})

describe("usePanToSelected", () => {
  const select = (quietId: string | null) => {
    const { map, spies } = fakeMap()
    const hook = renderHook(
      ({ selected, trigger, quiet }) => usePanToSelected(map, selected, incidents, trigger, false, pad, quiet),
      { initialProps: { selected: "a", trigger: 0, quiet: quietId } },
    )
    return { spies, ...hook }
  }

  it("flies to an Einsatz opened with «auf Karte»", () => {
    expect(select(null).spies.flyTo).toHaveBeenCalledTimes(1)
  })

  it("keeps the view for the Einsatz the header link brought along, and flies on the next pick", () => {
    const { spies, rerender } = select("a")
    expect(spies.flyTo).not.toHaveBeenCalled()
    // The page lets the quiet id go when the selection moves on.
    rerender({ selected: "b", trigger: 0, quiet: null })
    expect(spies.flyTo).toHaveBeenCalledTimes(1)
    rerender({ selected: "a", trigger: 0, quiet: null })
    expect(spies.flyTo).toHaveBeenCalledTimes(2)
  })
})
