import { describe, expect, it } from 'vitest'
import type { ApiDiveraPollingStatus } from '@/lib/api/types'
import { diveraPollState } from '@/lib/divera-poll-state'

const NOW = Date.parse('2026-12-12T02:20:00Z')
const status = (over: Partial<ApiDiveraPollingStatus> = {}): ApiDiveraPollingStatus => ({
  configured: true,
  polling: true,
  last_poll: '2026-12-12T02:19:40Z',
  poll_count: 40,
  error_count: 0,
  consecutive_failures: 0,
  interval_seconds: 30,
  ...over,
})

describe('diveraPollState', () => {
  it('is green only while polls go through', () => {
    expect(diveraPollState(status(), NOW)).toEqual({ kind: 'ok' })
    // One failed poll is a blip, not yet «gestört».
    expect(diveraPollState(status({ consecutive_failures: 1, error_count: 1 }), NOW)).toEqual({ kind: 'ok' })
  })

  it('says «gestört» with the last success once two polls in a row failed – a refused key counts', () => {
    expect(diveraPollState(status({ consecutive_failures: 2, error_count: 2 }), NOW)).toEqual({
      kind: 'broken',
      lastSuccess: '2026-12-12T02:19:40Z',
    })
  })

  it('says «gestört» when no success came for the interval plus two missed ones', () => {
    const at = (ago: number) => new Date(NOW - ago * 1000).toISOString()
    expect(diveraPollState(status({ last_poll: at(90) }), NOW).kind).toBe('ok')
    expect(diveraPollState(status({ last_poll: at(91) }), NOW)).toEqual({ kind: 'broken', lastSuccess: at(91) })
  })

  it('says «gestört» when a loop that ran has stopped, «noch kein Abruf» when none ever ran', () => {
    expect(diveraPollState(status({ polling: false }), NOW).kind).toBe('broken')
    // Startup, and a standby or demo that never polls.
    const never = { polling: false, last_poll: null, poll_count: 0, error_count: 0 }
    expect(diveraPollState(status(never), NOW)).toEqual({ kind: 'waiting' })
    expect(diveraPollState(status({ ...never, polling: true }), NOW)).toEqual({ kind: 'waiting' })
    expect(diveraPollState(status({ ...never, polling: true, consecutive_failures: 2, error_count: 2 }), NOW)).toEqual({
      kind: 'broken',
      lastSuccess: null,
    })
  })

  it('is off without an access key', () => {
    expect(diveraPollState(status({ configured: false }), NOW)).toEqual({ kind: 'off' })
  })
})
