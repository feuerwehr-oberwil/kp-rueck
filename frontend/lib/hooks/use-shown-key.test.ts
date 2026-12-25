import { useLayoutEffect } from 'react'
import { renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { useShownKey } from './use-shown-key'

it('follows the key, and is empty once the component is gone', () => {
  const initialProps: { key: string | null } = { key: 'op-4' }
  const { result, rerender, unmount } = renderHook(({ key }) => useShownKey(key), { initialProps })
  const shown = result.current
  expect(shown.current).toBe('op-4')
  rerender({ key: null })
  expect(shown.current).toBeNull()
  rerender({ key: 'op-5' })
  expect(shown.current).toBe('op-5')
  unmount()
  expect(shown.current).toBeNull()
})

it('knows the new key as soon as it is on the screen', () => {
  const seen: Array<string | null> = []
  const initialProps: { key: string | null } = { key: 'op-4' }
  const { rerender } = renderHook(({ key }) => {
    const shown = useShownKey(key)
    useLayoutEffect(() => { seen.push(shown.current) })
  }, { initialProps })
  rerender({ key: null })
  expect(seen).toEqual(['op-4', null])
})
