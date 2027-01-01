/**
 * Which Einsatz has the small Notiz list open at its board card (`NoteComposer`).
 *
 * Key `E` on a selected card opens it without a click, so the request comes from the board's
 * shortcut handler and the popover lives in the card. A store per tab, read by id: only the
 * card that opens or closes renders again.
 */

import { useEffect, useSyncExternalStore } from "react"

let openFor: string | null = null
const listeners = new Set<() => void>()
/** The Einsätze that have a card on screen which can show the list, with how many. */
const cards = new Map<string, number>()

/** Open the list at this Einsatz's card; null closes it. */
export function setNoteComposeTarget(incidentId: string | null): void {
  if (openFor === incidentId) return
  openFor = incidentId
  listeners.forEach((listener) => listener())
}

/** Open the list at this Einsatz's card. False when no card of it is on screen: the caller
 *  then writes the line another way (the Verlauf, linked to the Einsatz). */
export function requestNoteCompose(incidentId: string): boolean {
  if (!cards.has(incidentId)) return false
  setNoteComposeTarget(incidentId)
  return true
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** For the card's list: whether it is open at this Einsatz. The card counts as on screen
 *  while it is mounted. */
export function useNoteComposeOpen(incidentId: string): boolean {
  useEffect(() => {
    cards.set(incidentId, (cards.get(incidentId) ?? 0) + 1)
    return () => {
      const left = (cards.get(incidentId) ?? 1) - 1
      if (left > 0) cards.set(incidentId, left)
      else cards.delete(incidentId)
      if (left <= 0 && openFor === incidentId) setNoteComposeTarget(null)
    }
  }, [incidentId])
  return useSyncExternalStore(
    subscribe,
    () => openFor === incidentId,
    () => false,
  )
}
