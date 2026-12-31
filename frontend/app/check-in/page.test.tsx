import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithIntl } from '@/test-utils/render-with-intl'

/**
 * The door kiosk (sweep 2026-10-23, UX-PHONE-13): checking in stays one tap and
 * clears the search for the next person; checking out — what a brushing thumb
 * does — can be taken back from the toast.
 */

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams({ token: 'tok' }) }))
const api = vi.hoisted(() => ({
  getCheckInList: vi.fn(),
  checkInPersonnel: vi.fn(),
  checkOutPersonnel: vi.fn(),
  createPersonnel: vi.fn(),
  setAttendancePlan: vi.fn(),
  checkInGuest: vi.fn(),
}))
vi.mock('@/lib/api-client', () => ({ apiClient: api }))
vi.mock('@/lib/websocket-client', () => ({ wsClient: { getStatus: () => 'disconnected', connect: vi.fn(), disconnect: vi.fn(), on: () => () => {} } }))
const auth = vi.hoisted(() => ({ isEditor: false }))
vi.mock('@/lib/contexts/auth-context', () => ({ useAuth: () => auth }))
const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }))
vi.mock('sonner', () => ({ toast }))

import CheckInPage from '@/app/check-in/page'

function roster() {
  api.getCheckInList.mockResolvedValue({
    event_id: 'e-1',
    event_name: 'Unwetter',
    personnel: [
      { id: 'p1', name: 'Acker Reto', checked_in: false, is_assigned: false },
      { id: 'p2', name: 'Bühler Nadja', checked_in: true, is_assigned: false },
    ],
  })
}

