import { columns } from '@/lib/kanban-utils'
import type { Notification, NotificationType } from '@/lib/types/notification'
import type { IncidentStatus } from '@/lib/types/incidents'

/**
 * How loudly a notification is allowed to interrupt the operator.
 *
 * Severity alone was the whole policy until `/feld` (plan 25) arrived: five new
 * types that are all `info` except one, which would have made "Angekommen" and
 * "Rapport abgeschlossen" shout exactly as loudly as a depleted material. Severity
 * still decides how a notification *looks*; this decides whether it earns the
 * screen.
 *
 * - `urgent`  — always toasted, never collapsed into the overflow summary – unless the whole
 *               batch is a storm (`TOAST_STORM_THRESHOLD`).
 * - `normal`  — toasted while there is room in the burst budget.
 * - `quiet`   — bell and sidebar only. Never a toast.
 */
export type ToastPolicy = 'urgent' | 'normal' | 'quiet'

/**
 * Per-type overrides. Anything not listed falls back to its severity.
 *
 * The field pair that is urgent is the pair a crew cannot resolve by itself: a
 * crew waiting to be collected, and a free-text Meldung somebody typed on a
 * phone in the rain — both are addressed *at* the KP and expect an answer.
 */
const TYPE_POLICY: Partial<Record<NotificationType, ToastPolicy>> = {
  field_pickup: 'urgent',
  field_message: 'urgent',
  // A Schadenplatz that did not exist a second ago. Nothing else on the board
  // announces it — the card just appears in a column, and a taken-over one does
  // not even appear there.
  field_report: 'urgent',
  rapport_submitted: 'normal',
  field_complete: 'normal',
  // Was 'quiet' while an arrival changed nothing on the board. Since the
  // auto-move (sweep 27 §P3.3) a field «Angekommen» MOVES the card to EINSATZ,
  // and the toast is the announcement of that move — the message itself says
  // «Karte in „Einsatz" verschoben».
  field_arrived: 'normal',
  // Reko: «vor Ort» and the filed Bericht are worth a toast while there is
  // room, but neither demands an answer from the KP the way a pickup does.
  // Listed explicitly so the pair no longer rides on the severity fallback.
  reko_arrived: 'normal',
  reko_submitted: 'normal',
}

export function toastPolicyFor(notification: Pick<Notification, 'type' | 'severity'>): ToastPolicy {
  const override = TYPE_POLICY[notification.type]
  if (override) return override
  return notification.severity === 'critical' || notification.severity === 'warning' ? 'urgent' : 'normal'
}

/**
 * How many toasts one burst may put on screen before the rest collapses into a
 * single "+N weitere" summary.
 *
 * Three, because the stack sits above the footer and a fourth one starts
 * climbing into the board. Urgent notifications are exempt — the cap exists to
 * stop twenty `time_overdue` warnings from burying one Abholung, not to hide
 * the Abholung.
 */
export const TOAST_BURST_LIMIT = 3

/**
 * From this many toast-worthy notifications in one batch on, none is toasted on its own: the
 * screen gets ONE summary («563 offene Meldungen · Öffnen») and the bell holds the rest.
 *
 * A batch that size is never news arriving one by one – it is an Ereignis being opened, or the
 * socket coming back after an outage. Urgent ones are NOT exempt here (owner, 16.11.2026): the
 * Test Einsatz opened with 563, a third of them urgent, and the board was unusable for minutes
 * while the stack filled. Below the threshold the burst rules above apply unchanged.
 */
export const TOAST_STORM_THRESHOLD = 9

/** «1h 16' im Status «Reko»»: a card has stood in one column past its limit. Not the other
 *  `time_overdue` row (finished, but not archived). */
export function isLongWait(notification: Pick<Notification, 'type' | 'params'>): boolean {
  return notification.type === 'time_overdue' && notification.params?.variant === 'status'
}

/** The open long-wait warnings that still hold: the card stands in the column the warning names.
 *  One the board has not loaded counts. */
export function openLongWaitsOf(
  notifications: readonly Notification[],
  operations: readonly Pick<SupersedeOperation, 'id' | 'status'>[],
): Notification[] {
  const status = new Map(operations.map((o) => [o.id, o.status]))
  return notifications.filter((n) => {
    if (n.dismissed || !isLongWait(n)) return false
    const now = n.incident_id ? status.get(n.incident_id) : undefined
    return now === undefined || now === n.params?.status
  })
}

/** How many Einsätze those warnings are about (two warnings of one Einsatz count once). */
export const longWaitCount = (notifications: readonly Notification[]): number =>
  new Set(notifications.filter(isLongWait).map((n) => n.incident_id ?? n.id)).size

export interface ToastPlan {
  /** Toasted individually, oldest first — the order they happened in. */
  toast: Notification[]
  /** Not toasted individually; summarised as "+N weitere" (0 = no summary). */
  overflow: Notification[]
  /** Long-wait warnings said in ONE message («8 Einsätze warten lange»); empty when there is only
   *  one open, which is toasted with its own text. */
  longWaits: Notification[]
  /** Bell/sidebar only — no toast, no summary. */
  quiet: Notification[]
  /** The batch reached `TOAST_STORM_THRESHOLD`: `toast` is empty, `overflow` is all of it, and
   *  the summary names the whole count rather than «weitere». */
  storm: boolean
}

