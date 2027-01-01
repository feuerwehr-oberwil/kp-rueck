/** Writing a Notiz from the board card: key E opens the small list, a number key offers its text. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithIntl } from '@/test-utils/render-with-intl'

const api = vi.hoisted(() => ({ appendJournal: vi.fn(), refreshOperations: vi.fn() }))
vi.mock('@/lib/api-client', () => ({ apiClient: { appendJournal: api.appendJournal } }))
vi.mock('@/lib/contexts/event-context', () => ({ useEvent: () => ({ selectedEvent: { id: 'e1' } }) }))
vi.mock('@/lib/contexts/operations-context', () => ({
  useOperations: () => ({ settings: {}, refreshOperations: api.refreshOperations }),
}))

import { CardNote } from '@/components/notes/card-note'
import { requestNoteCompose, setNoteComposeTarget, setNoteDraft } from '@/lib/note-compose'

const TARGET = { id: 'inc-1', number: 14, place: 'Schulstrasse 9' }
const saved = (text: string) => ({ id: 'j1', text, occurred_at: '2027-01-01T18:26:00Z' })

/** The card with its note sign, and the board's key E on it. */
async function openWithE(onRequestComplete?: () => void) {
  renderWithIntl(<CardNote target={TARGET} onRequestComplete={onRequestComplete} />)
  act(() => { expect(requestNoteCompose('inc-1')).toBe(true) })
  return screen.findByRole('textbox', { name: 'Notiz schreiben' })
}

beforeEach(() => {
  api.appendJournal.mockReset().mockImplementation(async (_event: string, body: { text: string }) => saved(body.text))
  api.refreshOperations.mockReset()
  act(() => { setNoteComposeTarget(null); setNoteDraft('inc-1', null) })
})

