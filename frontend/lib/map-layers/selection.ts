/**
 * Which layers of the Lagekarte are on, and whether the base is the aerial photo.
 *
 * One selection per tab: the print sheet opens on the board and prints what the Lagekarte shows,
 * and a way to the board and back keeps it. It belongs to one Ereignis – the next one starts clean.
 *
 * `picked` holds only what the operator decided. A layer not in it follows the storm rule
 * (`isLayerOn`), so «off» stays off however many storm Einsätze come in. After «Alle Ebenen aus»
 * (`quiet`) the storm switches nothing on in this Ereignis, a layer that arrives later included.
 */
import { useSyncExternalStore } from 'react'

export interface LayerSelection {
  eventId: string | null
  picked: Readonly<Record<string, boolean>>
  photo: boolean
  quiet: boolean
}

const KEY = 'kp-map-layers'
const EMPTY: LayerSelection = { eventId: null, picked: {}, photo: false, quiet: false }

const isSelection = (value: unknown): value is Omit<LayerSelection, 'quiet'> & Partial<LayerSelection> =>
  typeof value === 'object' && value !== null &&
  'picked' in value && typeof value.picked === 'object' && value.picked !== null &&
  'photo' in value && typeof value.photo === 'boolean' && 'eventId' in value

function read(): LayerSelection {
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? 'null')
    return isSelection(stored) ? { ...EMPTY, ...stored } : EMPTY
  } catch {
    return EMPTY
  }
}

let current: LayerSelection | null = null
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
const snapshot = () => (current ??= read())

function write(next: LayerSelection): void {
  current = next
  try {
    sessionStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    /* a full or blocked store costs the memory of the choice, not the layer */
  }
  listeners.forEach((listener) => listener())
}

const of = (eventId: string | null): LayerSelection => {
  const known = snapshot()
  return known.eventId === eventId ? known : { ...EMPTY, eventId }
}

export function pickLayer(eventId: string | null, id: string, on: boolean): void {
  const selection = of(eventId)
  write({ ...selection, picked: { ...selection.picked, [id]: on } })
}

/** «Alle Ebenen aus»: the aerial photo is a base map and stays. */
export function allLayersOff(eventId: string | null): void {
  write({ ...of(eventId), picked: {}, quiet: true })
}

export function pickPhoto(eventId: string | null, photo: boolean): void {
  write({ ...of(eventId), photo })
}

export function useLayerSelection(eventId: string | null): LayerSelection {
  const selection = useSyncExternalStore(subscribe, snapshot, () => EMPTY)
  return selection.eventId === eventId ? selection : EMPTY
}

/** On by the operator, or by the storm where the operator has not decided. */
export function isLayerOn(selection: Pick<LayerSelection, 'picked' | 'quiet'>, layer: { id: string; storm: boolean }, storm: boolean): boolean {
  return selection.picked[layer.id] ?? (storm && layer.storm && !selection.quiet)
}
