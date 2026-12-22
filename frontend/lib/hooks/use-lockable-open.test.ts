import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { useLockableOpen } from './use-lockable-open'

describe('useLockableOpen', () => {
  it('opens and closes while unlocked', () => {
    const { result } = renderHook(() => useLockableOpen(false))
    act(() => result.current[1](true))
    expect(result.current[0]).toBe(true)
    act(() => result.current[1]((open) => !open))
    expect(result.current[0]).toBe(false)
  })

  it('refuses to open while locked', () => {
    const { result } = renderHook(() => useLockableOpen(true))
    act(() => result.current[1](true))
    expect(result.current[0]).toBe(false)
  })

  it('keeps a form that was open when the lock came, and still closes it', () => {
    const { result, rerender } = renderHook(({ locked }) => useLockableOpen(locked), { initialProps: { locked: false } })
    act(() => result.current[1](true))
    rerender({ locked: true })
    expect(result.current[0]).toBe(true)
    act(() => result.current[1](false))
    expect(result.current[0]).toBe(false)
  })
})
