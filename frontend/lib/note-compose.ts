/**
 * Which Einsatz the ONE small Notiz list (`NoteComposer`, mounted by `NoteHost` in the root
 * layout) is open for. Key `E`, a card's note sign and the detail's «+» only say which Einsatz
 * and where the list stands; the list owns its text until the server has it.
 *
 * While a request stands, a Notiz is being written: the board's keys are off
 * (`isNoteComposing`) from the keydown that asked – before the list's chunk is in.
 */

import { useSyncExternalStore } from "react"

import { isTypingTarget } from "@/lib/typing-target"

/** Where the list stands: beside the board card, or under the detail's «+». */
export type NoteAnchor = "card" | "detail"

export interface NoteRequest {
  incidentId: string
  anchor: NoteAnchor
}

/** The control that opens the list carries `data-note-anchor="<anchor>:<incidentId>"`: the list
 *  stands at it, and a click on it is the control's own, not a click beside the list. */

let request: NoteRequest | null = null
/** The list has something of the operator's – text in its line, a Notiz on its way or one that
 *  failed: only a saved Notiz or «Verwerfen» closes or retargets it. */
let held = false
const listeners = new Set<() => void>()

function publish(next: NoteRequest | null): void {
  request = next
  held = false
  listeners.forEach((listener) => listener())
}

const focusLine = () => document.querySelector<HTMLElement>("[data-note-line]")?.focus()

/** Open the list for this Einsatz. The control of the open list closes it. A held
 *  list stays as it is and comes to the front. */
export function openNoteCompose(incidentId: string, anchor: NoteAnchor): void {
  if (held) return focusLine()
  publish(request?.incidentId === incidentId && request.anchor === anchor ? null : { incidentId, anchor })
}

export function closeNoteCompose(): void {
  if (request) publish(null)
}

/** The list says whether it holds something of the operator's. */
export function setNoteHeld(next: boolean): void {
  held = next
}

/** For a shortcut handler, first thing: true while a Notiz is being written – no key is the page's. */
export const isNoteComposing = () => request !== null

/** The board's form of `isNoteComposing`: `E` pressed outside a field brings the open list back
 *  to the front, and that key press types nothing into its line. */
export function noteComposeHoldsKey(event: KeyboardEvent): boolean {
  if (!request) return false
  if (event.key.toLowerCase() === "e" && !event.metaKey && !event.ctrlKey && !event.altKey && !isTypingTarget(event.target)) {
    event.preventDefault()
    focusLine()
  }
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
