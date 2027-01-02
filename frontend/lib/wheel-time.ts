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

const HOUR_MS = 3_600_000

/** The instant the wheels name – the same rule as KP Front's `wallInstant`. Null for a clock the
 *  spring change skips (02:30 does not exist). The autumn change shows 02:30 twice: `prefer`, the
 *  time the wheel opened on, keeps its own hour, else it is the first. */
export function wallInstant(value: WheelValue, prefer?: Date): Date | null {
  const guess = new Date(value.y, value.mo - 1, value.d, value.h, value.mi, 0, 0).getTime()
  const hits = [-HOUR_MS, 0, HOUR_MS]
    .map((shift) => new Date(guess + shift))
    .map((at) => ({ at, shows: wheelValueOf(at) }))
    .filter(({ shows }) => shows.y === value.y && shows.mo === value.mo && shows.d === value.d && shows.h === value.h && shows.mi === value.mi)
    .map(({ at }) => at)
  return hits.find((at) => prefer && at.getTimezoneOffset() === prefer.getTimezoneOffset()) ?? hits[0] ?? null
}

/** The picked instant as ISO. The minute `original` already lies in is `original`: an «OK» on an
 *  unchanged wheel keeps the recorded seconds. */
export function pickedIso(picked: Date, original: string | null | undefined): string {
  const before = original ? new Date(original) : null
  if (original && before && !Number.isNaN(before.getTime()) && Math.floor(before.getTime() / 60_000) === Math.floor(picked.getTime() / 60_000)) {
    return original
  }
  return picked.toISOString()
}

/**
 * A typed clock is HH:MM, in every field a time is typed into – the same rule as KP Front's
 * `typedTime.ts`. The field keeps the phone's digit pad, which has no colon key, so the colon
 * comes by itself; what is saved is what stood in the field. Hours need two digits: «0930»,
 * never «930».
 *
 * What the field shows after a keystroke: the colon stands after the second digit («2», «3» →
 * «23:»; a pasted «2353» or «23.53» → «23:53»). Backspace over the colon takes the hour's last
 * digit with it («23:» → «2»), or the colon would come straight back.
 */
export function autoColon(previous: string, next: string): string {
  let digits = next.replace(/\D/g, '').slice(0, 4)
  if (next.length < previous.length && previous.endsWith(':') && !next.includes(':')) digits = digits.slice(0, -1)
  return digits.length < 2 ? digits : `${digits.slice(0, 2)}:${digits.slice(2)}`
}

/** «23:39» as [hour, minute]; null while it is still typed («23:3») or out of range («24:00»). */
export function parseTypedTime(text: string): [number, number] | null {
  const match = /^(\d{2}):(\d{2})$/.exec(text.trim())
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
