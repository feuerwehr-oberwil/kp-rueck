import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createSendId } from '@/lib/send-id'

describe('createSendId', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    sessionStorage.clear()
  })

  it('keeps the id of an unanswered send while another one goes out and is answered', () => {
    const sendId = createSendId('test')
    const first = sendId.for('A')
    const second = sendId.for('B')
    expect(second).not.toBe(first)
    sendId.done(second)
    expect(sendId.for('A')).toBe(first)
    sendId.done(first)
    expect(sendId.for('A')).not.toBe(first)
  })

  it('keeps it over a reload, and for ten minutes only', () => {
    const first = createSendId('test').for('A')
    expect(createSendId('test').for('A')).toBe(first)
    vi.advanceTimersByTime(11 * 60_000)
    expect(createSendId('test').for('A')).not.toBe(first)
  })
})
