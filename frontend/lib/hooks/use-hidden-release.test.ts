import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'

import { useHiddenRelease } from './use-hidden-release'

let visibility: DocumentVisibilityState = 'visible'
const show = (state: DocumentVisibilityState) => {
  visibility = state
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
}

beforeEach(() => {
  visibility = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('useHiddenRelease', () => {
  it('releases once the tab has been hidden for the whole time', () => {
    const release = vi.fn()
    renderHook(() => useHiddenRelease({ enabled: true, afterMs: 600_000, release }))

    show('hidden')
    act(() => { vi.advanceTimersByTime(540_000) })
    show('visible')
    show('hidden')
    act(() => { vi.advanceTimersByTime(540_000) })
    expect(release).not.toHaveBeenCalled() // two short looks away do not add up

    act(() => { vi.advanceTimersByTime(60_000) })
    expect(release).toHaveBeenCalledOnce()
  })

  it('does nothing while disabled', () => {
    const release = vi.fn()
    renderHook(() => useHiddenRelease({ enabled: false, afterMs: 1000, release }))
    show('hidden')
    act(() => { vi.advanceTimersByTime(5000) })
    expect(release).not.toHaveBeenCalled()
  })
})
