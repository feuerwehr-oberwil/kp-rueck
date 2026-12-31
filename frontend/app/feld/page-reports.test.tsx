/**
 * A report on `/feld` that is still out when the crew goes back to the list: the list says that
 * it failed and sends it again. With the real `FeldActions` (`page.test.tsx` mocks them).
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { renderWithIntl } from '@/test-utils/render-with-intl'
import { NetworkError } from '@/lib/api/types/common'

const api = vi.hoisted(() => ({
  getFeldAssignments: vi.fn(),
  getFeldContext: vi.fn().mockResolvedValue(null),
  getFeldMaterial: vi.fn(),
  feldReportComplete: vi.fn(),
  feldSendMessage: vi.fn(),
}))
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams('token=feld-token'),
  useRouter: () => ({ push: vi.fn() }),
}))
vi.mock('@/lib/api-client', () => ({ apiClient: api, FeldUnlockError: class extends Error {} }))
vi.mock('@/components/feld/feld-rapport-form', () => ({ FeldRapportForm: () => null }))

import FeldPage from '@/app/feld/page'

const row = {
  incident_id: 'inc-1', incident_title: 'Keller Wasser', incident_type: 'elementarereignis', incident_status: 'active',
  number: 1, priority: 'medium', description: null, contact: null, contact_phone: null, crew: [], vehicles: [], materials: [],
  reko: null, location_address: 'Hauptstrasse 1', location_lat: null, location_lng: null, is_active_assignment: true,
  source: 'crew', rapport_state: 'none', arrived_at: '2026-08-09T20:00:00Z', arrived_by_automation: false,
  field_complete_reported_at: null, pickup_needed: false, pickup_note: null, pickup_requested_at: null,
  leader_personnel_id: null, leader_name: null, group_id: null, group_name: null, group_position: null, group_color: null,
  location_display: null, source_vehicle: null, has_been_dispatched: false, pickup_seen: false, pickup_vehicle: null,
  pickup_resolved_at: null, kp_messages: [], field_requests: [],
}
const list = (assignments: object[]) => ({
  personnel_id: 'p-1', personnel_name: 'Muster Hans', personnel_role: null, event_id: 'e-1', event_name: 'Sturm',
  assignments, message_chips: [], checked_in: true,
})

const cookies = ['feld-device-token', 'feld-selected-person', 'feld-selected-incident']
const forgetPhone = () => cookies.forEach(name => { document.cookie = `${name}=;expires=Thu, 01 Jan 1970 00:00:00 GMT` })

beforeEach(() => {
  sessionStorage.clear()
  vi.clearAllMocks()
  document.cookie = 'feld-device-token=bound-token'
  document.cookie = 'feld-selected-person=p-1'
  api.getFeldAssignments.mockResolvedValue(list([row]))
})
afterEach(forgetPhone)

const back = () => screen.getByRole('button', { name: 'Zurück' })

it('says on the list that «Einsatz beendet» did not arrive, and sends it again from there', async () => {
  const user = userEvent.setup()
  let fail: (error: Error) => void = () => {}
  api.feldReportComplete.mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
  renderWithIntl(<FeldPage />)
  await user.click(await screen.findByText('Hauptstrasse 1'))
  await user.click(await screen.findByRole('button', { name: 'Einsatz beendet melden' }))
  await user.click(screen.getByRole('button', { name: 'Beendet melden' }))
  await user.click(back())
  fail(new NetworkError('offline'))

  expect(await screen.findByRole('alert')).toHaveTextContent('«Einsatz beendet» wurde nicht übermittelt')

  api.feldReportComplete.mockResolvedValueOnce({
    incident_id: 'inc-1', arrived_at: row.arrived_at, arrived_by_automation: false,
    field_complete_reported_at: '2026-08-09T21:00:00Z', pickup_needed: false, pickup_note: null, pickup_requested_at: null,
  })
  await user.click(screen.getByRole('button', { name: 'Erneut senden' }))
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  // Back at the place, the question that follows «beendet» is still asked.
  await user.click(screen.getByText('Hauptstrasse 1'))
  expect(await screen.findByText('Kommt ihr selbst zurück?')).toBeInTheDocument()
})

it('keeps the text of a Meldung that failed, and repeats it with the same id', async () => {
  const user = userEvent.setup()
  api.feldSendMessage.mockRejectedValueOnce(new NetworkError('offline')).mockResolvedValue(undefined)
  renderWithIntl(<FeldPage />)
  await user.click(await screen.findByText('Hauptstrasse 1'))
  await user.click(screen.getAllByRole('button', { name: /^Meldung/ })[0])
  await user.type(screen.getByPlaceholderText('Eigener Text …'), 'Pumpe defekt{Enter}')
  await user.click(back())
  expect(await screen.findByRole('alert')).toHaveTextContent('Pumpe defekt')

  await user.click(screen.getByText('Hauptstrasse 1'))
  expect(screen.getByPlaceholderText('Eigener Text …')).toHaveValue('Pumpe defekt')
  await user.click(screen.getByRole('button', { name: 'Erneut senden' }))
  await waitFor(() => expect(screen.queryByPlaceholderText('Eigener Text …')).not.toBeInTheDocument())
  expect(api.feldSendMessage.mock.calls[1][3]).toEqual(api.feldSendMessage.mock.calls[0][3])
})

it('says it with the address when the Schadenplatz has left the list meanwhile', async () => {
  const user = userEvent.setup()
  api.feldSendMessage.mockRejectedValueOnce(new NetworkError('offline'))
  renderWithIntl(<FeldPage />)
  await user.click(await screen.findByText('Hauptstrasse 1'))
  await user.click(screen.getAllByRole('button', { name: /^Meldung/ })[0])
  api.getFeldAssignments.mockResolvedValue(list([]))
  await user.type(screen.getByPlaceholderText('Eigener Text …'), 'Pumpe defekt{Enter}')
  document.dispatchEvent(new Event('visibilitychange'))

  await waitFor(() => expect(screen.queryByRole('button', { name: 'Zurück' })).not.toBeInTheDocument())
  expect(screen.getByRole('alert')).toHaveTextContent('Hauptstrasse 1')
})

it('brings a half-typed Meldung back after a reload', async () => {
  const user = userEvent.setup()
  const first = renderWithIntl(<FeldPage />)
  await user.click(await screen.findByText('Hauptstrasse 1'))
  await user.click(screen.getAllByRole('button', { name: /^Meldung/ })[0])
  await user.type(screen.getByPlaceholderText('Eigener Text …'), 'Brauchen noch')
  first.unmount()

  renderWithIntl(<FeldPage />)
  await user.click(await screen.findByText('Hauptstrasse 1'))
  expect(screen.getByPlaceholderText('Eigener Text …')).toHaveValue('Brauchen noch')
})

it('takes one Meldung at a time: Enter while one is out sends nothing', async () => {
  const user = userEvent.setup()
  api.feldSendMessage.mockReturnValue(new Promise(() => {}))
  renderWithIntl(<FeldPage />)
  await user.click(await screen.findByText('Hauptstrasse 1'))
  await user.click(screen.getAllByRole('button', { name: /^Meldung/ })[0])
  await user.type(screen.getByPlaceholderText('Eigener Text …'), 'Pumpe defekt{Enter} ganz{Enter}')
  expect(api.feldSendMessage).toHaveBeenCalledTimes(1)
})
