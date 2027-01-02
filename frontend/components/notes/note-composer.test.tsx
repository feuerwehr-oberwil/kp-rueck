/** Writing a Notiz: the one list, opened by key E, the card's note sign or the detail's «+». */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithIntl } from '@/test-utils/render-with-intl'

const api = vi.hoisted(() => {
  class ApiError extends Error {
    constructor(message: string, readonly status: number) {
      super(message)
    }
  }
  return { ApiError, appendJournal: vi.fn(), refreshOperations: vi.fn(), requestCompletion: vi.fn(), board: { operations: [] as object[], eventId: 'e1' } }
})
vi.mock('@/lib/api-client', () => ({ apiClient: { appendJournal: api.appendJournal }, ApiError: api.ApiError }))
vi.mock('@/lib/contexts/event-context', () => ({ useEvent: () => ({ selectedEvent: { id: api.board.eventId } }) }))
vi.mock('@/lib/contexts/operations-context', () => ({
  useOperations: () => ({ settings: {}, operations: api.board.operations, refreshOperations: api.refreshOperations }),
}))
vi.mock('@/lib/hooks/use-completion-request', () => ({
  requestCompletion: api.requestCompletion,
  useCompletionReadiness: () => 'ready',
}))

import { CardNote } from '@/components/notes/card-note'
import { NoteHost } from '@/components/notes/note-host'
import { closeNoteCompose, isNoteComposing, openNoteCompose } from '@/lib/note-compose'

const EINSATZ = { id: 'inc-1', number: 14, location: 'Schulstrasse 9', status: 'incoming' }
const saved = (text: string) => ({ id: 'j1', text, occurred_at: '2027-01-01T18:26:00Z' })
const list = () => screen.queryByTestId('note-composer')
const closeOffer = () => screen.findByRole('button', { name: /Einsatz abschliessen/ })

function Board({ cards = ['inc-1'] }: { cards?: string[] }) {
  return (
    <>
      {cards.map((id) => <CardNote key={id} incidentId={id} />)}
      <NoteHost />
    </>
  )
}

/** The board with its card, and key E on it. */
async function openWithE(cards?: string[]) {
  const view = renderWithIntl(<Board cards={cards} />)
  act(() => openNoteCompose('inc-1', 'card'))
  return { ...view, line: await screen.findByRole('textbox', { name: 'Notiz schreiben' }) }
}

/** A write whose answer the test gives. */
function heldWrite() {
  let answer: (entry: ReturnType<typeof saved>) => void = () => {}
  let refuse: (error: Error) => void = () => {}
  api.appendJournal.mockImplementationOnce(() => new Promise((done, fail) => { answer = done; refuse = fail }))
  return { answer: (text: string) => act(async () => answer(saved(text))), refuse: (error: Error) => act(async () => refuse(error)) }
}

beforeEach(() => {
  api.appendJournal.mockReset().mockImplementation(async (_event: string, body: { text: string }) => saved(body.text))
  api.refreshOperations.mockReset()
  api.requestCompletion.mockReset().mockReturnValue(true)
  api.board.operations = [EINSATZ]
  api.board.eventId = 'e1'
  act(() => closeNoteCompose())
})

