/**
 * The Alarmeingang sheet against a stubbed pool: the three sections, the Einsatz number an
 * attached alarm became, «Früher» folded, «Anhängen» per row straight onto the board (the
 * dialog for what needs a decision), the header icon's count, a failed load that says so – and nothing at all for a viewer.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { NextIntlClientProvider } from 'next-intl'

import de from '@/messages/de.json'
import type { ApiDiveraEmergency } from '@/lib/api-client'

const toastSuccess = vi.hoisted(() => vi.fn())
const toastBare = vi.hoisted(() => vi.fn())
vi.mock('sonner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('sonner')>()
  return { ...actual, toast: Object.assign(toastBare, { ...actual.toast, success: toastSuccess, error: vi.fn() }) }
})

const auth = vi.hoisted(() => ({
  current: { user: { role: 'editor' }, isAuthenticated: true, isEditor: true, isViewer: false },
}))
const pool = vi.hoisted(() => ({
  emergencies: [] as ApiDiveraEmergency[],
  /** the pool fetch throws while set */
  fail: false,
  events: [{ id: 'ev', name: 'Unwetter Oberwil', training_flag: false }],
  /** settles the attach request the test started */
  finishAttach: null as (() => void) | null,
  /** what the duplicate lookup answers */
  candidates: [] as { id: string }[],
  attached: [] as string[],
  /** false: the alarm's card stood on that Ereignis already */
  cardIsNew: true,
  detach: vi.fn(async () => {}),
}))

vi.mock('next/navigation', () => ({ usePathname: () => '/' }))
vi.mock('@/lib/contexts/auth-context', () => ({ useAuth: () => auth.current }))
vi.mock('@/lib/contexts/operations-context', () => ({
  useOperations: () => ({ operations: [{ id: 'inc-6', number: 6 }] }),
}))
vi.mock('@/lib/contexts/event-context', () => ({
  useEvent: () => ({ selectedEvent: { id: 'ev', name: 'Unwetter Oberwil', training_flag: false, archived_at: null } }),
}))
vi.mock('@/lib/websocket-client', () => ({
  wsClient: {
    connect: vi.fn(),
    disconnect: vi.fn(),
    on: () => () => {},
    onStatusChange: () => () => {},
    getStatus: () => 'connected',
  },
}))
vi.mock('@/lib/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-client')>()),
  apiClient: {
    getDiveraEmergencies: async () => {
      if (pool.fail) throw new Error('Verbindung zum Server unterbrochen')
      return { emergencies: pool.emergencies, total: pool.emergencies.length, unattached_count: 0 }
    },
    getDemoStatus: async () => null,
    getEvents: async () => ({ events: pool.events }),
    getDuplicateCandidates: async () => ({ candidates: pool.candidates }),
    attachEmergencyToEvent: (id: string) => {
      pool.attached.push(id)
      return new Promise<{ incident: { id: string; event_id: string; number: number }; created: boolean }>((resolve) => {
        pool.finishAttach = () => resolve({ incident: { id: 'inc-new', event_id: 'ev', number: 20 }, created: pool.cardIsNew })
      })
    },
    detachEmergency: pool.detach,
  },
}))

import { AlarmInboxSheet } from './alarm-inbox-sheet'
import { AlarmInboxButton } from './alarm-inbox-button'
import { openAlarmInbox, resetAlarmInboxForTests } from './alarm-inbox-store'

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString()
const alarm = (id: string, title: string, overrides: Partial<ApiDiveraEmergency> = {}): ApiDiveraEmergency => ({
  id,
  source: 'elz',
  source_id: null,
  divera_id: null,
  divera_number: null,
  title,
  text: null,
  address: null,
  latitude: null,
  longitude: null,
  received_at: minutesAgo(5),
  attached_to_event_id: null,
  attached_at: null,
  created_incident_id: null,
  is_archived: false,
  is_training: false,
  ...overrides,
})

const renderInbox = () =>
  render(
    <NextIntlClientProvider locale="de" messages={de}>
      <AlarmInboxButton />
      <AlarmInboxSheet />
    </NextIntlClientProvider>,
  )

