import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { renderHook } from "@testing-library/react"
import type { Map as MlMap } from "maplibre-gl"
import { GROUND_FIRST_MS, useGroundFirst } from "./use-ground-first"
import { useTilesState } from "./use-tiles-state"

function fakeMap() {
  const listeners = new Map<string, () => void>()
  const loaded: Record<string, boolean> = { base: false, "kp-layer-flood": false }
  const map = {
    on: (name: string, listener: () => void) => listeners.set(name, listener),
    off: (name: string) => listeners.delete(name),
    getSource: (id: string) => (id in loaded ? {} : undefined),
    isSourceLoaded: (id: string) => loaded[id],
    getStyle: () => ({ sources: { base: { type: "vector" }, "kp-layer-flood": { type: "raster" } } }),
  }
  return { map: map as unknown as MlMap, loaded, fire: (name: string) => listeners.get(name)?.() }
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe("useTilesState", () => {
  it("is loading until the first view is there, and later only when a pan takes long", () => {
    const { map, loaded, fire } = fakeMap()
    const onChange = vi.fn()
    renderHook(() => useTilesState(map, "kp-layer-flood", true, onChange))
    fire("render")
    expect(onChange.mock.calls).toEqual([["loading"]])
    loaded["kp-layer-flood"] = true
    fire("render")
    expect(onChange).toHaveBeenLastCalledWith("ready")

    loaded["kp-layer-flood"] = false
    fire("render")
    vi.advanceTimersByTime(900)
    expect(onChange).toHaveBeenLastCalledWith("ready")
    vi.advanceTimersByTime(200)
    expect(onChange).toHaveBeenLastCalledWith("loading")
  })
})

describe("useGroundFirst", () => {
  it("starts with the base map, whatever a layer still waits for", () => {
    const { map, loaded, fire } = fakeMap()
    const start = vi.fn()
    renderHook(() => useGroundFirst(map, start))
    fire("sourcedata")
    expect(start).not.toHaveBeenCalled()
    loaded.base = true
    fire("sourcedata")
    vi.advanceTimersByTime(GROUND_FIRST_MS)
    expect(start).toHaveBeenCalledOnce()
  })

  it("starts without a base map that does not come", () => {
    const start = vi.fn()
    renderHook(() => useGroundFirst(fakeMap().map, start))
    vi.advanceTimersByTime(GROUND_FIRST_MS - 1)
    expect(start).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(start).toHaveBeenCalledOnce()
  })
})
