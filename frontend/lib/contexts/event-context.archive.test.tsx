import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Another desk archives the Ereignis open here (mock pick 14): the push, or a socket that
 *  comes back, reads it again – the board's strip and lock follow `selectedEvent`. */

const mocks = vi.hoisted(() => {
  const listeners = new Map<string, (payload: { event_id: string | null }) => void>()
  const statusListeners: Array<(status: string) => void> = []
  return {
    getEvent: vi.fn(),
    getEvents: vi.fn(),
    unarchiveEvent: vi.fn(),
    archiveEvent: vi.fn(),
    toastInfo: vi.fn(),
    listeners,
    statusListeners,
    ws: {
      on: (event: string, cb: (payload: { event_id: string | null }) => void) => {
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
vi.mock('@/lib/api-client', async (importOriginal) => ({
  ApiError: (await importOriginal<typeof import('@/lib/api-client')>()).ApiError,
  apiClient: { getEvent: mocks.getEvent, getEvents: mocks.getEvents, unarchiveEvent: mocks.unarchiveEvent, archiveEvent: mocks.archiveEvent },
}))
vi.mock('@/lib/websocket-client', () => ({ wsClient: mocks.ws }))
vi.mock('sonner', async (original) => {
  const { toast } = await original<typeof import('sonner')>()
  return { toast: Object.assign(toast, { info: mocks.toastInfo }) }
})
vi.mock('./auth-context', () => ({ useAuth: () => ({ isAuthenticated: true, loading: false }) }))

import { ApiError } from '@/lib/api-client'
import { emitAppEvent } from '@/lib/app-events'
import { EventProvider, useEvent } from './event-context'

const ID = '7920dc15-1f39-45f0-924a-ac144dafa878'
const OTHER = '0b9d2c7e-5a51-4c2e-9d6f-1f1b2a3c4d5e'
const wrapper = ({ children }: { children: ReactNode }) => <EventProvider>{children}</EventProvider>

const apiEvent = (archived: boolean, id = ID) => ({
  id, name: 'Unwetter 13.12.', training_flag: false, created_at: '2026-12-13T00:00:00Z',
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

  it('reads the open one again when a standby mirror moved without naming an Ereignis', async () => {
    const { result } = await openOnTheBoard()
    mocks.getEvent.mockResolvedValueOnce(apiEvent(true))

    act(() => mocks.listeners.get('event_update')?.({ event_id: null }))

    await waitFor(() => expect(result.current.selectedEvent?.archived_by).toBe('Meier Hans'))
  })

  it('keeps the newest read: an archive read that lands after the restore read is dropped', async () => {
    const { result } = await openOnTheBoard()
    let answerArchived: (value: ReturnType<typeof apiEvent>) => void = () => {}
    mocks.getEvent
      .mockReturnValueOnce(new Promise((resolve) => (answerArchived = resolve)))
      .mockResolvedValueOnce(apiEvent(false))

    act(() => mocks.listeners.get('event_update')?.({ event_id: ID })) // archived …
    act(() => mocks.listeners.get('event_update')?.({ event_id: ID })) // … and restored
    await waitFor(() => expect(mocks.getEvent).toHaveBeenCalledTimes(3))
    await act(async () => answerArchived(apiEvent(true)))

    expect(result.current.selectedEvent?.archived_at).toBeNull()
  })

  it('lets the selection go when the Ereignis was deleted', async () => {
    const { result } = await openOnTheBoard()
    mocks.getEvent.mockRejectedValueOnce(new ApiError('Not found', 404))

    act(() => mocks.listeners.get('event_update')?.({ event_id: ID }))

    await waitFor(() => expect(result.current.selectedEvent).toBeNull())
    expect(storage.has('kp-rueck-selected-event')).toBe(false)
  })

  it('keeps the selection when the read only failed, and says so – the board load tries again', async () => {
    const { result } = await openOnTheBoard()
    mocks.getEvent.mockRejectedValueOnce(new ApiError('Server error', 500))

    let fresh: boolean | undefined
    await act(async () => {
      fresh = await result.current.rereadSelectedEvent()
    })

    expect(fresh).toBe(false)
    expect(result.current.selectedEvent?.id).toBe(ID)
  })

  it('a late 404 for the Ereignis left behind does not clear the one chosen since', async () => {
    const { result } = await openOnTheBoard()
    let refuse: (error: unknown) => void = () => {}
    mocks.getEvent.mockReturnValueOnce(new Promise((_, reject) => (refuse = reject)))
    act(() => void result.current.rereadSelectedEvent())

    act(() => result.current.setSelectedEvent({ ...result.current.selectedEvent!, id: OTHER }))
    await act(async () => refuse(new ApiError('Not found', 404)))

    expect(result.current.selectedEvent?.id).toBe(OTHER)
    expect(storage.get('kp-rueck-selected-event')).toBe(OTHER)
  })

  it('puts a fresh read into the list «Aktuelles Ereignis wählen» shows', async () => {
    mocks.getEvents.mockResolvedValue({ events: [apiEvent(false)], total: 1 })
    const { result } = await openOnTheBoard()
    await waitFor(() => expect(result.current.events).toHaveLength(1))
    mocks.getEvent.mockResolvedValueOnce(apiEvent(true))

    await act(async () => void (await result.current.rereadSelectedEvent()))

    expect(result.current.events[0]?.archived_by).toBe('Meier Hans')
  })

  it('reads the lists again too when the socket comes back', async () => {
    await openOnTheBoard()
    mocks.getEvent.mockResolvedValueOnce(apiEvent(false))
    const lists = mocks.getEvents.mock.calls.length

    act(() => mocks.statusListeners.forEach((cb) => cb('disconnected')))
    act(() => mocks.statusListeners.forEach((cb) => cb('connected')))

    await waitFor(() => expect(mocks.getEvents.mock.calls.length).toBe(lists + 1))
  })
})

describe('archiving and restoring on this desk', () => {
  it('keeps the archived Ereignis open, so this board shows the strip too', async () => {
    const { result } = await openOnTheBoard()
    mocks.archiveEvent.mockResolvedValueOnce(apiEvent(true))

    await act(() => result.current.archiveEvent(ID))

    expect(result.current.selectedEvent?.archived_by).toBe('Meier Hans')
    expect(storage.get('kp-rueck-selected-event')).toBe(ID)
  })

  it('a read that left before the restore does not lock the board again', async () => {
    mocks.getEvent.mockResolvedValueOnce(apiEvent(true))
    const { result } = renderHook(() => useEvent(), { wrapper })
    await waitFor(() => expect(result.current.selectedEvent?.archived_by).toBe('Meier Hans'))
    let answerOld: (value: ReturnType<typeof apiEvent>) => void = () => {}
    mocks.getEvent.mockReturnValueOnce(new Promise((resolve) => (answerOld = resolve)))
    act(() => void result.current.rereadSelectedEvent())
    mocks.unarchiveEvent.mockResolvedValueOnce(apiEvent(false))

    await act(() => result.current.unarchiveEvent(ID))
    await act(async () => answerOld(apiEvent(true)))

    expect(result.current.selectedEvent?.archived_at).toBeNull()
  })

  it('a late archive answer does not lock a board another desk restored meanwhile', async () => {
    const { result } = await openOnTheBoard()
    let answerArchive: (value: ReturnType<typeof apiEvent>) => void = () => {}
    mocks.archiveEvent.mockReturnValueOnce(new Promise((resolve) => (answerArchive = resolve)))
    let archiving: Promise<void> = Promise.resolve()
    act(() => {
      archiving = result.current.archiveEvent(ID)
    })
    // The other desk restored it; its push is read before this desk's answer lands.
    mocks.getEvent.mockResolvedValueOnce(apiEvent(false)).mockResolvedValueOnce(apiEvent(false))
    act(() => mocks.listeners.get('event_update')?.({ event_id: ID }))
    await waitFor(() => expect(mocks.getEvent).toHaveBeenCalledTimes(2))

    await act(async () => {
      answerArchive(apiEvent(true))
      await archiving
    })

    await waitFor(() => expect(mocks.getEvent).toHaveBeenCalledTimes(3)) // order unknown: read once more
    expect(result.current.selectedEvent?.archived_at).toBeNull()
  })

  it('an answer about another Ereignis leaves the pending read of the open one', async () => {
    const { result } = await openOnTheBoard()
    let answerRead: (value: ReturnType<typeof apiEvent>) => void = () => {}
    mocks.getEvent.mockReturnValueOnce(new Promise((resolve) => (answerRead = resolve)))
    act(() => void result.current.rereadSelectedEvent())
    mocks.archiveEvent.mockResolvedValueOnce(apiEvent(true, OTHER))

    await act(() => result.current.archiveEvent(OTHER))
    await act(async () => answerRead(apiEvent(true)))

    expect(result.current.selectedEvent?.archived_by).toBe('Meier Hans')
  })

  it('unlocks from its own answer, without its push', async () => {
    mocks.getEvent.mockResolvedValueOnce(apiEvent(true))
    const { result } = renderHook(() => useEvent(), { wrapper })
    await waitFor(() => expect(result.current.selectedEvent?.archived_by).toBe('Meier Hans'))
    mocks.unarchiveEvent.mockResolvedValueOnce(apiEvent(false))

    await act(() => result.current.unarchiveEvent(ID))

    expect(result.current.selectedEvent?.archived_at).toBeNull()
  })
})

describe('a reading login whose Ereignis is archived', () => {
  const refused = () =>
    new ApiError('Archivierte Ereignisse sehen nur Bearbeiter und Administratoren.', 403, undefined, 'event_archived_editors_only')

  it('lets the selection go and says why once, also when only a list of the board was refused', async () => {
    const { result } = await openOnTheBoard()
    mocks.getEvent.mockRejectedValue(refused())
    const lists = mocks.getEvents.mock.calls.length

    act(() => {
      emitAppEvent('kp:archive-refused')
      emitAppEvent('kp:archive-refused')
    })

    await waitFor(() => expect(result.current.selectedEvent).toBeNull())
    expect(storage.has('kp-rueck-selected-event')).toBe(false)
    expect(mocks.getEvent).toHaveBeenCalledTimes(2)
    expect(mocks.getEvents).toHaveBeenCalledTimes(lists + 1)
    expect(mocks.toastInfo).toHaveBeenCalledExactlyOnceWith('Ereignis archiviert', expect.objectContaining({
      description: expect.stringContaining('Bearbeiter'),
    }))
  })
})

