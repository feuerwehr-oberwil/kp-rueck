import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ getEvent: vi.fn(), getEvents: vi.fn(), auth: { isAuthenticated: true, loading: false, sessionUnknown: false } }))
vi.mock('@/lib/api-client', async () => ({
  ...(await import('@/lib/api/types/common')),
  apiClient: { getEvent: mocks.getEvent, getEvents: mocks.getEvents },
}))
vi.mock('./auth-context', () => ({ useAuth: () => mocks.auth }))

import { ApiError } from '@/lib/api/types/common'
import { EventProvider, useEvent } from './event-context'

const ID = '7920dc15-1f39-45f0-924a-ac144dafa878'
const wrapper = ({ children }: { children: ReactNode }) => <EventProvider>{children}</EventProvider>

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
  mocks.getEvent.mockReset()
  mocks.getEvents.mockReset()
  mocks.auth = { isAuthenticated: true, loading: false, sessionUnknown: false }
})

const row = {
  id: ID, name: 'Unwetter Oberwil', training_flag: false, created_at: '2026-10-02T00:00:00Z',
  updated_at: '2026-10-02T00:00:00Z', archived_at: null, last_activity_at: '2026-10-02T00:00:00Z', incident_count: 21,
}

describe('EventProvider restoring the last Ereignis on launch', () => {
  it('never reports «loaded, no Ereignis» on the way to the restored one', async () => {
    storage.set('kp-rueck-selected-event', ID)
    mocks.getEvent.mockResolvedValue({
      id: ID, name: 'Unwetter Oberwil', training_flag: false, created_at: '2026-10-02T00:00:00Z',
      updated_at: '2026-10-02T00:00:00Z', archived_at: null, last_activity_at: '2026-10-02T00:00:00Z', incident_count: 21,
    })
    const seen: Array<[boolean, string | null]> = []
    const { result } = renderHook(() => {
      const ctx = useEvent()
      seen.push([ctx.isEventLoaded, ctx.selectedEvent?.id ?? null])
      return ctx
    }, { wrapper })
    await waitFor(() => expect(result.current.isEventLoaded).toBe(true))
    expect(result.current.selectedEvent?.id).toBe(ID)
    // The launch cover keys off this pair: «loaded» must arrive WITH the Ereignis.
    expect(seen.some(([loaded, id]) => loaded && id === null)).toBe(false)
  })

  it('knows the name of the Ereignis it is restoring, and lets go of it once it is in', async () => {
    storage.set('kp-rueck-selected-event', ID)
    storage.set('kp-rueck-selected-event-title', JSON.stringify({ id: ID, name: 'Unwetter Oberwil', training_flag: true }))
    let answer: (event: unknown) => void = () => {}
    mocks.getEvent.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    const { result } = renderHook(() => useEvent(), { wrapper })
    await waitFor(() => expect(result.current.restoringEvent).toMatchObject({ name: 'Unwetter Oberwil', training_flag: true }))
    expect(result.current.selectedEvent).toBeNull()

    answer({
      id: ID, name: 'Unwetter Oberwil', training_flag: true, created_at: '2026-10-02T00:00:00Z',
      updated_at: '2026-10-02T00:00:00Z', archived_at: null, last_activity_at: '2026-10-02T00:00:00Z', incident_count: 21,
    })
    await waitFor(() => expect(result.current.isEventLoaded).toBe(true))
    expect(result.current.restoringEvent).toBeNull()
  })

  it('reports «loaded, no Ereignis» once when the stored one no longer exists', async () => {
    storage.set('kp-rueck-selected-event', ID)
    mocks.getEvent.mockRejectedValue(new ApiError('Ereignis nicht gefunden', 404))
    const { result } = renderHook(() => useEvent(), { wrapper })
    await waitFor(() => expect(result.current.isEventLoaded).toBe(true))
    expect(result.current.selectedEvent).toBeNull()
    expect(storage.has('kp-rueck-selected-event')).toBe(false)
  })

  it('keeps the stored one while the server does not say who is signed in, and lets go of it at a sign-out', async () => {
    storage.set('kp-rueck-selected-event', ID)
    mocks.auth = { isAuthenticated: false, loading: false, sessionUnknown: true }
    const { rerender } = renderHook(() => useEvent(), { wrapper })
    expect(storage.get('kp-rueck-selected-event')).toBe(ID)

    mocks.auth = { isAuthenticated: false, loading: false, sessionUnknown: false }
    rerender()
    expect(storage.has('kp-rueck-selected-event')).toBe(false)
  })

  describe('while the server has a fault', () => {
    beforeEach(() => void vi.useFakeTimers())
    afterEach(() => void vi.useRealTimers())

    // A forgotten Ereignis is opened a second time in a storm (sweep 22.12.2026).
    it('keeps the stored one, says so, and opens it once the server answers', async () => {
      storage.set('kp-rueck-selected-event', ID)
      const fault = new ApiError('Der Server hat gerade ein Problem.', 502)
      mocks.getEvent.mockRejectedValue(fault)
      mocks.getEvents.mockRejectedValue(fault)
      const { result } = renderHook(() => useEvent(), { wrapper })
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(result.current.isEventLoaded).toBe(true)
      expect(result.current.selectedEvent).toBeNull()
      expect(result.current.error).not.toBeNull()
      expect(storage.get('kp-rueck-selected-event')).toBe(ID)

      mocks.getEvent.mockResolvedValue(row)
      mocks.getEvents.mockResolvedValue({ events: [row], total: 1 })
      await act(() => vi.advanceTimersByTimeAsync(10_000))
      expect(result.current.selectedEvent?.id).toBe(ID)
      expect(result.current.error).toBeNull()
    })

    it('opens it from the list when only the read by id has the fault, with no «loaded, no Ereignis» between', async () => {
      storage.set('kp-rueck-selected-event', ID)
      mocks.getEvent.mockRejectedValue(new ApiError('Der Server hat gerade ein Problem.', 502))
      mocks.getEvents.mockResolvedValue({ events: [row], total: 1 })
      const seen: (string | undefined)[] = []
      renderHook(() => {
        const { isEventLoaded, selectedEvent } = useEvent()
        if (isEventLoaded) seen.push(selectedEvent?.id)
      }, { wrapper })
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(new Set(seen)).toEqual(new Set([ID]))
    })
  })
})

describe('EventProvider listing the Ereignisse', () => {
  it('keeps the server\'s total, which the capped list is shorter than', async () => {
    mocks.getEvents.mockResolvedValue({
      events: [
        {
          id: ID, name: 'Unwetter Oberwil', training_flag: false, created_at: '2026-10-02T00:00:00Z',
          updated_at: '2026-10-02T00:00:00Z', archived_at: null, last_activity_at: '2026-10-02T00:00:00Z', incident_count: 21,
        },
      ],
      total: 640,
    })
    const { result } = renderHook(() => useEvent(), { wrapper })
    await waitFor(() => expect(result.current.events).toHaveLength(1))
    expect(result.current.eventsTotal).toBe(640)
  })

  it('never reports «read, and empty» while the session is still being read', async () => {
    mocks.auth = { isAuthenticated: false, loading: true, sessionUnknown: false }
    mocks.getEvents.mockReturnValue(new Promise(() => {}))
    const { result, rerender } = renderHook(() => useEvent(), { wrapper })
    expect(result.current.isLoading).toBe(true)

    mocks.auth = { isAuthenticated: true, loading: false, sessionUnknown: false }
    rerender()
    expect(result.current.isLoading).toBe(true)
  })
})
