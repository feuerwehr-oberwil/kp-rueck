/**
 * «Notizen» of an Einsatz – the pure half.
 *
 * A Notiz is a manual line of the Verlauf that is linked to its Einsatz
 * (`backend/app/services/incident_notes.py`). The server sends them with the card, newest
 * first, each in its newest wording. They are written through the Verlauf's own POST
 * (`NoteComposer`), never through the incident PATCH: entries are append-only, so there is no
 * draft to keep and no edit conflict to settle.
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

// --- The one-tap texts ---------------------------------------------------------------------

/** Settings key of the one-tap texts: one per line, in key order (1–8). Station config like
 *  the /feld chips, not i18n. */
export const NOTE_TEXTS_KEY = "notes.quick_texts"

/** A line that ends in this is a text that ends a short call: the board then offers
 *  «Einsatz abschliessen». */
const CLOSES_MARK = " *"

/** Must match `NOTE_QUICK_TEXTS` in `backend/app/services/settings.py`. */
export const DEFAULT_NOTE_TEXTS = [
  "Kein Einsatz nötig *",
  "Eigentümer erledigt selbst *",
  "Rückruf folgt",
  "Fehlalarm *",
  "An Werkhof übergeben *",
  "An Förster übergeben *",
  "Melder nicht erreichbar",
  "Vor Ort nichts festgestellt *",
].join("\n")

/** How many one-tap texts have a number key. */
export const NOTE_TEXT_KEYS = 8

export interface NoteText {
  text: string
  /** After this text the board offers «Einsatz abschliessen». */
  closes: boolean
}

/** The one-tap texts out of the setting (absent = the default eight). At most eight: each
 *  has its number key. */
export function parseNoteTexts(raw: string | undefined): NoteText[] {
  return (raw ?? DEFAULT_NOTE_TEXTS)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, NOTE_TEXT_KEYS)
    .map((line) =>
      line.endsWith(CLOSES_MARK.trim()) && line.length > 1
        ? { text: line.slice(0, -1).trim(), closes: true }
        : { text: line, closes: false },
    )
    .filter((entry) => entry.text)
}
