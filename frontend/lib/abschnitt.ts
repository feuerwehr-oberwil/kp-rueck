/**
 * Einsatzabschnitte on the board: the Abschnitte of an Ereignis are the labels its Einsätze
 * carry (`Operation.abschnitt`, free short text) – there is no list of its own. The board's
 * Abschnitt row (`components/board/abschnitt-filter-row.tsx`) counts them with
 * `abschnittCounts` and filters the columns with `matchesAbschnitt`.
 */

import type { Operation } from "@/lib/contexts/operations-context"

/** The backend's cap (`INCIDENT_ABSCHNITT_MAX` in `schemas/incidents.py`). */
export const ABSCHNITT_MAX = 40

/** What the board shows: every Abschnitt (`null`), the Einsätze without one (`WITHOUT`), or one label. */
export type AbschnittFilter = string | null
export const WITHOUT_ABSCHNITT = ""

export interface AbschnittCounts {
  /** One entry per label, in German alphabetical order («Dorf», «Nord», «Süd»). */
  labels: { label: string; count: number }[]
  /** Einsätze without a label. */
  without: number
}

const collator = new Intl.Collator("de-CH", { numeric: true, sensitivity: "base" })

/** The labels the given Einsätze carry, with how many carry each. */
export function abschnittCounts(operations: readonly Pick<Operation, "abschnitt">[]): AbschnittCounts {
  const counts = new Map<string, number>()
  let without = 0
  for (const { abschnitt } of operations) {
    if (abschnitt) counts.set(abschnitt, (counts.get(abschnitt) ?? 0) + 1)
    else without++
  }
  const labels = [...counts].map(([label, count]) => ({ label, count })).sort((a, b) => collator.compare(a.label, b.label))
  return { labels, without }
}

/** Does this Einsatz show under the filter? */
export function matchesAbschnitt(operation: Pick<Operation, "abschnitt">, filter: AbschnittFilter): boolean {
  if (filter === null) return true
  return filter === WITHOUT_ABSCHNITT ? !operation.abschnitt : operation.abschnitt === filter
}
