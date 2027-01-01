import { renderHook } from "@testing-library/react"
import type { Map as MlMap } from "maplibre-gl"
import { expect, it, vi } from "vitest"
import type { MapIncident } from "@/lib/map-incident"
import { inView } from "@/lib/map-view"
import { pad, usePanToSelected } from "./use-map-camera"

/** A 1000×500 map on which 1° is 100 px, [0, 0] in its top-left corner. */
function fakeMap() {
  const flyTo = vi.fn()
  const map = {
    getContainer: () => ({ clientWidth: 1000, clientHeight: 500 }),
    project: ([lng, lat]: [number, number]) => ({ x: lng * 100, y: -lat * 100 }),
    getZoom: () => 14,
    flyTo,
  } as unknown as MlMap
  return { map, flyTo }
}
const at = (id: string, lat: number, lng: number) => ({ id, location_lat: lat, location_lng: lng }) as MapIncident

it("a pin under the map's chrome is not in view", () => {
  const { map } = fakeMap()
  const legend = { left: 700, right: 1000, top: 200, bottom: 500, width: 300, height: 300 }
  expect(inView(map, [-3, 9], [])).toBe(true)
  expect(inView(map, [-3, 9], [legend])).toBe(false)
  expect(inView(map, [-1, 9], [legend])).toBe(true)
  expect(inView(map, [-1, 11], [])).toBe(false)
  expect(inView(map, [-1, 9.95], [], 12)).toBe(false)
})

const noCovers = () => []

it("the map moves for a selected pin only when it is out of view", () => {
  const { map, flyTo } = fakeMap()
  const incidents = [at("near", -2, 5), at("far", -2, 40)]
  const view = renderHook(({ id }) => usePanToSelected(map, id, incidents, 0, false, pad, noCovers), { initialProps: { id: "near" } })
  expect(flyTo).not.toHaveBeenCalled()
  view.rerender({ id: "far" })
  expect(flyTo).toHaveBeenCalledWith(expect.objectContaining({ center: [40, -2], zoom: 14 }))
})
