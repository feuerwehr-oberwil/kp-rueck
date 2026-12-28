import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { formatTime } from '@/lib/format-time'
import { renderWithIntl } from '@/test-utils/render-with-intl'
// What the released forms themselves left in localStorage: opened only, text typed offline,
// only ticks and numbers.
import released from '@/tests/fixtures/old-reko-notes.json'

const params = vi.hoisted(() => ({ value: new URLSearchParams() }))
vi.mock('next/navigation', () => ({
  useSearchParams: () => params.value,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}))
const getRekoForm = vi.hoisted(() => vi.fn())
const saveRekoDraft = vi.hoisted(() => vi.fn())
const submitRekoReport = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api-client', () => ({ apiClient: { getRekoForm, saveRekoDraft, submitRekoReport } }))
vi.mock('@/lib/waiting-photos', async (original) => ({
  ...(await original<typeof import('@/lib/waiting-photos')>()),
  keptPhotos: vi.fn(async () => []),
}))

const toast = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn(), success: vi.fn() }))
vi.mock('sonner', () => ({ toast }))

import RekoForm from '@/components/reko/reko-form'

const TITLE = 'Nicht gesendete Notiz auf diesem Handy'
const RELEASED_KEY = 'reko-form-inc-1'
const DRAFT = 'reko-report-draft-report-1'
const MINE = `${DRAFT}@person-b/`
const TEXT = 'Keller 40 cm unter Wasser, Öltank schwimmt auf. Strom im UG noch ein.\nZufahrt nur über den Hinterhof.'

let row: Record<string, unknown> = {}

async function open(server: Record<string, unknown> = {}) {
  params.value = new URLSearchParams({ incident_id: 'inc-1', token: 'new-link', personnel_id: 'person-b' })
  row = { id: 'report-1', ...server }
  getRekoForm.mockResolvedValueOnce(row)
  const view = renderWithIntl(<RekoForm />)
  await act(async () => {})
  return view
}

function release(data: Record<string, unknown>, timestamp?: string) {
  localStorage.setItem(RELEASED_KEY, JSON.stringify({ data, timestamp }))
}

const boxes = () => screen.queryAllByText(TITLE).map(title => title.closest<HTMLElement>('[data-slot="alert"]')!)
const press = (name: string, box = boxes()[0]) => fireEvent.click(within(box).getByRole('button', { name }))
const summary = () => screen.getByLabelText<HTMLTextAreaElement>('Kurzzusammenfassung').value
const notes = () => screen.getByLabelText<HTMLTextAreaElement>('Zusätzliche Notizen').value
const myDraft = () => Object.keys(localStorage).filter(key => key.startsWith(MINE)).map(key => localStorage.getItem(key))

beforeEach(() => {
  toast.error.mockClear()
  const answer = async (_incident: string, _token: string, changes: Record<string, unknown>) => (row = { ...row, ...changes })
  saveRekoDraft.mockReset().mockImplementation(answer)
  submitRekoReport.mockReset().mockImplementation(answer)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  localStorage.clear()
})

