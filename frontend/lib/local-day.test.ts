import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localDay } from '@/lib/local-day'

describe('localDay – the day on the device, not the UTC day', () => {
  // The station's zone, whatever zone the tests run in (CI: UTC): after midnight the two days differ.
  beforeEach(() => {
    vi.stubEnv('TZ', 'Europe/Zurich')
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  it('is the new day in the first hours after midnight, in winter and in summer', () => {
    // 1 January, 00:30 in Zurich (UTC+1): UTC is still at 31 December.
    expect(localDay(new Date('2026-12-31T23:30:00Z'))).toBe('2027-01-01')
    // 1 July, 01:30 in Zurich (UTC+2).
    expect(localDay(new Date('2027-06-30T23:30:00Z'))).toBe('2027-07-01')
  })

  it('is today when it gets no date', () => {
    vi.useFakeTimers({ now: new Date('2026-12-31T23:30:00Z') })
    expect(localDay()).toBe('2027-01-01')
  })
})
