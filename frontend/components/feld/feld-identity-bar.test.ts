import { describe, expect, it } from 'vitest'

import { formatEventDay } from '@/components/feld/feld-identity-bar'

describe('formatEventDay', () => {
  // Local midday: the same calendar day in any test machine's zone. (Midday UTC is not: it is
  // already Sunday east of UTC+12.)
  const saturday = new Date(2026, 10, 14, 12).toISOString()

  it('reads «Sa 14.11.» in German and drops the weekday dot in French', () => {
    expect(formatEventDay(saturday, 'de-CH')).toBe('Sa 14.11.')
    expect(formatEventDay(saturday, 'fr-CH')).toBe('sam 14.11')
  })

  it('says nothing when there is no date or it does not parse', () => {
    expect(formatEventDay(null, 'de-CH')).toBe('')
    expect(formatEventDay('gestern', 'de-CH')).toBe('')
  })
})
