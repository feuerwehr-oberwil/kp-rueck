import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import type { Event } from '@/lib/types/incidents'
import { renderWithIntl } from '@/test-utils/render-with-intl'

const ctx = vi.hoisted(() => ({
  events: [] as Event[],
  fresh: true,
  isLoading: false,
  error: null as string | null,
  refreshEvents: vi.fn(async () => {}),
  setSelectedEvent: vi.fn(),
  phone: false,
}))
vi.mock('@/lib/hooks/use-fresh-events', () => ({ useFreshEvents: () => ctx }))
vi.mock('@/lib/contexts/auth-context', () => ({ useAuth: () => ({ isViewer: false }) }))
vi.mock('@/components/ui/use-mobile', () => ({ useIsMobile: () => ctx.phone }))

import { TrainingEventPicker } from './training-event-picker'

const event = (overrides: Partial<Event>): Event => ({
  id: 'e',
  name: 'E',
  training_flag: false,
  created_at: new Date('2026-11-28T18:30:00Z'),
  updated_at: new Date('2026-11-28T18:30:00Z'),
  archived_at: null,
  last_activity_at: new Date('2026-11-28T19:00:00Z'),
  incident_count: 0,
  ...overrides,
})

const live = event({ id: 'live', name: 'Sturm Ost' })
const open = event({ id: 'u1', name: 'Übung Dez', training_flag: true, incident_count: 4 })
const archived = event({ id: 'u0', name: 'Übung Alt', training_flag: true, archived_at: new Date('2026-11-01') })

beforeEach(() => {
  vi.clearAllMocks()
  ctx.events = [live, open, archived]
  ctx.fresh = true
  ctx.isLoading = false
  ctx.error = null
  ctx.phone = false
})

describe('«Welche Übung?» on a real Ereignis', () => {
  it('lists only the open Übungen, and «Öffnen» switches to that one', async () => {
    renderWithIntl(<TrainingEventPicker current={live} />)

    expect(screen.getByRole('heading', { name: 'Welche Übung?' })).toBeInTheDocument()
    const rows = screen.getAllByTestId('training-picker-row')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toHaveTextContent('Übung Dez')
    expect(rows[0]).toHaveTextContent('4 Einsätze')

    await userEvent.setup().click(within(rows[0]).getByRole('button', { name: 'Übung «Übung Dez» öffnen' }))
    expect(ctx.setSelectedEvent).toHaveBeenCalledWith(open)
  })

  it('starts a new Übung on the desk, back to the board everywhere', () => {
    renderWithIntl(<TrainingEventPicker current={live} />)
    expect(screen.getByRole('link', { name: 'Neue Übung starten' })).toHaveAttribute(
      'href',
      '/events?action=create-training',
    )
    expect(screen.getByRole('link', { name: 'Zurück zum Board' })).toHaveAttribute('href', '/')
  })

  it('on the phone: no «Neue Übung starten», and says so when no Übung is open', () => {
    ctx.phone = true
    ctx.events = [live]
    renderWithIntl(<TrainingEventPicker current={live} />)

    expect(screen.queryByRole('link', { name: 'Neue Übung starten' })).not.toBeInTheDocument()
    expect(screen.getByText('Keine Übung offen.')).toBeInTheDocument()
    expect(screen.getByText(/eine neue wird am Desktop gestartet/)).toBeInTheDocument()
  })

  it('offers no cached row before its own read is in, nor after it failed – then a retry', async () => {
    ctx.fresh = false
    const { rerender } = renderWithIntl(<TrainingEventPicker current={live} />)
    expect(screen.getByText('Übungen werden geladen …')).toBeInTheDocument()
    expect(screen.queryByTestId('training-picker-row')).not.toBeInTheDocument()

    ctx.fresh = true
    ctx.error = 'down'
    rerender(<TrainingEventPicker current={live} />)
    expect(screen.queryByTestId('training-picker-row')).not.toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Erneut versuchen' }))
    expect(ctx.refreshEvents).toHaveBeenCalledTimes(1)
  })
})
