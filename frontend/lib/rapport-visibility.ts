/**
 * Does the Schadenplatz-Rapport exist for this incident at all? (§18.27)
 *
 * A Schadenplatz nobody was ever sent to has nothing to report on, so the
 * rapport is not "empty" there — it is absent: no form in the detail, no form
 * on `/feld`, no chip on the card, no line in anybody's missing count. The
 * empty rapport was noise on every one of those surfaces.
 *
 * The backend answers the hard half (`has_been_dispatched`, computed from
 * `status_transitions` — see `services/incident_dispatch.py`); this module is
 * the one place the frontend combines it with what it can see locally, so the
 * four surfaces cannot drift apart.
 */

import type { Operation } from "@/lib/contexts/operations/types"

/** The working statuses — mirrors `DISPATCHED_STATUSES` in the backend service,
 *  `complete` deliberately included in neither. Used here for the optimistic
 *  case only: dragging a card into *Disponiert* has to reveal the rapport on
 *  the spot, not one refetch later. */
const DISPATCHED_STATUSES = new Set(["enroute", "active", "returning"])

export function isDispatchedStatus(status: string): boolean {
  return DISPATCHED_STATUSES.has(status)
}

/**
 * The gate every rapport surface asks.
 *
 * `hasReport` always wins: a rapport somebody already filed must never become
 * unreachable — not on data that predates this rule, and not on a card whose
 * history says it was never dispatched. Hiding written work is a worse failure
 * than an empty form on a card that skipped the board.
 *
 * `rekoNotRelevant` is the one thing that beats `hasBeenDispatched`: the Reko
 * said «Kein Einsatz nötig», the KP closed the card, nobody started a rapport
 * — then there was nothing to report on, however the card's status history
 * reads. The history lies exactly here: the GPS automation and the training
 * simulator both walk a card through `active` when the *Reko's* vehicle
 * reaches the address, which is a recce, not work. The rule stays scoped to
 * closed cards — while the incident is open, a dispatch can still follow the
 * verdict, and the rapport must be there when it does.
 */
export function rapportApplies({
  hasBeenDispatched,
  status,
  hasReport,
  rekoNotRelevant,
  frontWrites,
}: {
  hasBeenDispatched?: boolean
  /** The card's current status — covers the optimistic move described above. */
  status?: string
  /** A rapport row exists, filed or draft. */
  hasReport?: boolean
  /** The latest submitted Reko says «Kein Einsatz nötig». */
  rekoNotRelevant?: boolean
  /** KP Front writes the Rapport of this Einsatz (the live link, docs/LIVE-LINK.md). */
  frontWrites?: boolean
}): boolean {
  if (hasReport) return true
  if (frontWrites) return false
  if (rekoNotRelevant && status === "complete") return false
  if (hasBeenDispatched) return true
  return status !== undefined && isDispatchedStatus(status)
}

/** KP Front writes this card's Rapport, and none was started here. */
export function rapportIsInFront(
  operation: Pick<Operation, "kpFrontLink" | "hasSchadenplatzRapport" | "hasSchadenplatzRapportDraft">,
): boolean {
  return (
    operation.kpFrontLink?.rapport_in_front === true &&
    !operation.hasSchadenplatzRapport &&
    !operation.hasSchadenplatzRapportDraft
  )
}