beforeEach(() => {
  // A fixed local noon, Date only: the fixture's «3 minutes ago» is then always after local
  // midnight, so that alarm is in «Heute zugewiesen» whenever the suite runs. On the real clock
  // it was in «Früher» for the first three minutes of every day.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 10, 8, 12, 0) })
  auth.current = { user: { role: 'editor' }, isAuthenticated: true, isEditor: true, isViewer: false }
  pool.fail = false
  pool.events = [{ id: 'ev', name: 'Unwetter Oberwil', training_flag: false }]
  pool.finishAttach = null
  pool.candidates = []
  pool.attached = []
  pool.cardIsNew = true
  pool.detach.mockClear()
  toastSuccess.mockClear()
  toastBare.mockClear()
  pool.emergencies = [
    alarm('a1', 'Wasser im Keller', { address: 'Allschwilerstrasse 30, 4104 Oberwil' }),
    alarm('a2', 'Baum auf Strasse'),
    alarm('a3', 'Ziegel auf Gehweg', {
      attached_to_event_id: 'ev',
      attached_at: minutesAgo(3),
      created_incident_id: 'inc-6',
    }),
    alarm('a4', 'BMA Alarm Schulhaus', { received_at: minutesAgo(60 * 24 * 17) }),
  ]
})
afterEach(() => {
  resetAlarmInboxForTests()
  vi.useRealTimers()
})