describe('the keys of the list', () => {
  it('E opens the list with the caret in the line; key 3 offers its text and Enter saves it on the Einsatz', async () => {
    const { line } = await openWithE()
    expect(line).toHaveFocus()
    expect(list()).toHaveTextContent('Schulstrasse 9')

    await userEvent.keyboard('3')
    expect(screen.getByTestId('note-offer')).toHaveTextContent('Rückruf folgt')
    expect(api.appendJournal).not.toHaveBeenCalled()
    await userEvent.keyboard('{Enter}')

    await waitFor(() => expect(list()).not.toBeInTheDocument())
    expect(api.appendJournal).toHaveBeenCalledWith('e1', expect.objectContaining({ text: 'Rückruf folgt', incident_id: 'inc-1' }))
    expect(api.refreshOperations).toHaveBeenCalled()
    expect(isNoteComposing()).toBe(false)
  })

  it('typing on makes the digit the start of a free Notiz', async () => {
    await openWithE()
    await userEvent.keyboard('2 Pumpen laufen')
    expect(screen.queryByTestId('note-offer')).not.toBeInTheDocument()
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(api.appendJournal).toHaveBeenCalledWith('e1', expect.objectContaining({ text: '2 Pumpen laufen' })))
  })

  it('only a digit KEY on the empty line offers: a pasted, a left-over and a held digit are text', async () => {
    const { line } = await openWithE()

    fireEvent.change(line, { target: { value: '2' } })
    expect(screen.queryByTestId('note-offer')).not.toBeInTheDocument()

    fireEvent.change(line, { target: { value: '' } })
    await userEvent.keyboard('23{Backspace}')
    expect(line).toHaveValue('2')
    expect(screen.queryByTestId('note-offer')).not.toBeInTheDocument()

    fireEvent.change(line, { target: { value: '' } })
    await userEvent.keyboard('{2>3/}')
    expect(line).toHaveValue('2222')
    expect(screen.queryByTestId('note-offer')).not.toBeInTheDocument()

    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(api.appendJournal).toHaveBeenCalledWith('e1', expect.objectContaining({ text: '2222' })))
  })

  it('leaves the keys to the input method while it composes, Enter too', async () => {
    const { line } = await openWithE()

    fireEvent.keyDown(line, { key: '2', isComposing: true })
    fireEvent.change(line, { target: { value: '2' } })
    expect(screen.queryByTestId('note-offer')).not.toBeInTheDocument()
    fireEvent.keyDown(line, { key: 'Enter', isComposing: true })
    expect(api.appendJournal).not.toHaveBeenCalled()
    expect(list()).toBeInTheDocument()
  })

  it('Backspace or Esc takes the offer away – Esc from a text button too – and only the next Esc closes', async () => {
    const { line } = await openWithE()

    await userEvent.keyboard('2{Backspace}')
    expect(screen.queryByTestId('note-offer')).not.toBeInTheDocument()

    await userEvent.keyboard('5')
    screen.getByRole('button', { name: /Rückruf folgt/ }).focus()
    await userEvent.keyboard('{Escape}')
    expect(line).toHaveValue('')
    expect(screen.queryByTestId('note-offer')).not.toBeInTheDocument()
    expect(list()).toBeInTheDocument()

    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(list()).not.toBeInTheDocument())
    expect(api.appendJournal).not.toHaveBeenCalled()
  })
})

