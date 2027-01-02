import { describe, expect, it, vi } from 'vitest'
import { QueryObserver } from '@tanstack/react-query'
import type { WebSocketStatus } from '@/lib/websocket-client'

// A socket the test drives: `emit` delivers an event, `setStatus` moves the connection.
const socket = vi.hoisted(() => {
  const listeners = new Map<string, Set<(payload: unknown) => void>>()
  const statusListeners = new Set<(status: WebSocketStatus) => void>()
  let status: WebSocketStatus = 'connected'
  return {
    on: (event: string, listener: (payload: unknown) => void) => {
      const set = listeners.get(event) ?? new Set()
      set.add(listener)
      listeners.set(event, set)
      return () => set.delete(listener)
    },
    onStatusChange: (listener: (status: WebSocketStatus) => void) => {
      statusListeners.add(listener)
      listener(status)
      return () => statusListeners.delete(listener)
    },
    getStatus: () => status,
    emit: (event: string, payload: unknown) => listeners.get(event)?.forEach((listener) => listener(payload)),
    setStatus: (next: WebSocketStatus) => {
      status = next
      statusListeners.forEach((listener) => listener(next))
    },
  }
})
vi.mock('@/lib/websocket-client', () => ({ wsClient: socket }))

import { skipOwnEcho, TAB_ORIGIN } from '@/lib/own-push'
import { makeQueryClient } from './client'
import { queryKeys } from './keys'
import { bridgeSocketToQueries } from './socket-bridge'

/** A read of the Divera responses of `eventId` that something shows; counts its fetches. */
function shownDiveraRead(client: ReturnType<typeof makeQueryClient>, eventId: string) {
  const fetch = vi.fn(async () => ({ eventId }))
  const observer = new QueryObserver(client, { queryKey: queryKeys.eventDiveraResponses.of({ userId: 'u-1' }, eventId), queryFn: fetch })
  observer.subscribe(() => {})
  return fetch
}

