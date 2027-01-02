/**
 * Which layers of the Lagekarte are on, and whether the base is the aerial photo.
 *
 * One selection per tab and Ereignis: the print sheet opens on the board and prints what the
 * Lagekarte shows, and a way to the board or to another Ereignis and back keeps it. A new Ereignis
 * starts clean.
 *
 * Every layer is off until somebody switches it on. `picked` holds those that are on, each with its
 * name: a map without KP Front's list can then still say which layer it lacks.
 */
import { useSyncExternalStore } from 'react'

export interface LayerSelection {
  picked: Readonly<Record<string, string>>
  photo: boolean
}
type Selections = Readonly<Record<string, LayerSelection>>

const KEY = 'kp-map-layer-picks'
/** Holds choices of a map that switched layers on by itself: removed unread. */
const OUTDATED_KEY = 'kp-map-layers'
const EMPTY: LayerSelection = { picked: {}, photo: false }
const NONE: Selections = {}

const isSelection = (value: unknown): value is LayerSelection =>
  typeof value === 'object' && value !== null &&
  'picked' in value && typeof value.picked === 'object' && value.picked !== null &&
  Object.values(value.picked).every((name) => typeof name === 'string') &&
  'photo' in value && typeof value.photo === 'boolean'

function read(): Selections {
  try {
    sessionStorage.removeItem(OUTDATED_KEY)
    const stored: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? 'null')
    return typeof stored === 'object' && stored !== null
      ? Object.fromEntries(Object.entries(stored).filter((entry): entry is [string, LayerSelection] => isSelection(entry[1])))
      : NONE
  } catch {
    return NONE
  }
}

let current: Selections | null = null
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
const snapshot = () => (current ??= read())
const of = (selections: Selections, eventId: string | null) => selections[eventId ?? ''] ?? EMPTY

function write(eventId: string | null, change: Partial<LayerSelection>): void {
  current = { ...snapshot(), [eventId ?? '']: { ...of(snapshot(), eventId), ...change } }
  try {
    sessionStorage.setItem(KEY, JSON.stringify(current))
  } catch {
    /* a full or blocked store costs the memory of the choice, not the layer */
  }
  listeners.forEach((listener) => listener())
}

export function pickLayer(eventId: string | null, id: string, name: string): void {
  write(eventId, { picked: { ...of(snapshot(), eventId).picked, [id]: name } })
}

export function dropLayer(eventId: string | null, id: string): void {
  const { [id]: _, ...picked } = of(snapshot(), eventId).picked
  write(eventId, { picked })
}

/** «Alle Ebenen aus»: the aerial photo is a base map and stays. */
export function allLayersOff(eventId: string | null): void {
  write(eventId, { picked: {} })
}

export function pickPhoto(eventId: string | null, photo: boolean): void {
  write(eventId, { photo })
}

export function useLayerSelection(eventId: string | null): LayerSelection {
  return of(useSyncExternalStore(subscribe, snapshot, () => NONE), eventId)
}
