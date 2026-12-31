import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

import { useFeldPlaces } from './use-feld-places'

it("a late answer of the last person's Meldung leaves the next person's page alone", async () => {
  const onMessageSent = vi.fn()
  let answer: () => void = () => {}
  const { result, rerender } = renderHook(
    ({ personnelId }) => useFeldPlaces({ personnelId, token: `token-${personnelId}`, onReported: vi.fn(), onMessageSent }),
    { initialProps: { personnelId: 'p-1' } },
  )
  act(() => {
    void result.current.at('inc-1').send('message', 'Pumpe', 'Hauptstrasse 1', () => new Promise<void>(resolve => { answer = resolve }))
  })
  expect(result.current.unsent).toHaveLength(1)

  rerender({ personnelId: 'p-2' })
  expect(result.current.unsent).toHaveLength(0)
  await act(async () => answer())
  expect(onMessageSent).not.toHaveBeenCalled()
})

it('a retry goes out with the token of now', async () => {
  const seen: string[] = []
  const { result, rerender } = renderHook(
    ({ token }) => useFeldPlaces({ personnelId: 'p-1', token, onReported: vi.fn(), onMessageSent: vi.fn() }),
    { initialProps: { token: 'old' } },
  )
  await act(() => result.current.at('inc-1').send('message', 'Pumpe', '', async token => {
    seen.push(token)
    if (token === 'old') throw new Error('offline')
  }))
  rerender({ token: 'new' })
  await act(async () => result.current.unsent[0].retry())
  expect(seen).toEqual(['old', 'new'])
})
