import { useCallback, useEffect, useRef, useState } from "react"
import { COLOR_BY_STORAGE_KEY, type ColorByDimension } from "@/lib/kanban-utils"
import type { StatusGroup } from "@/lib/types/incidents"
import { isRecord, readJson, writeJson } from "@/lib/utils/safe-storage"
import { readWeatherLayerPref, writeWeatherLayerPref } from "@/lib/weather"

/** Everything «Ansicht» on the Lagekarte decides: which Einsätze, which layers, which colours. */
export interface MapViewOptions {
  statusFilters: Record<StatusGroup, boolean>
  showLabels: boolean
  /** Zuweisungslinien and Distanz draw from vehicle GPS – the page offers them only with GPS. */
  showAssignmentLines: boolean
  showDistances: boolean
  /** Fahrspuren (where each vehicle drove) and the vehicle pills – offered only with GPS too. */
  showVehicleTrails: boolean
  showVehicles: boolean
  showClosures: boolean
  showGroupRoutes: boolean
  /** «Wetter»: the radar layer – offered only when the backend serves weather. */
  showWeather: boolean
  /** The federal surface-water map. Not remembered: it starts off on every load. */
  showSurfaceWater: boolean
  colorBy: ColorByDimension
  /** Where «Färben nach» goes back to when an automatic colouring ends: «Aufträge anzeigen»
   *  colours by Auftrag, the Reko-Editor by Reko-Person. */
  colorByBefore: Record<'routes' | 'reko', ColorByDimension>
}

export const DEFAULT_MAP_VIEW_OPTIONS: MapViewOptions = {
  statusFilters: { open: true, active: true, completed: false },
  showLabels: true,
  showAssignmentLines: true,
  showDistances: false,
  showVehicleTrails: true,
  showVehicles: true,
  showClosures: true,
  showGroupRoutes: false,
  showWeather: false,
  showSurfaceWater: false,
  colorBy: 'priority',
  colorByBefore: { routes: 'priority', reko: 'priority' },
}

export type MapViewChange =
  | { type: 'toggle'; option: 'showLabels' | 'showAssignmentLines' | 'showDistances' | 'showVehicleTrails' | 'showVehicles' | 'showClosures' | 'showGroupRoutes' | 'showSurfaceWater' }
  | { type: 'statusGroup'; group: StatusGroup }
  /** The operator's own pick: the menu, P/K/F/T/A, the command palette. */
  | { type: 'colorBy'; colorBy: ColorByDimension }
  /** The Reko-Editor opens (colours by Reko-Person) or closes (back to the colouring before). */
  | { type: 'rekoColors'; on: boolean }
  | { type: 'weather'; on: boolean }
  /** What this device remembered, read once after mount. */
  | { type: 'restore'; colorBy: ColorByDimension | null; showWeather: boolean; switches: StoredSwitches }

/** The «Ansicht» switches this device remembers as one value, beside «Färben nach» and «Wetter»
 *  (their own keys). The surface-water layer is left out on purpose: it starts off on every load. */
const SAVED_TOGGLES = [
  'showLabels',
  'showAssignmentLines',
  'showDistances',
  'showVehicleTrails',
  'showVehicles',
  'showClosures',
  'showGroupRoutes',
] as const satisfies readonly (keyof MapViewOptions)[]
const STATUS_GROUPS = ['open', 'active', 'completed'] as const satisfies readonly StatusGroup[]
type SavedSwitches = Pick<MapViewOptions, (typeof SAVED_TOGGLES)[number] | 'statusFilters'>
/** What is stored: the switches, and whether «Färben nach» was picked while the routes showed –
 *  that pick then stands over the routes' own colouring on the next visit, as it did on this one. */
type StoredSwitches = Partial<SavedSwitches> & { colorPickedOverRoutes?: boolean }

export const MAP_SWITCHES_STORAGE_KEY = 'kp-map-viewSwitches'

/** The stored switches, each taken only when it is a boolean: a value from another build costs
 *  that one switch its memory, not the rest. */
function readSavedSwitches(): StoredSwitches {
  const stored = readJson(MAP_SWITCHES_STORAGE_KEY, isRecord, null)
  if (!stored) return {}
  const switches: StoredSwitches = {}
  if (typeof stored.colorPickedOverRoutes === 'boolean') switches.colorPickedOverRoutes = stored.colorPickedOverRoutes
  for (const option of SAVED_TOGGLES) {
    const value = stored[option]
    if (typeof value === 'boolean') switches[option] = value
  }
  const groups = stored.statusFilters
  if (isRecord(groups)) {
    const statusFilters = { ...DEFAULT_MAP_VIEW_OPTIONS.statusFilters }
    for (const group of STATUS_GROUPS) {
      const value = groups[group]
      if (typeof value === 'boolean') statusFilters[group] = value
    }
    switches.statusFilters = statusFilters
  }
  return switches
}

/**
 * Stores the switches a change moved, merged into what is stored: another window's switches that
 * this change did not touch stay as that window left them. Idempotent.
 */
