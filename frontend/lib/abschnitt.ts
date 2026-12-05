/**
 * Einsatzabschnitte on the board: the Abschnitte of an Ereignis are the labels its Einsätze
 * carry (`Operation.abschnitt`, free short text). The board's Abschnitt filter
 * (`components/board/abschnitt-filter.tsx`) counts them with `abschnittCounts` and filters
 * the columns with `matchesAbschnitt`. An installation may predefine Abschnitte in
 * Einstellungen (`parseAbschnitte`) – the detail field offers those first
 * (`abschnittSuggestions`); the filter lists only the ones in use.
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

/** Settings key of the predefined Abschnitte (`ABSCHNITTE` in backend `services/settings.py`). */
export const ABSCHNITTE_SETTING_KEY = "abschnitte"

/**
 * The predefined Abschnitte as the Einstellungen field stores them – «Oberwil, Biel-Benken,
 * Therwil», commas or one per line – trimmed, cut to `ABSCHNITT_MAX`, each once.
 */
export function parseAbschnitte(raw: string | undefined): string[] {
  const names = (raw ?? "").split(/[,\n]/).map((name) => name.trim().slice(0, ABSCHNITT_MAX)).filter(Boolean)
  return [...new Set(names)]
}

/** What the detail field offers: the predefined Abschnitte first, then the Ereignis' own, each once. */
export function abschnittSuggestions(predefined: readonly string[], inUse: readonly string[]): string[] {
  return [...new Set([...predefined, ...inUse])]
}
