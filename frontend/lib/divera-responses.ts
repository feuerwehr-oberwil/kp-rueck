/**
 * «Anrückend» — what the Appell and the Personen-Leiste make of the Divera Rückmeldungen.
 *
 * Yes/no only (owner decision): the backend has classified every answer as «kommt» or «kommt
 * nicht» at poll time and dropped everything else — no answer times, estimates, status names
 * or notes. This only decides who is still worth showing on the board:
 *
 * - Anybody with an attendance record on this Ereignis drops out — checked in, or in and out
 *   again. The backend flags them (`attended`); the surface adds the ones it knows itself.
 *   A Divera answer never checks anybody in by itself (presence stays one explicit tap).
 * - «kommt nicht» is not shown at all: nobody acts on it. The roll-call still checks them in.
 * - Answers from Divera members nobody on the roster is linked to are only counted.
 */

import type { ApiDiveraResponsePerson, ApiDiveraResponsesSummary } from '@/lib/api/types'

export type IncomingPerson = ApiDiveraResponsePerson

export interface IncomingGroups {
  /** Coming, no attendance record yet — by name. */
  coming: IncomingPerson[]
  /** Answers no roster person is linked to — a count line, no names. */
  unmapped: number
}

/**
 * @param attendedIds personnel the surface knows to have an attendance record right now —
 *   on top of the backend's `attended`, which is only as fresh as the last read.
 * @param listedIds everybody the surface lists. For them `attendedIds` alone decides: the Appell
 *   knows when a check-in was taken back, and that person is «anrückend» again.
 */
export function groupIncoming(
  summary: ApiDiveraResponsesSummary | null,
  attendedIds: ReadonlySet<string>,
  listedIds?: ReadonlySet<string>,
): IncomingGroups {
  const groups: IncomingGroups = { coming: [], unmapped: 0 }
  if (!summary?.available) return groups
  groups.unmapped = summary.unmapped
  for (const person of summary.people) {
    const listed = listedIds?.has(person.personnel_id) ?? false
    if (attendedIds.has(person.personnel_id) || (person.attended && !listed)) continue
    if (person.kind === 'coming') groups.coming.push(person)
  }
  groups.coming.sort((a, b) => a.name.localeCompare(b.name))
  return groups
}

/** Whether the block exists at all: Divera configured AND something recent came from Divera. */
export function showsIncoming(summary: ApiDiveraResponsesSummary | null): summary is ApiDiveraResponsesSummary {
  return !!summary?.available
}
