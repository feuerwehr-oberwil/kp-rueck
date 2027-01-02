import { describe, expect, it } from 'vitest'
import { autoColon, daysBetween, parseTypedTime, pickedIso, wallInstant, withDayOf } from './wheel-time'

describe('the time wheel', () => {
  it('reads a typed clock, with or without its colon, and nothing else', () => {
    expect(parseTypedTime('23:39')).toEqual([23, 39])
    expect(parseTypedTime('705')).toEqual([7, 5])
    expect(parseTypedTime('24:00')).toBeNull()
    expect(parseTypedTime('7')).toBeNull()
    // Three digits wait without a colon: «705» is a whole time.
    expect(autoColon('70', '705')).toBe('705')
    expect(parseTypedTime(autoColon('70', '705'))).toEqual([7, 5])
    expect(autoColon('233', '2339')).toBe('23:39')
    // A deletion is left alone: the colon can go again.
    expect(autoColon('23:3', '23:')).toBe('23:')
  })

  it('an OK on the minute the record already lies in keeps its seconds', () => {
    const original = new Date(2027, 0, 1, 18, 52, 31).toISOString()
    expect(pickedIso(new Date(2027, 0, 1, 18, 52), original)).toBe(original)
    expect(pickedIso(new Date(2027, 0, 1, 18, 53), original)).toBe(new Date(2027, 0, 1, 18, 53).toISOString())
    expect(pickedIso(new Date(2027, 0, 1, 18, 53), null)).toBe(new Date(2027, 0, 1, 18, 53).toISOString())
  })

  it('an OK on an unchanged wheel keeps the instant in the hour the autumn change repeats', () => {
    const zone = process.env.TZ
    process.env.TZ = 'Europe/Zurich'
    try {
      // The second 02:30 of that night. The wheels read 02:30, which alone names the first.
      const original = '2026-10-25T01:30:31.000Z'
      const shown = new Date(original)
      const picked = new Date(shown.getFullYear(), shown.getMonth(), shown.getDate(), shown.getHours(), shown.getMinutes())
      expect(picked.toISOString()).toBe('2026-10-25T00:30:00.000Z')
      expect(pickedIso(picked, original)).toBe(original)
    } finally {
      process.env.TZ = zone
    }
  })

  it('offers the days of the Ereignis, and always the day it opens on', () => {
    const days = daysBetween(new Date(2026, 11, 30, 22, 10), new Date(2027, 0, 1, 3, 0))
    expect(days.map((day) => day.getDate())).toEqual([30, 31, 1])
    expect(withDayOf(days, new Date(2026, 11, 29, 9, 0)).map((day) => day.getDate())).toEqual([29, 30, 31, 1])
    expect(withDayOf(days, new Date(2026, 11, 31, 9, 0))).toHaveLength(3)
  })

  it('names the instant on this device’s clock', () => {
    expect(wallInstant({ y: 2027, mo: 1, d: 1, h: 18, mi: 52 })).toEqual(new Date(2027, 0, 1, 18, 52))
  })
})
