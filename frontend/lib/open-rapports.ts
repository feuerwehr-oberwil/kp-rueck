/** Which Rapporte are open and which are filed. Apart from the sheet that lists them: the board
 *  counts them on its first screen, and the sheet loads late. */

import { rapportApplies, rapportIsInFront } from "@/lib/rapport-visibility"
import type { Operation } from "@/lib/contexts/operations/types"

/**
 * One row of the Rapport list (`components/kanban/rapport-backlog-sheet.tsx`) — a Schadenplatz and the state of its rapport. Carries
 * the whole `Operation` rather than a flattened copy so the row renders the
 * address exactly like every other surface does (`locationDisplay` first,
 * formatted fallback second).
 */
export interface OpenRapport {
  operation: Operation
  /** When the incident reached «Abgeschlossen» — the status transition, falling
   *  back to the alarm time on a card whose status never moved on the server.
   *  On an archived row whose Schadenplatz is still running it is the last
   *  status change, which the row words as «Stand» rather than «Abgeschlossen». */
  completedAt: Date
  /** A rapport row exists but was never filed. Reads very differently at 02:00
   *  from an untouched one, so the row says which. Always false on a filed one. */
  isDraft: boolean
}

/**
 * The backlog predicate — the ONE definition of "this rapport is still open".
 *
 * Three conditions, all required:
 *  1. the incident is closed (`complete`) — a running Schadenplatz is not late,
 *     the rapport simply is not due yet, and listing it would drown the ones
 *     that are;
 *  2. the rapport exists for this incident at all (`rapportApplies`, §18.27 —
 *     a Schadenplatz nobody was sent to has nothing to report on);
 *  3. nothing has been filed (`hasSchadenplatzRapport`) — a draft still counts
 *     as open, because a half-written form is not a rapport.
 *
 * Deliberately the same rule the card glyph uses in `draggable-operation.tsx`,
 * so the dimmed paper on a card and the count in the footer can never disagree.
 */
export function isOpenRapport(operation: Operation): boolean {
  if (operation.status !== "complete") return false
  if (operation.hasSchadenplatzRapport) return false
  // KP Front writes it: the card stays listed until it is complete there.
  if (rapportIsInFront(operation)) return !operation.kpFrontLink?.rapport_done
  return rapportApplies({
    hasBeenDispatched: operation.hasBeenDispatched,
    status: operation.status,
    hasReport: operation.hasSchadenplatzRapportDraft,
    // «Kein Einsatz nötig» + closed without a rapport ever starting = there
    // was nothing to report on, whatever the status history claims (§P2.7).
    rekoNotRelevant: operation.rekoSummary?.isRelevant === false,
  })
}

/**
 * The backlog itself, oldest first — the point of the list is the rapport
 * everybody has stopped thinking about, so the forgotten one sits at the top.
 */
export function selectOpenRapports(operations: readonly Operation[]): OpenRapport[] {
  return operations
    .filter(isOpenRapport)
    .map((operation) => ({
      operation,
      completedAt: operation.statusChangedAt ?? operation.dispatchTime,
      isDraft: operation.hasSchadenplatzRapportDraft === true,
    }))
    .sort((a, b) => a.completedAt.getTime() - b.completedAt.getTime())
}

/**
 * The other half: a Schadenplatz-Rapport that HAS been filed.
 *
 * Deliberately the exact negation of condition 3 above and nothing else — no
 * status test. A crew that filed while the Schadenplatz was still running wrote
 * a rapport all the same, and the archive's job is to find what was written, not
 * to re-litigate when. A draft is not filed (it is still in «Offen»).
 */
export function isFiledRapport(operation: Operation): boolean {
  return operation.hasSchadenplatzRapport === true
}

/**
 * The archive, newest first — the mirror image of the backlog's ordering, and
 * for the mirror-image reason: nobody looks up the rapport they have forgotten,
 * they look up the one they just wrote.
 */
export function selectFiledRapports(operations: readonly Operation[]): OpenRapport[] {
  return operations
    .filter(isFiledRapport)
    .map((operation) => ({
      operation,
      completedAt: operation.statusChangedAt ?? operation.dispatchTime,
      isDraft: false,
    }))
    .sort((a, b) => b.completedAt.getTime() - a.completedAt.getTime())
}