describe('a Notiz from the card', () => {
  it('E on a card without one on screen is refused, so the Verlauf takes the line', () => {
    expect(requestNoteCompose('inc-9')).toBe(false)
  })

  it('E opens the list with the caret in the line; key 3 offers its text and Enter saves it on the Einsatz', async () => {
    const line = await openWithE(vi.fn())
    expect(line).toHaveFocus()

    await userEvent.keyboard('3')
    expect(screen.getByTestId('note-offer')).toHaveTextContent('Rückruf folgt')
    expect(api.appendJournal).not.toHaveBeenCalled()
    await userEvent.keyboard('{Enter}')

    await waitFor(() => expect(screen.queryByTestId('note-composer')).not.toBeInTheDocument())
    expect(api.appendJournal).toHaveBeenCalledWith('e1', expect.objectContaining({ text: 'Rückruf folgt', incident_id: 'inc-1' }))
    expect(api.refreshOperations).toHaveBeenCalled()
  })

  it('offers «Einsatz abschliessen» after a closing text, and Enter takes it', async () => {
    const complete = vi.fn()
    await openWithE(complete)

    await userEvent.keyboard('1{Enter}')
    await screen.findByRole('button', { name: /Einsatz abschliessen/ })
    expect(api.appendJournal).toHaveBeenCalledWith('e1', expect.objectContaining({ text: 'Kein Einsatz nötig' }))
    expect(complete).not.toHaveBeenCalled()

    await userEvent.keyboard('{Enter}')
    expect(complete).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('note-composer')).not.toBeInTheDocument()
  })

  it('Esc leaves the Einsatz open: the Notiz is written, nothing is closed', async () => {
    const complete = vi.fn()
    await openWithE(complete)

    await userEvent.keyboard('4{Enter}')
    await screen.findByRole('button', { name: /Einsatz abschliessen/ })
    await userEvent.keyboard('{Escape}')

    await waitFor(() => expect(screen.queryByTestId('note-composer')).not.toBeInTheDocument())
    expect(api.appendJournal).toHaveBeenCalledTimes(1)
    expect(complete).not.toHaveBeenCalled()
  })

  it('makes no offer on an Einsatz that cannot be closed from here', async () => {
    await openWithE()
    await userEvent.keyboard('1{Enter}')
    await waitFor(() => expect(screen.queryByTestId('note-composer')).not.toBeInTheDocument())
    expect(api.appendJournal).toHaveBeenCalledTimes(1)
  })

  it('Tab puts the offered text into the line, and the reason typed behind it is saved with it', async () => {
    const complete = vi.fn()
    const line = await openWithE(complete)

    await userEvent.keyboard('2{Tab}')
    expect(line).toHaveValue('Eigentümer erledigt selbst ')
    expect(line).toHaveFocus()
    await userEvent.keyboard('– Laden flatterte nur{Enter}')

    await screen.findByRole('button', { name: /Einsatz abschliessen/ })
    expect(api.appendJournal).toHaveBeenCalledTimes(1)
    expect(api.appendJournal).toHaveBeenCalledWith('e1', expect.objectContaining({ text: 'Eigentümer erledigt selbst – Laden flatterte nur' }))
  })

  it('typing on makes the digit the start of a free Notiz', async () => {
    await openWithE(vi.fn())

    await userEvent.keyboard('2 Pumpen laufen')
    expect(screen.queryByTestId('note-offer')).not.toBeInTheDocument()
    await userEvent.keyboard('{Enter}')

    await waitFor(() => expect(api.appendJournal).toHaveBeenCalledTimes(1))
    expect(api.appendJournal).toHaveBeenCalledWith('e1', expect.objectContaining({ text: '2 Pumpen laufen' }))
  })

  it('Backspace or Esc takes the offer away, and only the next Esc closes the list', async () => {
    const line = await openWithE(vi.fn())

    await userEvent.keyboard('2{Backspace}')
    expect(screen.queryByTestId('note-offer')).not.toBeInTheDocument()
    await userEvent.keyboard('5{Escape}')
    expect(line).toHaveValue('')
    expect(screen.getByTestId('note-composer')).toBeInTheDocument()

    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('note-composer')).not.toBeInTheDocument())
    expect(api.appendJournal).not.toHaveBeenCalled()
  })

  it('a click on a text saves it at once', async () => {
    await openWithE()
    await userEvent.click(screen.getByRole('button', { name: /Fehlalarm/ }))
    await waitFor(() => expect(api.appendJournal).toHaveBeenCalledWith('e1', expect.objectContaining({ text: 'Fehlalarm' })))
  })

  it('keeps a Notiz that did not save, and «Erneut senden» writes it once', async () => {
    api.appendJournal.mockRejectedValueOnce(new Error('offline'))
    const line = await openWithE(vi.fn())

    await userEvent.keyboard('Strom aus{Enter}')
    await screen.findByText('Notiz nicht gespeichert')
    expect(line).toHaveValue('Strom aus')

    await userEvent.click(screen.getByRole('button', { name: 'Erneut senden' }))
    await waitFor(() => expect(api.appendJournal).toHaveBeenCalledTimes(2))
    const [first, second] = api.appendJournal.mock.calls.map(([, body]) => body.client_id)
    expect(second).toBe(first)
  })

  it('a held Enter and a second Enter in the same moment save the Notiz once', async () => {
    const complete = vi.fn()
    let answer: (entry: ReturnType<typeof saved>) => void = () => {}
    api.appendJournal.mockImplementationOnce(() => new Promise((done) => (answer = done)))
    const line = await openWithE(complete)

    await userEvent.keyboard('1')
    fireEvent.keyDown(line, { key: 'Enter' })
    fireEvent.keyDown(line, { key: 'Enter' })
    fireEvent.keyDown(line, { key: 'Enter', repeat: true })
    await act(async () => answer(saved('Kein Einsatz nötig')))
    await screen.findByRole('button', { name: /Einsatz abschliessen/ })
    // The key is still down when the answer comes: it does not take the offer.
    fireEvent.keyDown(line, { key: 'Enter', repeat: true })
    expect(api.appendJournal).toHaveBeenCalledTimes(1)
    expect(complete).not.toHaveBeenCalled()

    fireEvent.keyDown(line, { key: 'Enter' })
    fireEvent.keyDown(line, { key: 'Enter' })
    expect(complete).toHaveBeenCalledTimes(1)
  })

  it('keeps a failed Notiz when the list closes: the sign says so, and the resend writes one row', async () => {
    api.appendJournal.mockRejectedValueOnce(new Error('offline'))
    await openWithE(vi.fn())
    await userEvent.keyboard('Strom aus{Enter}')
    await screen.findByText('Notiz nicht gespeichert')

    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('note-composer')).not.toBeInTheDocument())
    const sign = screen.getByTestId('card-note-button')
    expect(sign).toHaveAccessibleName('Notiz nicht gespeichert')

    await userEvent.click(sign)
    expect(await screen.findByRole('textbox', { name: 'Notiz schreiben' })).toHaveValue('Strom aus')
    await userEvent.click(screen.getByRole('button', { name: 'Erneut senden' }))

    await waitFor(() => expect(api.appendJournal).toHaveBeenCalledTimes(2))
    const [first, second] = api.appendJournal.mock.calls.map(([, body]) => body.client_id)
    expect(second).toBe(first)
    await waitFor(() => expect(sign).toHaveAccessibleName('Notiz schreiben'))
  })
})
