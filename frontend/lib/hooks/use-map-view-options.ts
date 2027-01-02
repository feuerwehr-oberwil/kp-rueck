import { useCallback, useEffect, useRef, useState } from "react"
import { COLOR_BY_STORAGE_KEY, type ColorByDimension } from "@/lib/kanban-utils"
import type { StatusGroup } from "@/lib/types/incidents"
import { isRecord, readJson, removeItem, writeJson } from "@/lib/utils/safe-storage"

/** What «Ebenen» on the Lagekarte switches of the page's own: which Einsätze, which marks, which colours.
 *  The layers under them are in `lib/map-layers/selection.ts`. */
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
  /** The colouring on the map: the newest automatic one, else the operator's pick. */
  colorBy: ColorByDimension
  /** The operator's own pick under the automatic colourings. */
  pickedColor: ColorByDimension
  /** What colours the markers by itself now, the newest last. A pick ends all of it. */
  automaticColors: readonly AutomaticColor[]
}

/** «Aufträge» colours by Auftrag while it is on, the Reko-Editor by Reko-Person. */
type AutomaticColor = 'auftrag' | 'reko'

/** The quiet map: the base map, our vehicles, the Sperrungen and the Einsätze with their labels. */
export const DEFAULT_MAP_VIEW_OPTIONS: MapViewOptions = {
  statusFilters: { open: true, active: true, completed: false },
  showLabels: true,
  showAssignmentLines: false,
  showDistances: false,
  showVehicleTrails: false,
  showVehicles: true,
  showClosures: true,
  showGroupRoutes: false,
  showWeather: false,
  colorBy: 'priority',
  pickedColor: 'priority',
  automaticColors: [],
}

export type MapToggle = 'showLabels' | 'showAssignmentLines' | 'showDistances' | 'showVehicleTrails' | 'showVehicles' | 'showClosures' | 'showGroupRoutes' | 'showWeather'

export type MapViewChange =
  | { type: 'toggle'; option: MapToggle }
  /** Somebody entered a Sperrung here: what they drew shows, also where Sperrungen were off. */
  | { type: 'closureEntered' }
  /** «Alle Ebenen aus»: everything the quiet map does not have. */
  | { type: 'allOff' }
  | { type: 'statusGroup'; group: StatusGroup }
  /** The operator's own pick: the menu, P/K/F/T/A, the command palette. */
  | { type: 'colorBy'; colorBy: ColorByDimension }
  /** The Reko-Editor opens (colours by Reko-Person) or closes (back to the colouring before). */
  | { type: 'rekoColors'; on: boolean }
  /** What this device remembered, read once after mount. */
  | { type: 'restore'; colorBy: ColorByDimension | null; switches: StoredSwitches }

/**
 * Plain-letter shortcuts for «Färben nach», German mnemonics: P­riorität,
 * Re**k**o-Person, F­ahrzeug, Einsatzart (= T­yp), A­uftrag. Ordered — «Ebenen» maps over this
 * list, so the menu and the keys can't drift. The letters s/z/e/r/l/i/g are other map shortcuts.
 */
export const COLOR_BY_SHORTCUTS: ReadonlyArray<readonly [key: string, dim: ColorByDimension]> = [
  ['p', 'priority'],
  ['k', 'reko'],
  ['f', 'vehicle'],
  ['t', 'type'],
  ['a', 'auftrag'],
]

/** The switches this device remembers as one value, beside «Färben nach» (its own key). */
const SAVED_TOGGLES = [
  'showLabels',
  'showAssignmentLines',
  'showDistances',
  'showVehicleTrails',
  'showVehicles',
  'showClosures',
  'showGroupRoutes',
  'showWeather',
] as const satisfies readonly MapToggle[]
const STATUS_GROUPS = ['open', 'active', 'completed'] as const satisfies readonly StatusGroup[]
type SavedSwitches = Pick<MapViewOptions, (typeof SAVED_TOGGLES)[number] | 'statusFilters'>
/** What is stored: the switches, and whether «Färben nach» was picked while the routes showed –
 *  that pick then stands over the routes' own colouring on the next visit, as it did on this one. */
type StoredSwitches = Partial<SavedSwitches> & { colorPickedOverRoutes?: boolean }

