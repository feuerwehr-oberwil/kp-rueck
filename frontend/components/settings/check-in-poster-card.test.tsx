import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'

import { renderWithIntl } from '@/test-utils/render-with-intl'

const api = vi.hoisted(() => ({ getCheckInPoster: vi.fn(), replaceCheckInPoster: vi.fn() }))
vi.mock('@/lib/api-client', () => ({ apiClient: api }))
vi.mock('@/lib/contexts/auth-context', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }))

import { CheckInPosterCard } from './check-in-poster-card'

const poster = (token: string) => ({ link: `/check-in?poster=${token}`, created_at: '2027-01-01T10:00:00Z' })

beforeEach(() => {
  api.getCheckInPoster.mockReset().mockResolvedValue(null)
  api.replaceCheckInPoster.mockReset().mockResolvedValue(poster('new'))
})

it('makes the poster, and has the sheet ready for the print', async () => {
  const user = userEvent.setup()
  renderWithIntl(<CheckInPosterCard />)
  await user.click(await screen.findByRole('button', { name: 'Aushang erstellen' }))
  expect(await screen.findByText(/Läuft nie ab/)).toBeInTheDocument()
  expect(document.querySelector('.print-view')).toHaveTextContent('Scannen, Namen eintippen, fertig.')
  const print = vi.spyOn(window, 'print').mockImplementation(() => undefined)
  await user.click(screen.getByRole('button', { name: 'Drucken' }))
  expect(print).toHaveBeenCalledOnce()
})

it('replaces it only after the question', async () => {
  api.getCheckInPoster.mockResolvedValue(poster('old'))
  const user = userEvent.setup()
  renderWithIntl(<CheckInPosterCard />)
  await user.click(await screen.findByRole('button', { name: 'Ersetzen' }))
  expect(api.replaceCheckInPoster).not.toHaveBeenCalled()
  await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Ersetzen' }))
  await waitFor(() => expect(api.replaceCheckInPoster).toHaveBeenCalledOnce())
})

it('keeps the question open when replacing fails', async () => {
  api.getCheckInPoster.mockResolvedValue(poster('old'))
  api.replaceCheckInPoster.mockRejectedValueOnce(new Error('offline'))
  const user = userEvent.setup()
  renderWithIntl(<CheckInPosterCard />)
  await user.click(await screen.findByRole('button', { name: 'Ersetzen' }))
  const question = within(screen.getByRole('alertdialog'))
  await user.click(question.getByRole('button', { name: 'Ersetzen' }))
  expect(await question.findByRole('alert')).toBeInTheDocument()
  await user.click(question.getByRole('button', { name: 'Ersetzen' }))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
})
