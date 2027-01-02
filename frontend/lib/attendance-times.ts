/**
 * A person's stints at an Ereignis as one list – what the Appell's sheet edits
 * (`components/attendance/stints-sheet.tsx`) and its store writes (`lib/appell-store.ts`).
 */

import type { ApiAttendanceRecord, ApiAttendanceTimes, ApiPersonnelListItem } from '@/lib/api-client'

/** Every stint, oldest first, the current one last. Empty for somebody who never came. */
export function attendanceTimes(
  person: Pick<ApiPersonnelListItem, 'checked_in_at' | 'checked_out_at' | 'earlier_stints'>,
): ApiAttendanceTimes[] {
  if (!person.checked_in_at) return []
  return [...person.earlier_stints, { checked_in_at: person.checked_in_at, checked_out_at: person.checked_out_at ?? null }]
}

/** `person` with `stints` as its whole record: oldest first, only the last may be open. */
export function withStints<T extends Pick<ApiPersonnelListItem, 'checked_in' | 'checked_in_at' | 'checked_out_at' | 'earlier_stints'>>(
  person: T,
  stints: ApiAttendanceTimes[],
): T {
  const last = stints.at(-1)
  return {
    ...person,
    checked_in: !!last && last.checked_out_at === null,
    checked_in_at: last?.checked_in_at ?? null,
    checked_out_at: last?.checked_out_at ?? null,
    earlier_stints: stints
      .slice(0, -1)
      .map((stint) => ({ checked_in_at: stint.checked_in_at, checked_out_at: stint.checked_out_at ?? stint.checked_in_at })),
  }
}

type RecordFields = Pick<ApiPersonnelListItem, 'checked_in' | 'checked_in_at' | 'checked_out_at' | 'earlier_stints' | 'planned_from' | 'planned_until'>

/** The person's whole attendance record: the stints and the plan. The guard of every Appell write. */
export function recordOf(person: Omit<RecordFields, 'checked_in'>): ApiAttendanceRecord {
  return { stints: attendanceTimes(person), planned_from: person.planned_from ?? null, planned_until: person.planned_until ?? null }
}

/** `person` with `record` as its whole record. */
export function withRecord<T extends RecordFields>(person: T, record: ApiAttendanceRecord): T {
  return withStints({ ...person, planned_from: record.planned_from, planned_until: record.planned_until }, record.stints)
}

/** The same record: the stints instant for instant, and the plan. */
export function sameRecord(a: ApiAttendanceRecord, b: ApiAttendanceRecord): boolean {
  const at = (iso: string | null) => (iso === null ? null : new Date(iso).getTime())
  return sameStints(a.stints, b.stints) && at(a.planned_from) === at(b.planned_from) && at(a.planned_until) === at(b.planned_until)
}

/** The same stints, instant for instant. */
export function sameStints(a: ApiAttendanceTimes[], b: ApiAttendanceTimes[]): boolean {
  const at = (iso: string | null) => (iso === null ? null : new Date(iso).getTime())
  return (
    a.length === b.length &&
    a.every((stint, i) => at(stint.checked_in_at) === at(b[i].checked_in_at) && at(stint.checked_out_at) === at(b[i].checked_out_at))
  )
}

/** «2027-01-01T18:52» on the device's clock, '' for none: the minute an instant lies in. */
function toLocalInput(iso: string | null | undefined): string {
  const at = new Date(iso ?? Number.NaN)
  if (Number.isNaN(at.getTime())) return ''
  const two = (value: number) => String(value).padStart(2, '0')
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}T${two(at.getHours())}:${two(at.getMinutes())}`
}

/** A picked time has no seconds, so «18:42» can fall before a recorded 18:42:37 it follows. A time
 *  in the same minute as the one before it is moved onto that one. */
export function alignMinutes(stints: ApiAttendanceTimes[]): ApiAttendanceTimes[] {
  let before: string | null = null
  const align = (iso: string): string => {
    const at = before && new Date(iso) < new Date(before) && toLocalInput(iso) === toLocalInput(before) ? before : iso
    before = at
    return at
  }
  return stints.map(({ checked_in_at, checked_out_at }) => ({
    checked_in_at: align(checked_in_at),
    checked_out_at: checked_out_at == null ? null : align(checked_out_at),
  }))
}

/** What is wrong with the times (a key of `kanban.attendance.times`), or null. The server's rules: in
 *  order, only the last stint open, nothing in the future and – at an Ereignis that has ended
 *  (`eventEnd`) – nothing after its end: the hours stop there. */
export function timesProblem(stints: ApiAttendanceTimes[], now: number, eventEnd: string | null = null): 'order' | 'future' | 'afterEnd' | null {
  if (stints.slice(0, -1).some((stint) => stint.checked_out_at === null)) return 'order'
  const instants = stints
    .flatMap(({ checked_in_at, checked_out_at }) => (checked_out_at == null ? [checked_in_at] : [checked_in_at, checked_out_at]))
    .map((iso) => new Date(iso).getTime())
  if (instants.some((at, i) => i > 0 && at < instants[i - 1])) return 'order'
  if (instants.some((at) => at > now)) return 'future'
  return eventEnd !== null && instants.some((at) => at > new Date(eventEnd).getTime()) ? 'afterEnd' : null
}

/** Why one time for several people leaves a person out. `never`: no stay at this Ereignis.
 *  `earlier` / `left` / `came`: the time would overlap the stay before, lie after the stay's own
 *  end, or before its start – `stint` is the stay that stands in the way. */
export type LeftOut<T> =
  | { person: T; why: 'never' | 'unavailable' | 'future' | 'afterEnd' }
  | { person: T; why: 'earlier' | 'left' | 'came'; stint: ApiAttendanceTimes }

/**
 * One «Von» or «Bis» for several people: the time goes onto the LATEST stay of each. `take` is
 * who gets it, with their stints after it; `leftOut` who does not, and why. What is possible is
 * decided by `timesProblem`, the rule of the single editor.
 */
export function timeForSeveral<T extends Pick<ApiPersonnelListItem, 'status' | 'checked_in_at' | 'checked_out_at' | 'earlier_stints'>>(
  people: readonly T[],
  end: 'checked_in_at' | 'checked_out_at',
  iso: string,
  now: number,
  eventEnd: string | null = null,
): { take: { seen: T; stints: ApiAttendanceTimes[] }[]; leftOut: LeftOut<T>[] } {
  const take: { seen: T; stints: ApiAttendanceTimes[] }[] = []
  const leftOut: LeftOut<T>[] = []
  for (const person of people) {
    const before = attendanceTimes(person)
    const last = before.at(-1)
    if (person.status === 'unavailable') leftOut.push({ person, why: 'unavailable' })
    else if (!last) leftOut.push({ person, why: 'never' })
    else {
      const stints = alignMinutes([...before.slice(0, -1), { ...last, [end]: iso }])
      const problem = timesProblem(stints, now, eventEnd)
      const earlier = before.at(-2)
      if (!problem) take.push({ seen: person, stints })
      else if (problem !== 'order') leftOut.push({ person, why: problem })
      else if (end === 'checked_out_at') leftOut.push({ person, why: 'came', stint: last })
      else if (earlier && new Date(iso) < new Date(earlier.checked_out_at ?? iso)) leftOut.push({ person, why: 'earlier', stint: earlier })
      else leftOut.push({ person, why: 'left', stint: last })
    }
  }
  return { take, leftOut }
}
