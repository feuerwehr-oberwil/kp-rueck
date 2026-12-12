import { describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'

const refreshEvents = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/lib/contexts/event-context', () => ({ useEvent: () => ({ events: [], refreshEvents }) }))

import { useFreshEvents } from './use-fresh-events'

describe('useFreshEvents', () => {
  it('reads the list once when the screen opens, not on every render', () => {
    const { rerender, result } = renderHook(() => useFreshEvents())
    rerender()
    expect(refreshEvents).toHaveBeenCalledTimes(1)
    expect(result.current.events).toEqual([])
  })
})
