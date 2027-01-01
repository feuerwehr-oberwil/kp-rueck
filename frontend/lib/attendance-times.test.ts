import { describe, expect, it } from 'vitest'
import { alignMinutes, attendanceTimes, sameStints, timesProblem, withStints } from './attendance-times'

const iso = (local: string) => new Date(local).toISOString()
const now = new Date('2027-01-01T19:00').getTime()

describe('the times the Appell corrects', () => {
  it('a person with a record of stints: only the last one may be open', () => {
    const person = { checked_in: false, checked_in_at: null, checked_out_at: null, earlier_stints: [] }
    const earlier = { checked_in_at: iso('2027-01-01T06:30'), checked_out_at: iso('2027-01-01T12:00') }
    const open = { checked_in_at: iso('2027-01-01T13:00'), checked_out_at: null }
    const here = withStints(person, [earlier, open])
    expect(here).toEqual({ checked_in: true, checked_in_at: open.checked_in_at, checked_out_at: null, earlier_stints: [earlier] })
    expect(attendanceTimes(here)).toEqual([earlier, open])
    expect(withStints(here, [])).toEqual(person)
    // The same instant written another way is the same stint.
    expect(sameStints([open], [{ ...open, checked_in_at: open.checked_in_at.replace('Z', '+00:00') }])).toBe(true)
    expect(sameStints([open], [earlier])).toBe(false)
  })

  it('a typed minute never falls before the recorded seconds it follows', () => {
    const from = iso('2027-01-01T18:42:37')
    const typed = [{ checked_in_at: from, checked_out_at: iso('2027-01-01T18:42') }]
    expect(alignMinutes(typed)).toEqual([{ checked_in_at: from, checked_out_at: from }])
    const earlier = [{ checked_in_at: from, checked_out_at: iso('2027-01-01T18:41') }]
    expect(alignMinutes(earlier)).toEqual(earlier)
  })

  it('names what is wrong', () => {
    const stint = (from: string, to: string | null) => ({ checked_in_at: iso(from), checked_out_at: to && iso(to) })
    expect(timesProblem([stint('2027-01-01T06:30', '2027-01-01T12:00'), stint('2027-01-01T13:00', null)], now)).toBeNull()
    expect(timesProblem([], now)).toBeNull()
    expect(timesProblem([stint('2027-01-01T06:30', null), stint('2027-01-01T13:00', null)], now)).toBe('order')
    expect(timesProblem([stint('2027-01-01T12:00', '2027-01-01T06:30')], now)).toBe('order')
    expect(timesProblem([stint('2027-01-01T06:30', '2027-01-01T13:30'), stint('2027-01-01T13:00', null)], now)).toBe('order')
    expect(timesProblem([stint('2027-01-01T20:00', null)], now)).toBe('future')
    // Ended at 18:00: a «Bis» of 18:30 would count half an hour nobody was on duty.
    const ended = iso('2027-01-01T18:00')
    expect(timesProblem([stint('2027-01-01T06:30', '2027-01-01T18:30')], now, ended)).toBe('afterEnd')
    expect(timesProblem([stint('2027-01-01T06:30', '2027-01-01T18:00')], now, ended)).toBeNull()
  })
})
