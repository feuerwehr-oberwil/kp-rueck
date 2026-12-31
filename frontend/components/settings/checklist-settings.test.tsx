import { expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { renderWithIntl } from '@/test-utils/render-with-intl'

const getAllSettings = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api-client', () => ({ apiClient: { getAllSettings, updateSetting: vi.fn() } }))

import { ChecklistSettings } from './checklist-settings'

// A switch saves the whole list: one offered over an empty default would drop the station's.
it('offers no switch until the station’s lists are loaded', async () => {
  getAllSettings.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({})
  const user = userEvent.setup()
  renderWithIntl(<ChecklistSettings />)
  expect(await screen.findByText('Checklisten-Einstellungen konnten nicht geladen werden')).toBeInTheDocument()
  expect(screen.queryByRole('switch')).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Erneut versuchen' }))
  expect((await screen.findAllByRole('switch')).length).toBeGreaterThan(0)
})
