import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen } from '@testing-library/react'

import { renderWithIntl } from '@/test-utils/render-with-intl'

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/' }))
const auth = vi.hoisted(() => ({
  user: null as { role: string; display_name?: string } | null,
  loading: false,
  sessionUnknown: true,
  signedOut: false,
  recheckSession: vi.fn(),
  logout: vi.fn(),
}))
vi.mock('@/lib/contexts/auth-context', () => ({ useAuth: () => auth }))
const checkBackendHealth = vi.hoisted(() => vi.fn())
vi.mock('@/lib/auth-client', () => ({ checkBackendHealth }))

import { bootGates } from '@/lib/boot-cover'
import { ProtectedRoute } from './protected-route'

const page = () => renderWithIntl(<ProtectedRoute>Board</ProtectedRoute>)

describe('ProtectedRoute without an answer from the server', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    Object.assign(auth, { user: null, sessionUnknown: true })
  })
  afterEach(() => void vi.useRealTimers())

  it('says so instead of the login form, and asks again by itself', async () => {
    auth.recheckSession.mockResolvedValue(undefined)
    page()
    expect(screen.getByRole('heading', { name: 'Server nicht erreichbar' })).toBeInTheDocument()
    expect(router.push).not.toHaveBeenCalled()

    await act(() => vi.advanceTimersByTimeAsync(11_000))
    expect(auth.recheckSession).toHaveBeenCalledTimes(2)
    expect(router.push).not.toHaveBeenCalled()
  })

  it('goes to the login form once the server is back and says nobody is signed in', async () => {
    // Signed out while the server was away: the health check fails first.
    auth.sessionUnknown = false
    checkBackendHealth.mockResolvedValue(false)
    auth.recheckSession.mockResolvedValue(null)
    page()
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(screen.getByRole('heading', { name: 'Server nicht erreichbar' })).toBeInTheDocument()

    await act(() => vi.advanceTimersByTimeAsync(5_000))
    expect(router.push).toHaveBeenCalledExactlyOnceWith('/login')
  })
})

describe('ProtectedRoute without a session', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    Object.assign(auth, { user: null, sessionUnknown: false, signedOut: false })
    checkBackendHealth.mockResolvedValue(true)
    window.history.replaceState(null, '', '/settings?section=users')
  })
  afterEach(() => window.history.replaceState(null, '', '/'))

  it('tells the login which page was wanted', async () => {
    page()
    await vi.waitFor(() =>
      expect(router.push).toHaveBeenCalledExactlyOnceWith('/login?return_to=%2Fsettings%3Fsection%3Dusers'),
    )
  })

  it('names the address the page was opened with, after the page has spent its parameters', async () => {
    window.history.replaceState(null, '', '/?highlight=abc&detail=1')
    auth.loading = true
    const view = page()
    window.history.replaceState(null, '', '/')
    auth.loading = false
    view.rerender(<ProtectedRoute>Board</ProtectedRoute>)
    await vi.waitFor(() =>
      expect(router.push).toHaveBeenCalledExactlyOnceWith('/login?return_to=%2F%3Fhighlight%3Dabc%26detail%3D1'),
    )
  })

  it('forgets the page when «Abmelden» came while the server was asked', async () => {
    let answer: (healthy: boolean) => void = () => {}
    checkBackendHealth.mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
    const view = page()
    auth.signedOut = true
    view.rerender(<ProtectedRoute>Board</ProtectedRoute>)
    answer(true)
    await vi.waitFor(() => expect(router.push).toHaveBeenCalledExactlyOnceWith('/login'))
  })

  it('forgets the page after «Abmelden»', async () => {
    auth.signedOut = true
    page()
    await vi.waitFor(() => expect(router.push).toHaveBeenCalledExactlyOnceWith('/login'))
  })
})

describe('ProtectedRoute for an account no administrator allowed yet', () => {
  it('shows whom to ask instead of the page, and lets the person check again or sign out', async () => {
    Object.assign(auth, { user: { role: 'pending', display_name: 'Muster Anna' }, sessionUnknown: false })
    checkBackendHealth.mockResolvedValue(true)
    page()

    expect(await screen.findByRole('heading', { name: 'Konto noch nicht freigegeben' })).toBeInTheDocument()
    expect(screen.queryByText('Board')).toBeNull()
    // The board below never loads for this account; the launch cover must not wait for it.
    act(() => bootGates.set('board', { ready: false, rank: 1 }))
    expect(bootGates.snapshot().open).toBe(true)
    expect(screen.getByText('Angemeldet als Muster Anna')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Erneut prüfen' }))
    expect(auth.recheckSession).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Abmelden' }))
    expect(auth.logout).toHaveBeenCalledOnce()
  })
})
