import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useQuery } from '@tanstack/react-query'

const ws = vi.hoisted((): { status: string; getStatus: () => string; onStatusChange: () => () => void; forceDisconnect: ReturnType<typeof vi.fn> } => ({
  status: 'disconnected',
  getStatus: () => ws.status,
  onStatusChange: () => () => {},
  forceDisconnect: vi.fn(),
}))
vi.mock('@/lib/websocket-client', () => ({ wsClient: ws }))

import { queryWrapper } from '@/test-utils/query-wrapper'
import { releaseTab } from '@/lib/tab-release'
import { queryKeys } from './keys'
import { usePollOptions } from './poll'

beforeEach(() => vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] }))
afterEach(() => vi.useRealTimers())

// Real macrotasks (setTimeout is not faked): the answer lands and the query cache tells its
// observers on a timer of its own.
async function flush() {
  await act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

// The last test ends released: there is no way back from that but a new page.
describe('usePollOptions', () => {
  it('with the socket up, only a read that failed ticks – until one answers', async () => {
    ws.status = 'connected'
    const read = vi.fn().mockRejectedValueOnce(new Error('502')).mockResolvedValue('ok')
    const { unmount } = renderHook(
      () =>
        useQuery({
          queryKey: queryKeys.eventFigures.of({ userId: null }, 'event-2'),
          queryFn: read,
          ...usePollOptions(10_000, { skipWhileWsConnected: true }),
          retry: false,
        }),
      { wrapper: queryWrapper() },
    )
    await flush()
    expect(read).toHaveBeenCalledTimes(1)
    await act(async () => { vi.advanceTimersByTime(10_000) })
    await flush()
    expect(read).toHaveBeenCalledTimes(2)
    await act(async () => { vi.advanceTimersByTime(60_000) })
    await flush()
    expect(read).toHaveBeenCalledTimes(2)
    unmount()
    ws.status = 'disconnected'
  })

  it("a wall's read never pauses – until the tab is released: then the socket goes and the read stops", async () => {
    const read = vi.fn().mockResolvedValue('ok')
    renderHook(
      // The Statusanzeige's Kennzahlen: the one read a wall polls through a query.
      () =>
        useQuery({
          queryKey: queryKeys.eventFigures.of({ userId: null }, 'event-1'),
          queryFn: read,
          ...usePollOptions(10_000, { pauseWhenHidden: false }),
        }),
      { wrapper: queryWrapper() },
    )
    await flush()
    await act(async () => { vi.advanceTimersByTime(10_000) })
    await flush()
    expect(read).toHaveBeenCalledTimes(2)

    act(() => releaseTab())
    expect(ws.forceDisconnect).toHaveBeenCalledOnce()
    await act(async () => { vi.advanceTimersByTime(60_000) })
    await flush()
    expect(read).toHaveBeenCalledTimes(2)
  })
})
