/** Writing a Notiz from the board card: key E opens the small list, a number key writes. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithIntl } from '@/test-utils/render-with-intl'

const api = vi.hoisted(() => ({ appendJournal: vi.fn(), refreshOperations: vi.fn() }))
vi.mock('@/lib/api-client', () => ({ apiClient: { appendJournal: api.appendJournal } }))
vi.mock('@/lib/contexts/event-context', () => ({ useEvent: () => ({ selectedEvent: { id: 'e1' } }) }))
vi.mock('@/lib/contexts/operations-context', () => ({
  useOperations: () => ({ settings: {}, refreshOperations: api.refreshOperations }),
}))

import { CardNote } from '@/components/notes/card-note'
import { requestNoteCompose, setNoteComposeTarget } from '@/lib/note-compose'

const TARGET = { id: 'inc-1', number: 14, place: 'Schulstrasse 9' }
const saved = (text: string) => ({ id: 'j1', text, occurred_at: '2027-01-01T18:26:00Z' })

/** The card with its note sign, and the board's key E on it. */
function openWithE(onRequestComplete?: () => void) {
  renderWithIntl(<CardNote target={TARGET} onRequestComplete={onRequestComplete} />)
  act(() => { expect(requestNoteCompose('inc-1')).toBe(true) })
  return screen.getByRole('textbox', { name: 'Notiz schreiben' })
}

beforeEach(() => {
  api.appendJournal.mockReset().mockImplementation(async (_event: string, body: { text: string }) => saved(body.text))
  api.refreshOperations.mockReset()
  act(() => setNoteComposeTarget(null))
})

describe('a Notiz from the card', () => {
  it('E on a card without one on screen is refused, so the Verlauf takes the line', () => {
    expect(requestNoteCompose('inc-9')).toBe(false)
  })

  it('E opens the list with the caret in the line, and key 3 writes its text on the Einsatz', async () => {
    const line = openWithE(vi.fn())
    expect(line).toHaveFocus()

    await userEvent.keyboard('3')

    await waitFor(() => expect(screen.queryByTestId('note-composer')).not.toBeInTheDocument())
    expect(api.appendJournal).toHaveBeenCalledWith('e1', expect.objectContaining({ text: 'Rückruf folgt', incident_id: 'inc-1' }))
    expect(api.refreshOperations).toHaveBeenCalled()
  })

  it('offers «Einsatz abschliessen» after a closing text, and Enter takes it', async () => {
    const complete = vi.fn()
    openWithE(complete)

    await userEvent.keyboard('1')
    await screen.findByRole('button', { name: /Einsatz abschliessen/ })
    expect(api.appendJournal).toHaveBeenCalledWith('e1', expect.objectContaining({ text: 'Kein Einsatz nötig' }))
    expect(complete).not.toHaveBeenCalled()

    await userEvent.keyboard('{Enter}')
    expect(complete).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('note-composer')).not.toBeInTheDocument()
  })

  it('Esc leaves the Einsatz open: the Notiz is written, nothing is closed', async () => {
    const complete = vi.fn()
    openWithE(complete)

    await userEvent.keyboard('4')
    await screen.findByRole('button', { name: /Einsatz abschliessen/ })
    await userEvent.keyboard('{Escape}')

    await waitFor(() => expect(screen.queryByTestId('note-composer')).not.toBeInTheDocument())
    expect(api.appendJournal).toHaveBeenCalledTimes(1)
    expect(complete).not.toHaveBeenCalled()
  })

  it('makes no offer on an Einsatz that cannot be closed from here', async () => {
    openWithE()
    await userEvent.keyboard('1')
    await waitFor(() => expect(screen.queryByTestId('note-composer')).not.toBeInTheDocument())
    expect(api.appendJournal).toHaveBeenCalledTimes(1)
  })

  it('a digit inside a typed line is text, and Enter saves the line', async () => {
    openWithE(vi.fn())

    await userEvent.keyboard('Pumpe 2 läuft{Enter}')

    await waitFor(() => expect(api.appendJournal).toHaveBeenCalledTimes(1))
    expect(api.appendJournal).toHaveBeenCalledWith('e1', expect.objectContaining({ text: 'Pumpe 2 läuft' }))
  })

  it('keeps a Notiz that did not save, and «Erneut senden» writes it once', async () => {
    api.appendJournal.mockRejectedValueOnce(new Error('offline'))
    const line = openWithE(vi.fn())

    await userEvent.keyboard('Strom aus{Enter}')
    await screen.findByText('Notiz nicht gespeichert')
    expect(line).toHaveValue('Strom aus')

    await userEvent.click(screen.getByRole('button', { name: 'Erneut senden' }))
    await waitFor(() => expect(api.appendJournal).toHaveBeenCalledTimes(2))
    const [first, second] = api.appendJournal.mock.calls.map(([, body]) => body.client_id)
    expect(second).toBe(first)
  })
})
