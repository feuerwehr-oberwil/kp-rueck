import { describe, expect, it } from 'vitest'
import { alignMinutes, fromLocalInput, timesProblem, toLocalInput } from './attendance-times'

const iso = (local: string) => new Date(local).toISOString()
const now = new Date('2027-01-01T19:00').getTime()

describe('the times the Appell corrects', () => {
  it('the field holds the device’s clock and day; its old minute keeps the seconds', () => {
    const original = iso('2027-01-01T18:52:31')
    expect(toLocalInput(original)).toBe('2027-01-01T18:52')
    expect(fromLocalInput('2027-01-01T18:52', original)).toBe(original)
    expect(fromLocalInput('2027-01-01T06:30', original)).toBe(iso('2027-01-01T06:30'))
    expect(fromLocalInput('', original)).toBe('')
  })

  it('a typed minute never falls before the recorded seconds it follows', () => {
    const from = iso('2027-01-01T18:42:37')
    const typed = [{ checked_in_at: from, checked_out_at: iso('2027-01-01T18:42') }]
    expect(alignMinutes(typed)).toEqual([{ checked_in_at: from, checked_out_at: from }])
    const earlier = [{ checked_in_at: from, checked_out_at: iso('2027-01-01T18:41') }]
    expect(alignMinutes(earlier)).toEqual(earlier)
  })

  it('names what is wrong', () => {
    const stint = (from: string, to: string | null) => ({ checked_in_at: from && iso(from), checked_out_at: to && iso(to) })
    expect(timesProblem([stint('2027-01-01T06:30', '2027-01-01T12:00'), stint('2027-01-01T13:00', null)], now)).toBeNull()
    expect(timesProblem([stint('', null)], now)).toBe('missing')
    expect(timesProblem([{ checked_in_at: iso('2027-01-01T06:30'), checked_out_at: '' }], now)).toBe('missing')
    expect(timesProblem([stint('2027-01-01T12:00', '2027-01-01T06:30')], now)).toBe('order')
    expect(timesProblem([stint('2027-01-01T06:30', '2027-01-01T13:30'), stint('2027-01-01T13:00', null)], now)).toBe('order')
    expect(timesProblem([stint('2027-01-01T20:00', null)], now)).toBe('future')
  })
})
