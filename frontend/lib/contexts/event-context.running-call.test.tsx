import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getEvent: vi.fn(),
  getEvents: vi.fn(),
  auth: { isAuthenticated: true, loading: false, sessionUnknown: false, isViewer: false },
  path: '/',
  push: new Map<string, (payload: { event_id: string | null }) => void>(),
}))
vi.mock('@/lib/api-client', async () => ({
  ...(await import('@/lib/api/types/common')),
  apiClient: { getEvent: mocks.getEvent, getEvents: mocks.getEvents },
}))
vi.mock('./auth-context', () => ({ useAuth: () => mocks.auth }))
vi.mock('next/navigation', async (original) => ({
  ...(await original<typeof import('next/navigation')>()),
  usePathname: () => mocks.path,
}))
vi.mock('@/lib/websocket-client', () => ({
  wsClient: {
    on: (name: string, listener: (payload: { event_id: string | null }) => void) => {
      mocks.push.set(name, listener)
      return () => mocks.push.delete(name)
    },
    getStatus: () => 'connected',
    onStatusChange: () => () => {},
  },
}))

import { EventProvider, useEvent } from './event-context'

const wrapper = ({ children }: { children: ReactNode }) => <EventProvider>{children}</EventProvider>
const CALL = '7920dc15-1f39-45f0-924a-ac144dafa878'
const OTHER = '0b9d2c7e-5a51-4c2e-9d6f-1f1b2a3c4d5e'

const row = (id: string, hoursQuiet: number, more: object = {}) => {
  const active = Date.now() - hoursQuiet * 3_600_000
  const at = new Date(active).toISOString()
  return {
    id, name: id, training_flag: false, created_at: at, updated_at: at, archived_at: null, last_activity_at: at,
    active_until: new Date(active + 24 * 3_600_000).toISOString(), incident_count: 0, alarm_count: 0, ...more,
  }
}
const call = row(CALL, 0.1, { alarm_count: 2, incident_count: 2 })

const storage = new Map<string, string>()
beforeEach(() => {
  storage.clear()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => void storage.set(k, v),
      removeItem: (k: string) => void storage.delete(k),
    },
  })
  mocks.auth.isViewer = false
  mocks.path = '/'
  mocks.getEvents.mockReset()
  mocks.getEvent.mockReset()
})

const list = (...events: object[]) => mocks.getEvents.mockResolvedValue({ events, total: events.length })
const remember = (event: { id: string }) => {
  storage.set('kp-rueck-selected-event', event.id)
  mocks.getEvent.mockImplementation(async (id: string) => (id === event.id ? event : call))
}
/** The provider, and every Ereignis it called «loaded» on the way. */
function start() {
  const shown: (string | undefined)[] = []
  const hook = renderHook(() => {
    const context = useEvent()
    if (context.isEventLoaded) shown.push(context.selectedEvent?.id)
    return context
  }, { wrapper })
  return { ...hook, shown }
}

describe('EventProvider and a running call', () => {
  it('opens its board on a fresh browser, without the start screen on the way', async () => {
    list(call, row(OTHER, 0.1))
    const { result, shown } = start()
    await waitFor(() => expect(result.current.isEventLoaded).toBe(true))
    expect(new Set(shown)).toEqual(new Set([CALL]))
  })

  it('leaves a remembered Ereignis that has been quiet for a day, and keeps one that is running', async () => {
    const quiet = row(OTHER, 25)
    remember(quiet)
    list(call, quiet)
    const first = start()
    await waitFor(() => expect(first.result.current.selectedEvent?.id).toBe(CALL))
    expect(first.shown).not.toContain(OTHER)
    first.unmount()

    const running = row(OTHER, 1)
    remember(running)
    list(call, running)
    const second = start()
    await waitFor(() => expect(second.result.current.events).toHaveLength(2))
    expect(second.result.current.selectedEvent?.id).toBe(OTHER)
  })

  it('leaves the choice of a desk alone once it has started; a wall follows the call', async () => {
    const quiet = row(OTHER, 25)
    for (const isViewer of [false, true]) {
      mocks.auth.isViewer = isViewer
      remember(quiet)
      list(quiet)
      const { result, unmount } = start()
      await waitFor(() => expect(result.current.selectedEvent?.id).toBe(OTHER))

      list(call, quiet)
      act(() => mocks.push.get('event_update')?.({ event_id: CALL }))
      await waitFor(() => expect(result.current.events).toHaveLength(2))
      expect(result.current.selectedEvent?.id).toBe(isViewer ? CALL : OTHER)
      unmount()
    }
  })

  it.each([
    ['a desk', '/', false],
    ['a wall screen', '/display', false],
    ['a viewer', '/', true],
  ])('never takes %s off a running Ereignis, also when its copy of it is a day old', async (_, path, isViewer) => {
    mocks.path = path
    mocks.auth.isViewer = isViewer
    const running = row(OTHER, 1)
    remember(running)
    list(running)
    const { result, rerender } = start()
    await waitFor(() => expect(result.current.events).toHaveLength(1))

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 30 * 3_600_000 })
    try {
      rerender()
      expect(result.current.selectedEvent?.id).toBe(OTHER)
      // The next read says: somebody still works there, and a call opened beside it.
      const fresh = row(CALL, 0.1, { alarm_count: 2 })
      expect(new Date(fresh.active_until).getTime()).toBeGreaterThan(Date.now())
      list(fresh, { ...running, active_until: new Date(Date.now() + 23 * 3_600_000).toISOString() })
      act(() => mocks.push.get('event_update')?.({ event_id: CALL }))
      await waitFor(() => expect(result.current.events).toHaveLength(2))
      expect(result.current.selectedEvent?.id).toBe(OTHER)
    } finally {
      vi.useRealTimers()
    }
  })

  it('chooses from the list of this sign-in, not of the one before', async () => {
    list(call)
    const { result, rerender } = start()
    await waitFor(() => expect(result.current.selectedEvent?.id).toBe(CALL))
    // Asked for before the sign-out, answered after the next sign-in.
    let late = (_: object) => {}
    mocks.getEvents.mockReturnValueOnce(new Promise((resolve) => (late = resolve)))
    act(() => void result.current.refreshEvents())
    try {
      mocks.auth.isAuthenticated = false
      rerender()
      await waitFor(() => expect(result.current.selectedEvent).toBeNull())
      let answer = (_: object) => {}
      mocks.getEvents.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
      mocks.auth.isAuthenticated = true
      rerender()
      await act(async () => late({ events: [call], total: 1 }))
      expect(result.current.selectedEvent).toBeNull()
      expect(result.current.isEventLoaded).toBe(false)

      const newer = row(OTHER, 0, { alarm_count: 1 })
      await act(async () => answer({ events: [call, newer], total: 2 }))
      expect(result.current.selectedEvent?.id).toBe(OTHER)
    } finally {
      mocks.auth.isAuthenticated = true
    }
  })

  it('shows a call that opens while nothing is open here', async () => {
    list()
    const { result } = start()
    await waitFor(() => expect(result.current.isEventLoaded).toBe(true))
    expect(result.current.selectedEvent).toBeNull()

    list(call)
    act(() => mocks.push.get('event_update')?.({ event_id: CALL }))
    await waitFor(() => expect(result.current.selectedEvent?.id).toBe(CALL))
  })
})
