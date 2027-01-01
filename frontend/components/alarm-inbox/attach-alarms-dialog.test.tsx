import { expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import type { ApiDiveraEmergency } from '@/lib/api-client'
import { renderWithIntl } from '@/test-utils/render-with-intl'

const getEvents = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api-client', () => ({ apiClient: { getEvents }, ApiError: class extends Error {} }))
vi.mock('@/lib/contexts/event-context', () => ({ useEvent: () => ({ selectedEvent: null }) }))

import { AttachAlarmsDialog } from './attach-alarms-dialog'

const alarms = [{ id: 'a-1', is_training: false }, { id: 'a-2', is_training: false }] as ApiDiveraEmergency[]

it('says that the Ereignisse did not load, and loads them on the button', async () => {
  let answer = (_: { events: [] }) => {}
  getEvents
    .mockRejectedValueOnce(new Error('offline'))
    .mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
  const user = userEvent.setup()
  renderWithIntl(<AttachAlarmsDialog alarms={alarms} onClose={vi.fn()} onAttached={vi.fn()} announce={vi.fn()} />)
  expect(screen.getByRole('status')).toHaveTextContent('Ereignisse werden geladen')
  expect(await screen.findByRole('alert')).toHaveTextContent('Ereignisse nicht geladen')
  const retry = screen.getByRole('button', { name: 'Erneut versuchen' })
  await user.click(retry)
  expect(retry).toHaveAttribute('aria-busy', 'true')
  expect(screen.getByRole('alert')).toContainElement(retry)
  answer({ events: [] })
  expect(await screen.findByText(/Kein offenes Ereignis/)).toBeInTheDocument()
})

it('asks again on the next opening, and says when that failed', async () => {
  getEvents.mockResolvedValueOnce({ events: [] }).mockRejectedValueOnce(new Error('offline'))
  const dialog = (open: boolean) => <AttachAlarmsDialog alarms={open ? alarms : null} onClose={vi.fn()} onAttached={vi.fn()} announce={vi.fn()} />
  const view = renderWithIntl(dialog(true))
  expect(await screen.findByText(/Kein offenes Ereignis/)).toBeInTheDocument()
  view.rerender(dialog(false))
  view.rerender(dialog(true))
  expect(await screen.findByRole('alert')).toHaveTextContent('Ereignisse nicht geladen')
  expect(screen.queryByText(/Kein offenes Ereignis/)).toBeNull()
})
