import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import type { ApiPersonnelListItem } from '@/lib/api-client'
import { ApiError } from '@/lib/api/types'
import { makeQueryClient } from '@/lib/query/client'

const api = vi.hoisted(() => ({
  getEventCheckInList: vi.fn(),
  correctAttendanceTimes: vi.fn(),
  correctAttendanceTimesOfMany: vi.fn(),
  checkOutPersonnelForEvent: vi.fn(),
  checkInPersonnelForEvent: vi.fn(),
  createPersonnel: vi.fn(),
}))
const refreshOperations = vi.hoisted(() => vi.fn(async () => true))
vi.mock('@/lib/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-client')>()),
  apiClient: api,
}))
vi.mock('@/lib/contexts/operations-context', () => ({ useOperations: () => ({ refreshOperations }) }))

import { useAppell } from './use-appell'

const START = '2027-01-01T17:26:00.000Z'
const anna: ApiPersonnelListItem = {
  id: 'anna', name: 'Anna', role: 'AdF', status: 'available', checked_in: true, checked_in_at: START, checked_out_at: null,
  is_assigned: false, kennung: null, tags: null, planned_from: null, planned_until: null, earlier_stints: [],
}
const says = { onRefused: vi.fn(), onUnsaved: vi.fn(), onPartial: vi.fn() }

function open() {
  const client = makeQueryClient()
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  return { client, ...renderHook(() => useAppell('ev-1', START, says), { wrapper }) }
}

beforeEach(() => {
  Object.values(api).forEach((call) => call.mockReset())
  refreshOperations.mockClear()
  api.getEventCheckInList.mockImplementation(async () => ({ personnel: [{ ...anna }] }))
})

