import { describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'

const read = vi.hoisted(() => ({ done: () => {} }))
const refreshEvents = vi.hoisted(() =>
  vi.fn(() => new Promise<void>((resolve) => { read.done = resolve })),
)
vi.mock('@/lib/contexts/event-context', () => ({ useEvent: () => ({ events: [], refreshEvents }) }))

import { useFreshEvents } from './use-fresh-events'

describe('useFreshEvents', () => {
  it('reads the list once when the screen opens, and is fresh only once that read has ended', async () => {
    const { rerender, result } = renderHook(() => useFreshEvents())
    rerender()
    expect(refreshEvents).toHaveBeenCalledTimes(1)
    expect(result.current.fresh).toBe(false)

    await act(async () => read.done())
    expect(result.current.fresh).toBe(true)
  })
})