describe('AlarmInboxSheet', () => {
  it('groups the pool, names the Einsatz an alarm became and folds «Früher»', async () => {
    const user = userEvent.setup()
    renderInbox()
    // the header icon counts the new ones
    expect(await screen.findByRole('button', { name: 'Alarmeingang – 2 neue Alarme' })).toBeInTheDocument()

    act(() => openAlarmInbox())
    const sheet = await screen.findByRole('dialog', { name: 'Alarmeingang' })
    const fresh = await within(sheet).findByRole('region', { name: 'Neu · 2' })
    expect(within(fresh).getAllByRole('button', { name: /^«.+» anhängen$/ })).toHaveLength(2)
    expect(within(fresh).getByRole('button', { name: 'Alle anhängen' })).toBeInTheDocument()

    const today = within(sheet).getByRole('region', { name: 'Heute zugewiesen · 1' })
    expect(within(today).getByText('Ziegel auf Gehweg')).toBeInTheDocument()
    expect(within(today).getByText('6')).toBeInTheDocument()

    const earlier = within(sheet).getByRole('button', { name: /Früher · 1/ })
    expect(earlier).toHaveAttribute('aria-expanded', 'false')
    expect(within(sheet).queryByText('BMA Alarm Schulhaus')).toBeNull()
    await user.click(earlier)
    expect(within(sheet).getByText('BMA Alarm Schulhaus')).toBeInTheDocument()
  })

  it('«Anderes Ereignis …» on a row asks for ONE alarm, preset to the Ereignis this window shows', async () => {
    const user = userEvent.setup()
    renderInbox()
    act(() => openAlarmInbox())
    await user.click(await screen.findByRole('button', { name: '«Wasser im Keller» an ein anderes Ereignis anhängen' }))
    const dialog = await screen.findByRole('dialog', { name: 'An Ereignis anhängen' })
    expect(within(dialog).getByText('1 Notfall wird dem gewählten Ereignis zugewiesen.')).toBeInTheDocument()
    expect(await within(dialog).findByText('Unwetter Oberwil')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Anhängen' })).toBeEnabled()
    // the select is named by its label and the chosen Ereignis
    expect(within(dialog).getByRole('combobox', { name: 'Ereignis Unwetter Oberwil' })).toBeInTheDocument()
    // the sheet behind stays open
    expect(screen.getByTestId('alarm-inbox')).toBeInTheDocument()
  })

  it('stays open while the attach runs – Esc does nothing, both buttons wait', async () => {
    const user = userEvent.setup()
    renderInbox()
    act(() => openAlarmInbox())
    await user.click(await screen.findByRole('button', { name: '«Wasser im Keller» an ein anderes Ereignis anhängen' }))
    const dialog = await screen.findByRole('dialog', { name: 'An Ereignis anhängen' })
    await within(dialog).findByText('Unwetter Oberwil')
    await user.click(within(dialog).getByRole('button', { name: 'Anhängen' }))
    expect(within(dialog).getByRole('button', { name: 'Anhängen' })).toBeDisabled()
    expect(within(dialog).getByRole('button', { name: 'Abbrechen' })).toBeDisabled()
    await user.keyboard('{Escape}')
    expect(screen.getByRole('dialog', { name: 'An Ereignis anhängen' })).toBeInTheDocument()
    await act(async () => pool.finishAttach?.())
    expect(screen.queryByRole('dialog', { name: 'An Ereignis anhängen' })).toBeNull()
  })

  it('says why nothing can be chosen when no Ereignis is open', async () => {
    pool.events = []
    const user = userEvent.setup()
    renderInbox()
    act(() => openAlarmInbox())
    await user.click(await screen.findByRole('button', { name: '«Wasser im Keller» an ein anderes Ereignis anhängen' }))
    const dialog = await screen.findByRole('dialog', { name: 'An Ereignis anhängen' })
    expect(await within(dialog).findByText('Kein offenes Ereignis – zuerst eines eröffnen.')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Anhängen' })).toBeDisabled()
  })

  // Owner pick UX-02 A (10.11.2026)
  it('«Anhängen» puts a new alarm straight onto the Ereignis of this window and offers «Rückgängig»', async () => {
    const user = userEvent.setup()
    renderInbox()
    act(() => openAlarmInbox())
    await user.click(await screen.findByRole('button', { name: '«Wasser im Keller» anhängen' }))
    await waitFor(() => expect(pool.attached).toEqual(['a1']))
    expect(screen.queryByRole('dialog', { name: 'An Ereignis anhängen' })).toBeNull()
    await act(async () => pool.finishAttach?.())
    // undoToast: a bare toast, so it also stands on a phone.
    expect(toastBare).toHaveBeenCalledWith(
      'Alarm an «Unwetter Oberwil» angehängt',
      expect.objectContaining({ description: 'Einsatz 20', action: expect.objectContaining({ label: 'Rückgängig' }) }),
    )
    // «Rückgängig» names the card the attach made – the server refuses if it moved on.
    const attachToast = toastBare.mock.calls.find(([message]) => message === 'Alarm an «Unwetter Oberwil» angehängt')
    await act(async () => attachToast?.[1].action.onClick())
    expect(pool.detach).toHaveBeenCalledWith('a1', 'inc-new', 'ev')
  })

  it('offers «Anhängen» for an alarm on another Ereignis, not for one on this', async () => {
    pool.emergencies = [
      alarm('here', 'Ziegel auf Gehweg', { attached_to_event_id: 'ev', attached_at: minutesAgo(3) }),
      alarm('elsewhere', 'Sturmschaden', { attached_to_event_id: 'ev-old', attached_at: minutesAgo(3) }),
    ]
    const user = userEvent.setup()
    renderInbox()
    act(() => openAlarmInbox())
    await user.click(await screen.findByRole('button', { name: '«Sturmschaden» anhängen' }))
    await waitFor(() => expect(pool.attached).toEqual(['elsewhere']))
    expect(screen.queryByRole('button', { name: '«Ziegel auf Gehweg» anhängen' })).toBeNull()
  })

  it('offers no «Rückgängig» when the card stood on the Ereignis already', async () => {
    pool.cardIsNew = false
    const user = userEvent.setup()
    renderInbox()
    act(() => openAlarmInbox())
    await user.click(await screen.findByRole('button', { name: '«Wasser im Keller» anhängen' }))
    await waitFor(() => expect(pool.attached).toEqual(['a1']))
    await act(async () => pool.finishAttach?.())
    const attachToast = toastBare.mock.calls.find(([message]) => message === 'Alarm an «Unwetter Oberwil» angehängt')
    expect(attachToast?.[1]).toMatchObject({ description: 'Einsatz 20' })
    expect(attachToast?.[1]).not.toHaveProperty('action')
  })

  it('still asks when the alarm may be the same Schadenplatz as an open card', async () => {
    pool.candidates = [{ id: 'inc-6' }]
    const user = userEvent.setup()
    renderInbox()
    act(() => openAlarmInbox())
    await user.click(await screen.findByRole('button', { name: '«Wasser im Keller» anhängen' }))
    expect(await screen.findByRole('dialog', { name: 'An Ereignis anhängen' })).toBeInTheDocument()
    expect(pool.attached).toEqual([])
  })

  it('a first load that fails says so and offers «Erneut versuchen»', async () => {
    pool.fail = true
    const user = userEvent.setup()
    renderInbox()
    act(() => openAlarmInbox())
    const sheet = await screen.findByRole('dialog', { name: 'Alarmeingang' })
    expect(await within(sheet).findByText('Alarme nicht geladen')).toBeInTheDocument()
    pool.fail = false
    await user.click(within(sheet).getByRole('button', { name: 'Erneut versuchen' }))
    expect(await within(sheet).findByRole('region', { name: 'Neu · 2' })).toBeInTheDocument()
  })

  it('opens nothing for a viewer', async () => {
    auth.current = { user: { role: 'viewer' }, isAuthenticated: true, isEditor: false, isViewer: true }
    render(
      <NextIntlClientProvider locale="de" messages={de}>
        <AlarmInboxSheet />
      </NextIntlClientProvider>,
    )
    act(() => openAlarmInbox())
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
