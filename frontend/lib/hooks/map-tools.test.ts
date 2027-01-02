import { act, renderHook, waitFor } from "@testing-library/react"
import type { Map as MlMap } from "maplibre-gl"
import { describe, expect, it, vi } from "vitest"
import type { LatLngPoint } from "@/lib/map-view"
import { useMapImage } from "./use-map-image"
import { useMeasuring } from "./use-measuring"
import { useOwnMap } from "./use-own-map"
import { useOutsideCount } from "./use-outside-count"
import { useShowPlace } from "./use-show-place"

/** A 1000×500 map on which 1° is 100 px, [0, 0] in its top-left corner; `shift` pans it. */
function fakeMap() {
  const listeners = new Map<string, (event: object) => void>()
  const surface = document.createElement("div")
  const pin = surface.appendChild(document.createElement("button"))
  const canvas = surface.appendChild(document.createElement("canvas"))
  const view = { shift: 0 }
  const easeTo = vi.fn()
  const images = new Set<string>()
  const map = {
    on: (name: string, listener: (event: object) => void) => listeners.set(name, listener),
    off: (name: string) => listeners.delete(name),
    getContainer: () => ({ clientWidth: 1000, clientHeight: 500 }),
    getCanvasContainer: () => surface,
    getCanvas: () => canvas,
    getZoom: () => 13,
    project: ([lng, lat]: [number, number]) => ({ x: lng * 100 - view.shift, y: -lat * 100 }),
    unproject: ([x, y]: [number, number]) => ({ lng: x / 100, lat: -y / 100 }),
    hasImage: (id: string) => images.has(id),
    addImage: (id: string) => images.add(id),
    easeTo,
  } as unknown as MlMap
  return { map, view, pin, canvas, easeTo, images, fire: (name: string, event = {}) => act(() => listeners.get(name)?.(event)) }
}

const click = (target: HTMLElement, x: number, y: number, detail = 1, from = x) =>
  act(() => {
    target.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: from, clientY: y }))
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: x, clientY: y, detail }))
  })

describe("«Messen»", () => {
  it("sets a point per click, on a pin too, which then selects nothing", () => {
    const { map, pin, canvas } = fakeMap()
    const picked = vi.fn()
    pin.addEventListener("click", picked)
    const { result } = renderHook(() => useMeasuring(map))
    click(pin, 100, 100)
    expect(picked).toHaveBeenCalledOnce()
    act(() => result.current.toggle())
    click(canvas, 100, 100)
    click(pin, 200, 100)
    expect(picked).toHaveBeenCalledOnce()
    expect(result.current.points).toEqual([[1, -1], [2, -1]])
    act(() => result.current.undo())
    expect(result.current.points).toEqual([[1, -1]])
  })

  it("takes neither a drag nor the second half of a double click as a point, and Escape ends it", () => {
    const { map, canvas } = fakeMap()
    const { result } = renderHook(() => useMeasuring(map))
    act(() => result.current.toggle())
    click(canvas, 300, 100, 1, 100)
    click(canvas, 100, 100, 2)
    expect(result.current.points).toEqual([])
    click(canvas, 100, 100)
    act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })))
    expect(result.current).toMatchObject({ active: false, points: [] })
  })
})

it("counts the Einsätze outside the map, and the ones under its chrome, whenever the map rests", () => {
  const { map, view, fire } = fakeMap()
  const points: LatLngPoint[] = [[-1, 1], [-1, 9], [-1, 20]]
  const covers = () => [{ left: 840, right: 1000, top: 0, bottom: 500, width: 160, height: 500 }]
  const root = { current: document.createElement("div") }
  const { result } = renderHook(() => useOutsideCount(map, points, root, covers))
  expect(result.current).toBe(2)
  view.shift = 500
  fire("moveend")
  expect(result.current).toBe(2)
  view.shift = 80
  fire("moveend")
  expect(result.current).toBe(1)
})

it("counts again when a list opens over the map, without the map moving", async () => {
  const { map } = fakeMap()
  const points: LatLngPoint[] = [[-4, 5]]
  const root = { current: document.createElement("div") }
  const covers = () => (root.current.childElementCount > 0 ? [{ left: 0, right: 1000, top: 300, bottom: 500, width: 1000, height: 200 }] : [])
  const { result } = renderHook(() => useOutsideCount(map, points, root, covers))
  expect(result.current).toBe(0)
  act(() => void root.current.append(document.createElement("section")))
  await waitFor(() => expect(result.current).toBe(1))
})

it("adds a sign again when a new style has lost it", () => {
  const { map, images, fire } = fakeMap()
  const draw = () => ({}) as ImageData
  renderHook(() => useMapImage(map, "valve", draw))
  expect(images.has("valve")).toBe(true)
  images.clear()
  fire("styleimagemissing", { id: "other" })
  expect(images.size).toBe(0)
  fire("styleimagemissing", { id: "valve" })
  expect(images.has("valve")).toBe(true)
})

it("goes to a picked address, near enough to read its houses", () => {
  const { map, easeTo } = fakeMap()
  renderHook(() => useShowPlace(map, place))
  expect(easeTo).toHaveBeenCalledExactlyOnceWith({ center: [7.5, 47.5], zoom: 16 })
})
const place = { lat: 47.5, lon: 7.5 }

it("knows of no own map until the server has answered, so that the map in view stays", async () => {
  const copy = { base: { version: "2026-09-01", bounds: [7.4, 47.4, 7.6, 47.6], min_zoom: 0, max_zoom: 14 }, photo: null }
  const fetched = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json(copy))
  const { result } = renderHook(() => useOwnMap(true))
  expect(result.current).toBeNull()
  await waitFor(() => expect(result.current).toEqual(copy))
  fetched.mockRejectedValueOnce(new Error("offline"))
  const failed = renderHook(() => useOwnMap(true))
  await waitFor(() => expect(failed.result.current).toEqual({ base: null, photo: null }))
  fetched.mockRestore()
})
