import { useQuery } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

import { queryWrapper } from '@/test-utils/query-wrapper'

import { failedRead } from './failed-read'
import { queryKeys } from './keys'

it('a first read that failed stays failed while the next try is out, until one answers', async () => {
  let answer = (_: string) => {}
  const read = vi.fn()
    .mockRejectedValueOnce(new Error('502'))
    .mockImplementationOnce(() => new Promise<string>((resolve) => { answer = resolve }))
  const { result } = renderHook(() => useQuery({ queryKey: queryKeys.unsentOnDevice, queryFn: read, retry: false }), { wrapper: queryWrapper() })
  expect(failedRead(result.current)).toBe(false)
  await waitFor(() => expect(failedRead(result.current)).toBe(true))

  act(() => void result.current.refetch())
  await waitFor(() => expect(result.current.isFetching).toBe(true))
  expect(failedRead(result.current)).toBe(true)

  await act(async () => answer('da'))
  await waitFor(() => expect(failedRead(result.current)).toBe(false))
})
