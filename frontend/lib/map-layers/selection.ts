/**
 * Which layers of the Lagekarte are on, and whether the base is the aerial photo.
 *
 * One selection per tab and Ereignis: the print sheet opens on the board and prints what the
 * Lagekarte shows, and a way to the board or to another Ereignis and back keeps it. A new Ereignis
 * starts clean.
 *
 * `picked` holds only what the operator decided. A layer not in it follows the storm rule
 * (`isLayerOn`), so «off» stays off however many storm Einsätze come in. After «Alle Ebenen aus»
 * (`quiet`) the storm switches nothing on in this Ereignis, a layer that arrives later included.
 */
import { useSyncExternalStore } from 'react'

export interface LayerSelection {
  picked: Readonly<Record<string, boolean>>
  photo: boolean
  quiet: boolean
}
type Selections = Readonly<Record<string, LayerSelection>>

const KEY = 'kp-map-layers'
const EMPTY: LayerSelection = { picked: {}, photo: false, quiet: false }
const NONE: Selections = {}

const isSelection = (value: unknown): value is LayerSelection =>
  typeof value === 'object' && value !== null &&
  'picked' in value && typeof value.picked === 'object' && value.picked !== null &&
  'photo' in value && typeof value.photo === 'boolean' && 'quiet' in value && typeof value.quiet === 'boolean'

function read(): Selections {
  try {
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

export function pickLayer(eventId: string | null, id: string, on: boolean): void {
  write(eventId, { picked: { ...of(snapshot(), eventId).picked, [id]: on } })
}

/** «Alle Ebenen aus»: the aerial photo is a base map and stays. */
export function allLayersOff(eventId: string | null): void {
  write(eventId, { picked: {}, quiet: true })
}

export function pickPhoto(eventId: string | null, photo: boolean): void {
  write(eventId, { photo })
}

export function useLayerSelection(eventId: string | null): LayerSelection {
  return of(useSyncExternalStore(subscribe, snapshot, () => NONE), eventId)
}

/** On by the operator, or by the storm where the operator has not decided. */
export function isLayerOn(selection: Pick<LayerSelection, 'picked' | 'quiet'>, layer: { id: string; storm: boolean }, storm: boolean): boolean {
  return selection.picked[layer.id] ?? (storm && layer.storm && !selection.quiet)
}