describe('the offer to close the Einsatz', () => {
  it('comes after a closing text taken by its key, and Enter takes it', async () => {
    await openWithE()
    await userEvent.keyboard('1{Enter}')
    await closeOffer()
    expect(api.appendJournal).toHaveBeenCalledWith('e1', expect.objectContaining({ text: 'Kein Einsatz nötig' }))
    expect(api.requestCompletion).not.toHaveBeenCalled()

    await userEvent.keyboard('{Enter}')
    expect(api.requestCompletion).toHaveBeenCalledExactlyOnceWith('inc-1')
    expect(list()).not.toBeInTheDocument()
  })

  it('comes after a click on a closing text, and after Tab with a reason behind the text', async () => {
    await openWithE()
    await userEvent.click(screen.getByRole('button', { name: /Fehlalarm/ }))
    await closeOffer()
    // Esc leaves the Einsatz open: the Notiz is written, nothing is closed.
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(list()).not.toBeInTheDocument())
    expect(api.requestCompletion).not.toHaveBeenCalled()

    act(() => openNoteCompose('inc-1', 'card'))
    const line = await screen.findByRole('textbox', { name: 'Notiz schreiben' })
    await userEvent.keyboard('2{Tab}')
    expect(line).toHaveValue('Eigentümer erledigt selbst ')
    await userEvent.keyboard('– Laden flatterte nur{Enter}')
    await closeOffer()
    expect(api.appendJournal).toHaveBeenLastCalledWith('e1', expect.objectContaining({ text: 'Eigentümer erledigt selbst – Laden flatterte nur' }))
  })

  it('never comes after a typed Notiz, also one that starts like a closing text', async () => {
    await openWithE()
    await userEvent.keyboard('Fehlalarm wird geprüft{Enter}')
    await waitFor(() => expect(list()).not.toBeInTheDocument())
    expect(api.appendJournal).toHaveBeenCalledWith('e1', expect.objectContaining({ text: 'Fehlalarm wird geprüft' }))
  })

  it('does not come on an Einsatz that is closed already', async () => {
    api.board.operations = [{ ...EINSATZ, status: 'complete' }]
    await openWithE()
    await userEvent.keyboard('1{Enter}')
    await waitFor(() => expect(list()).not.toBeInTheDocument())
    expect(api.appendJournal).toHaveBeenCalledTimes(1)
  })

  it('goes when another Ereignis is on screen, and the list closes only when the board took the request', async () => {
    api.requestCompletion.mockReturnValueOnce(false)
    const { rerender } = await openWithE()
    await userEvent.keyboard('1{Enter}')
    await userEvent.click(await closeOffer())
    expect(list()).toBeInTheDocument()

    api.board.eventId = 'e2'
    rerender(<Board />)
    expect(screen.queryByRole('button', { name: /Einsatz abschliessen/ })).not.toBeInTheDocument()
    await userEvent.keyboard('{Enter}')
    expect(api.requestCompletion).toHaveBeenCalledTimes(1)
    expect(list()).toBeInTheDocument()
  })

  it('a held Enter and a second Enter in the same moment save once and close once', async () => {
    const write = heldWrite()
    const { line } = await openWithE()

    await userEvent.keyboard('1')
    fireEvent.keyDown(line, { key: 'Enter' })
    fireEvent.keyDown(line, { key: 'Enter' })
    fireEvent.keyDown(line, { key: 'Enter', repeat: true })
    await write.answer('Kein Einsatz nötig')
    await closeOffer()
    // The key is still down when the answer comes: it does not take the offer.
    fireEvent.keyDown(line, { key: 'Enter', repeat: true })
    expect(api.appendJournal).toHaveBeenCalledTimes(1)
    expect(api.requestCompletion).not.toHaveBeenCalled()

    fireEvent.keyDown(line, { key: 'Enter' })
    fireEvent.keyDown(line, { key: 'Enter' })
    expect(api.requestCompletion).toHaveBeenCalledTimes(1)
  })
})

