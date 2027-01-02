import { createContext, useContext, type ReactNode } from "react"
import { beforeEach, describe, expect, it } from "vitest"
import { act, renderHook } from "@testing-library/react"
import { COLOR_BY_STORAGE_KEY } from "@/lib/kanban-utils"
import { LEGEND_OPEN_STORAGE_KEY, useLegendOpen } from "@/lib/hooks/use-map-memory"
import { changeMapView, DEFAULT_MAP_VIEW_OPTIONS, MAP_SWITCHES_STORAGE_KEY, OUTDATED_SWITCHES_STORAGE_KEY, useMapViewOptions, type MapViewChange, type MapViewOptions } from "./use-map-view-options"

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

  it("leaves no trace of the routes' colouring when they go off under the Reko-Editor", () => {
    const allOff = apply(
      { type: 'colorBy', colorBy: 'vehicle' },
      { type: 'toggle', option: 'showGroupRoutes' },
      { type: 'rekoColors', on: true },
      { type: 'allOff' },
    )
    expect(allOff.colorBy).toBe('reko')
    expect(changeMapView(allOff, { type: 'rekoColors', on: false }).colorBy).toBe('vehicle')
  })

  it("switches Linien on with Distanz, leaves them on when Distanz goes off, and takes Distanz off with them", () => {
    const distanceOn = apply({ type: 'toggle', option: 'showDistances' })
    expect(distanceOn).toMatchObject({ showDistances: true, showAssignmentLines: true })
    expect(changeMapView(distanceOn, { type: 'toggle', option: 'showDistances' })).toMatchObject({ showDistances: false, showAssignmentLines: true })
    expect(changeMapView(distanceOn, { type: 'toggle', option: 'showAssignmentLines' })).toMatchObject({ showDistances: false, showAssignmentLines: false })
  })

  it("goes back to the quiet map with «Alle Ebenen aus», and keeps vehicles, labels and the colouring picked before", () => {
    const busy = apply(
      { type: 'colorBy', colorBy: 'vehicle' },
      { type: 'toggle', option: 'showLabels' },
      { type: 'toggle', option: 'showDistances' },
      { type: 'toggle', option: 'showVehicleTrails' },
      { type: 'toggle', option: 'showGroupRoutes' },
      { type: 'toggle', option: 'showWeather' },
      { type: 'closureEntered' },
    )
    expect(changeMapView(busy, { type: 'allOff' })).toMatchObject({
      ...DEFAULT_MAP_VIEW_OPTIONS, showLabels: false, colorBy: 'vehicle', pickedColor: 'vehicle',
    })
  })
})

const Page = createContext<[string, boolean]>(['priority', false])
let page: { options: MapViewOptions; changeView: (change: MapViewChange) => void }
function PageOptions({ children }: { children: ReactNode }) {
  const [options, changeView, restored] = useMapViewOptions()
  page = { options, changeView }
  return <Page.Provider value={[options.colorBy, restored]}>{children}</Page.Provider>
}

