import { describe, expect, it } from 'vitest'
import { applyTimeEdit } from '@/lib/field-time'

// Local-time constructors on purpose: the rule is about the operator's wall clock.
const at = (day: number, hours: number, minutes: number) => new Date(2026, 6, day, hours, minutes)

describe('applyTimeEdit – the day an HH:MM edit lands on', () => {
  it('carries a correction across midnight to the nearest day, in both directions', () => {
    expect(applyTimeEdit(at(11, 23, 58), '00:03')).toEqual(at(12, 0, 3))
    expect(applyTimeEdit(at(12, 0, 3), '23:58')).toEqual(at(11, 23, 58))
  })

  it('keeps a report on its own day when the correction is made after midnight', () => {
    // 23:14 corrected at 00:20: yesterday's report stays yesterday's.
    expect(applyTimeEdit(at(11, 23, 14), '23:10', at(12, 0, 20))).toEqual(at(11, 23, 10))
  })

  it('reads a clock without an old timestamp against now, and refuses what is not a clock', () => {
    expect(applyTimeEdit(null, '23:50', at(12, 0, 20))).toEqual(at(11, 23, 50))
    expect(applyTimeEdit(at(11, 23, 14), '')).toBeNull()
    expect(applyTimeEdit(at(11, 23, 14), '24:00')).toBeNull()
  })
})
