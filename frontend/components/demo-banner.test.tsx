import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen } from '@testing-library/react'
import { renderWithIntl } from '@/test-utils/render-with-intl'

const storage = new Map<string, string>()

const mocks = vi.hoisted(() => ({
  pathname: '/login',
  isAuthenticated: false,
  getDemoStatus: vi.fn(),
  releaseTab: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  usePathname: () => mocks.pathname,
}))

vi.mock('@/lib/contexts/auth-context', () => ({
  useAuth: () => ({ isAuthenticated: mocks.isAuthenticated, loading: false }),
}))

vi.mock('@/lib/api-client', () => ({
  apiClient: { getDemoStatus: mocks.getDemoStatus },
}))

vi.mock('@/lib/tab-release', () => ({ releaseTab: mocks.releaseTab }))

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
  mocks.pathname = '/login'
  mocks.isAuthenticated = false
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

  it('welcomes an authenticated visitor with shared-data and reset guidance', async () => {
    mocks.pathname = '/'
    mocks.isAuthenticated = true

    renderWithIntl(<DemoBanner />)

    expect(await screen.findByRole('dialog', { name: 'Willkommen bei KP Rück' })).toBeInTheDocument()
    expect(screen.getByText(/Sie ist jedoch nicht privat/i)).toBeInTheDocument()
    expect(screen.getByText(/spätestens um 00:00 Uhr wird sie zurückgesetzt/i)).toBeInTheDocument()
  })

  it('stores dismissal so the welcome only appears once per browser', async () => {
    mocks.pathname = '/'
    mocks.isAuthenticated = true

    const first = renderWithIntl(<DemoBanner />)
    fireEvent.click(await screen.findByRole('button', { name: 'Los geht’s' }))

    expect(localStorage.getItem('kp-rueck.demo-welcome.v1')).toBe('1')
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

    show('visible')
    expect(reload).toHaveBeenCalledOnce()
  })

  it('does not load the new demo at the reset time; it does the moment it is in front again', async () => {
    vi.useFakeTimers()
    mocks.getDemoStatus.mockResolvedValue({ ...DEMO_STATUS, seconds_until_reset: 30 })
    renderWithIntl(<DemoBanner />)
    await statusLands()

    show('hidden')
    act(() => { vi.advanceTimersByTime(120_000) })
    expect(reload).not.toHaveBeenCalled()

    show('visible')
    expect(reload).toHaveBeenCalledOnce()
  })

  it('loads the page once when the release and the reset time both ask for it', async () => {
    vi.useFakeTimers()
    mocks.getDemoStatus.mockResolvedValue({ ...DEMO_STATUS, seconds_until_reset: 30 })
    renderWithIntl(<DemoBanner />)
    await statusLands()

    show('hidden')
    act(() => { vi.advanceTimersByTime(10 * 60_000) })
    expect(mocks.releaseTab).toHaveBeenCalledOnce()
    expect(reload).not.toHaveBeenCalled()

    show('visible')
    expect(reload).toHaveBeenCalledOnce() // a second reload() cancels the first: two page loads
  })

  it('a tab that is looked at says so at the reset time and loads the new demo', async () => {
    vi.useFakeTimers()
    mocks.getDemoStatus.mockResolvedValue({ ...DEMO_STATUS, seconds_until_reset: 3 })
    renderWithIntl(<DemoBanner />)
    await statusLands()

    act(() => { vi.advanceTimersByTime(3_000) })
    expect(screen.getByRole('status')).toHaveTextContent('Demo wird zurückgesetzt')
    expect(reload).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(5_000) })
    expect(reload).toHaveBeenCalledOnce()
  })
})
