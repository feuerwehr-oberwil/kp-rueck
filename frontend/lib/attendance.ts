/**
 * The Appell's record of one person, as pure functions: what a row is (`attendanceState`), what
 * it says (`attendanceFacts`), the header's numbers and the list's order.
 *
 * Shape decisions worth not re-deriving:
 *
 * - **Three states.** `nicht anwesend → anwesend → gegangen → anwesend`. «Gegangen» is a
 *   statement, not an absence – somebody who went home at 20:40 is not somebody who never came,
 *   and the Ereignis report reads the difference.
 * - **Every «von – bis» counts.** Somebody who came back keeps the stints that ended: the hours on
 *   the Ereignis report are the sum of all of them.
 * - **Alphabetical and stable** (`sortByName`, the order of `/check-in` and the `/feld` picker
 *   too). A roll-call is read off a list; checked-in-first would reorder it under the operator's
 *   finger as they tick.
 * - **The plan is part of the row's one time line, not a fourth state**: «18:47 – 22:00» for
 *   somebody here with a plan, «seit 18:52» without, «ab 20:00» for somebody not here yet,
 *   «gegangen 19:20» for somebody who went home.
 */

import type { ApiPersonnelListItem } from '@/lib/api-client'
import { formatTime } from '@/lib/format-time'

/** What a row shows. Derived, never stored — the two timestamps already say it. */
export type AttendanceState = 'absent' | 'present' | 'left'

export function attendanceState(person: ApiPersonnelListItem): AttendanceState {
  if (person.checked_in) return 'present'
  // Only somebody who actually left has a departure stamp. No row at all, or a row
  // without one, is "never came" — which the Ereignis report must not confuse with
  // "went home".
  return person.checked_out_at ? 'left' : 'absent'
}

/**
 * The header's three numbers: `{present} anwesend · {left} gegangen · {total} Mannschaft`.
 * `total` is the whole roster the roll-call offers, unavailable people included — they are
 * still Mannschaft, they are just not available tonight.
 */
export function summarizeAttendance(people: ApiPersonnelListItem[]): {
  present: number
  left: number
  total: number
} {
  let present = 0
  let left = 0
  for (const person of people) {
    const state = attendanceState(person)
    if (state === 'present') present += 1
    else if (state === 'left') left += 1
  }
  return { present, left, total: people.length }
}

/** One fact a row states besides the name. Times are already «17:22» clock strings.
 *  `stay` = here, with a plan: «18:47 – 22:00» (in since – planned until). */
export type AttendanceFact =
  | { kind: 'unavailable' }
  | { kind: 'since'; time: string }
  | { kind: 'stay'; from: string | null; until: string }
  | { kind: 'from'; time: string }
  | { kind: 'left'; time: string }
  | { kind: 'assigned'; where: string }
  | { kind: 'earlier'; spans: string[] }

/**
 * What a row says about a person, in reading order – the phone's second line
 * («seit 17:22 · zugewiesen: 14 · Talstrasse 25») and the desktop row's chip + time.
 * Present: `stay` with a plan, else `since`; not here yet: `from` with a plan, else nothing
 * (the open circle already says it); went home: `left`. `assignedAt` counts only while the
 * person is in – somebody who went home is not «zugewiesen» here. Somebody who came back
 * starts with `earlier`: the ended stints, «18:47–20:40», oldest first.
 */
export function attendanceFacts(person: ApiPersonnelListItem, assignedAt: string | null): AttendanceFact[] {
  if (person.status === 'unavailable') return [{ kind: 'unavailable' }]
  const spans = person.earlier_stints.map(
    (stint) => `${formatTime(stint.checked_in_at)}–${formatTime(stint.checked_out_at)}`,
  )
  const earlier: AttendanceFact[] = spans.length > 0 ? [{ kind: 'earlier', spans }] : []
  return [...earlier, ...currentFacts(person, assignedAt)]
}

/** The current stint and the plan: what `attendanceFacts` says after the earlier stints. */
function currentFacts(person: ApiPersonnelListItem, assignedAt: string | null): AttendanceFact[] {
  const state = attendanceState(person)
  if (state === 'present') {
    const since = formatTime(person.checked_in_at) || null
    const until = formatTime(person.planned_until) || null
    const facts: AttendanceFact[] = until
      ? [{ kind: 'stay', from: since, until }]
      : since
        ? [{ kind: 'since', time: since }]
        : []
    if (assignedAt) facts.push({ kind: 'assigned', where: assignedAt })
    return facts
  }
  if (state === 'left') {
    const time = formatTime(person.checked_out_at)
    return time ? [{ kind: 'left', time }] : []
  }
  const from = formatTime(person.planned_from)
  return from ? [{ kind: 'from', time: from }] : []
}