function rememberChangedSwitches(before: MapViewOptions, after: MapViewOptions, change: MapViewChange) {
  const toggles = SAVED_TOGGLES.filter((option) => before[option] !== after[option])
  const groups = STATUS_GROUPS.filter((group) => before.statusFilters[group] !== after.statusFilters[group])
  if (toggles.length === 0 && groups.length === 0 && change.type !== 'colorBy') return
  const stored = readSavedSwitches()
  // A pick while the routes show stands over their colouring; switching the routes starts anew.
  if (change.type === 'colorBy') stored.colorPickedOverRoutes = before.showGroupRoutes
  else if (toggles.includes('showGroupRoutes')) stored.colorPickedOverRoutes = false
  for (const option of toggles) stored[option] = after[option]
  if (groups.length > 0) {
    const statusFilters = stored.statusFilters ?? { ...DEFAULT_MAP_VIEW_OPTIONS.statusFilters }
    for (const group of groups) statusFilters[group] = after.statusFilters[group]
    stored.statusFilters = statusFilters
  }
  writeJson(MAP_SWITCHES_STORAGE_KEY, stored)
}

/**
 * The one way the Lagekarte's view options change (pure – `useMapViewOptions` stores and persists).
 * The couplings live here: Distanz on switches Linien on (a distance measures a line), and
 * «Aufträge anzeigen» and the Reko-Editor each colour the markers for as long as they are on.
 */
export function changeMapView(options: MapViewOptions, change: MapViewChange): MapViewOptions {
  switch (change.type) {
    case 'toggle': {
      const on = !options[change.option]
      if (change.option === 'showDistances') {
        return { ...options, showDistances: on, showAssignmentLines: on || options.showAssignmentLines }
      }
      if (change.option === 'showGroupRoutes') {
        if (on) {
          return {
            ...options,
            showGroupRoutes: true,
            colorBy: 'auftrag',
            colorByBefore: { ...options.colorByBefore, routes: options.colorBy },
          }
        }
        const colorBy = options.colorBy === 'auftrag' ? options.colorByBefore.routes : options.colorBy
        return { ...options, showGroupRoutes: false, colorBy }
      }
      return { ...options, [change.option]: on }
    }
    case 'statusGroup':
      return {
        ...options,
        statusFilters: { ...options.statusFilters, [change.group]: !options.statusFilters[change.group] },
      }
    case 'colorBy':
      return { ...options, colorBy: change.colorBy }
    case 'rekoColors':
      if (change.on) {
        return { ...options, colorBy: 'reko', colorByBefore: { ...options.colorByBefore, reko: options.colorBy } }
      }
      return { ...options, colorBy: options.colorBy === 'reko' ? options.colorByBefore.reko : options.colorBy }
    case 'weather':
      return { ...options, showWeather: change.on }
    case 'restore': {
      const { colorPickedOverRoutes, ...switches } = change.switches
      // The operator's own pick: under the routes' colouring when a restore ran before this one.
      const picked = change.colorBy ?? (options.colorBy === 'auftrag' && options.showGroupRoutes ? options.colorByBefore.routes : options.colorBy)
      const restored = { ...options, ...switches, colorBy: picked, showWeather: change.showWeather }
      // Remembered routes come back as a switch-on shows them, coloured by Auftrag – unless the
      // operator picked a colouring while they showed.
      return restored.showGroupRoutes && !colorPickedOverRoutes
        ? { ...restored, colorBy: 'auftrag', colorByBefore: { ...restored.colorByBefore, routes: picked } }
        : restored
    }
  }
}

const COLOR_BY_DIMENSIONS: ReadonlySet<string> = new Set<ColorByDimension>(['priority', 'reko', 'vehicle', 'type', 'auftrag'])

function isColorByDimension(value: string | null): value is ColorByDimension {
  return value !== null && COLOR_BY_DIMENSIONS.has(value)
}

/**
 * The Lagekarte's view options as one state with one change function (`changeMapView`).
 * This device remembers them, so the map comes back as the operator left it: the switches
 * (`MAP_SWITCHES_STORAGE_KEY`), the «Färben nach» pick (shared with the board,
 * `COLOR_BY_STORAGE_KEY`) and «Wetter». Not remembered: the surface-water layer, and the automatic
 * colourings, so a reload with the routes hidden is not stuck on Auftrag.
 * The third value says that the remembered options are in (`useLegendOpen`).
 */
export function useMapViewOptions() {
  const [options, setOptions] = useState(DEFAULT_MAP_VIEW_OPTIONS)
  const [restored, setRestored] = useState(false)
  // Once, also under StrictMode: a second restore would undo a colouring an editor took meanwhile.
  const read = useRef(false)
  useEffect(() => {
    if (read.current) return
    read.current = true
    const saved = localStorage.getItem(COLOR_BY_STORAGE_KEY)
    const restore: MapViewChange = {
      type: 'restore',
      colorBy: isColorByDimension(saved) ? saved : null,
      showWeather: readWeatherLayerPref(),
      switches: readSavedSwitches(),
    }
    setOptions((current) => changeMapView(current, restore))
    setRestored(true)
  }, [])
  // Stable: the page's keydown handler and the command palette close over it.
  const changeView = useCallback((change: MapViewChange) => {
    setOptions((current) => {
      const next = changeMapView(current, change)
      // In the updater because only it knows the state the change met; safe there, as the write
      // is idempotent.
      rememberChangedSwitches(current, next, change)
      return next
    })
    if (change.type === 'colorBy') localStorage.setItem(COLOR_BY_STORAGE_KEY, change.colorBy)
    if (change.type === 'weather') writeWeatherLayerPref(change.on)
  }, [])
  return [options, changeView, restored] as const
}
