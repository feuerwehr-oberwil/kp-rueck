/**
 * «Notizen» of an Einsatz – the pure half.
 *
 * A Notiz is a manual line of the Verlauf that is linked to its Einsatz
 * (`backend/app/services/incident_notes.py`). The server sends them with the card, newest
 * first, each in its newest wording. They are written through the Verlauf's own POST
 * (`NoteComposer`), never through the incident PATCH: entries are append-only, so there is no
 * edit conflict to settle.
 */

import type { Out } from "@/lib/api/wire"
import { formatTime } from "@/lib/format-time"

export type ApiIncidentNote = Out<"IncidentNote">

/** One Notiz as the surfaces read it. */
export interface NoteEntry {
  /** The Verlauf line – a correction goes against this id. */
  id: string
  text: string
  at: Date
  /** Who wrote it as a name; null for the text taken over from the old free-text field. */
  author: string | null
  corrected: boolean
  /** Where a line that no operator typed came from; null for an operator's own. */
  origin: ApiIncidentNote["origin"] | null
}

export function noteFromApi(note: ApiIncidentNote): NoteEntry {
  return {
    id: note.id,
    text: note.text,
    at: new Date(note.at),
    author: note.author ?? null,
    corrected: note.corrected ?? false,
    origin: note.origin ?? null,
  }
}

/** Same list: the card's memo compares with this, so a board reload that brings the same
 *  Notizen does not redraw every card. */
export function sameNotes(a: readonly NoteEntry[], b: readonly NoteEntry[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  return a.every((note, i) => note.id === b[i].id && note.text === b[i].text && note.corrected === b[i].corrected)
}

/**
 * The Notizen as plain text for a message or a printout: one per line, newest first,
 * «19:26 Text (Autor)». `takenOver` is the word for the text taken over from the old
 * free-text field («übernommen»), which has no author.
 */
export function notesText(notes: readonly NoteEntry[], takenOver: string, locale?: string): string {
  return notes
    .map((note) => {
      const who = note.author ?? (note.origin === "taken_over" ? takenOver : "")
      return `${formatTime(note.at, locale)} ${note.text}${who ? ` (${who})` : ""}`
    })
    .join("\n")
}
