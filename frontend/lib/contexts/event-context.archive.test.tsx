import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Another desk archives the Ereignis open here (mock pick 14): the push, or a socket that
 *  comes back, reads it again – the board's strip and lock follow `selectedEvent`. */

const mocks = vi.hoisted(() => {
  const listeners = new Map<string, (payload: { event_id: string }) => void>()
  const statusListeners: Array<(status: string) => void> = []
  return {
    getEvent: vi.fn(),
    getEvents: vi.fn(),
    listeners,
    statusListeners,
    ws: {
      on: (event: string, cb: (payload: { event_id: string }) => void) => {
        listeners.set(event, cb)
        return () => listeners.delete(event)
      },
      getStatus: () => 'connected',
      onStatusChange: (cb: (status: string) => void) => {
        statusListeners.push(cb)
        cb('connected') // the subscription replays the current status
        return () => statusListeners.splice(statusListeners.indexOf(cb), 1)
      },
    },
  }
})
vi.mock('@/lib/api-client', () => ({ apiClient: { getEvent: mocks.getEvent, getEvents: mocks.getEvents } }))
vi.mock('@/lib/websocket-client', () => ({ wsClient: mocks.ws }))
vi.mock('./auth-context', () => ({ useAuth: () => ({ isAuthenticated: true, loading: false }) }))

import { EventProvider, useEvent } from './event-context'

const ID = '7920dc15-1f39-45f0-924a-ac144dafa878'
const OTHER = '0b9d2c7e-5a51-4c2e-9d6f-1f1b2a3c4d5e'
const wrapper = ({ children }: { children: ReactNode }) => <EventProvider>{children}</EventProvider>

const apiEvent = (archived: boolean) => ({
  id: ID, name: 'Unwetter 13.12.', training_flag: false, created_at: '2026-12-13T00:00:00Z',
  updated_at: '2026-12-13T03:12:00Z', archived_at: archived ? '2026-12-13T03:12:00Z' : null,
  archived_by: archived ? 'Meier Hans' : null, last_activity_at: '2026-12-13T03:12:00Z', incident_count: 21,
})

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
  mocks.getEvents.mockReset().mockResolvedValue({ events: [], total: 0 })
  storage.set('kp-rueck-selected-event', ID)
})

async function openOnTheBoard() {
  mocks.getEvent.mockResolvedValueOnce(apiEvent(false))
  const hook = renderHook(() => useEvent(), { wrapper })
  await waitFor(() => expect(hook.result.current.selectedEvent?.id).toBe(ID))
  return hook
}

describe('an Ereignis archived on another desk', () => {
  it('reads the open one again on its push, and keeps it selected', async () => {
    const { result } = await openOnTheBoard()
    mocks.getEvent.mockResolvedValueOnce(apiEvent(true))

    act(() => mocks.listeners.get('event_update')?.({ event_id: ID }))

    await waitFor(() => expect(result.current.selectedEvent?.archived_at).toEqual(new Date('2026-12-13T03:12:00Z')))
    expect(result.current.selectedEvent?.archived_by).toBe('Meier Hans')
    expect(storage.get('kp-rueck-selected-event')).toBe(ID)
  })

  it('reads only the lists again when another Ereignis is archived', async () => {
    const { result } = await openOnTheBoard()
    const lists = mocks.getEvents.mock.calls.length

    act(() => mocks.listeners.get('event_update')?.({ event_id: OTHER }))

    await waitFor(() => expect(mocks.getEvents.mock.calls.length).toBe(lists + 1))
    expect(mocks.getEvent).toHaveBeenCalledTimes(1)
    expect(result.current.selectedEvent?.archived_at).toBeNull()
  })

  it('reads it again when the socket comes back – a push sent meanwhile is lost', async () => {
    const { result } = await openOnTheBoard()
    mocks.getEvent.mockResolvedValueOnce(apiEvent(true))

    act(() => mocks.statusListeners.forEach((cb) => cb('disconnected')))
    act(() => mocks.statusListeners.forEach((cb) => cb('connected')))

    await waitFor(() => expect(result.current.selectedEvent?.archived_by).toBe('Meier Hans'))
  })
})