describe('a Notiz the server does not have yet', () => {
  it('holds the list from the first character: a click beside it or another card keeps the text', async () => {
    const { line } = await openWithE(['inc-1', 'inc-2'])
    await userEvent.keyboard('Strom')

    await userEvent.click(document.body)
    await userEvent.click(screen.getAllByTestId('card-note-button')[1])
    expect(line).toHaveValue('Strom')
    expect(list()).toHaveTextContent('Schulstrasse 9')

    // Esc discards a typed line, and Esc after a taken-away offer does not bring it back by paste.
    await userEvent.clear(line)
    await userEvent.keyboard('2{Escape}')
    fireEvent.change(line, { target: { value: '2' } })
    expect(screen.queryByTestId('note-offer')).not.toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(list()).not.toBeInTheDocument())
    expect(api.appendJournal).not.toHaveBeenCalled()
  })

  it('sends every try to the Ereignis the list was opened in, also after another one is on screen', async () => {
    api.appendJournal.mockRejectedValueOnce(new Error('offline'))
    const { rerender } = await openWithE()
    await userEvent.keyboard('Strom aus{Enter}')
    await screen.findByText('Notiz nicht gespeichert')

    api.board.eventId = 'e2'
    api.board.operations = []
    rerender(<Board cards={[]} />)
    await userEvent.click(screen.getByRole('button', { name: 'Erneut senden' }))
    await waitFor(() => expect(list()).not.toBeInTheDocument())
    expect(api.appendJournal.mock.calls.map(([eventId]) => eventId)).toEqual(['e1', 'e1'])
  })

  it('the offer of an earlier Notiz goes when the next one starts, so it cannot close the list over it', async () => {
    api.appendJournal.mockResolvedValueOnce(saved('Kein Einsatz nötig')).mockRejectedValueOnce(new Error('offline'))
    await openWithE()
    await userEvent.keyboard('1{Enter}')
    await closeOffer()

    await userEvent.keyboard('N')
    expect(screen.queryByRole('button', { name: /Einsatz abschliessen/ })).not.toBeInTheDocument()
    await userEvent.keyboard('achbar hat Schlüssel{Enter}')
    await screen.findByRole('button', { name: 'Erneut senden' })
    expect(api.requestCompletion).not.toHaveBeenCalled()
  })

  it('a lost login keeps «Erneut senden», and the list stays through the new login', async () => {
    api.appendJournal.mockRejectedValueOnce(new api.ApiError('Nicht angemeldet', 401))
    const { line, rerender } = await openWithE()
    await userEvent.keyboard('Strom aus{Enter}')
    await screen.findByRole('button', { name: 'Erneut senden' })

    api.board.operations = []
    rerender(<Board cards={[]} />)
    expect(line).toHaveValue('Strom aus')
    await userEvent.click(screen.getByRole('button', { name: 'Erneut senden' }))
    await waitFor(() => expect(list()).not.toBeInTheDocument())
    expect(api.appendJournal).toHaveBeenCalledTimes(2)
  })

  it('holds the list open while it saves: no Esc, no click beside it, no second list', async () => {
    const write = heldWrite()
    const { line } = await openWithE(['inc-1', 'inc-2'])
    await userEvent.keyboard('Strom aus{Enter}')
    expect(list()).toHaveTextContent('Wird gespeichert …')
    expect(line).toHaveAttribute('readonly')

    await userEvent.keyboard('{Escape}')
    await userEvent.click(document.body)
    await userEvent.click(screen.getAllByTestId('card-note-button')[1])
    expect(list()).toHaveTextContent('Schulstrasse 9')
    expect(line).toHaveFocus()

    await write.answer('Strom aus')
    await waitFor(() => expect(list()).not.toBeInTheDocument())
    expect(api.appendJournal).toHaveBeenCalledTimes(1)
  })

  it('keeps a failed Notiz in the line: «Erneut senden» writes the same id and text, also when its card is gone', async () => {
    api.appendJournal.mockRejectedValueOnce(new Error('offline'))
    const { line, rerender } = await openWithE()
    await userEvent.keyboard('Strom aus{Enter}')
    await screen.findByText('Notiz nicht gespeichert')
    expect(line).toHaveValue('Strom aus')
    expect(line).toHaveAttribute('readonly')

    // The card moved off the board, and Esc is not «Verwerfen».
    api.board.operations = []
    rerender(<Board cards={[]} />)
    await userEvent.keyboard('{Escape}')
    expect(list()).toHaveTextContent('Schulstrasse 9')

    await userEvent.click(screen.getByRole('button', { name: 'Erneut senden' }))
    await waitFor(() => expect(list()).not.toBeInTheDocument())
    const [first, second] = api.appendJournal.mock.calls.map(([, body]) => body)
    expect(second).toEqual(first)
  })

  it('shows the server’s sentence for a refusal, and «Verwerfen» closes the list', async () => {
    api.appendJournal.mockRejectedValueOnce(new api.ApiError('Dieser Einsatz wurde gelöscht. Der Eintrag wurde nicht gespeichert.', 409))
    await openWithE()
    await userEvent.keyboard('Strom aus{Enter}')
    await screen.findByText('Dieser Einsatz wurde gelöscht. Der Eintrag wurde nicht gespeichert.')
    expect(screen.queryByRole('button', { name: 'Erneut senden' })).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Verwerfen' }))
    expect(list()).not.toBeInTheDocument()
    expect(isNoteComposing()).toBe(false)
    expect(api.appendJournal).toHaveBeenCalledTimes(1)
  })
})
