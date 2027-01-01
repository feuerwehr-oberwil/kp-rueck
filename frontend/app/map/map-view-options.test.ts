import { describe, expect, it } from "vitest"
import { act, renderHook } from "@testing-library/react"
import { COLOR_BY_STORAGE_KEY } from "@/lib/kanban-utils"
import { WEATHER_LAYER_STORAGE_KEY } from "@/lib/weather"
import { changeMapView, DEFAULT_MAP_VIEW_OPTIONS, MAP_SWITCHES_STORAGE_KEY, useMapViewOptions, type MapViewChange } from "./map-view-options"

const apply = (...changes: MapViewChange[]) => changes.reduce(changeMapView, DEFAULT_MAP_VIEW_OPTIONS)

describe("changeMapView", () => {
  it("colours by Auftrag while the routes show, then goes back to the pick before", () => {
    const routesOn = apply({ type: 'colorBy', colorBy: 'vehicle' }, { type: 'toggle', option: 'showGroupRoutes' })
    expect(routesOn).toMatchObject({ showGroupRoutes: true, colorBy: 'auftrag' })
    expect(changeMapView(routesOn, { type: 'toggle', option: 'showGroupRoutes' })).toMatchObject({ showGroupRoutes: false, colorBy: 'vehicle' })
    // A colour the operator picked meanwhile stays.
    const repicked = changeMapView(routesOn, { type: 'colorBy', colorBy: 'type' })
    expect(changeMapView(repicked, { type: 'toggle', option: 'showGroupRoutes' }).colorBy).toBe('type')
  })

  it("unwinds the Reko-Editor's colouring inside the routes' one", () => {
    const options = apply(
      { type: 'toggle', option: 'showGroupRoutes' },
      { type: 'rekoColors', on: true },
    )
    expect(options.colorBy).toBe('reko')
    const rekoOff = changeMapView(options, { type: 'rekoColors', on: false })
    expect(rekoOff.colorBy).toBe('auftrag')
    expect(changeMapView(rekoOff, { type: 'toggle', option: 'showGroupRoutes' }).colorBy).toBe('priority')
  })

  it("switches Linien on with Distanz, and leaves them on when Distanz goes off", () => {
    const distanceOn = apply({ type: 'toggle', option: 'showAssignmentLines' }, { type: 'toggle', option: 'showDistances' })
    expect(distanceOn).toMatchObject({ showDistances: true, showAssignmentLines: true })
    expect(changeMapView(distanceOn, { type: 'toggle', option: 'showDistances' })).toMatchObject({ showDistances: false, showAssignmentLines: true })
  })
})

describe("useMapViewOptions", () => {
  it("restores this device's picks and remembers the operator's, never the automatic colourings", () => {
    localStorage.setItem(COLOR_BY_STORAGE_KEY, 'vehicle')
    localStorage.setItem(WEATHER_LAYER_STORAGE_KEY, '1')
    const { result } = renderHook(() => useMapViewOptions())
    expect(result.current[0]).toMatchObject({ colorBy: 'vehicle', showWeather: true })

    act(() => result.current[1]({ type: 'toggle', option: 'showGroupRoutes' }))
    act(() => result.current[1]({ type: 'rekoColors', on: true }))
    expect(result.current[0].colorBy).toBe('reko')
    expect(localStorage.getItem(COLOR_BY_STORAGE_KEY)).toBe('vehicle')

    act(() => result.current[1]({ type: 'colorBy', colorBy: 'type' }))
    act(() => result.current[1]({ type: 'weather', on: false }))
    expect(localStorage.getItem(COLOR_BY_STORAGE_KEY)).toBe('type')
    expect(localStorage.getItem(WEATHER_LAYER_STORAGE_KEY)).toBe('0')
  })

  it("comes back with the switches the operator left, on the next visit", () => {
    const first = renderHook(() => useMapViewOptions())
    act(() => first.result.current[1]({ type: 'toggle', option: 'showVehicleTrails' }))
    act(() => first.result.current[1]({ type: 'toggle', option: 'showLabels' }))
    act(() => first.result.current[1]({ type: 'statusGroup', group: 'completed' }))
    act(() => first.result.current[1]({ type: 'toggle', option: 'showSurfaceWater' }))
    first.unmount()

    const { result } = renderHook(() => useMapViewOptions())
    expect(result.current[0]).toMatchObject({
      showVehicleTrails: false,
      showLabels: false,
      statusFilters: { open: true, active: true, completed: true },
      // Untouched switches keep their defaults, and the surface-water layer always starts off.
      showVehicles: true,
      showSurfaceWater: false,
    })
  })

  it("brings remembered routes back coloured by Auftrag, over the operator's pick", () => {
    localStorage.setItem(COLOR_BY_STORAGE_KEY, 'vehicle')
    localStorage.setItem(MAP_SWITCHES_STORAGE_KEY, JSON.stringify({ showGroupRoutes: true }))
    const { result } = renderHook(() => useMapViewOptions())
    expect(result.current[0]).toMatchObject({ showGroupRoutes: true, colorBy: 'auftrag' })
    act(() => result.current[1]({ type: 'toggle', option: 'showGroupRoutes' }))
    expect(result.current[0].colorBy).toBe('vehicle')
  })

  it("keeps a colouring the operator picked while the routes showed", () => {
    const first = renderHook(() => useMapViewOptions())
    act(() => first.result.current[1]({ type: 'toggle', option: 'showGroupRoutes' }))
    act(() => first.result.current[1]({ type: 'colorBy', colorBy: 'type' }))
    first.unmount()
    expect(renderHook(() => useMapViewOptions()).result.current[0]).toMatchObject({ showGroupRoutes: true, colorBy: 'type' })
  })

  it("stores only the switch that changed, so another window's switches stay", () => {
    const { result } = renderHook(() => useMapViewOptions())
    // Another window switched the vehicles off after this one had read the store.
    localStorage.setItem(MAP_SWITCHES_STORAGE_KEY, JSON.stringify({ showVehicles: false }))
    act(() => result.current[1]({ type: 'toggle', option: 'showLabels' }))
    expect(JSON.parse(localStorage.getItem(MAP_SWITCHES_STORAGE_KEY) ?? '{}')).toEqual({ showVehicles: false, showLabels: false })
  })

  it("ignores a stored switch that is not a boolean", () => {
    localStorage.setItem(MAP_SWITCHES_STORAGE_KEY, JSON.stringify({ showVehicles: 'no', showDistances: true }))
    const { result } = renderHook(() => useMapViewOptions())
    expect(result.current[0]).toMatchObject({ showVehicles: true, showDistances: true })
  })
})
