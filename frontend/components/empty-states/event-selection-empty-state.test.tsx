import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen } from '@testing-library/react'

import { renderWithIntl } from '@/test-utils/render-with-intl'
import type { Event } from '@/lib/types/incidents'
import type { ApiWeather, WeatherWarning } from '@/lib/weather'

const ctx = vi.hoisted(() => ({
  events: [] as Event[],
  error: null as string | null,
  setSelectedEvent: vi.fn(),
  createEvent: vi.fn(),
  refreshEvents: vi.fn(),
}))
// What the server lists when «Ereignis vorbereiten» re-reads (another desk may have opened one).
const server = vi.hoisted(() => ({ events: [] as Event[] }))
const auth = vi.hoisted(() => ({ isEditor: true }))
const wx = vi.hoisted(() => ({ weather: null as ApiWeather | null, now: Date.parse('2026-12-04T15:00:00Z') }))
const push = vi.hoisted(() => vi.fn())

const phone = vi.hoisted(() => ({ current: false }))

vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }))
vi.mock('@/components/ui/use-mobile', () => ({ useIsMobile: () => phone.current }))
// The admin's «Station einrichten» strip has its own test; here it would need auth and the API.
vi.mock('@/components/station-setup-strip', () => ({ StationSetupStrip: () => null }))
vi.mock('@/lib/contexts/event-context', () => ({
  useEvent: () => ({ ...ctx, isLoading: false }),
  apiEventToEvent: (event: Event) => event,
}))
vi.mock('@/lib/api-client', () => ({ apiClient: { getEvents: async () => ({ events: server.events }) } }))
vi.mock('@/lib/contexts/auth-context', () => ({ useAuth: () => auth }))
vi.mock('@/lib/hooks/use-weather', () => ({ useWeather: () => wx }))

import { EventSelectionEmptyState } from './event-selection-empty-state'

const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000)
function ev(name: string, openedHoursAgo: number, activeHoursAgo: number): Event {
  return {
    id: name,
    name,
    training_flag: false,
    created_at: ago(openedHoursAgo),
    updated_at: ago(activeHoursAgo),
    archived_at: null,
    archived_by: null,
    last_activity_at: ago(activeHoursAgo),
    active_until: ago(activeHoursAgo - 24),
    incident_count: 3,
    alarm_count: 0,
    opened_by_alarm: false,
    start_panel_closed: false,
  }
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
  phone.current = false
  auth.isEditor = true
  wx.weather = null
  ctx.events = []
  ctx.error = null
  server.events = []
  localStorage.clear()
})

describe('EventSelectionEmptyState', () => {
  it('lists the recent open Ereignisse; the most recently active one is the ink «Öffnen» and ↵ opens it', () => {
    const sturm = ev('Unwetter Oberwil', 5, 0.2)
    ctx.events = [ev('Übung Nacht', 2, 1), sturm]
    renderWithIntl(<EventSelectionEmptyState />)

    const rows = screen.getAllByRole('listitem')
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining('Unwetter Oberwil'),
      expect.stringContaining('Übung Nacht'),
    ])
    expect(screen.getByRole('button', { name: 'Unwetter Oberwil: Öffnen' })).toHaveAttribute('aria-keyshortcuts', 'Enter')

    fireEvent.keyDown(document.body, { key: 'Enter' })
    expect(ctx.setSelectedEvent).toHaveBeenCalledWith(sturm)
    expect(push).toHaveBeenCalledWith('/')
  })

  it('still offers a storm that runs since the day before yesterday, and says its date in station time', () => {
    // Opened 19.12. 23:30 UTC, which is 20.12. 00:30 at the station.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-22T11:30:00Z') })
    ctx.events = [ev('Langer Sturm', 60, 0.2)]
    renderWithIntl(<EventSelectionEmptyState />)
    expect(screen.getByRole('listitem').textContent).toContain('eröffnet 20.12. ')
  })

  it('falls back to the plain card when nothing happened in the last 24 h', () => {
    ctx.events = [ev('Alt', 30, 25)]
    renderWithIntl(<EventSelectionEmptyState />)

    expect(screen.getByRole('heading', { name: 'Ereignis wählen' })).toBeInTheDocument()
    expect(screen.queryByRole('listitem')).toBeNull()
    expect(screen.queryByText(/Kein Problem/)).toBeNull()
    fireEvent.keyDown(document.body, { key: 'Enter' })
    expect(ctx.setSelectedEvent).not.toHaveBeenCalled()
  })
})