describe('bridgeSocketToQueries', () => {
  it('refetches only the Ereignis an event names, and every socket-kept read on reconnect', async () => {
    const client = makeQueryClient()
    const stop = bridgeSocketToQueries(client)
    const a = shownDiveraRead(client, 'ev-a')
    const b = shownDiveraRead(client, 'ev-b')
    await vi.waitFor(() => expect(client.isFetching()).toBe(0))
    expect([a, b].map((read) => read.mock.calls.length)).toEqual([1, 1])

    socket.emit('divera_responses_update', { event_ids: ['ev-b'], incident_ids: [] })
    await vi.waitFor(() => expect(b).toHaveBeenCalledTimes(2))
    expect(a).toHaveBeenCalledTimes(1)

    socket.setStatus('disconnected')
    socket.setStatus('connected')
    await vi.waitFor(() => expect(a).toHaveBeenCalledTimes(2))
    expect(b).toHaveBeenCalledTimes(3)
    stop()
  })

  it('asks once more after a read that was out when its events came', async () => {
    const client = makeQueryClient()
    const stop = bridgeSocketToQueries(client)
    const read = shownDiveraRead(client, 'ev-a')
    expect(read).toHaveBeenCalledTimes(1)

    socket.emit('personnel_update', { action: 'checkin', data: null })
    socket.emit('personnel_update', { action: 'checkin', data: null })
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2))
    // A burst is one follow-up, not one read per event.
    await vi.waitFor(() => expect(client.isFetching()).toBe(0))
    expect(read).toHaveBeenCalledTimes(2)
    stop()
  })

  it('reads nothing again for the echo of this tab’s own Appell write', async () => {
    const client = makeQueryClient()
    const stop = bridgeSocketToQueries(client)
    const read = shownDiveraRead(client, 'ev-a')
    await vi.waitFor(() => expect(client.isFetching()).toBe(0))

    socket.emit('personnel_update', { action: 'checkin', data: { id: 'p-1', origin: TAB_ORIGIN } })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(read).toHaveBeenCalledTimes(1)

    // Another screen's change, and another tab's, still comes in.
    socket.emit('personnel_update', { action: 'checkin', data: { id: 'p-1', origin: 'tab-of-somebody-else' } })
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2))

    // A write of this tab got no answer: the page does not know what the server has, so the
    // echo is read like any push.
    skipOwnEcho(false)
    socket.emit('personnel_update', { action: 'checkin', data: { id: 'p-1', origin: TAB_ORIGIN } })
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(3))
    skipOwnEcho(true)
    stop()
  })

  it('a Sperrung names its Ereignis; the standby sync (no Ereignis) re-reads every list', async () => {
    const client = makeQueryClient()
    const stop = bridgeSocketToQueries(client)
    const reads = ['ev-a', 'ev-b'].map((eventId) => {
      const fetch = vi.fn(async () => [])
      new QueryObserver(client, { queryKey: queryKeys.eventClosures.of({ userId: 'u-1' }, eventId), queryFn: fetch }).subscribe(() => {})
      return fetch
    })
    await vi.waitFor(() => expect(client.isFetching()).toBe(0))

    socket.emit('closure_update', { event_id: 'ev-a' })
    await vi.waitFor(() => expect(reads[0]).toHaveBeenCalledTimes(2))
    expect(reads[1]).toHaveBeenCalledTimes(1)

    socket.emit('closure_update', { event_id: null })
    await vi.waitFor(() => expect(reads[1]).toHaveBeenCalledTimes(2))
    expect(reads[0]).toHaveBeenCalledTimes(3)
    stop()
  })

  it('a change of an Einsatz re-reads its timeline; one that names none re-reads all', async () => {
    const client = makeQueryClient()
    const stop = bridgeSocketToQueries(client)
    const reads = ['i-a', 'i-b'].map((incidentId) => {
      const fetch = vi.fn(async () => ({ events: [] }))
      new QueryObserver(client, { queryKey: queryKeys.incidentTimeline.of({ userId: 'u-1' }, incidentId), queryFn: fetch }).subscribe(() => {})
      return fetch
    })
    await vi.waitFor(() => expect(client.isFetching()).toBe(0))

    socket.emit('incident_update', { action: 'update', data: { id: 'i-b' } })
    await vi.waitFor(() => expect(reads[1]).toHaveBeenCalledTimes(2))
    expect(reads[0]).toHaveBeenCalledTimes(1)

    socket.emit('incident_update', { action: 'refresh', data: {} })
    await vi.waitFor(() => expect(reads[0]).toHaveBeenCalledTimes(2))

    // A Notiz written or corrected on another desk names its Einsatz: that Chronik only.
    socket.emit('journal_update', { action: 'created', data: { event_id: 'ev', seq: 7, incident_id: 'i-a' } })
    await vi.waitFor(() => expect(reads[0]).toHaveBeenCalledTimes(3))
    expect(reads[1]).toHaveBeenCalledTimes(3)
    stop()
  })

  // Sol review (kp-rueck-2): the footer's Pendenzen count.
  it('a journal line re-reads its Ereignis\'s Pendenzen; the standby sync re-reads every count', async () => {
    const client = makeQueryClient()
    const stop = bridgeSocketToQueries(client)
    const reads = ['ev-a', 'ev-b'].map((eventId) => {
      const fetch = vi.fn(async () => [])
      new QueryObserver(client, { queryKey: queryKeys.eventPendenzen.of({ userId: 'u-1' }, eventId), queryFn: fetch }).subscribe(() => {})
      return fetch
    })
    await vi.waitFor(() => expect(client.isFetching()).toBe(0))

    socket.emit('journal_update', { action: 'created', data: { event_id: 'ev-b', seq: 7 } })
    await vi.waitFor(() => expect(reads[1]).toHaveBeenCalledTimes(2))
    expect(reads[0]).toHaveBeenCalledTimes(1)

    // A Sperrung of one Ereignis writes no journal line.
    socket.emit('closure_update', { event_id: 'ev-a' })
    socket.emit('closure_update', { event_id: null })
    await vi.waitFor(() => expect(reads[0]).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(client.isFetching()).toBe(0))
    expect(reads[1]).toHaveBeenCalledTimes(3)
    stop()
  })
})
