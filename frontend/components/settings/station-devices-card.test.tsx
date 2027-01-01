import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'
import type { ApiStationDevice, ApiUser } from '@/lib/api-client'
import { renderWithIntl } from '@/test-utils/render-with-intl'

const api = vi.hoisted(() => ({
  getStationDevices: vi.fn<() => Promise<ApiStationDevice[]>>(),
  markStationDevice: vi.fn(),
  endStationDevice: vi.fn(),
}))
const logout = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api-client', () => ({ apiClient: api }))
vi.mock('@/lib/contexts/auth-context', () => ({ useAuth: () => ({ logout }) }))

import { StationDevicesCard } from './station-devices-card'

const account = (id: string, display_name: string, role: ApiUser['role']): ApiUser => ({
  id, display_name, role, username: id, is_active: true, last_login: null, created_at: '2026-05-01T00:00:00Z',
})
const USERS = [account('station', 'Stationskonto', 'editor'), account('chief', 'Muster Petra', 'admin')]
const PC: ApiStationDevice = {
  id: 'd1', label: 'PC Büro', user_id: 'station', user_name: 'Stationskonto', marked_by: 'Muster Petra',
  created_at: '2026-05-01T10:00:00Z', last_used_at: null, signed_in_until: null, is_this_device: true,
}

beforeEach(() => {
  vi.clearAllMocks()
  api.getStationDevices.mockResolvedValue([])
})

async function openAndName(actor: ReturnType<typeof userEvent.setup>, accountName: string) {
  await actor.click(await screen.findByRole('button', { name: 'Dieses Gerät einrichten' }))
  await actor.type(screen.getByLabelText(/Name des Geräts/), 'PC Büro')
  await actor.click(screen.getByRole('combobox'))
  await actor.click(await screen.findByRole('option', { name: accountName }))
}

it('marks this device for an account and says that it has to sign in now', async () => {
  const actor = userEvent.setup()
  api.markStationDevice.mockResolvedValue(PC)
  renderWithIntl(<StationDevicesCard users={USERS} />)
  await openAndName(actor, 'Stationskonto')
  await actor.click(screen.getByRole('button', { name: 'Einrichten' }))

  expect(api.markStationDevice).toHaveBeenCalledWith({ label: 'PC Büro', user_id: 'station' })
  const next = await screen.findByRole('status')
  expect(next).toHaveTextContent('mit «Stationskonto» an')
  await actor.click(within(next).getByRole('button', { name: 'Abmelden' }))
  expect(logout).toHaveBeenCalled()
})

it('says why an administrator’s account is refused, and sends nothing', async () => {
  const actor = userEvent.setup()
  renderWithIntl(<StationDevicesCard users={USERS} />)
  await openAndName(actor, 'Muster Petra')
  expect(screen.getByText(/Ein Admin-Konto bleibt nicht 90 Tage angemeldet/)).toBeInTheDocument()
  await actor.click(screen.getByRole('button', { name: 'Einrichten' }))
  expect(api.markStationDevice).not.toHaveBeenCalled()
})

it('ends a device after the question, and the list loads again', async () => {
  const actor = userEvent.setup()
  api.getStationDevices.mockResolvedValueOnce([PC])
  renderWithIntl(<StationDevicesCard users={USERS} />)
  await actor.click(await screen.findByRole('button', { name: 'PC Büro abmelden und entfernen' }))
  await actor.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Abmelden und entfernen' }))
  await waitFor(() => expect(api.endStationDevice).toHaveBeenCalledWith('d1'))
  expect(await screen.findByText('Noch kein Stations-PC eingerichtet.')).toBeInTheDocument()
})
