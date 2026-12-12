/**
 * Einsatzabschnitte on the board: the Abschnitte of an Ereignis are the labels its Einsätze
 * carry (`Operation.abschnitt`, free short text). The board's Abschnitt filter
 * (`components/board/abschnitt-filter.tsx`) counts them with `abschnittCounts` and filters
 * the columns with `matchesAbschnitt`. New intake belongs to everybody until somebody sorts it:
 * an Einsatz in «Eingegangen» without an Abschnitt passes every label filter, so two operators
 * who each filter their Abschnitt both see it (Fable hunt 11.12.2026, kp-rueck-1).
 * An installation may predefine Abschnitte in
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
  /** Of those, the ones still in «Eingegangen»: every label filter shows them too. */
  incomingWithout: number
}

const collator = new Intl.Collator("de-CH", { numeric: true, sensitivity: "base" })

/** The labels the given Einsätze carry, with how many carry each. */
export function abschnittCounts(operations: readonly Pick<Operation, "abschnitt" | "status">[]): AbschnittCounts {
  const counts = new Map<string, number>()
  let without = 0
  let incomingWithout = 0
  for (const { abschnitt, status } of operations) {
    if (abschnitt) counts.set(abschnitt, (counts.get(abschnitt) ?? 0) + 1)
    else {
      without++
      if (status === "incoming") incomingWithout++
    }
  }
  const labels = [...counts].map(([label, count]) => ({ label, count })).sort((a, b) => collator.compare(a.label, b.label))
  return { labels, without, incomingWithout }
}

/** Does this Einsatz show under the filter? A label filter also shows unsorted new intake. */
export function matchesAbschnitt(operation: Pick<Operation, "abschnitt" | "status">, filter: AbschnittFilter): boolean {
  if (filter === null) return true
  if (filter === WITHOUT_ABSCHNITT) return !operation.abschnitt
  return operation.abschnitt === filter || (!operation.abschnitt && operation.status === "incoming")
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
