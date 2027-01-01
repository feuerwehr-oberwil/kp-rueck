import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '@/lib/api/types'
import { renderWithIntl } from '@/test-utils/render-with-intl'

const api = vi.hoisted(() => ({ getCheckInPosterState: vi.fn(), checkInByPoster: vi.fn() }))
vi.mock('@/lib/api-client', () => ({ apiClient: api }))

import { PosterCheckIn } from './poster-check-in'

const storm = { id: 'e1', name: 'Sturm' }
const fire = { id: 'e2', name: 'Brand' }
const button = () => screen.getByRole('button', { name: 'Einchecken' })
const field = () => screen.findByLabelText('Vor- und Nachname')

beforeEach(() => {
  localStorage.clear()
  api.getCheckInPosterState.mockReset().mockResolvedValue({ open: true, choices: [] })
  api.checkInByPoster.mockReset().mockResolvedValue({ name: 'Muster Petra', event_name: 'Sturm' })
})

describe('the fixed check-in poster', () => {
  it('checks in the typed name, and knows it the next time', async () => {
    const user = userEvent.setup()
    const { unmount } = renderWithIntl(<PosterCheckIn token="p" />)
    await user.type(await field(), 'petra muster')
    await user.click(button())
    expect(await screen.findByText('Du bist eingecheckt.')).toBeInTheDocument()
    expect(screen.getByText('Sturm')).toBeInTheDocument()
    expect(api.checkInByPoster).toHaveBeenCalledWith('p', { name: 'petra muster', event_id: null })
    unmount()
    renderWithIntl(<PosterCheckIn token="p" />)
    expect(await field()).toHaveValue('Muster Petra')
  })

  it('says that nothing is open, and offers no field', async () => {
    api.getCheckInPosterState.mockResolvedValue({ open: false, choices: [] })
    renderWithIntl(<PosterCheckIn token="p" />)
    expect(await screen.findByText('Zurzeit ist kein Ereignis offen')).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })

  it('says so when the state cannot be read again, instead of the old one', async () => {
    api.getCheckInPosterState.mockResolvedValueOnce({ open: false, choices: [] }).mockRejectedValueOnce(new Error('offline'))
    vi.useFakeTimers({ shouldAdvanceTime: true })
    renderWithIntl(<PosterCheckIn token="p" />)
    await screen.findByText('Zurzeit ist kein Ereignis offen')
    await act(() => vi.advanceTimersByTimeAsync(20_000))
    vi.useRealTimers()
    expect(screen.queryByText('Zurzeit ist kein Ereignis offen')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Erneut versuchen' }))
    expect(await field()).toBeInTheDocument()
  })

  it('with two open nothing is chosen beforehand, and nothing goes without a choice', async () => {
    api.getCheckInPosterState.mockResolvedValue({ open: true, choices: [storm, fire] })
    const user = userEvent.setup()
    renderWithIntl(<PosterCheckIn token="p" />)
    await user.type(await field(), 'Petra Muster')
    for (const choice of screen.getAllByRole('radio')) expect(choice).not.toBeChecked()
    expect(button()).toBeDisabled()
    await user.click(screen.getByRole('radio', { name: 'Brand' }))
    await user.click(button())
    expect(api.checkInByPoster).toHaveBeenCalledWith('p', { name: 'Petra Muster', event_id: 'e2' })
  })

  it('asks again when a second Ereignis opened meanwhile', async () => {
    const user = userEvent.setup()
    renderWithIntl(<PosterCheckIn token="p" />)
    await user.type(await field(), 'Petra Muster')
    api.getCheckInPosterState.mockResolvedValue({ open: true, choices: [storm, fire] })
    api.checkInByPoster.mockRejectedValue(new ApiError('Bitte das Ereignis wählen.', 409, undefined, 'checkin_poster_choose'))
    await user.click(button())
    expect(await screen.findByRole('radio', { name: 'Sturm' })).toBeInTheDocument()
    expect(await field()).toHaveValue('Petra Muster')
  })

  it('sends an unknown name to the KP and remembers nothing', async () => {
    api.checkInByPoster.mockRejectedValue(new ApiError('Bitte beim KP melden.', 409, undefined, 'checkin_poster_ask_kp'))
    const user = userEvent.setup()
    renderWithIntl(<PosterCheckIn token="p" />)
    await user.type(await field(), 'Niemand')
    await user.click(button())
    expect(await screen.findByText('Bitte beim KP melden.')).toBeInTheDocument()
    expect(localStorage.length).toBe(0)
  })

  it('says that a replaced poster is no longer valid', async () => {
    api.getCheckInPosterState.mockRejectedValue(new ApiError('Link ungültig', 401))
    renderWithIntl(<PosterCheckIn token="old" />)
    expect(await screen.findByText(/Dieser Aushang gilt nicht mehr/)).toBeInTheDocument()
  })
})
