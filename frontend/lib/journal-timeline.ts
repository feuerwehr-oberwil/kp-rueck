/**
 * The Verlauf's «Zeitachse» (sweep 04.12.2026, block 36): one row per Einsatz, its bars built
 * from the Verlauf's own rows – the creation row and the status rows – and from nothing else.
 *
 * Never a guess: where a status row starts from another status than the one the Einsatz was
 * last seen in, a change between them was not recorded, and that stretch is `unknown` (drawn
 * hatched). The creation row does not say the first status; the board creates an Einsatz as
 * «Eingegangen», so a first status row from anything else is a gap too. The same holds for
 * the stretch running now: when the board's status is not the last one the Verlauf recorded
 * (a crew that takes over its own report moves it without a status row), it is `unknown`.
 * That takeover is why a card made outside the KP (`source` «feld» or «intake») starts
 * unconfirmed: until a status row or the board's own status confirms «Eingegangen», its first
 * stretch is `unknown` – also where a delete or a merge ends it.
 * Pure – the drawer (`components/journal/journal-timeline.tsx`) draws it.
 */

import type { ApiJournalEntry } from "@/lib/api/types"
import { isIncidentStatus, type IncidentStatus } from "@/lib/types/incidents"

/** A stretch's state: a status, or «nicht erfasst». */
export type TimelineState = IncidentStatus | "unknown"

export interface TimelineSegment {
  state: TimelineState
  /** ms epoch */
  from: number
  to: number
  /** Still running – `to` is now. */
  running: boolean
}

export interface TimelineRow {
  incidentId: string
  /** The Einsatz's title as the rows carry it – the drawer prefers the board's label. */
  title: string | null
  start: number
  segments: TimelineSegment[]
  /** When it reached «Abgeschlossen» (last time), if it is closed now. */
  completedAt: number | null
}

export interface Timeline {
  rows: TimelineRow[]
  /** The axis, ms epoch: the first row's start to now. */
  from: number
  to: number
  /** How many status rows the chart is drawn from. */
  statusRows: number
}

const at = (e: ApiJournalEntry) => Date.parse(e.occurred_at)
const str = (e: ApiJournalEntry, key: string) => (typeof e.data?.[key] === "string" ? e.data[key] : null)

/** The Zeitachse of an Ereignis from its Verlauf rows, at `now`. Rows by first appearance.
 *  `boardStatus`: each Einsatz's status on the board now – the check for the running stretch. */
export function buildTimeline(
  entries: readonly ApiJournalEntry[],
  now: number,
  boardStatus: ReadonlyMap<string, IncidentStatus> = new Map(),
): Timeline {
  const byIncident = new Map<string, ApiJournalEntry[]>()
  let statusRows = 0
  for (const e of entries) {
    if (!e.incident_id || (e.kind !== "status" && e.kind !== "incident")) continue
    if (e.kind === "status") statusRows += 1
    byIncident.set(e.incident_id, [...(byIncident.get(e.incident_id) ?? []), e])
  }

  const rows: TimelineRow[] = []
  for (const [incidentId, own] of byIncident) {
    own.sort((a, b) => at(a) - at(b) || a.seq - b.seq)
    const row = incidentRow(incidentId, own, now, boardStatus.get(incidentId))
    if (row) rows.push(row)
  }
  rows.sort((a, b) => a.start - b.start)
  return { rows, from: rows.length ? rows[0].start : now, to: now, statusRows }
}

function incidentRow(
  incidentId: string,
  own: readonly ApiJournalEntry[],
  now: number,
  onBoard: IncidentStatus | undefined,
): TimelineRow | null {
  const segments: TimelineSegment[] = []
  let status: IncidentStatus | null = null
  let since = 0
  // Deleted or merged away: nothing runs until it is restored.
  let paused = false
  let start: number | null = null
  let completedAt: number | null = null
  // The first status is only assumed (see the header) – a field-made card may have moved on.
  let unconfirmed = false
  const close = (to: number, state: TimelineState) => {
    if (to > since) segments.push({ state, from: since, to, running: false })
  }

  for (const e of own) {
    // a row stamped after `now` (the clock ticks every 30 s) stays on the axis, at its right edge
    const t = Math.min(at(e), now)
    if (e.kind === "incident") {
      const action = str(e, "action") ?? "created"
      if (action === "created" && status === null) {
        status = "incoming"
        since = start = t
        const source = str(e, "source")
        unconfirmed = source === "feld" || source === "intake"
      } else if ((action === "deleted" || action === "merged_into") && status !== null && !paused) {
        close(t, unconfirmed ? "unknown" : status)
        paused = true
      } else if ((action === "restored" || action === "unmerge") && paused) {
        paused = false
        since = t
      }
      continue
    }
    const from = str(e, "from_status")
    const to = str(e, "to_status")
    if (!to || !isIncidentStatus(to)) continue
    if (status === null) {
      // no creation row: nothing is known before this one
      start = t
    } else if (!paused) {
      close(t, from === status ? status : "unknown")
    }
    status = to
    since = t
    paused = false
    unconfirmed = false
    completedAt = to === "complete" ? t : null
  }

  if (status === null || start === null) return null
  if (!paused && now > since) {
    // the board moved on without a row: from here on the Verlauf does not know
    const state = (onBoard === undefined ? unconfirmed : onBoard !== status) ? "unknown" : status
    if (state !== "complete") segments.push({ state, from: since, to: now, running: true })
    if (state === "unknown") completedAt = null
  }
  return {
    incidentId,
    title: own.find((e) => e.incident_title)?.incident_title ?? null,
    start,
    segments: segments.filter((s) => s.state !== "complete"),
    completedAt,
  }
}

/** Hour ticks for an axis from `from` to `to`: every 1, 2, 3, 6 or 12 hours, else whole days
 *  (at midnight) – at most ~8. */
export function hourTicks(from: number, to: number): number[] {
  const hours = (to - from) / 3_600_000
  const step = [1, 2, 3, 6, 12].find((s) => hours / s <= 8) ?? 24 * Math.max(1, Math.ceil(hours / 24 / 8))
  const first = new Date(from)
  first.setMinutes(0, 0, 0)
  first.setHours(first.getHours() + 1)
  while (first.getHours() % step !== 0) first.setHours(first.getHours() + 1)
  const ticks: number[] = []
  for (let t = first.getTime(); t < to; t += step * 3_600_000) ticks.push(t)
  return ticks
}
