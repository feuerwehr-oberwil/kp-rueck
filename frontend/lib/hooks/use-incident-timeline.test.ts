import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

import { queryWrapper } from '@/test-utils/query-wrapper'

const getIncidentTimeline = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api-client', () => ({ apiClient: { getIncidentTimeline } }))

import { useIncidentTimeline } from './use-incident-timeline'

it('two retry buttons on one screen send one read, and a reload after a change sends its own', async () => {
  getIncidentTimeline.mockResolvedValueOnce({ events: [] })
  const { result } = renderHook(() => useIncidentTimeline('a', true), { wrapper: queryWrapper() })
  await waitFor(() => expect(result.current.events).toEqual([]))

  getIncidentTimeline.mockImplementation(() => new Promise(() => {}))
  act(() => void result.current.retry())
  act(() => void result.current.retry())
  expect(getIncidentTimeline).toHaveBeenCalledTimes(2)

  act(() => void result.current.reload())
  await waitFor(() => expect(getIncidentTimeline).toHaveBeenCalledTimes(3))
})