describe('EventSelectionEmptyState on the phone – it switches, the desk opens a new one', () => {
  it('makes «Ereignisse anzeigen» the main action and says where a new one is opened', () => {
    phone.current = true
    ctx.events = [ev('Alt', 30, 25)]
    renderWithIntl(<EventSelectionEmptyState />)
    expect(screen.queryByRole('button', { name: /Neues Ereignis/ })).toBeNull()
    expect(screen.getByText(/ein neues wird am Desktop eröffnet/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Ereignisse anzeigen/ }))
    expect(push).toHaveBeenCalledWith('/events')
  })

  it('still lists the recent Ereignisse to open, without «Neues Ereignis»', () => {
    phone.current = true
    ctx.events = [ev('Unwetter Oberwil', 5, 0.2)]
    renderWithIntl(<EventSelectionEmptyState />)
    expect(screen.getByRole('button', { name: 'Unwetter Oberwil: Öffnen' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Neues Ereignis/ })).toBeNull()
  })
})

const orange: WeatherWarning = {
  id: 'meteoalarm:a',
  source: 'meteoswiss',
  level: 3,
  color: 'orange',
  kind: 'rain',
  sent: '2026-12-04T10:00:00Z',
  onset: '2026-12-04T17:00:00Z',
  expires: '2026-12-05T05:00:00Z',
  sender: 'MeteoSwiss',
  link: null,
  region: 'Oberwil',
  texts: { de: { event: 'Starker Regen', headline: 'Starker Regen', description: '', instructions: [] } },
  fetched_at: '2026-12-04T14:55:00Z',
}
const stormy: ApiWeather = {
  enabled: true,
  station_configured: true,
  generated_at: '2026-12-04T15:00:00Z',
  radar: null,
  gauge: null,
  warnings: { items: [orange], sources: {}, stale_after_seconds: 25 * 60 },
}

describe('EventSelectionEmptyState with an orange MeteoSchweiz warning and no Ereignis open (block 32 C)', () => {
  it('offers «Ereignis vorbereiten» as the one ink button; one click creates and opens the Ereignis', async () => {
    wx.weather = stormy
    // The name carries the DEVICE's day (`preparedEventName`): at 15:00 UTC that is 04.12. at
    // the station and already 05.12. east of UTC+9, so the expected day follows the zone.
    const name = `Starker Regen ${new Intl.DateTimeFormat('sv-SE').format(wx.now)}`
    const created = ev(name, 0, 0)
    ctx.createEvent.mockResolvedValue(created)
    renderWithIntl(<EventSelectionEmptyState />)

    expect(screen.getByRole('heading', { name: 'Ereignis vorbereiten?' })).toBeInTheDocument()
    expect(screen.getByText(/Orange – gefährlich.*MeteoSchweiz/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^Ereignis vorbereiten/ }))
    await vi.waitFor(() => expect(push).toHaveBeenCalledWith('/'))
    expect(ctx.createEvent).toHaveBeenCalledWith(name, false, true)
    expect(ctx.setSelectedEvent).toHaveBeenCalledWith(created)
  })

  it('opens the Ereignis another desk opened meanwhile instead of a second one', async () => {
    wx.weather = stormy
    const other = ev('Unwetter', 0.1, 0.1)
    server.events = [other]
    renderWithIntl(<EventSelectionEmptyState />)
    fireEvent.click(screen.getByRole('button', { name: /^Ereignis vorbereiten/ }))
    await vi.waitFor(() => expect(ctx.setSelectedEvent).toHaveBeenCalledWith(other))
    expect(ctx.createEvent).not.toHaveBeenCalled()
  })

  it('says that the list did not load, instead of «Ereignis wählen» or an offer', () => {
    wx.weather = stormy
    ctx.error = 'Failed to load events'
    renderWithIntl(<EventSelectionEmptyState />)
    expect(screen.getByRole('alert')).toHaveTextContent('Erneut laden')
    expect(screen.queryByRole('heading', { name: 'Ereignis wählen' })).toBeNull()
    expect(screen.queryByText('Ereignis vorbereiten?')).toBeNull()
  })

  it('«Nicht jetzt» brings back today’s card for this warning', () => {
    wx.weather = stormy
    renderWithIntl(<EventSelectionEmptyState />)
    fireEvent.click(screen.getByRole('button', { name: 'Nicht jetzt' }))
    expect(screen.getByRole('heading', { name: 'Ereignis wählen' })).toBeInTheDocument()
    expect(ctx.createEvent).not.toHaveBeenCalled()
  })

  it('does not ask a viewer, a phone, or a board with an Ereignis still running', () => {
    wx.weather = stormy
    auth.isEditor = false
    renderWithIntl(<EventSelectionEmptyState />)
    expect(screen.queryByText('Ereignis vorbereiten?')).toBeNull()
    cleanup()

    auth.isEditor = true
    phone.current = true
    renderWithIntl(<EventSelectionEmptyState />)
    expect(screen.queryByText('Ereignis vorbereiten?')).toBeNull()
    cleanup()

    phone.current = false
    ctx.events = [ev('Unwetter Oberwil', 30, 0.2)]
    renderWithIntl(<EventSelectionEmptyState />)
    expect(screen.queryByText('Ereignis vorbereiten?')).toBeNull()
  })
})
