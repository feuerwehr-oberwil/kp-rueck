import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen } from '@testing-library/react'

import { renderWithIntl } from '@/test-utils/render-with-intl'

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/' }))
const auth = vi.hoisted(() => ({
  user: null as { role: string } | null,
  loading: false,
  sessionUnknown: true,
  recheckSession: vi.fn(),
}))
vi.mock('@/lib/contexts/auth-context', () => ({ useAuth: () => auth }))
const checkBackendHealth = vi.hoisted(() => vi.fn())
vi.mock('@/lib/auth-client', () => ({ checkBackendHealth }))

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
