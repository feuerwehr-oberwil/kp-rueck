/**
 * The maths of the Appell's pencil (`components/attendance/attendance-times.tsx`): a person's
 * stints as one list, and a `datetime-local` value to an instant and back.
 */

import type { ApiAttendanceTimes, ApiPersonnelListItem } from '@/lib/api-client'

const MINUTE_MS = 60_000

/** Every stint, oldest first, the current one last. Empty for somebody who never came. */
export function attendanceTimes(
  person: Pick<ApiPersonnelListItem, 'checked_in_at' | 'checked_out_at' | 'earlier_stints'>,
): ApiAttendanceTimes[] {
  if (!person.checked_in_at) return []
  return [...person.earlier_stints, { checked_in_at: person.checked_in_at, checked_out_at: person.checked_out_at ?? null }]
}

/** «2027-01-01T18:52» on the device's clock, '' for none. */
export function toLocalInput(iso: string | null | undefined): string {
  const at = new Date(iso ?? Number.NaN)
  if (Number.isNaN(at.getTime())) return ''
  const two = (value: number) => String(value).padStart(2, '0')
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}T${two(at.getHours())}:${two(at.getMinutes())}`
}

/** The typed value as ISO, '' while the field is incomplete. The field has no seconds: the minute
 *  of `original` is `original`, so a field typed back to its old time changes nothing. */
export function fromLocalInput(value: string, original: string | null | undefined): string {
  if (original && value === toLocalInput(original)) return original
  const at = new Date(value)
  return Number.isNaN(at.getTime()) ? '' : at.toISOString()
}

/** What is wrong with the times (a key of `kanban.attendance.times`), or null. The server's rules. */
export function timesProblem(stints: ApiAttendanceTimes[], now: number): 'missing' | 'order' | 'future' | null {
  const given = stints.flatMap(({ checked_in_at, checked_out_at }) =>
    checked_out_at == null ? [checked_in_at] : [checked_in_at, checked_out_at],
  )
  if (given.includes('')) return 'missing'
  const instants = given.map((iso) => new Date(iso).getTime())
  if (instants.some((at, i) => i > 0 && at < instants[i - 1])) return 'order'
  return instants.some((at) => at > now + MINUTE_MS) ? 'future' : null
}
