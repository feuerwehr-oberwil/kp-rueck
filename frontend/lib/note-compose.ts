/**
 * Which Einsatz has the small Notiz list open at its board card (`NoteComposer`), and the
 * Notiz of each Einsatz that the server has not confirmed yet.
 *
 * Key `E` on a selected card opens the list without a click, so the request comes from the
 * board's shortcut handler and the popover lives in the card. A store per tab, read by id: only
 * the card that opens or closes renders again.
 *
 * A Notiz on its way, or one whose write failed, is kept here with its id for this page visit:
 * the list can close and the card can leave the screen, and «Erneut senden» still writes it
 * once. In memory only – a reload drops it, like the text of any open line.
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

// --- The Notiz that is not confirmed ---------------------------------------------------------

/** One Notiz the server has not confirmed: on its way, or kept after a failed write. */
export interface NoteDraft {
  text: string
  /** After this text the board offers «Einsatz abschliessen». */
  closes: boolean
  /** The id the write carries: a retry finds the row a lost answer left behind. */
  clientId: string
  status: "sending" | "failed"
}

const drafts = new Map<string, NoteDraft>()

export function getNoteDraft(incidentId: string): NoteDraft | undefined {
  return drafts.get(incidentId)
}

/** Keep this Einsatz's unconfirmed Notiz; null once the server has it. */
export function setNoteDraft(incidentId: string, draft: NoteDraft | null): void {
  if (draft) drafts.set(incidentId, draft)
  else drafts.delete(incidentId)
  listeners.forEach((listener) => listener())
}

export function useNoteDraft(incidentId: string): NoteDraft | undefined {
  return useSyncExternalStore(
    subscribe,
    () => drafts.get(incidentId),
    () => undefined,
  )
}

/** For the popover around the list (`onEscapeKeyDown`): while a number key's text is offered,
 *  Esc takes the offer away and the list stays. */
export function keepsNoteListOpen(event: KeyboardEvent): void {
  if (document.querySelector("[data-note-offer]")) event.preventDefault()
}
