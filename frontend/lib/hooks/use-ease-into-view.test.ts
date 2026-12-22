import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useEaseIntoView } from './use-ease-into-view'

function fakeMap(onScreen: boolean) {
  return { getBounds: () => ({ contains: () => onScreen }), easeTo: vi.fn() }
}

describe('a picked point comes into view', () => {
  it('eases to an off-screen pick once, not again when the same pick refetches', () => {
    const map = fakeMap(false)
    const { rerender } = renderHook(({ point }) => useEaseIntoView(map, 'a', point), {
      initialProps: { point: [7.6, 47.5] as [number, number] },
    })
    expect(map.easeTo).toHaveBeenCalledExactlyOnceWith({ center: [7.6, 47.5] })
    rerender({ point: [7.6, 47.5] })
    expect(map.easeTo).toHaveBeenCalledOnce()
  })

  it('leaves the map alone for an on-screen pick or no pick', () => {
    const map = fakeMap(true)
    const { rerender } = renderHook(({ pickId }) => useEaseIntoView(map, pickId, [7.6, 47.5]), {
      initialProps: { pickId: null as string | null },
    })
    rerender({ pickId: 'a' })
    expect(map.easeTo).not.toHaveBeenCalled()
  })
})
