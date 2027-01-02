import { describe, expect, it } from 'vitest'
import { autoColon, daysBetween, parseTypedTime, pickedIso, wallInstant, withDayOf } from './wheel-time'

describe('the time wheel', () => {
  it('a typed clock is HH:MM and nothing else', () => {
    expect(parseTypedTime('23:39')).toEqual([23, 39])
    expect(parseTypedTime('09:30')).toEqual([9, 30])
    for (const noTime of ['705', '7:05', '2339', '23:3', '24:00', '23:60', '7']) expect(parseTypedTime(noTime)).toBeNull()
  })

  it('the colon comes by itself after the second digit, and goes with the digit before it', () => {
    expect(autoColon('', '2')).toBe('2')
    expect(autoColon('2', '23')).toBe('23:')
    expect(autoColon('23:', '23:5')).toBe('23:5')
    expect(autoColon('23:5', '23:53')).toBe('23:53')
    // Pasted whole, with or without a separator.
    expect(autoColon('', '2353')).toBe('23:53')
    expect(autoColon('', '23.53')).toBe('23:53')
    // Backspace over the colon takes the hour's last digit with it.
    expect(autoColon('23:', '23')).toBe('2')
    expect(autoColon('23:5', '23:')).toBe('23:')
    // Three digits are an hour and half a minute, not «7:05».
    expect(autoColon('70:', '70:5')).toBe('70:5')
    expect(parseTypedTime('70:5')).toBeNull()
  })

  it('an OK on the minute the record already lies in keeps its seconds', () => {
    const original = new Date(2027, 0, 1, 18, 52, 31).toISOString()
    expect(pickedIso(new Date(2027, 0, 1, 18, 52), original)).toBe(original)
    expect(pickedIso(new Date(2027, 0, 1, 18, 53), original)).toBe(new Date(2027, 0, 1, 18, 53).toISOString())
    expect(pickedIso(new Date(2027, 0, 1, 18, 53), null)).toBe(new Date(2027, 0, 1, 18, 53).toISOString())
  })

  it('a wall time keeps the hour it was opened on where the autumn change repeats it; one the spring change skips has no instant', () => {
    const zone = process.env.TZ
    process.env.TZ = 'Europe/Zurich'
    try {
      const first = '2026-10-25T00:15:00.000Z'
      const second = '2026-10-25T01:15:00.000Z'
      const v = { y: 2026, mo: 10, d: 25, h: 2, mi: 15 }
      expect(wallInstant(v, new Date(second))?.toISOString()).toBe(second)
      expect(wallInstant(v, new Date(first))?.toISOString()).toBe(first)
      expect(wallInstant(v)?.toISOString()).toBe(first)
      expect(wallInstant({ y: 2026, mo: 3, d: 29, h: 2, mi: 15 })).toBeNull()
      expect(wallInstant({ y: 2026, mo: 3, d: 29, h: 3, mi: 15 })?.toISOString()).toBe('2026-03-29T01:15:00.000Z')

      // The second 02:30, opened and corrected to 02:35: still in the second hour. Unchanged,
      // it keeps its seconds.
      const original = '2026-10-25T01:30:31.000Z'
      const opened = new Date(original)
      expect(wallInstant({ ...v, mi: 35 }, opened)?.toISOString()).toBe('2026-10-25T01:35:00.000Z')
      const same = wallInstant({ ...v, mi: 30 }, opened)
      expect(same && pickedIso(same, original)).toBe(original)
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