describe('a note an older version left on this phone', () => {
  it.each(Object.entries(released))('the text %s stored is shown, and goes nowhere without a tap', async (_version, note) => {
    vi.useFakeTimers()
    localStorage.setItem(RELEASED_KEY, note.text)
    const first = await open()
    expect(boxes()).toHaveLength(1)
    expect(boxes()[0]).toHaveTextContent(
      `28. Dezember, ${formatTime(JSON.parse(note.text).timestamp)} · wer sie schrieb, ist nicht bekannt`)
    expect(boxes()[0]).toHaveTextContent(/«Keller 40 cm unter Wasser, Öltank schwimmt auf\./)
    expect(summary()).toBe('')
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000) })
    expect(saveRekoDraft).not.toHaveBeenCalled()
    expect(localStorage.getItem(RELEASED_KEY)).toBe(note.text)
    expect(myDraft()).toEqual([])
    first.unmount()
    await open()
    expect(boxes()).toHaveLength(1)
  })

  it.each(Object.entries(released))('«Übernehmen» makes the note of %s ordinary input of this person', async (_version, note) => {
    localStorage.setItem(RELEASED_KEY, note.text)
    await open()
    press('Übernehmen')
    expect(summary()).toBe(TEXT)
    expect(screen.getByLabelText('Weitere Gefahren')).toHaveValue('Heizöl im Wasser')
    expect(boxes()).toHaveLength(0)
    expect(localStorage.getItem(RELEASED_KEY)).toBeNull()
    expect(myDraft()).toEqual([expect.stringContaining('Öltank schwimmt auf')])
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Übermitteln' })) })
    expect(submitRekoReport).toHaveBeenCalledExactlyOnceWith('inc-1', 'new-link', {
      is_relevant: true, power_supply: 'emergency_needed', summary_text: TEXT,
      additional_notes: 'Hauswart ist vor Ort und hat den Schlüssel.',
      dangers_json: { electrical: true, other_notes: 'Heizöl im Wasser' },
      effort_json: { personnel_count: 6, estimated_duration_hours: 1.5 },
    })
  })

  it.each(Object.entries(released))('ticks and numbers alone (%s) show as a summary', async (_version, note) => {
    localStorage.setItem(RELEASED_KEY, note.ticks)
    await open()
    expect(boxes()[0]).toHaveTextContent('Elektrisch: Ja')
    expect(boxes()[0]).toHaveTextContent('Anzahl Personen: 6')
    expect(boxes()[0]).toHaveTextContent('Stromversorgung: Notstrom nötig')
    expect(boxes()[0]).not.toHaveTextContent('Brandgefahr')
  })

  it.each(Object.entries(released))('a form that was only opened (%s) shows nothing and is cleaned up', async (_version, note) => {
    localStorage.setItem(RELEASED_KEY, note.opened)
    await open()
    expect(boxes()).toHaveLength(0)
    expect(localStorage.getItem(RELEASED_KEY)).toBeNull()
  })

  it.each([DRAFT, `${DRAFT}/uuid`, `${DRAFT}@link/uuid`])('the draft key %s of a build of main is shown and taken', async key => {
    localStorage.setItem(key, JSON.stringify({ changes: { additional_notes: 'Hund im Haus' }, previous: { additional_notes: '' } }))
    await open()
    // These builds stored no time at first: only the second half of the line.
    expect(within(boxes()[0]).getByText('Wer sie schrieb, ist nicht bekannt')).toBeInTheDocument()
    press('Übernehmen')
    expect(notes()).toBe('Hund im Haus')
    expect(localStorage.getItem(key)).toBeNull()
  })

  it('never shows or touches a note of another person, another link or another report', async () => {
    const draft = JSON.stringify({ changes: { summary_text: 'Fremd' }, previous: { summary_text: '' }, savedAt: 1 })
    const foreign = [`${DRAFT}@person-a/uuid`, `${DRAFT}@link-jti-a/uuid`, `${DRAFT}@link-unknown/uuid`,
      'reko-report-draft-report-10/uuid', 'reko-form-inc-10']
    for (const key of foreign) localStorage.setItem(key, key.startsWith('reko-form') ? released['v0.9.0'].text : draft)
    await open()
    expect(boxes()).toHaveLength(0)
    expect(Object.keys(localStorage).sort()).toEqual([...foreign].sort())
  })

  it('adds to a filled form and overwrites nothing', async () => {
    localStorage.setItem(RELEASED_KEY, released['v0.9.0'].text)
    await open({
      is_relevant: false, summary_text: 'Bewohner sind draussen.', power_supply: 'unavailable',
      additional_notes: 'Hauswart ist vor Ort und hat den Schlüssel. Tel. beim KP.',
      dangers_json: { fire: false, fire_danger: true, explosion: false, collapse: false, chemical: false, electrical: false, other_notes: null },
      effort_json: { personnel_count: 4, vehicles_needed: [], equipment_needed: [], estimated_duration_hours: null },
    })
    press('Übernehmen')
    expect(summary()).toBe(`Bewohner sind draussen.\n${TEXT}`)
    expect(notes()).toBe('Hauswart ist vor Ort und hat den Schlüssel. Tel. beim KP.')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Übermitteln' })) })
    expect(submitRekoReport).toHaveBeenCalledExactlyOnceWith('inc-1', 'new-link', {
      summary_text: `Bewohner sind draussen.\n${TEXT}`,
      dangers_json: { electrical: true, other_notes: 'Heizöl im Wasser' },
      effort_json: { estimated_duration_hours: 1.5 },
    })
  })

  it('a note that goes on from the text at the KP does not repeat it', async () => {
    release({ summary_text: 'Keller nass. Öltank schwimmt auf.' })
    await open({ summary_text: 'Keller nass.' })
    press('Übernehmen')
    expect(summary()).toBe('Keller nass. Öltank schwimmt auf.')
  })

  it('goes below what this person has typed meanwhile', async () => {
    release({ summary_text: 'Öltank schwimmt auf.' })
    await open()
    fireEvent.change(screen.getByLabelText('Kurzzusammenfassung'), { target: { value: 'Zwei Personen im 2. OG' } })
    press('Übernehmen')
    expect(summary()).toBe('Zwei Personen im 2. OG\nÖltank schwimmt auf.')
  })

  it('removes a copy the KP has already', async () => {
    release({ is_relevant: true, summary_text: 'Keller nass.', effort_json: { personnel_count: 4 } })
    await open({ is_relevant: true, summary_text: 'Keller nass.\nPumpe läuft.', effort_json: { personnel_count: 4, vehicles_needed: [], equipment_needed: [], estimated_duration_hours: null } })
    expect(boxes()).toHaveLength(0)
    expect(localStorage.getItem(RELEASED_KEY)).toBeNull()
  })

  it('«Nein» alone is an answer, not an empty note', async () => {
    release({ is_relevant: false })
    await open()
    expect(boxes()[0]).toHaveTextContent('Einsatz relevant? Nein')
    press('Übernehmen')
    expect(screen.getByRole('button', { name: 'Nein' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('a word inside a longer word is not «already there»', async () => {
    release({ summary_text: 'Öl' })
    await open({ summary_text: 'Ölheizung läuft' })
    expect(boxes()).toHaveLength(1)
  })

  it.each(['{"data":{"summary_text":"Kell', '"text"', '{"data":7}', '{"timestamp":"x"}'])('leaves a damaged value alone: %s', async raw => {
    localStorage.setItem(RELEASED_KEY, raw)
    await open()
    expect(boxes()).toHaveLength(0)
    expect(localStorage.getItem(RELEASED_KEY)).toBe(raw)
  })

  it('shows text of an unknown field, never sends it, and keeps it until «Verwerfen»', async () => {
    release({ power_supply: 'Generator', remarks: 'Schlüssel beim Nachbarn', summary_text: 'Keller nass.', effort_json: { personnel_count: 'zwei' }, dangers_json: null })
    await open({ is_relevant: true })
    expect(boxes()[0]).toHaveTextContent('Schlüssel beim Nachbarn')
    expect(boxes()[0]).toHaveTextContent('Generator')
    expect(boxes()[0]).toHaveTextContent('zwei')
    press('Übernehmen')
    expect(boxes()[0]).toHaveTextContent('Schlüssel beim Nachbarn')
    expect(within(boxes()[0]).queryByRole('button', { name: 'Übernehmen' })).toBeNull()
    expect(JSON.stringify({ ...localStorage })).toContain('Schlüssel beim Nachbarn')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Übermitteln' })) })
    expect(submitRekoReport).toHaveBeenCalledExactlyOnceWith('inc-1', 'new-link', { summary_text: 'Keller nass.' })
  })

  it('several notes: one box each, newest first; two copies of one note are one box', async () => {
    const draft = (text: string, savedAt: number) => JSON.stringify({ changes: { summary_text: text }, previous: {}, savedAt })
    localStorage.setItem(`${DRAFT}/a`, draft('Ältere Notiz', Date.UTC(2026, 10, 14, 8)))
    localStorage.setItem(`${DRAFT}/b`, draft('Neuere Notiz', Date.UTC(2026, 10, 15, 8)))
    localStorage.setItem(`${DRAFT}@link/c`, draft('Neuere Notiz', Date.UTC(2026, 10, 15, 7)))
    await open()
    expect(boxes().map(box => /(Ältere|Neuere) Notiz/.exec(box.textContent)?.[1])).toEqual(['Neuere', 'Ältere'])
    press('Übernehmen')
    expect(Object.keys(localStorage).filter(key => !key.startsWith(MINE))).toEqual([`${DRAFT}/a`])
    press('Übernehmen')
    expect(summary()).toBe('Neuere Notiz\nÄltere Notiz')
  })

  it('«Verwerfen» asks first, then deletes only the old note', async () => {
    localStorage.setItem(RELEASED_KEY, released['v0.6.0'].text)
    await open()
    press('Verwerfen')
    let question = screen.getByRole('alertdialog', { name: 'Notiz verwerfen?' })
    fireEvent.click(within(question).getByRole('button', { name: 'Abbrechen' }))
    expect(localStorage.getItem(RELEASED_KEY)).not.toBeNull()
    press('Verwerfen')
    question = screen.getByRole('alertdialog', { name: 'Notiz verwerfen?' })
    fireEvent.click(within(question).getByRole('button', { name: 'Verwerfen' }))
    await waitFor(() => expect(boxes()).toHaveLength(0))
    expect(localStorage.getItem(RELEASED_KEY)).toBeNull()
    expect(summary()).toBe('')
    expect(myDraft()).toEqual([])
  })

  it('a phone that cannot store the new draft keeps the old note', async () => {
    localStorage.setItem(RELEASED_KEY, released['v0.9.0'].text)
    await open()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError') })
    press('Übernehmen')
    expect(summary()).toBe(TEXT)
    expect(boxes()).toHaveLength(1)
    expect(localStorage.getItem(RELEASED_KEY)).toBe(released['v0.9.0'].text)
  })

  const different = () => within(boxes()[0]).getByText('Anders als im Formular:').parentElement!

  it('lines that stand apart at the KP are not the same text: shown, not deleted', async () => {
    release({ summary_text: 'Tür offen\nStrom aus' })
    await open({ summary_text: 'Tür offen\nim 1. OG:\nStrom aus' })
    expect(boxes()).toHaveLength(1)
    press('Übernehmen')
    expect(summary()).toBe('Tür offen\nim 1. OG:\nStrom aus\nTür offen\nStrom aus')
  })

  it('waits for a running save, so the KP’s newer text stays', async () => {
    vi.useFakeTimers()
    release({ summary_text: 'Öltank schwimmt auf.' })
    await open()
    let answer!: () => void
    saveRekoDraft.mockImplementationOnce((_incident, _token, changes) => new Promise(resolve => {
      answer = () => resolve(row = { ...row, ...changes, summary_text: 'Vom KP: Zufahrt gesperrt.' })
    }))
    fireEvent.change(screen.getByLabelText('Zusätzliche Notizen'), { target: { value: 'Hund im Haus' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000) })
    const take = within(boxes()[0]).getByRole('button', { name: 'Übernehmen' })
    expect(take).toBeDisabled()
    fireEvent.click(take)
    expect(summary()).toBe('')
    await act(async () => { answer() })
    expect(within(boxes()[0]).getByRole('button', { name: 'Übernehmen' })).toBeEnabled()
    press('Übernehmen')
    expect(summary()).toBe('Vom KP: Zufahrt gesperrt.\nÖltank schwimmt auf.')
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000) })
    expect(row.summary_text).toBe('Vom KP: Zufahrt gesperrt.\nÖltank schwimmt auf.')
  })

  it('a different answer stays in the box after «Übernehmen» and after a reload; the form keeps its own', async () => {
    release({ is_relevant: false, effort_json: { personnel_count: 6 }, summary_text: 'Öltank schwimmt auf.' })
    const server = { is_relevant: true, effort_json: { personnel_count: 4, vehicles_needed: [], equipment_needed: [], estimated_duration_hours: null } }
    const first = await open(server)
    expect(different()).toHaveTextContent('Einsatz relevant? Nein')
    expect(different()).toHaveTextContent('Anzahl Personen: 6')
    press('Übernehmen')
    const onlyDifferent = () => {
      expect(summary()).toBe('Öltank schwimmt auf.')
      expect(screen.getByRole('button', { name: 'Ja' })).toHaveAttribute('aria-pressed', 'true')
      expect(different()).toHaveTextContent('Einsatz relevant? Nein')
      expect(different()).toHaveTextContent('Anzahl Personen: 6')
      expect(boxes()[0]).not.toHaveTextContent('Öltank')
      expect(within(boxes()[0]).queryByRole('button', { name: 'Übernehmen' })).toBeNull()
    }
    onlyDifferent()
    // Not under a key that an older build restores and sends by itself.
    expect(Object.keys(localStorage).filter(key => key.startsWith(DRAFT) && !key.startsWith(MINE))).toEqual([])
    first.unmount()
    await open(server)
    onlyDifferent()
    press('Verwerfen')
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Verwerfen' }))
    await waitFor(() => expect(boxes()).toHaveLength(0))
    expect(Object.keys(localStorage).filter(key => !key.startsWith(MINE))).toEqual([])
  })

  it('offers only what the restored form has not got', async () => {
    localStorage.setItem(`${MINE}x`, JSON.stringify({ changes: { summary_text: 'Öltank schwimmt auf.' }, previous: { summary_text: '' }, savedAt: 1 }))
    release({ summary_text: 'Öltank schwimmt auf.', additional_notes: 'Hund im Haus' })
    await open()
    expect(boxes()[0]).toHaveTextContent('Hund im Haus')
    expect(boxes()[0]).not.toHaveTextContent('Öltank')
  })

  it('an untick is an answer in a draft; a false in a whole stored form is not', async () => {
    const server = { dangers_json: { fire: false, fire_danger: true, explosion: false, collapse: false, chemical: false, electrical: false, other_notes: null } }
    release({ dangers_json: { fire_danger: false } })
    const first = await open(server)
    expect(boxes()).toHaveLength(0)
    expect(localStorage.getItem(RELEASED_KEY)).toBeNull()
    first.unmount()
    localStorage.setItem(`${DRAFT}/a`, JSON.stringify({ changes: { dangers_json: { fire_danger: false } }, previous: { dangers_json: { fire_danger: true } } }))
    await open(server)
    expect(different()).toHaveTextContent('Brandgefahr: Nein')
    expect(within(boxes()[0]).queryByRole('button', { name: 'Übernehmen' })).toBeNull()
  })

  it('shows the texts inside an unknown object or list', async () => {
    release({ contacts: [{ name: 'Hauswart Muster', floor: 2 }, 'Nachbarin'], flood: true })
    await open()
    for (const text of ['Hauswart Muster', '2', 'Nachbarin', 'flood']) {
      expect(within(boxes()[0]).getByText(`«${text}»`)).toBeInTheDocument()
    }
    expect(within(boxes()[0]).queryByRole('button', { name: 'Übernehmen' })).toBeNull()
    expect(localStorage.getItem(RELEASED_KEY)).not.toBeNull()
  })

  it.each(['Übernehmen', 'Verwerfen'])('«%s» leaves a note alone that another tab has changed', async action => {
    release({ summary_text: 'Alt' })
    await open()
    release({ summary_text: 'Neu' })
    press(action)
    if (action === 'Verwerfen') fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Verwerfen' }))
    await waitFor(() => expect(boxes()).toHaveLength(0))
    expect(localStorage.getItem(RELEASED_KEY)).toContain('Neu')
    expect(summary()).toBe('')
  })

  it('two notes taken at once are both stored before their keys go', async () => {
    release({ summary_text: 'Erste' })
    localStorage.setItem(`${DRAFT}/a`, JSON.stringify({ changes: { summary_text: 'Zweite' }, previous: {} }))
    await open()
    const stored: string[] = []
    const remove = Storage.prototype.removeItem
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, key) {
      if (!key.startsWith(MINE)) stored.push(myDraft().join())
      remove.call(this, key)
    })
    const buttons = screen.getAllByRole('button', { name: 'Übernehmen' })
    act(() => buttons.forEach(button => button.click()))
    expect(stored).toHaveLength(2)
    expect(stored[1]).toContain('Erste\\nZweite')
    expect(summary()).toBe('Erste\nZweite')
  })

  it.each(['Übernehmen', 'Verwerfen'])('«%s» says once that the phone could not do it, and the box stays', async action => {
    release({ summary_text: 'Öltank' })
    await open()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new DOMException('no', 'SecurityError') })
    press(action)
    if (action === 'Verwerfen') fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Verwerfen' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('Das hat auf diesem Handy nicht geklappt. Die Notiz bleibt stehen.')
    expect(boxes()).toHaveLength(1)
  })

  it('the question names its note, and the focus goes on to the next box, then to the first field', async () => {
    release({ summary_text: 'Öltank schwimmt auf.' }, '2026-11-14T08:12:00Z')
    localStorage.setItem(`${DRAFT}/a`, JSON.stringify({ changes: { is_relevant: true }, previous: {}, savedAt: Date.UTC(2026, 10, 13, 8) }))
    await open()
    press('Verwerfen')
    expect(screen.getByRole('alertdialog')).toHaveAccessibleDescription('«Öltank schwimmt auf.» wird von diesem Handy gelöscht.')
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Verwerfen' }))
    await waitFor(() => expect(within(boxes()[0]).getByRole('button', { name: 'Übernehmen' })).toHaveFocus())
    press('Verwerfen')
    expect(screen.getByRole('alertdialog')).toHaveAccessibleDescription(/^Die Notiz vom 13\. November, \d\d:00 wird von diesem Handy gelöscht\.$/)
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Verwerfen' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Ja' })).toHaveFocus())
  })

  it('the question names an undated note of unknown text by that text', async () => {
    release({ schluessel: 'Beim Nachbarn' })
    await open()
    press('Verwerfen')
    expect(screen.getByRole('alertdialog')).toHaveAccessibleDescription('«Beim Nachbarn» wird von diesem Handy gelöscht.')
  })

  it('a report without some fields does not break the form', async () => {
    release({ effort_json: { vehicles_needed: ['TLF'], personnel_count: 6 }, dangers_json: { fire_danger: true } })
    await open({ dangers_json: {}, effort_json: {} })
    press('Übernehmen')
    expect(screen.getByLabelText('Anzahl Personen')).toHaveValue(6)
    expect(boxes()).toHaveLength(0)
  })

  it('a time that is no date counts as unknown', async () => {
    localStorage.setItem(`${DRAFT}/a`, JSON.stringify({ changes: { summary_text: 'Öl' }, previous: {}, savedAt: 1e20 }))
    await open()
    expect(within(boxes()[0]).getByText('Wer sie schrieb, ist nicht bekannt')).toBeInTheDocument()
  })

  it.each(['{"data":{"dangers_json":[1],"effort_json":"x","photos_json":7,"summary_text":{"a":null}}}',
    '{"changes":{"__proto__":{"x":"y"},"is_relevant":"ja"},"previous":7,"savedAt":"gestern"}', 'null', '[]'])('the form opens whatever is stored: %s', async raw => {
    localStorage.setItem(RELEASED_KEY, raw)
    localStorage.setItem(`${DRAFT}/a`, raw)
    await open({ summary_text: 'Vom KP' })
    expect(summary()).toBe('Vom KP')
  })
})
