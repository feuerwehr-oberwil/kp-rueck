import { describe, expect, it } from 'vitest'
import { alignMinutes, attendanceTimes, sameStints, timeForSeveral, timesProblem, withStints } from './attendance-times'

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

  it('one time for several people goes onto each latest stay, and says who is left out and why', () => {
    const day = (clock: string) => iso(`2027-01-01T${clock}`)
    const who = (name: string, stints: { checked_in_at: string; checked_out_at: string | null }[], status: 'available' | 'unavailable' = 'available') =>
      withStints({ name, status, checked_in: false, checked_in_at: null, checked_out_at: null, earlier_stints: [] }, stints)
    const open = { checked_in_at: day('18:04'), checked_out_at: null }
    const before = { checked_in_at: day('15:20'), checked_out_at: day('16:30') }
    const people = [
      who('here', [open]),
      who('was here before', [before, open]),
      who('never', []),
      who('gone', [{ checked_in_at: day('14:00'), checked_out_at: day('15:00') }]),
      who('sick', [open], 'unavailable'),
    ]
    const told = (result: ReturnType<typeof timeForSeveral<(typeof people)[number]>>) => ({
      take: result.take.map(({ seen, stints }) => [seen.name, stints.at(-1)]),
      leftOut: result.leftOut.map((out) => [out.person.name, out.why, 'stint' in out ? out.stint : null]),
    })

    // «Von 16:00»: the stay before still ran; somebody gone at 15:00 cannot start at 16:00.
    expect(told(timeForSeveral(people, 'checked_in_at', day('16:00'), now))).toEqual({
      take: [['here', { checked_in_at: day('16:00'), checked_out_at: null }]],
      leftOut: [
        ['was here before', 'earlier', before],
        ['never', 'never', null],
        ['gone', 'left', { checked_in_at: day('14:00'), checked_out_at: day('15:00') }],
        ['sick', 'unavailable', null],
      ],
    })
    // «Bis 17:00»: nobody who came at 18:04; the one who is gone gets the later end.
    expect(told(timeForSeveral(people, 'checked_out_at', day('17:00'), now))).toEqual({
      take: [['gone', { checked_in_at: day('14:00'), checked_out_at: day('17:00') }]],
      leftOut: [
        ['here', 'came', open],
        ['was here before', 'came', open],
        ['never', 'never', null],
        ['sick', 'unavailable', null],
      ],
    })
    // A time that has not come is nobody's.
    expect(timeForSeveral(people.slice(0, 1), 'checked_out_at', day('19:30'), now).leftOut[0].why).toBe('future')
  })
})