describe('/check-in', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    auth.isEditor = false
  })

  it('keeps an editor’s typed name through a failed poll and waits for a fresh roster before adding it', async () => {
    auth.isEditor = true
    roster()
    const user = userEvent.setup()
    renderWithIntl(<CheckInPage />)
    await user.click(await screen.findByRole('button', { name: 'Neue Person hinzufügen' }))
    const name = screen.getByPlaceholderText('Name eingeben …')
    await user.type(name, 'Muster Lea')

    api.getCheckInList.mockResolvedValueOnce(null)
    window.dispatchEvent(new Event('online'))
    await waitFor(() => expect(screen.getByRole('button', { name: /Acker Reto/ })).toBeDisabled())
    expect(screen.getByRole('button', { name: 'Hinzufügen' })).toBeDisabled()
    expect(name).toHaveValue('Muster Lea')
    await user.type(name, '{Enter}')
    expect(api.createPersonnel).not.toHaveBeenCalled()

    window.dispatchEvent(new Event('online'))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Hinzufügen' })).toBeEnabled())
    expect(screen.getByPlaceholderText('Name eingeben …')).toHaveValue('Muster Lea')
  })

  // #5 (19.11.2026): somebody added at the door belongs to tonight's Ereignis, not the roster.
  it('adds a person at the door as a guest of the Ereignis the link opens', async () => {
    auth.isEditor = true
    roster()
    api.createPersonnel.mockResolvedValue({ id: 'p9', name: 'Muster Lea' })
    api.checkInPersonnel.mockResolvedValue(undefined)
    const user = userEvent.setup()
    renderWithIntl(<CheckInPage />)
    await user.click(await screen.findByRole('button', { name: 'Neue Person hinzufügen' }))
    await user.type(screen.getByPlaceholderText('Name eingeben …'), 'Muster Lea{Enter}')

    await waitFor(() => expect(api.createPersonnel).toHaveBeenCalledWith(expect.objectContaining({ name: 'Muster Lea', guest_event_id: 'e-1' })))
    expect(api.checkInPersonnel).toHaveBeenCalledWith('p9', 'tok')
  })

  it('refreshes a token-only kiosk when it becomes visible again', async () => {
    roster()
    renderWithIntl(<CheckInPage />)
    await screen.findByRole('button', { name: /Acker Reto/ })
    api.getCheckInList.mockResolvedValue({
      event_name: 'Unwetter',
      personnel: [{ id: 'p1', name: 'Acker Reto', checked_in: true, is_assigned: false }],
    })
    document.dispatchEvent(new Event('visibilitychange'))
    await waitFor(() => expect(screen.getByRole('button', { name: /Acker Reto/ })).toHaveAccessibleDescription('Anwesend'))
  })

  it('a check-in clears the search for the next person at the door', async () => {
    roster()
    api.checkInPersonnel.mockResolvedValue(undefined)
    const user = userEvent.setup()
    renderWithIntl(<CheckInPage />)

    const search = await screen.findByPlaceholderText('Personal suchen …')
    await user.type(search, 'Acker')
    await user.click(await screen.findByRole('button', { name: /Acker Reto/ }))

    await waitFor(() => expect(search).toHaveValue(''))
    expect(api.checkInPersonnel).toHaveBeenCalledWith('p1', 'tok')
    expect(toast).not.toHaveBeenCalled()
  })

  it('finds a name part with a space behind it, as a phone keyboard leaves it, and offers no guest', async () => {
    roster()
    const user = userEvent.setup()
    renderWithIntl(<CheckInPage />)

    await user.type(await screen.findByPlaceholderText('Personal suchen …'), 'Reto ')

    expect(screen.getByRole('button', { name: /Acker Reto/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /als Gast/ })).toBeNull()
  })

  it('a check-out says so with «Rückgängig», which checks the person back in', async () => {
    roster()
    api.checkOutPersonnel.mockResolvedValue(undefined)
    api.checkInPersonnel.mockResolvedValue(undefined)
    const user = userEvent.setup()
    renderWithIntl(<CheckInPage />)

    await user.click(await screen.findByRole('button', { name: /Bühler Nadja/ }))
    // bare toast(): toast.success is muted on a phone (a quiet surface)
    await waitFor(() => expect(toast).toHaveBeenCalled())
    const [message, options] = toast.mock.calls[0]
    expect(message).toBe('Bühler Nadja ausgecheckt.')
    expect(options.action.label).toBe('Rückgängig')

    options.action.onClick()
    await waitFor(() => expect(api.checkInPersonnel).toHaveBeenCalledWith('p2', 'tok'))
    await waitFor(() => expect(screen.getByRole('button', { name: /Bühler Nadja/ })).toHaveAccessibleDescription('Anwesend'))
  })

  it('somebody checked in gives «bis …» through the link; somebody not in yet gets no chip', async () => {
    roster()
    api.setAttendancePlan.mockImplementation(async (_id, _door, plan) => ({ planned_until: plan.planned_until }))
    const user = userEvent.setup()
    renderWithIntl(<CheckInPage />)

    await user.click(await screen.findByRole('button', { name: 'Geht um setzen' }))
    expect(screen.getAllByRole('button', { name: 'Geht um setzen' })).toHaveLength(1)
    await user.type(await screen.findByLabelText('Ich bin da bis'), '23:30{Enter}')

    await waitFor(() => expect(api.setAttendancePlan).toHaveBeenCalledTimes(1))
    const [id, door, plan] = api.setAttendancePlan.mock.calls[0]
    expect([id, door]).toEqual(['p2', { token: 'tok' }])
    expect(new Date(plan.planned_until).getMinutes()).toBe(30)
    expect(await screen.findByRole('button', { name: 'Geht um 23:30 – ändern' })).toBeInTheDocument()
    expect(api.checkOutPersonnel).not.toHaveBeenCalled()
  })

  // Owner, 24.11.2026: the «+ bis» chip hung between two cards. It belongs in the row, on the
  // same line (8A, phone sweep 24.11.) – and nothing else may sit between the rows.
  it('puts the «bis» chip in the person\'s one-line row, which says its state once', async () => {
    roster()
    renderWithIntl(<CheckInPage />)
    const chip = await screen.findByRole('button', { name: 'Geht um setzen' })
    const card = chip.closest('[data-testid="checkin-card"]')
    expect(card).toHaveTextContent('Bühler Nadja')
    expect(screen.getByRole('button', { name: /Bühler Nadja/ })).toHaveAccessibleDescription('Anwesend')
    expect(screen.getByRole('button', { name: /Acker Reto/ })).toHaveAccessibleDescription('Nicht anwesend')
    // The pill «Nicht anwesend» is gone: the glyph says it, the word is for the screen reader.
    expect(screen.getByText('Nicht anwesend')).toHaveClass('sr-only')
    const list = card!.parentElement!
    expect([...list.children].every(child => child.matches('[data-testid="checkin-card"]'))).toBe(true)
  })

  // 7A (phone sweep 24.11.2026): a name that is not on the list checks in as a guest, one tap.
  it('offers «‹Name› als Gast einchecken» while a search has no hits, and checks the guest in', async () => {
    roster()
    api.checkInGuest.mockResolvedValue({ id: 'g1', name: 'Gast Peter', checked_in: true, is_assigned: false, tags: ['Gast'] })
    const user = userEvent.setup()
    renderWithIntl(<CheckInPage />)
    const search = await screen.findByPlaceholderText('Personal suchen …')
    expect(screen.queryByRole('button', { name: /als Gast einchecken/ })).not.toBeInTheDocument()

    await user.type(search, '  Gast   Peter ')
    expect(screen.getByText('Kein Name «Gast Peter» auf der Personalliste.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /«Gast Peter» als Gast einchecken/ }))

    await waitFor(() => expect(api.checkInGuest).toHaveBeenCalledWith('tok', 'Gast Peter'))
    expect(api.checkInGuest).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(search).toHaveValue(''))
    expect(await screen.findByRole('button', { name: /Gast Peter/ })).toHaveAccessibleDescription('Anwesend')
    expect(toast).toHaveBeenCalledWith('Gast Peter ist eingecheckt.')
  })

  it('says «beim KP melden» when the door cannot settle the name', async () => {
    roster()
    const { ApiError } = await import('@/lib/api/types')
    api.checkInGuest.mockRejectedValue(new ApiError('Diesen Namen kann die Liste nicht zuordnen. Bitte beim KP melden.', 409, true, 'checkin_guest_ask_kp'))
    const user = userEvent.setup()
    renderWithIntl(<CheckInPage />)
    await user.type(await screen.findByPlaceholderText('Personal suchen …'), 'Meier Alex')
    await user.click(screen.getByRole('button', { name: /als Gast einchecken/ }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Diesen Namen kann die Liste nicht zuordnen. Bitte beim KP melden.'))
    expect(screen.getByPlaceholderText('Personal suchen …')).toHaveValue('Meier Alex')
  })

  it('shows on the tapped row that the check-in is on its way', async () => {
    roster()
    let answer: () => void = () => {}
    api.checkInPersonnel.mockReturnValue(new Promise<void>(resolve => { answer = resolve }))
    const user = userEvent.setup()
    renderWithIntl(<CheckInPage />)
    const row = await screen.findByRole('button', { name: /Acker Reto/ })
    await user.click(row)
    expect(row).toHaveAttribute('aria-busy', 'true')
    answer()
    await waitFor(() => expect(row).toHaveAttribute('aria-busy', 'false'))
  })
})
