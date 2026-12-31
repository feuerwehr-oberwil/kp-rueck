import { beforeEach, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { ApiError, NetworkError } from '@/lib/api/types/common'
import { renderWithIntl } from '@/test-utils/render-with-intl'

const api = vi.hoisted(() => ({ getDiveraGroups: vi.fn().mockResolvedValue([]), sendDiveraMessage: vi.fn() }))
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))
vi.mock('@/lib/api-client', async () => ({ apiClient: api, ApiError: (await import('@/lib/api/types/common')).ApiError }))
vi.mock('@/lib/contexts/event-context', () => ({ useEvent: () => ({ selectedEvent: null }) }))
vi.mock('sonner', () => ({ toast }))

import { DiveraMessageDialog } from './divera-message-dialog'

beforeEach(() => vi.clearAllMocks())

async function sendToAll() {
  const user = userEvent.setup()
  renderWithIntl(<DiveraMessageDialog open onOpenChange={vi.fn()} defaultText="KP aktiv" />)
  await user.click(screen.getByRole('button', { name: /^Alle/ }))
  await user.click(screen.getByRole('button', { name: 'An alle senden' }))
}

it('does not say «not sent» when no answer came: it can have arrived', async () => {
  api.sendDiveraMessage.mockRejectedValue(new NetworkError('timeout'))
  await sendToAll()
  expect(await screen.findByText(/Sie ist vielleicht trotzdem angekommen/)).toBeInTheDocument()
  expect(toast.error).not.toHaveBeenCalled()
})

it('says why when the server refused it', async () => {
  api.sendDiveraMessage.mockRejectedValue(new ApiError('Alarmierung ist aus', 403))
  await sendToAll()
  expect(toast.error).toHaveBeenCalledWith('Mitteilung nicht gesendet', { description: 'Alarmierung ist aus' })
  expect(screen.queryByText(/vielleicht trotzdem/)).not.toBeInTheDocument()
})
