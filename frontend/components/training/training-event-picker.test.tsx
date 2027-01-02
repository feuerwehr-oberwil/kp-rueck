import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import type { ApiEvent } from '@/lib/api-client'
import type { Event } from '@/lib/types/incidents'
import { renderWithIntl } from '@/test-utils/render-with-intl'

const ctx = vi.hoisted(() => ({ events: [] as Event[], setSelectedEvent: vi.fn(), phone: false }))
const getEvents = vi.hoisted(() => vi.fn())
vi.mock('@/lib/contexts/event-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/contexts/event-context')>()),
  useEvent: () => ctx,
}))
vi.mock('@/lib/api-client', () => ({ apiClient: { getEvents } }))
vi.mock('@/lib/contexts/auth-context', () => ({ useAuth: () => ({ isViewer: false }) }))
vi.mock('@/components/ui/use-mobile', () => ({ useIsMobile: () => ctx.phone }))

import { TrainingEventPicker } from './training-event-picker'

const apiEvent = (overrides: Partial<ApiEvent>): ApiEvent => ({
  id: 'e',
  name: 'E',
  training_flag: false,
  created_at: '2026-11-28T18:30:00Z',
  updated_at: '2026-11-28T18:30:00Z',
  archived_at: null,
  archived_by: null,
  last_activity_at: '2026-11-28T19:00:00Z',
  active_until: '2026-11-29T19:00:00Z',
  incident_count: 0,
  alarm_count: 0,
  opened_by_alarm: false,
  start_panel_closed: false,
  auto_attach_divera: false,
  einsatzleiter: null,
  rueckmeldung_elz: null,
  partner: null,
  kurzbericht: null,
  einsatzende: null,
  ...overrides,
})
const toEvent = ({ auto_attach_divera: _, ...e }: ApiEvent): Event => ({
  ...e,
  created_at: new Date(e.created_at),
  updated_at: new Date(e.updated_at),
  archived_at: null,
  last_activity_at: new Date(e.last_activity_at),
  active_until: new Date(e.active_until),
})

const liveApi = apiEvent({ id: 'live', name: 'Sturm Ost' })
const live = toEvent(liveApi)
const openApi = apiEvent({ id: 'u1', name: 'Übung Dez', training_flag: true, incident_count: 4 })
const answer = (...events: ApiEvent[]) => ({ events, total: events.length })

/** A read that answers when the test says so. */
function deferredRead() {
  let settle: { ok: (value: unknown) => void; fail: (error: Error) => void } = { ok: () => {}, fail: () => {} }
  getEvents.mockImplementationOnce(
    () => new Promise((ok, fail) => { settle = { ok, fail } }),
  )
  return { ok: (value: unknown) => settle.ok(value), fail: (error: Error) => settle.fail(error) }
}

beforeEach(() => {
  vi.clearAllMocks()
  getEvents.mockReset()
  getEvents.mockResolvedValue(answer(liveApi, openApi))
  ctx.events = []
  ctx.phone = false
})

describe('«Welche Übung?» on a real Ereignis', () => {
  it('lists the open Übungen of its own read, and «Öffnen» switches to that one', async () => {
    renderWithIntl(<TrainingEventPicker current={live} />)

    expect(screen.getByRole('heading', { name: 'Welche Übung?' })).toBeInTheDocument()
    const rows = await screen.findAllByTestId('training-picker-row')
    expect(getEvents).toHaveBeenCalledWith(false)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toHaveTextContent('Übung Dez')
    expect(rows[0]).toHaveTextContent('4 Einsätze')

    await userEvent.setup().click(within(rows[0]).getByRole('button', { name: /^Übung «Übung Dez» öffnen, eröffnet / }))
    expect(ctx.setSelectedEvent).toHaveBeenCalledWith(expect.objectContaining({ id: 'u1', name: 'Übung Dez' }))
  })

  it('never offers the context’s cached list – an Übung archived elsewhere is gone from the read', async () => {
    ctx.events = [live, toEvent(apiEvent({ id: 'old', name: 'Übung Alt', training_flag: true }))]
    const read = deferredRead()
    renderWithIntl(<TrainingEventPicker current={live} />)

    expect(screen.getByText('Übungen werden geladen …')).toBeInTheDocument()
    expect(screen.queryByTestId('training-picker-row')).not.toBeInTheDocument()

    read.ok(answer(liveApi))
    expect(await screen.findByText('Keine Übung offen.')).toBeInTheDocument()
    expect(screen.queryByText('Übung Alt')).not.toBeInTheDocument()
  })

  it('opened again, it shows no row of its earlier read until the new one is in', async () => {
    const { rerender } = renderWithIntl(<TrainingEventPicker current={live} />)
    expect(await screen.findAllByTestId('training-picker-row')).toHaveLength(1)
    rerender(<div />)

    const read = deferredRead()
    rerender(<TrainingEventPicker current={live} />)
    expect(screen.getByText('Übungen werden geladen …')).toBeInTheDocument()
    expect(screen.queryByTestId('training-picker-row')).not.toBeInTheDocument()

    read.ok(answer(liveApi))
    expect(await screen.findByText('Keine Übung offen.')).toBeInTheDocument()
  })

  it('a failed read offers a retry, and no row while the retry is out', async () => {
    getEvents.mockRejectedValueOnce(new Error('down'))
    renderWithIntl(<TrainingEventPicker current={live} />)

    const retry = await screen.findByRole('button', { name: 'Erneut versuchen' })
    const read = deferredRead()
    await userEvent.setup().click(retry)
    expect(screen.getByText('Übungen werden geladen …')).toBeInTheDocument()
    expect(screen.queryByTestId('training-picker-row')).not.toBeInTheDocument()

    read.ok(answer(openApi))
    expect(await screen.findAllByTestId('training-picker-row')).toHaveLength(1)
  })

  it('starts a new Übung on the desk, back to the board everywhere', () => {
    renderWithIntl(<TrainingEventPicker current={live} />)
    expect(screen.getByRole('link', { name: 'Neue Übung starten' })).toHaveAttribute(
      'href',
      '/events?action=create-training',
    )
    expect(screen.getByRole('link', { name: 'Zurück zum Board' })).toHaveAttribute('href', '/')
  })

  it('on the phone: no «Neue Übung starten», and says so when no Übung is open', async () => {
    ctx.phone = true
    getEvents.mockResolvedValue(answer(liveApi))
    renderWithIntl(<TrainingEventPicker current={live} />)

    expect(await screen.findByText('Keine Übung offen.')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Neue Übung starten' })).not.toBeInTheDocument()
    expect(screen.getByText(/eine neue wird am Desktop gestartet/)).toBeInTheDocument()
  })
})
