import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { queryWrapper } from '@/test-utils/query-wrapper'

const generateCheckInLink = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api-client', () => ({ apiClient: { generateCheckInLink } }))

import { useCheckInLink } from './use-check-in-link'

const EMPTY: { status: 'available' | 'assigned' }[] = []
const render = (eventId: string) =>
  renderHook((props: Parameters<typeof useCheckInLink>[0]) => useCheckInLink(props), {
    wrapper: queryWrapper(),
    initialProps: { eventId, personnel: EMPTY, isLoading: false },
  })

beforeEach(() => {
  generateCheckInLink.mockReset().mockImplementation(async (id: string) => ({ link: `/check-in/${id}` }))
})

describe('useCheckInLink', () => {
  it('offers the link again when it did not come, and takes the offer away once it is there', async () => {
    generateCheckInLink.mockRejectedValueOnce(new Error('500'))
    const { result } = render('a')
    await waitFor(() => expect(result.current.retry).toBeDefined())
    expect(result.current.url).toBeNull()

    // The offer stays while the next try is out: its button is what shows that it runs.
    let answer = (_: { link: string }) => {}
    generateCheckInLink.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    act(() => void result.current.retry?.())
    await waitFor(() => expect(generateCheckInLink).toHaveBeenCalledTimes(2))
    expect(result.current.retry).toBeDefined()

    await act(async () => answer({ link: '/check-in/a' }))
    await waitFor(() => expect(result.current).toEqual({ url: expect.stringContaining('/check-in/a'), retry: undefined }))
  })

  it('never shows the link of the Ereignis that was open before', async () => {
    const { result, rerender } = render('a')
    await waitFor(() => expect(result.current.url).toContain('/check-in/a'))
    rerender({ eventId: 'b', personnel: EMPTY, isLoading: false })
    expect(result.current.url).toBeNull()
    await waitFor(() => expect(result.current.url).toContain('/check-in/b'))
  })

  it('drops the late answer for the Ereignis that was open before', async () => {
    let answerA = (_: { link: string }) => {}
    generateCheckInLink.mockImplementationOnce(() => new Promise((resolve) => { answerA = resolve }))
    const { result, rerender } = render('a')
    rerender({ eventId: 'b', personnel: EMPTY, isLoading: false })
    await waitFor(() => expect(result.current.url).toContain('/check-in/b'))
    await act(async () => answerA({ link: '/check-in/a' }))
    expect(result.current.url).toContain('/check-in/b')
    expect(generateCheckInLink).toHaveBeenCalledTimes(2)
  })

  it('keeps the link of the open Ereignis when the one visited in between answers late', async () => {
    const { result, rerender } = render('a')
    await waitFor(() => expect(result.current.url).toContain('/check-in/a'))
    let answerB = (_: { link: string }) => {}
    generateCheckInLink.mockImplementationOnce(() => new Promise((resolve) => { answerB = resolve }))
    rerender({ eventId: 'b', personnel: EMPTY, isLoading: false })
    rerender({ eventId: 'a', personnel: EMPTY, isLoading: false })
    await act(async () => answerB({ link: '/check-in/b' }))
    expect(result.current.url).toContain('/check-in/a')
    expect(generateCheckInLink).toHaveBeenCalledTimes(2)
  })

  it('asks once, not again with every new roster', async () => {
    generateCheckInLink.mockRejectedValue(new Error('500'))
    const { result, rerender } = render('a')
    rerender({ eventId: 'a', personnel: [], isLoading: false })
    await waitFor(() => expect(result.current.retry).toBeDefined())
    rerender({ eventId: 'a', personnel: [], isLoading: false })
    expect(generateCheckInLink).toHaveBeenCalledOnce()
  })

  it('fetches nothing while somebody is available', () => {
    renderHook(() => useCheckInLink({ eventId: 'a', personnel: [{ status: 'available' }], isLoading: false }), { wrapper: queryWrapper() })
    expect(generateCheckInLink).not.toHaveBeenCalled()
  })
})
