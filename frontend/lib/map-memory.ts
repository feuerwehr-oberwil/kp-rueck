/**
 * What the Lagekarte (`/map`) remembers, so that board → map returns to the view the operator left:
 *
 * - per device (localStorage): the «Ansicht» switches (`app/map/map-view-options.ts`), the legend
 *   open or closed (`components/map-legend.tsx`) and, per Ereignis, zoom and position (here);
 * - for the browser session (sessionStorage), per Ereignis: the open rail editor and the search text.
 *
 * The wall screen `/display/map` remembers nothing: it passes no `cameraKey` to MapView.
 */

import { isRecord, readJson, writeJson } from "@/lib/utils/safe-storage"

/**
 * The header link «Karte» and `G M`: the Einsatz stays selected and the map keeps its view. A plain
 * `/map?highlight=<id>` is «auf Karte» on one Einsatz and flies to it.
 */
const KEEP_VIEW_PARAM = "view"
const KEEP_VIEW_VALUE = "keep"

/** Where «Karte» and `G M` go. The id is encoded: it makes a round trip through the URL. */
export function mapHrefKeepingView(selectedIncidentId?: string | null): string {
  return selectedIncidentId
    ? `/map?highlight=${encodeURIComponent(selectedIncidentId)}&${KEEP_VIEW_PARAM}=${KEEP_VIEW_VALUE}`
    : "/map"
}

/** True when the address asks the map to keep its view (see `mapHrefKeepingView`). */
export function keepsMapView(searchParams: { get(name: string): string | null }): boolean {
  return searchParams.get(KEEP_VIEW_PARAM) === KEEP_VIEW_VALUE
}

export interface MapCamera {
  longitude: number
  latitude: number
  zoom: number
}

const CAMERA_STORAGE_KEY = "kp-map-camera"
/** The newest Ereignisse keep their view; older ones open fitted again. */
const CAMERA_EVENTS_KEPT = 20

const isCamera = (value: unknown): value is MapCamera =>
  isRecord(value) && [value.longitude, value.latitude, value.zoom].every((part) => typeof part === "number" && Number.isFinite(part))

const isCameraStore = (value: unknown): value is Record<string, MapCamera> =>
  isRecord(value) && Object.values(value).every(isCamera)

const readCameras = () => readJson<Record<string, MapCamera>>(CAMERA_STORAGE_KEY, isCameraStore, {})

/** The view this device last had on the Ereignis' map, null on its first visit. */
export function readMapCamera(eventId: string): MapCamera | null {
  return readCameras()[eventId] ?? null
}

export function writeMapCamera(eventId: string, camera: MapCamera): void {
  // Insertion order is age: the Ereignis just written goes last, the oldest fall off the front.
  const others = Object.entries(readCameras()).filter(([id]) => id !== eventId)
  writeJson(CAMERA_STORAGE_KEY, Object.fromEntries([...others.slice(-(CAMERA_EVENTS_KEPT - 1)), [eventId, camera]]))
}

/** The rail editor that is open – the desk's three modes that swap the Einsätze list. */
export type MapRailEditor =
  | { kind: "planning"; groupId: string | null }
  | { kind: "reko"; personId: string | null }
  | { kind: "closures" }

export interface MapSession {
  eventId: string
  editor: MapRailEditor | null
  searchQuery: string
}

const SESSION_STORAGE_KEY = "kp-map-session"

const isNullableString = (value: unknown): value is string | null => value === null || typeof value === "string"

function isRailEditor(value: unknown): value is MapRailEditor {
  if (!isRecord(value)) return false
  if (value.kind === "planning") return isNullableString(value.groupId)
  if (value.kind === "reko") return isNullableString(value.personId)
  return value.kind === "closures"
}

const isMapSession = (value: unknown): value is MapSession =>
  isRecord(value) &&
  typeof value.eventId === "string" &&
  typeof value.searchQuery === "string" &&
  (value.editor === null || isRailEditor(value.editor))

/** This tab's open editor and search text on the Ereignis' map, null when it has none. Never throws. */
export function readMapSession(eventId: string): MapSession | null {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(SESSION_STORAGE_KEY) ?? "null")
    return isMapSession(parsed) && parsed.eventId === eventId ? parsed : null
  } catch {
    return null
  }
}

export function writeMapSession(session: MapSession): void {
  try {
    sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session))
  } catch {
    // A full or disabled store costs the memory, nothing else.
  }
}