export const MAP_SWITCHES_STORAGE_KEY = 'kp-map-switches'
/** Holds switches that were stored against other defaults: removed unread, so each device starts on the quiet map. */
export const OUTDATED_SWITCHES_STORAGE_KEY = 'kp-map-viewSwitches'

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
  // An entered Sperrung is stored also when they were on here: another window may have stored «off».
  const toggles = SAVED_TOGGLES.filter((option) => before[option] !== after[option] || (option === 'showClosures' && change.type === 'closureEntered'))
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

/** Switches Linien or Distanz. A distance measures a line: Distanz on brings Linien, Linien off
 *  takes Distanz along. The Lagekarte and the wall map. */
export function toggleLines<T extends Pick<MapViewOptions, 'showAssignmentLines' | 'showDistances'>>(
  options: T,
  option: 'showAssignmentLines' | 'showDistances',
): T {
  const on = !options[option]
  return option === 'showDistances'
    ? { ...options, showDistances: on, showAssignmentLines: on || options.showAssignmentLines }
    : { ...options, showAssignmentLines: on, showDistances: on && options.showDistances }
}

/** Starts or ends one automatic colouring; the others and the operator's pick stay under it. */
function colorAutomatically(options: MapViewOptions, color: AutomaticColor, on: boolean): MapViewOptions {
  const others = options.automaticColors.filter((one) => one !== color)
  const automaticColors = on ? [...others, color] : others
  return { ...options, automaticColors, colorBy: automaticColors.at(-1) ?? options.pickedColor }
}

/**
 * The one way the Lagekarte's view options change (pure – `useMapViewOptions` stores and persists).
 * The couplings live here: Linien with Distanz (`toggleLines`), and «Aufträge» and the Reko-Editor
 * each colour the markers for as long as they are on.
 */
export function changeMapView(options: MapViewOptions, change: MapViewChange): MapViewOptions {
  switch (change.type) {
    case 'toggle': {
      if (change.option === 'showDistances' || change.option === 'showAssignmentLines') return toggleLines(options, change.option)
      const on = !options[change.option]
      if (change.option === 'showGroupRoutes') return colorAutomatically({ ...options, showGroupRoutes: on }, 'auftrag', on)
      return { ...options, [change.option]: on }
    }
    case 'closureEntered':
      return { ...options, showClosures: true }
    case 'allOff':
      return colorAutomatically(
        {
          ...options,
          showGroupRoutes: false,
          showAssignmentLines: false,
          showDistances: false,
          showVehicleTrails: false,
          showWeather: false,
        },
        'auftrag',
        false,
      )
    case 'statusGroup':
      return {
        ...options,
        statusFilters: { ...options.statusFilters, [change.group]: !options.statusFilters[change.group] },
      }
    case 'colorBy':
      return { ...options, colorBy: change.colorBy, pickedColor: change.colorBy, automaticColors: [] }
    case 'rekoColors':
      return colorAutomatically(options, 'reko', change.on)
    case 'restore': {
      const { colorPickedOverRoutes, ...switches } = change.switches
      const restored = { ...options, ...switches, pickedColor: change.colorBy ?? options.pickedColor }
      // Two windows store their switches one by one, so Distanz can come back without its lines.
      restored.showDistances &&= restored.showAssignmentLines
      // Remembered routes come back as a switch-on shows them, coloured by Auftrag – unless the
      // operator picked a colouring while they showed.
      return colorAutomatically(restored, 'auftrag', restored.showGroupRoutes && !colorPickedOverRoutes)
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
 * (`MAP_SWITCHES_STORAGE_KEY`) and the «Färben nach» pick (shared with the board,
 * `COLOR_BY_STORAGE_KEY`). Not remembered: the automatic colourings, so a reload with the routes hidden is not stuck on Auftrag.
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
    removeItem(OUTDATED_SWITCHES_STORAGE_KEY)
    const saved = localStorage.getItem(COLOR_BY_STORAGE_KEY)
    const restore: MapViewChange = {
      type: 'restore',
      colorBy: isColorByDimension(saved) ? saved : null,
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
  }, [])
  return [options, changeView, restored] as const
}