describe('useAppell', () => {
  it('takes every fetched list, also one that equals the list the query had before', async () => {
    const { client, result } = open()
    await waitFor(() => expect(result.current.rows).toHaveLength(1))

    // This desk sets a plan: the store has it, the query's list does not.
    const until = '2027-01-01T22:00:00.000Z'
    api.correctAttendanceTimes.mockResolvedValue({ ...anna, planned_until: until, changed: true })
    act(() => void result.current.store.act(result.current.rows[0], { kind: 'set', planned_until: until }))
    await waitFor(() => expect(result.current.busy.size).toBe(0))
    expect(result.current.rows[0].planned_until).toBe(until)

    // Another desk cleared it. The list that comes equals the one the query had all along.
    await act(() => client.invalidateQueries())
    await waitFor(() => expect(result.current.rows[0].planned_until).toBeNull())
  })

  it('never applies a list that was asked for before a write settled: it reads again', async () => {
    const { client, result } = open()
    await waitFor(() => expect(result.current.rows).toHaveLength(1))
    const setList = vi.spyOn(result.current.store, 'setList')

    // A read is on its way; this desk's write is sent and answered before the read comes back.
    let landOld: (list: { personnel: ApiPersonnelListItem[] }) => void = () => {}
    api.getEventCheckInList.mockReturnValueOnce(new Promise((resolve) => (landOld = resolve)))
    const reading = client.invalidateQueries()
    const until = '2027-01-01T22:00:00.000Z'
    api.correctAttendanceTimes.mockResolvedValue({ ...anna, planned_until: until, changed: true })
    api.getEventCheckInList.mockImplementation(async () => ({ personnel: [{ ...anna, planned_until: until }] }))
    act(() => void result.current.store.act(result.current.rows[0], { kind: 'set', planned_until: until }))
    await waitFor(() => expect(result.current.busy.size).toBe(0))

    const old = [{ ...anna }]
    landOld({ personnel: old })
    await act(() => reading)
    expect(setList).not.toHaveBeenCalledWith(old)
    expect(result.current.rows[0].planned_until).toBe(until)
  })

  it('a page opened again shows the list the last visit read, at once', async () => {
    const client = makeQueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const first = renderHook(() => useAppell('ev-1', START, says), { wrapper })
    await waitFor(() => expect(first.result.current.rows).toHaveLength(1))
    first.unmount()

    api.getEventCheckInList.mockReturnValue(new Promise(() => {}))
    const { result } = renderHook(() => useAppell('ev-1', START, says), { wrapper })
    expect(result.current.rows).toHaveLength(1)
    expect(result.current.loading).toBe(false)
  })

  it('two reads overlap and the older one answers last: the roster stays the newer one', async () => {
    const { client, result } = open()
    await waitFor(() => expect(result.current.rows).toHaveLength(1))
    const lists: ((list: { personnel: ApiPersonnelListItem[] }) => void)[] = []
    api.getEventCheckInList.mockImplementation(() => new Promise((resolve) => lists.push(resolve)))

    // Two remote changes, one read each; the second read replaces the first.
    void client.invalidateQueries()
    await waitFor(() => expect(lists).toHaveLength(1))
    void client.invalidateQueries()
    await waitFor(() => expect(lists).toHaveLength(2))
    const newer = '2027-01-01T23:00:00.000Z'
    await act(async () => lists[1]({ personnel: [{ ...anna, planned_until: newer }] }))
    await waitFor(() => expect(result.current.rows[0].planned_until).toBe(newer))
    await act(async () => lists[0]({ personnel: [{ ...anna, planned_until: '2027-01-01T21:00:00.000Z' }] }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(result.current.rows[0].planned_until).toBe(newer)
  })

  it('left and opened again during the first read: the new page has the list', async () => {
    const client = makeQueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    let land: (list: { personnel: ApiPersonnelListItem[] }) => void = () => {}
    api.getEventCheckInList.mockReturnValue(new Promise((resolve) => (land = resolve)))
    renderHook(() => useAppell('ev-1', START, says), { wrapper }).unmount()
    const { result } = renderHook(() => useAppell('ev-1', START, says), { wrapper })
    expect(result.current.loading).toBe(true)

    await act(async () => land({ personnel: [{ ...anna }] }))
    await waitFor(() => expect(result.current.rows).toHaveLength(1))
    expect(result.current.loading).toBe(false)
  })

  it('opened again before the last visit’s write settled: the new visit ends with the write', async () => {
    const client = makeQueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const gone = { ...anna, checked_in: false, checked_in_at: null }
    api.getEventCheckInList.mockImplementation(async () => ({ personnel: [{ ...gone }] }))
    const first = renderHook(() => useAppell('ev-1', START, says), { wrapper })
    await waitFor(() => expect(first.result.current.rows).toHaveLength(1))
    let land: (answer: unknown) => void = () => {}
    api.checkInPersonnelForEvent.mockReturnValue(new Promise((resolve) => (land = resolve)))
    act(() => void first.result.current.store.act(first.result.current.rows[0], { kind: 'in', at: START, fromStart: true }))
    first.unmount()

    // The new visit reads while the write is on its way: the roster without it.
    const { result } = renderHook(() => useAppell('ev-1', START, says), { wrapper })
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.rows[0].checked_in).toBe(false)

    api.getEventCheckInList.mockImplementation(async () => ({ personnel: [{ ...anna }] }))
    await act(async () => land({ ...anna, changed: true }))
    await waitFor(() => expect(result.current.rows[0].checked_in).toBe(true))
  })

  it('the read after an outdated list fails: the page says so and can retry', async () => {
    const client = makeQueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const first = renderHook(() => useAppell('ev-1', START, says), { wrapper })
    await waitFor(() => expect(first.result.current.rows).toHaveLength(1))
    const until = '2027-01-01T22:00:00.000Z'
    api.correctAttendanceTimes.mockResolvedValue({ ...anna, planned_until: until, changed: true })
    act(() => void first.result.current.store.act(first.result.current.rows[0], { kind: 'set', planned_until: until }))
    await waitFor(() => expect(first.result.current.busy.size).toBe(0))
    first.unmount()

    api.getEventCheckInList.mockRejectedValue(new TypeError('Failed to fetch'))
    const { result } = renderHook(() => useAppell('ev-1', START, says), { wrapper })
    await waitFor(() => expect(result.current.failed).toBe(true), { timeout: 10_000 })
    expect(result.current.loading).toBe(false)
    expect(result.current.rows).toHaveLength(0)

    api.getEventCheckInList.mockImplementation(async () => ({ personnel: [{ ...anna, planned_until: until }] }))
    await act(() => result.current.reload())
    await waitFor(() => expect(result.current.rows).toHaveLength(1))
    expect(result.current.failed).toBe(false)
  })

  it('a read after an own write does not blank the roster, also when it fails', async () => {
    const { client, result } = open()
    await waitFor(() => expect(result.current.rows).toHaveLength(1))
    const until = '2027-01-01T22:00:00.000Z'
    api.correctAttendanceTimes.mockResolvedValue({ ...anna, planned_until: until, changed: true })
    act(() => void result.current.store.act(result.current.rows[0], { kind: 'set', planned_until: until }))
    await waitFor(() => expect(result.current.busy.size).toBe(0))

    let fail: (error: unknown) => void = () => {}
    api.getEventCheckInList.mockReturnValue(new Promise((_, reject) => (fail = reject)))
    const reading = client.invalidateQueries()
    expect(result.current).toMatchObject({ loading: false, failed: false })
    expect(result.current.rows).toHaveLength(1)
    fail(new TypeError('Failed to fetch'))
    await act(() => reading.catch(() => {}))
    expect(result.current).toMatchObject({ loading: false, failed: false })
    expect(result.current.rows[0].planned_until).toBe(until)
  })

  it('⌘Z is the Appell’s only with a step to take back; else the app’s listener gets it', async () => {
    const { result } = open()
    await waitFor(() => expect(result.current.rows).toHaveLength(1))
    const press = () => {
      const event = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, cancelable: true, bubbles: true })
      document.body.dispatchEvent(event)
      return event.defaultPrevented
    }
    expect(press()).toBe(false)

    const until = '2027-01-01T22:00:00.000Z'
    api.correctAttendanceTimes.mockResolvedValue({ ...anna, planned_until: until, changed: true })
    api.correctAttendanceTimesOfMany = vi.fn(() => new Promise(() => {}))
    act(() => void result.current.store.act(result.current.rows[0], { kind: 'set', planned_until: until }))
    await waitFor(() => expect(result.current.canUndo).toBe(true))
    let taken = false
    act(() => void (taken = press()))
    expect(taken).toBe(true)
    expect(api.correctAttendanceTimesOfMany).toHaveBeenCalledTimes(1)
  })

  it('a «no» that comes after the page was left says so: the page can ask nothing any more', async () => {
    const { result, unmount } = open()
    await waitFor(() => expect(result.current.rows).toHaveLength(1))
    let refuse: (error: unknown) => void = () => {}
    api.checkOutPersonnelForEvent = vi.fn(() => new Promise((_, reject) => (refuse = reject)))
    act(() => void result.current.store.act(result.current.rows[0], { kind: 'out', at: START, onlyIfFree: true }))
    unmount()
    const bound = new ApiError('Die Person ist noch zugewiesen.', 409, true, 'person_still_assigned')
    refuse(bound)
    await waitFor(() => expect(says.onRefused).toHaveBeenCalledWith([expect.objectContaining({ id: 'anna' })], bound, true))
  })

  it('leaving with a guest on its way: the board is read after the answer, not before', async () => {
    const { result, unmount } = open()
    await waitFor(() => expect(result.current.rows).toHaveLength(1))
    let land: (guest: unknown) => void = () => {}
    api.createPersonnel.mockReturnValue(new Promise((resolve) => (land = resolve)))
    act(() => void result.current.store.addGuest('Gast Muster'))

    unmount()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(refreshOperations).not.toHaveBeenCalled()

    land({ ...anna, id: 'gast', name: 'Gast Muster' })
    await waitFor(() => expect(refreshOperations).toHaveBeenCalledTimes(1))
  })
})
