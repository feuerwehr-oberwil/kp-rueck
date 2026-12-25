import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from '@testing-library/react'

import { LAGEBLATT_AUTODOWNLOAD_INTERVAL_KEY, LAGEBLATT_AUTODOWNLOAD_KEY } from '@/lib/lageblatt'
import { emitAppEvent } from '@/lib/app-events'
import { renderWithIntl } from '@/test-utils/render-with-intl'

// The paper fallback: the Lageblatt comes down on its own every few minutes. The board reads the
// Ereignis again on every load and hands out a fresh object; the menu mounts anew on every page.

const event = vi.hoisted(() => ({ selectedEvent: { id: 'evt-1', name: 'Unwetter' } }))
vi.mock('@/lib/contexts/event-context', () => ({ useEvent: () => event }))
vi.mock('@/lib/contexts/auth-context', () => ({
  useAuth: () => ({ user: { username: 'kp' }, isEditor: true, isAuthenticated: true }),
}))
vi.mock('@/lib/hooks/use-logout', () => ({ useLogout: () => ({ requestLogout: vi.fn(), logoutDialog: null }) }))
vi.mock('@/lib/hooks/use-polling', () => ({ usePolling: vi.fn() }))
vi.mock('@/lib/websocket-client', () => ({ wsClient: { onStatusChange: () => () => {} } }))
const exportEventLageblatt = vi.hoisted(() => vi.fn(async (_eventId: string) => new Blob(['pdf'])))
vi.mock('@/lib/api-client', () => ({ apiClient: { exportEventLageblatt } }))

import { UserMenu } from './user-menu'

const MINUTE = 60_000
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

beforeEach(() => {
  vi.useFakeTimers()
  event.selectedEvent = { id: 'evt-1', name: 'Unwetter' }
  localStorage.setItem(LAGEBLATT_AUTODOWNLOAD_KEY, 'true')
  localStorage.setItem(LAGEBLATT_AUTODOWNLOAD_INTERVAL_KEY, '15')
  exportEventLageblatt.mockClear()
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:', revokeObjectURL: () => {} }))
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
})
afterEach(() => {
  // Off again, as in Einstellungen: the next test starts with a fresh interval.
  localStorage.clear()
  act(() => emitAppEvent('kp-lageblatt-autodownload-changed'))
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the automatic Lageblatt', () => {
  it('comes every 15 minutes, though the board reads the Ereignis again every minute', async () => {
    const { rerender } = renderWithIntl(<UserMenu />)
    for (let minute = 0; minute < 31; minute++) {
      await pass(MINUTE)
      event.selectedEvent = { ...event.selectedEvent }
      rerender(<UserMenu />)
    }
    expect(exportEventLageblatt).toHaveBeenCalledTimes(2)
  })

  it('keeps its time when the operator changes the page', async () => {
    for (let visit = 0; visit < 2; visit++) {
      const { unmount } = renderWithIntl(<UserMenu />)
      await pass(8 * MINUTE)
      unmount()
    }
    expect(exportEventLageblatt).toHaveBeenCalledOnce()
  })

  it('waits a whole interval again for another Ereignis', async () => {
    const { rerender } = renderWithIntl(<UserMenu />)
    await pass(14 * MINUTE)
    event.selectedEvent = { id: 'evt-2', name: 'Übung' }
    rerender(<UserMenu />)
    await pass(14 * MINUTE)
    expect(exportEventLageblatt).not.toHaveBeenCalled()
    await pass(MINUTE)
    expect(exportEventLageblatt).toHaveBeenCalledExactlyOnceWith('evt-2')
  })
})
