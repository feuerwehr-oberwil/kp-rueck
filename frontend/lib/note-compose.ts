/**
 * Which Einsatz the ONE small Notiz list (`NoteComposer`, mounted by `NoteHost` in the root
 * layout) is open for. Key `E`, a card's note sign and the detail's «+» only say which Einsatz
 * and where the list stands; the list owns its text until the server has it.
 *
 * While a request stands, a Notiz is being written: the board's keys are off
 * (`isNoteComposing`) from the keydown that asked – before the list's chunk is in.
 */

import { useSyncExternalStore } from "react"

/** Where the list stands: beside the board card, or under the detail's «+». */
export type NoteAnchor = "card" | "detail"

export interface NoteRequest {
  incidentId: string
  anchor: NoteAnchor
}

/** On the control that opens the list at `anchor`: the list stands at it, and a click on it is
 *  the control's own, not a click beside the list. */
export const noteAnchorProps = (incidentId: string, anchor: NoteAnchor) =>
  ({ "data-note-anchor": `${anchor}:${incidentId}` }) as const

let request: NoteRequest | null = null
/** A Notiz is on its way or its write failed: the list stays until it is saved or discarded. */
let unsent = false
const listeners = new Set<() => void>()

function publish(next: NoteRequest | null): void {
  request = next
  unsent = false
  listeners.forEach((listener) => listener())
}

const focusLine = () => document.querySelector<HTMLElement>("[data-note-line]")?.focus()

/** Open the list for this Einsatz. The control of the open list closes it. While a Notiz is
 *  unsent no second one starts: the open list comes to the front. */
export function openNoteCompose(incidentId: string, anchor: NoteAnchor): void {
  if (unsent) return focusLine()
  publish(request?.incidentId === incidentId && request.anchor === anchor ? null : { incidentId, anchor })
}

export function closeNoteCompose(): void {
  if (request) publish(null)
}

/** The list says that its Notiz is on its way or failed (true), or with the server (false). */
export function setNoteUnsent(next: boolean): void {
  unsent = next
}

/** For a shortcut handler, first thing: true while a Notiz is being written – no key is the page's. */
export const isNoteComposing = () => request !== null

/** The board's form of `isNoteComposing`: `E` brings the open list back to the front. */
export function noteComposeHoldsKey(event: KeyboardEvent): boolean {
  if (!request) return false
  if (event.key.toLowerCase() === "e" && !event.metaKey && !event.ctrlKey && !event.altKey) focusLine()
  return true
}

export function useNoteRequest(): NoteRequest | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => request,
    () => null,
  )
}
