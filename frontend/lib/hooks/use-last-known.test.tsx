import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'

import { isBoolean } from '@/lib/utils/safe-storage'
import { useLastKnown } from './use-last-known'

const KEY = 'kp-test-last'
const read = (known: boolean | undefined) => renderHook(({ value }) => useLastKnown(KEY, value, isBoolean), { initialProps: { value: known } })

beforeEach(() => localStorage.clear())

describe('useLastKnown', () => {
  it('gives the last visit’s answer while this one is out, then the live one', () => {
    read(true)
    const next = read(undefined)
    expect(next.result.current).toBe(true)

    next.rerender({ value: false })
    expect(next.result.current).toBe(false)
    expect(localStorage.getItem(KEY)).toBe('false')
  })

  it('knows nothing on a first visit, nor from a stored value of another shape', () => {
    expect(read(undefined).result.current).toBeUndefined()
    localStorage.setItem(KEY, '"yes"')
    expect(read(undefined).result.current).toBeUndefined()
  })
})
