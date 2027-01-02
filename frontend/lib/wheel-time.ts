/**
 * The maths of the time wheel (`components/ui/wheel-picker.tsx`): wall-clock values and instants,
 * the typed «23:39», and the days a wheel offers.
 */

/** What the wheels hold: a day and a clock on this device. Month 1–12. */
export interface WheelValue {
  y: number
  mo: number
  d: number
  h: number
  mi: number
}

export const wheelValueOf = (at: Date): WheelValue => ({
  y: at.getFullYear(),
  mo: at.getMonth() + 1,
  d: at.getDate(),
  h: at.getHours(),
  mi: at.getMinutes(),
})

/** The instant the wheels name, or null for a clock the spring change skips (02:30 does not exist). */
export function wallInstant(value: WheelValue): Date | null {
  const at = new Date(value.y, value.mo - 1, value.d, value.h, value.mi, 0, 0)
  return at.getHours() === value.h && at.getMinutes() === value.mi ? at : null
}

/** The picked instant as ISO. A pick that reads the same day and clock as `original` is
 *  `original`: an «OK» on an unchanged wheel keeps the recorded seconds, and in the hour the
 *  autumn change repeats it keeps the instant (the wheels cannot tell the two 02:30 apart). */
export function pickedIso(picked: Date, original: string | null | undefined): string {
  const before = original ? new Date(original) : null
  if (original && before && !Number.isNaN(before.getTime()) && Object.entries(wheelValueOf(before)).join() === Object.entries(wheelValueOf(picked)).join()) {
    return original
  }
  return picked.toISOString()
}

/** The digits typed so far with their colon: «2339» reads «23:39». Three digits wait without
 *  one: «705» is 7:05. A deletion is left alone, so the colon can be removed again. */
export function autoColon(previous: string, next: string): string {
  if (next.length < previous.length) return next
  const digits = next.replace(/\D/g, '').slice(0, 4)
  if (next.includes(':') && !/^\d{3,}$/.test(next)) return next.slice(0, 5)
  return digits.length <= 3 ? digits : `${digits.slice(0, 2)}:${digits.slice(2)}`
}

/** «23:39», «7:05» or «2339» as [hour, minute]; null for anything that is not a clock. */
export function parseTypedTime(text: string): [number, number] | null {
  const match = /^(\d{1,2}):?(\d{2})$/.exec(text.trim())
  if (!match) return null
  const hour = Number(match[1])
  const minute = Number(match[2])
  return hour <= 23 && minute <= 59 ? [hour, minute] : null
}

const midnight = (at: Date) => new Date(at.getFullYear(), at.getMonth(), at.getDate())

/** Every calendar day from `from` to `to`, both included, oldest first – at most `limit`, the
 *  newest ones. The day wheel of an Ereignis: its own days, never a calendar. */
export function daysBetween(from: Date, to: Date, limit = 60): Date[] {
  const days: Date[] = []
  const end = midnight(to).getTime()
  for (let day = midnight(from); day.getTime() <= end; day = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1)) {
    days.push(day)
  }
  return days.length > 0 ? days.slice(-limit) : [midnight(to)]
}

/** `days` with the day of `at` in it, in order and without doubles: the wheel always opens on a
 *  day it shows. */
export function withDayOf(days: readonly Date[], at: Date): Date[] {
  const byTime = new Map([...days, at].map((day) => [midnight(day).getTime(), midnight(day)]))
  return [...byTime.values()].sort((a, b) => a.getTime() - b.getTime())
}