describe("useMapViewOptions", () => {
  beforeEach(() => localStorage.clear())

  it("starts on the quiet map, whatever this device stored against the defaults before it", () => {
    localStorage.setItem(OUTDATED_SWITCHES_STORAGE_KEY, JSON.stringify({ showClosures: true, showVehicleTrails: true, showVehicles: false }))
    const { result } = renderHook(() => useMapViewOptions())
    expect(result.current[0]).toMatchObject({
      showVehicles: true, showLabels: true, showClosures: false, showAssignmentLines: false, showDistances: false,
      showVehicleTrails: false, showGroupRoutes: false, showWeather: false,
    })
    expect(localStorage.getItem(OUTDATED_SWITCHES_STORAGE_KEY)).toBeNull()
  })

  it("keeps the Sperrungen on, also on the next visit, once one was entered here", () => {
    const first = renderHook(() => useMapViewOptions())
    act(() => first.result.current[1]({ type: 'closureEntered' }))
    first.unmount()
    expect(renderHook(() => useMapViewOptions()).result.current[0].showClosures).toBe(true)
  })

  it("stores an entered Sperrung also when another window switched them off meanwhile", () => {
    const first = renderHook(() => useMapViewOptions())
    act(() => first.result.current[1]({ type: 'toggle', option: 'showClosures' }))
    localStorage.setItem(MAP_SWITCHES_STORAGE_KEY, JSON.stringify({ showClosures: false }))
    act(() => first.result.current[1]({ type: 'closureEntered' }))
    first.unmount()
    expect(renderHook(() => useMapViewOptions()).result.current[0].showClosures).toBe(true)
  })

  it("keeps Auftrag picked by hand over «Alle Ebenen aus», here and on the next visit", () => {
    localStorage.setItem(COLOR_BY_STORAGE_KEY, 'vehicle')
    const first = renderHook(() => useMapViewOptions())
    act(() => first.result.current[1]({ type: 'toggle', option: 'showGroupRoutes' }))
    act(() => first.result.current[1]({ type: 'colorBy', colorBy: 'auftrag' }))
    act(() => first.result.current[1]({ type: 'allOff' }))
    expect(first.result.current[0]).toMatchObject({ showGroupRoutes: false, colorBy: 'auftrag' })
    first.unmount()
    expect(renderHook(() => useMapViewOptions()).result.current[0]).toMatchObject({ showGroupRoutes: false, colorBy: 'auftrag' })
  })

  it("does not open a closed legend with the remembered routes, and opens it for a live switch", () => {
    localStorage.setItem(LEGEND_OPEN_STORAGE_KEY, 'false')
    localStorage.setItem(MAP_SWITCHES_STORAGE_KEY, JSON.stringify({ showGroupRoutes: true }))
    // Nested as on the page: the legend's effects run before the page restores its options.
    const { result } = renderHook(() => useLegendOpen(true, ...useContext(Page)), { wrapper: PageOptions })
    expect(page.options).toMatchObject({ showGroupRoutes: true, colorBy: 'auftrag' })
    expect(result.current.open).toBe(false)

    act(() => page.changeView({ type: 'toggle', option: 'showGroupRoutes' }))
    expect(result.current.open).toBe(false)
    act(() => page.changeView({ type: 'toggle', option: 'showGroupRoutes' }))
    expect(result.current.open).toBe(true)
  })

  it("restores this device's picks and remembers the operator's, never the automatic colourings", () => {
    localStorage.setItem(COLOR_BY_STORAGE_KEY, 'vehicle')
    const { result } = renderHook(() => useMapViewOptions())
    expect(result.current[0]).toMatchObject({ colorBy: 'vehicle' })

    act(() => result.current[1]({ type: 'toggle', option: 'showGroupRoutes' }))
    act(() => result.current[1]({ type: 'rekoColors', on: true }))
    expect(result.current[0].colorBy).toBe('reko')
    expect(localStorage.getItem(COLOR_BY_STORAGE_KEY)).toBe('vehicle')

    act(() => result.current[1]({ type: 'colorBy', colorBy: 'type' }))
    expect(localStorage.getItem(COLOR_BY_STORAGE_KEY)).toBe('type')
  })

  it("comes back with the switches the operator left, on the next visit", () => {
    const first = renderHook(() => useMapViewOptions())
    act(() => first.result.current[1]({ type: 'toggle', option: 'showVehicleTrails' }))
    act(() => first.result.current[1]({ type: 'toggle', option: 'showLabels' }))
    act(() => first.result.current[1]({ type: 'statusGroup', group: 'completed' }))
    first.unmount()

    const { result } = renderHook(() => useMapViewOptions())
    expect(result.current[0]).toMatchObject({
      showVehicleTrails: true,
      showLabels: false,
      statusFilters: { open: true, active: true, completed: true },
      // Untouched switches keep their defaults.
      showVehicles: true,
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
    localStorage.setItem(MAP_SWITCHES_STORAGE_KEY, JSON.stringify({ showVehicles: 'no', showLabels: false }))
    const { result } = renderHook(() => useMapViewOptions())
    expect(result.current[0]).toMatchObject({ showVehicles: true, showLabels: false })
  })
})