/**
 * Decide what a batch of newly-arrived notifications does to the screen.
 *
 * Pure on purpose: the burst behaviour is the part that was wrong (twenty
 * toasts, newest-first, sliding over one another) and it is the part worth
 * testing without a DOM.
 *
 * Ordering is oldest-first. The API returns `created_at DESC`, and firing the
 * toasts in that order made a burst read backwards *and* put the oldest event
 * on top of the stack.
 *
 * `openLongWaits`: how many Einsätze have an open long-wait warning, the ones shown before included –
 * a second one that arrives later joins the first in one message.
 */
export function planToastBurst(
  notifications: Notification[],
  limit: number = TOAST_BURST_LIMIT,
  openLongWaits: number = longWaitCount(notifications)
): ToastPlan {
  const ordered = [...notifications].sort(byOccurrence)

  const quiet: Notification[] = []
  const urgent: Notification[] = []
  const normal: Notification[] = []
  const waits = ordered.filter(isLongWait)
  const longWaits = openLongWaits > 1 ? waits : []

  for (const notification of ordered) {
    if (longWaits.includes(notification)) continue
    const policy = toastPolicyFor(notification)
    // The server warns about one Einsatz again and again: only the newest one is said.
    const outdated = isLongWait(notification) && notification !== waits.at(-1)
    if (policy === 'quiet' || outdated) quiet.push(notification)
    else if (policy === 'urgent') urgent.push(notification)
    else normal.push(notification)
  }

  // The one long-wait message counts as one, here and in the budget below.
  const merged = longWaits.length > 0 ? 1 : 0
  if (urgent.length + normal.length + merged >= TOAST_STORM_THRESHOLD) {
    return { toast: [], overflow: [...urgent, ...normal, ...longWaits].sort(byOccurrence), longWaits: [], quiet, storm: true }
  }

  // Urgent first come, urgent first served: they take the budget, and if they
  // alone exceed it they still all show. A dropped Abholung is the bug.
  //
  // The "+N weitere" summary occupies a slot of its own, so it is subtracted
  // from the budget whenever it will be needed — otherwise the cap that exists
  // to keep the stack short is quietly one taller than it claims.
  const budget = Math.max(0, limit - urgent.length - merged)
  const room = normal.length > budget ? Math.max(0, budget - 1) : budget
  const toast = [...urgent, ...normal.slice(0, room)].sort(byOccurrence)

  return { toast, overflow: normal.slice(room), longWaits, quiet, storm: false }
}

/** Oldest first. Same-millisecond ties (a seeded event, a bulk evaluation) must still have ONE
 *  order, or two renders disagree about which toast is on top. */
function byOccurrence(a: Notification, b: Notification): number {
  const byTime = a.created_at.getTime() - b.created_at.getTime()
  return byTime !== 0 ? byTime : a.id.localeCompare(b.id)
}

/** The one board order, shared with `notification-field-action.ts`. */
const STATUS_ORDER: IncidentStatus[] = columns.map((column) => column.id)

function statusRank(status: IncidentStatus): number {
  const index = STATUS_ORDER.indexOf(status)
  return index === -1 ? 0 : index
}

/** The slice of an Operation the supersede check reads. */
export interface SupersedeOperation {
  id: string
  status: IncidentStatus
  assignedReko?: { id: string; name: string } | null
}

/**
 * "New emergency" notifications the KP has visibly overtaken.
 *
 * A `field_report` announces a Schadenplatz that just appeared on the board.
 * Once its incident has moved on — a Reko assigned, disponiert, anything past
 * the column it was announced in — the KP has plainly seen it, and the pending
 * toast / unread row is stale noise. Returns the ids to dismiss.
 *
 * Two birth columns, told apart by severity (the shape they are created with
 * in `crud/feld/melden.py`): a plain Meldung (`info`) is born in EINGEGANGEN,
 * a taken-over one («Trupp fährt direkt hin», `warning`) is born already in
 * DISPONIERT — silencing that one at `enroute` would swallow the exact warning
 * it exists for, so it only counts as overtaken beyond it.
 *
 * An incident the board does not know is left alone: during load the
 * operations list is briefly empty, and "not loaded yet" must not read as
 * "already handled".
 */
export function supersededNewIncidentNotifications(
  notifications: Pick<Notification, 'id' | 'type' | 'severity' | 'incident_id' | 'dismissed'>[],
  operations: SupersedeOperation[]
): string[] {
  const operationsById = new Map(operations.map((operation) => [operation.id, operation]))

  return notifications
    .filter((notification) => {
      if (notification.type !== 'field_report' || notification.dismissed || !notification.incident_id) {
        return false
      }
      const operation = operationsById.get(notification.incident_id)
      if (!operation) return false

      const bornIn: IncidentStatus = notification.severity === 'warning' ? 'enroute' : 'incoming'
      if (statusRank(operation.status) > statusRank(bornIn)) return true
      // A Reko assigned while the card still sits in EINGEGANGEN is a KP action too.
      return bornIn === 'incoming' && operation.assignedReko != null
    })
    .map((notification) => notification.id)
}
