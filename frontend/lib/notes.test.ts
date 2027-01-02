import { describe, expect, it } from 'vitest'

import { DEFAULT_NOTE_TEXTS, parseNoteTexts } from '@/lib/note-texts'
import { notesText, type NoteEntry } from '@/lib/notes'

const note = (over: Partial<NoteEntry>): NoteEntry => ({
  id: 'n', text: 'Strom aus', at: new Date(2027, 0, 1, 19, 26), author: 'Keller Max', corrected: false, origin: null, ...over,
})

describe('the one-tap texts', () => {
  it('are the eight of the station by default, six of them offer to close', () => {
    const texts = parseNoteTexts(undefined)

    expect(texts.map(({ text }) => text)).toEqual([
      'Kein Einsatz nötig', 'Eigentümer erledigt selbst', 'Rückruf folgt', 'Fehlalarm',
      'An Werkhof übergeben', 'An Förster übergeben', 'Melder nicht erreichbar', 'Vor Ort nichts festgestellt',
    ])
    expect(texts.filter(({ closes }) => !closes).map(({ text }) => text)).toEqual(['Rückruf folgt', 'Melder nicht erreichbar'])
  })

  it('come from the setting: one per line, the mark at the end, eight at most', () => {
    expect(parseNoteTexts('Erledigt *\n\n  Wartet auf EW  ')).toEqual([
      { text: 'Erledigt', closes: true },
      { text: 'Wartet auf EW', closes: false },
    ])
    expect(parseNoteTexts(`${DEFAULT_NOTE_TEXTS}\nNeunter`)).toHaveLength(8)
  })
})

describe('Notizen as text for a message', () => {
  it('prints time, text and who, and «übernommen» for the old text', () => {
    const text = notesText(
      [note({}), note({ id: 'o', text: 'Hund im Haus', author: null, origin: 'taken_over', at: new Date(2027, 0, 1, 18, 2) })],
      'übernommen',
      'de-CH',
    )

    expect(text).toBe('19:26 Strom aus (Keller Max)\n18:02 Hund im Haus (übernommen)')
  })
})
