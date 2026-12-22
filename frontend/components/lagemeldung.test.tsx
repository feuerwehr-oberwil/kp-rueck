/** «Lagemeldung» (owner pick 29 A): what the lines say, and that the copy says the same. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithIntl } from '@/test-utils/render-with-intl'
import type { ApiEventFigures, ApiIncident, ApiPriorityFigures } from '@/lib/api-client'
import { apiIncidentToOperation } from '@/lib/contexts/operations/mapping'

const CARD = {
  id: 'incident-7', number: 7, type: 'elementarereignis', title: 'Wasser im Keller', created_at: '2026-12-04T08:09:00Z',
  location_address: 'Bahnhofstrasse 22, 4104 Oberwil', location_display: 'Bahnhofstrasse 22',
} as ApiIncident
const board = vi.hoisted(() => ({ training: false, paintedEventId: 'e1', incidents: [] as unknown[] }))
vi.mock('@/lib/contexts/event-context', () => ({
  useEvent: () => ({ selectedEvent: { id: 'e1', name: 'Sturm Ost', training_flag: board.training } }),
}))
vi.mock('@/lib/contexts/operations-context', () => ({
  useOperations: () => ({
    operations: (board.incidents as ApiIncident[]).map(apiIncidentToOperation),
    paintedEventId: board.paintedEventId,
  }),
}))
vi.mock('@/lib/contexts/personnel-context', () => ({
  // One free, one on an Einsatz, one on an Auftrag's crew: only the first is «frei».
  usePersonnel: () => ({
    personnel: [{ status: 'available' }, { status: 'assigned' }, { status: 'available', isOnAuftrag: true }],
  }),
}))

import { Lagemeldung } from '@/components/lagemeldung'

const none = { count: 0, median_seconds: null, p90_seconds: null }
const row = (priority: ApiPriorityFigures['priority'], waiting: number): ApiPriorityFigures => ({
  priority, total: waiting, waiting, in_progress: 0, done: 0, dispatched: none, on_scene: none, closed: none,
})
const loadedAt = new Date(2026, 11, 4, 10, 29)
const FIGURES: ApiEventFigures = {
  total: 21,
  waiting: 10,
  in_progress: 9,
  done: 2,
  overall: row('all', 10),
  by_priority: [row('high', 1), row('medium', 4), row('low', 5)],
  oldest_waiting_high: { incident_id: 'incident-7', title: 'Wasser im Keller', created_at: new Date(2026, 11, 4, 9, 9).toISOString() },
}

async function copiedText(figures: ApiEventFigures) {
  const user = userEvent.setup()
  renderWithIntl(<Lagemeldung figures={figures} loadedAt={loadedAt} />)
  await user.click(screen.getByRole('button', { name: 'Kopieren' }))
  await waitFor(async () => expect(await navigator.clipboard.readText()).not.toBe(''))
  return navigator.clipboard.readText()
}

beforeEach(() => Object.assign(board, { training: false, paintedEventId: 'e1', incidents: [CARD] }))

describe('Lagemeldung', () => {
  it('copies the four lines that stand on the screen', async () => {
    const text = await copiedText(FIGURES)
    expect(text.split('\n')).toEqual([
      'Lage «Sturm Ost» · Stand 04.12. 10:29',
      '21 Einsätze: 10 offen (1 hoch, 4 mittel, 5 niedrig), 9 in Arbeit, 2 erledigt',
      "Ältester offener «Hoch»-Einsatz: Bahnhofstrasse 22 – wartet seit 1h 20'",
      'Personal: 3 anwesend, 1 frei',
    ])
    const section = screen.getByRole('region', { name: 'Lagemeldung' })
    expect([...section.querySelectorAll('p')].map((line) => line.textContent)).toEqual(text.split('\n'))
  })

  it('starts with «ÜBUNG» in an Übung – the reader does not see the badge', async () => {
    board.training = true
    expect(await copiedText(FIGURES)).toMatch(/^ÜBUNG – Lage «Sturm Ost»/)
  })

  it('has no empty brackets when nothing is open, and says that no «Hoch» waits', async () => {
    const calm = { ...FIGURES, total: 1, waiting: 0, in_progress: 0, done: 1, by_priority: [row('high', 0)], oldest_waiting_high: null }
    const lines = (await copiedText(calm)).split('\n')
    expect(lines.slice(1, 3)).toEqual(['1 Einsatz: 0 offen, 0 in Arbeit, 1 erledigt', 'Kein «Hoch»-Einsatz offen'])
  })

  // Without an address the board shows the title as the place, and a field report's title can be
  // its whole Meldung.
  it('names an Einsatz without an address by its Einsatzart – the Meldung stays in the app', async () => {
    const title = 'Keller voll, Frau Muster\n079 000 00 00'
    board.incidents = [{ ...CARD, title, location_address: null, location_display: null }]
    const oldest = { ...FIGURES.oldest_waiting_high!, title }
    expect((await copiedText({ ...FIGURES, oldest_waiting_high: oldest })).split('\n')[2]).toBe(
      "Ältester offener «Hoch»-Einsatz: Elementarereignis – wartet seit 1h 20'",
    )
  })

  it.each([
    { until: 'the board of this Ereignis is loaded', state: { paintedEventId: 'the Ereignis before' } },
    { until: 'the oldest «Hoch» is on the board', state: { incidents: [] } },
  ])('waits with the copy until $until', ({ state }) => {
    Object.assign(board, state)
    renderWithIntl(<Lagemeldung figures={FIGURES} loadedAt={loadedAt} />)
    expect(screen.queryByText(/Personal|«Hoch»/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Kopieren' })).toBeDisabled()
  })
})
