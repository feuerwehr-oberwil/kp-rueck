import { act, fireEvent, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { openAlarmInbox } from '@/components/alarm-inbox/alarm-inbox-store'
import { renderWithIntl as render } from '@/test-utils/render-with-intl'

const auth = vi.hoisted((): { user: { role: string } | null } => ({ user: { role: 'editor' } }))
vi.mock('@/lib/contexts/auth-context', () => ({ useAuth: () => ({ user: auth.user, isAuthenticated: !!auth.user, isViewer: false }) }))
vi.mock('@/lib/contexts/operations-context', () => ({
  useOperations: () => ({
    vehicleNeedingDriver: null,
    clearVehicleNeedingDriver: vi.fn(),
    resourceConflict: null,
    cancelResourceConflict: vi.fn(),
  }),
}))
// A chunk that never comes in.
vi.mock('@/components/app-prompts', () => new Promise(() => {}))

import { AppPromptsHost } from './app-prompts-host'

it('an Alarmeingang opened before its code is in shows the wait, and Esc cancels it', () => {
  render(<AppPromptsHost />)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

  act(() => openAlarmInbox())
  expect(screen.getByRole('dialog', { name: 'Wird geladen …' })).toBeInTheDocument()
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

it('a sign-out closes it: the next sign-in does not start with it', () => {
  const { rerender } = render(<AppPromptsHost />)
  act(() => openAlarmInbox())
  auth.user = null
  rerender(<AppPromptsHost />)
  auth.user = { role: 'editor' }
  rerender(<AppPromptsHost />)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})
