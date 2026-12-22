import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen } from '@testing-library/react'
import { renderWithIntl } from '@/test-utils/render-with-intl'

const storage = new Map<string, string>()

const mocks = vi.hoisted(() => ({
  pathname: '/login',
  isAuthenticated: false,
  isEditor: true,
  hasEvent: true,
  getDemoStatus: vi.fn(),
  releaseTab: vi.fn(),
  reloadWhenSeen: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  usePathname: () => mocks.pathname,
}))

vi.mock('@/lib/contexts/auth-context', () => ({
  useAuth: () => ({ isAuthenticated: mocks.isAuthenticated, isEditor: mocks.isEditor, loading: false }),
}))

vi.mock('@/lib/contexts/event-context', () => ({
  useEvent: () => ({ selectedEvent: mocks.hasEvent ? { id: 'event-1' } : null }),
}))

vi.mock('@/lib/api-client', () => ({
  apiClient: { getDemoStatus: mocks.getDemoStatus },
}))

vi.mock('@/lib/tab-release', () => ({ releaseTab: mocks.releaseTab, reloadWhenSeen: mocks.reloadWhenSeen }))

import { DemoBanner } from '@/components/demo-banner'

const DEMO_STATUS = {
  demo: true,
  next_reset: '2026-07-24T00:00:00',
  seconds_until_reset: 3600,
  reset_interval_hours: 24,
}

const reload = vi.fn()
let visibility: DocumentVisibilityState
const show = (state: DocumentVisibilityState) => {
  visibility = state
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
}
/** Let the demo status land (a resolved promise, also under fake timers). */
const statusLands = () => act(async () => {})

beforeEach(() => {
  visibility = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
  reload.mockReset()
  vi.stubGlobal('location', { ...window.location, reload })
  mocks.releaseTab.mockReset()
  mocks.reloadWhenSeen.mockReset()
  mocks.pathname = '/login'
  mocks.isAuthenticated = false
  mocks.isEditor = true
  mocks.hasEvent = true
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      clear: () => storage.clear(),
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    },
  })
  localStorage.clear()
  mocks.getDemoStatus.mockReset()
  mocks.getDemoStatus.mockResolvedValue(DEMO_STATUS)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('DemoBanner', () => {
  it('shows the persistent ribbon without interrupting the login page', async () => {
    renderWithIntl(<DemoBanner />)

    expect(await screen.findByRole('note', { name: /Demo-Instanz/i })).toHaveTextContent('DEMO')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  // Block 20 (04.12.2026): since #449 every login has its own Demo-Lage – the old text said
  // other visitors could see and edit it.
  it('welcomes a Bearbeiter to an own Demo-Lage, with the reset and three ways in', async () => {
    mocks.pathname = '/'
    mocks.isAuthenticated = true
    const opened = vi.fn()
    window.addEventListener('kp:open-links', opened)

    renderWithIntl(<DemoBanner />)

    const dialog = await screen.findByRole('dialog', { name: /Deine eigene Demo-Lage/ })
    expect(dialog).toHaveTextContent('Andere Besucher sehen sie nicht.')
    expect(dialog).toHaveTextContent('um 00:00 Uhr (Schweizer Zeit), wenn dann jemand verbunden ist')
    expect(screen.getByRole('link', { name: /Übung durchspielen/ })).toHaveAttribute('href', '/training')
    expect(screen.getByRole('link', { name: /Wandanzeige öffnen/ })).toHaveAttribute('href', '/display')
    expect(screen.getByRole('link', { name: /selbst betreiben/ })).toHaveAttribute('href', 'https://kp-rueck.ch/#betrieb')

    fireEvent.click(screen.getByRole('button', { name: /Feld-Ansicht aufs Handy holen/ }))
    expect(opened).toHaveBeenCalledOnce()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    window.removeEventListener('kp:open-links', opened)
  })

  // The shell stays mounted: Back to the login must not carry the open welcome along.
  it('closes the welcome when the visitor leaves the board', async () => {
    mocks.pathname = '/'
    mocks.isAuthenticated = true
    const view = renderWithIntl(<DemoBanner />)
    await screen.findByRole('dialog')

    mocks.pathname = '/login'
    view.rerender(<DemoBanner />)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  // CodeRabbit on #470: a login whose sandbox failed lands on the Ereignis choice – the
  // welcome waits for the board, where «Links & QR» can open.
  it('waits for an Ereignis before it greets', async () => {
    mocks.pathname = '/'
    mocks.isAuthenticated = true
    mocks.hasEvent = false
    const view = renderWithIntl(<DemoBanner />)
    await screen.findByRole('note', { name: /Demo-Instanz/i })
    await statusLands()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    mocks.hasEvent = true
    view.rerender(<DemoBanner />)
    expect(await screen.findByRole('dialog', { name: /Deine eigene Demo-Lage/ })).toBeInTheDocument()
  })

  // Nothing opens over the wall: a Betrachter lands there, and the ways in are a Bearbeiter's.
  it('greets no Betrachter', async () => {
    mocks.pathname = '/'
    mocks.isAuthenticated = true
    mocks.isEditor = false

    renderWithIntl(<DemoBanner />)

    await screen.findByRole('note', { name: /Demo-Instanz/i })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('stores dismissal so the welcome only appears once per browser', async () => {
    mocks.pathname = '/'
    mocks.isAuthenticated = true

    const first = renderWithIntl(<DemoBanner />)
    fireEvent.click(await screen.findByRole('button', { name: 'Los geht’s' }))

    expect(localStorage.getItem('kp-rueck.demo-welcome.v2')).toBe('1')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    first.unmount()
    renderWithIntl(<DemoBanner />)
    await screen.findByRole('note', { name: /Demo-Instanz/i })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})

// The demo sleeps when nobody uses it: a tab nobody looks at must not keep it awake, or wake it.
describe('DemoBanner – a hidden tab', () => {
  it('learns that it is a demo when it was loaded in the background, and lets go after ten minutes', async () => {
    vi.useFakeTimers()
    visibility = 'hidden'
    renderWithIntl(<DemoBanner />)
    await statusLands()

    act(() => { vi.advanceTimersByTime(10 * 60_000) })
    expect(mocks.releaseTab).toHaveBeenCalledOnce()
    expect(mocks.getDemoStatus).toHaveBeenCalledOnce() // the one at load; no refresh while hidden
  })

  it('at the reset time it loads no page itself: it asks for the new demo where somebody sees it', async () => {
    vi.useFakeTimers()
    mocks.getDemoStatus.mockResolvedValue({ ...DEMO_STATUS, seconds_until_reset: 3 })
    renderWithIntl(<DemoBanner />)
    await statusLands()

    show('hidden')
    act(() => { vi.advanceTimersByTime(3_000) })
    expect(screen.getByRole('status')).toHaveTextContent('Demo wird zurückgesetzt')
    expect(mocks.reloadWhenSeen).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(5_000) })
    // In front it loads the page, hidden it lets go and loads later: lib/tab-release.test.ts.
    expect(mocks.reloadWhenSeen).toHaveBeenCalledOnce()
    expect(reload).not.toHaveBeenCalled()
  })
})
