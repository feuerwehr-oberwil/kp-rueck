/**
 * The one-tap texts of the small Notiz list (`NoteComposer`), keys 1–8. Apart from
 * `lib/notes.ts`: the board's first screen reads Notizen, and only the list reads these.
 */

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
