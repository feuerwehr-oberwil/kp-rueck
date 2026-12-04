"use client"

/**
 * The Verlauf's «Zeitachse» (sweep 04.12.2026, block 36) – the drawer's second view on the
 * desk. One row per Einsatz, its bars from its own status rows (`lib/journal-timeline.ts`):
 * a thin line while it waits, violet for Reko, fuchsia for «Im Einsatz» – the app's two status
 * colours (`STATUS_ACCENT`) – and grey for the drives. The bar's height repeats the status,
 * because violet and fuchsia are close for colour-blind readers. Hatched where the Verlauf holds
 * no row for a change: the chart says so and does not guess. A pointer on a bar, or the
 * keyboard's focus, names Einsatz, status, from – to and duration.
 */

import { useMemo, useState } from "react"
import { useTranslations } from "next-intl"
import { Check } from "lucide-react"

import type { ApiJournalEntry } from "@/lib/api-client"
import { formatDuration } from "@/lib/duration"
import { formatClock } from "@/lib/journal"
import { buildTimeline, hourTicks, type TimelineSegment, type TimelineState } from "@/lib/journal-timeline"
import { STATUS_ACCENT } from "@/lib/kanban-utils"
import { PRIORITY_EDGE_CLASSES, type Priority } from "@/lib/priority"
import type { IncidentStatus } from "@/lib/types/incidents"
import { cn } from "@/lib/utils"
import { EmptyState } from "@/components/ui/empty-state"

/** How a state is drawn: colour from the status table, height by kind (see the header). */
const LOOK: Record<TimelineState, string> = {
  incoming: cn(STATUS_ACCENT.incoming.dot, "h-0.5 opacity-60"),
  reko_done: cn(STATUS_ACCENT.reko_done.dot, "h-0.5 opacity-60"),
  reko: cn(STATUS_ACCENT.reko.dot, "h-2"),
  enroute: cn(STATUS_ACCENT.enroute.dot, "h-1.5"),
  returning: cn(STATUS_ACCENT.returning.dot, "h-1.5"),
  active: cn(STATUS_ACCENT.active.dot, "h-3.5"),
  complete: "",
  unknown: "timeline-gap h-3",
}

/** The legend's entries, in the order an Einsatz runs through them. */
const LEGEND = [
  { key: "waiting", look: LOOK.incoming },
  { key: "reko", look: LOOK.reko },
  { key: "transit", look: LOOK.enroute },
  { key: "active", look: LOOK.active },
  { key: "unknown", look: LOOK.unknown },
] as const

interface Hover {
  row: number
  segment: TimelineSegment
  label: string
}

export function JournalTimeline({
  entries,
  now,
  labels,
  priorities,
  boardStatus,
  onOpenIncident,
}: {
  entries: readonly ApiJournalEntry[]
  /** ms epoch – the right edge, «jetzt». */
  now: number
  /** The board's label per Einsatz («14 · Poststrasse 6»); rows of an Einsatz no longer on
   *  the board fall back to the title the rows carry. */
  labels: ReadonlyMap<string, string>
  priorities: ReadonlyMap<string, Priority>
  /** Each Einsatz's status on the board now: a stretch the Verlauf did not record is hatched. */
  boardStatus: ReadonlyMap<string, IncidentStatus>
  onOpenIncident?: (incidentId: string) => void
}) {
  const t = useTranslations("journal")
  const tStatus = useTranslations("kanban.columns")
  const { rows, from, to, statusRows } = useMemo(() => buildTimeline(entries, now, boardStatus), [entries, now, boardStatus])
  const [hover, setHover] = useState<Hover | null>(null)

  if (rows.length === 0) {
    return <EmptyState compact title={t("timeline.emptyTitle")} description={t("timeline.emptyText")} />
  }

  // a minute only when there is no span at all (one Einsatz, created this very moment)
  const span = to > from ? to - from : 60_000
  const x = (at: number) => ((at - from) / span) * 100
  const ticks = hourTicks(from, to)
  const stateLabel = (state: TimelineState) =>
    state === "unknown"
      ? t("timeline.unknown")
      : state === "incoming" || state === "reko_done"
        ? `${t("timeline.waiting")} (${tStatus(state)})`
        : tStatus(state)
  const describe = (segment: TimelineSegment) =>
    t("timeline.segment", {
      status: stateLabel(segment.state),
      from: formatClock(segment.from),
      to: segment.running ? t("timeline.now") : formatClock(segment.to),
      duration: formatDuration(segment.to - segment.from),
    })

  return (
    <div className="text-sm" data-testid="journal-timeline">
      <ul className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-hidden="true">
        {LEGEND.map(({ key, look }) => (
          <li key={key} className="inline-flex items-center gap-1.5">
            <span className={cn("inline-block w-4 rounded-[1px]", look)} />
            {key === "reko" || key === "active" ? tStatus(key) : t(`timeline.${key}`)}
          </li>
        ))}
        <li className="inline-flex items-center gap-1">
          <Check className="size-3.5 text-success" />
          {tStatus("complete")}
        </li>
      </ul>

      <div className="grid grid-cols-[minmax(0,13rem)_minmax(0,1fr)] gap-x-3">
        {/* the axis */}
        <div />
        <div className="relative h-5 text-xs tabular-nums text-muted-foreground">
          {ticks.map((tick) => (
            <span key={tick} className="absolute -translate-x-1/2 font-mono" style={{ left: `${x(tick)}%` }}>
              {formatClock(tick)}
            </span>
          ))}
          <span className="absolute right-0 font-medium text-foreground">{t("timeline.now")}</span>
        </div>

        <ol className="contents" aria-label={t("timeline.label")}>
          {rows.map((row, i) => {
            const label = labels.get(row.incidentId) ?? row.title ?? t("rows.unknown")
            const priority = priorities.get(row.incidentId)
            const open = onOpenIncident && labels.has(row.incidentId)
            return (
              <li key={row.incidentId} className="contents">
                <div
                  className={cn(
                    "flex h-6 min-w-0 items-center border-l-[3px] pl-1.5",
                    priority ? PRIORITY_EDGE_CLASSES[priority] : "border-l-border",
                    hover?.row === i && "bg-muted/60",
                  )}
                >
                  {open ? (
                    <button
                      type="button"
                      onClick={() => onOpenIncident(row.incidentId)}
                      className="min-w-0 cursor-pointer truncate text-left hover:underline"
                      title={label}
                    >
                      {label}
                    </button>
                  ) : (
                    <span className="min-w-0 truncate text-muted-foreground" title={label}>
                      {label}
                    </span>
                  )}
                </div>
                <div className={cn("relative h-6", hover?.row === i && "bg-muted/60")}>
                  {ticks.map((tick) => (
                    <span key={tick} className="absolute inset-y-0 border-l border-border/60" style={{ left: `${x(tick)}%` }} aria-hidden="true" />
                  ))}
                  <span className="absolute inset-y-0 right-0 border-l border-foreground/40" aria-hidden="true" />
                  {row.segments.map((segment) => (
                    <span
                      key={segment.from}
                      role="img"
                      tabIndex={0}
                      aria-label={`${label}: ${describe(segment)}`}
                      className={cn(
                        "absolute top-1/2 -translate-y-1/2 rounded-[1px] outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        LOOK[segment.state],
                      )}
                      style={{ left: `${x(segment.from)}%`, width: `max(2px, ${x(segment.to) - x(segment.from)}%)` }}
                      onPointerEnter={() => setHover({ row: i, segment, label })}
                      onPointerLeave={() => setHover(null)}
                      onFocus={() => setHover({ row: i, segment, label })}
                      onBlur={() => setHover(null)}
                      data-state={segment.state}
                    />
                  ))}
                  {row.completedAt !== null && (
                    <Check
                      className="absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 text-success"
                      style={{ left: `${x(row.completedAt)}%` }}
                      aria-label={`${label}: ${t("timeline.completed", { status: tStatus("complete"), time: formatClock(row.completedAt) })}`}
                    />
                  )}
                  {hover?.row === i && (
                    <div
                      role="tooltip"
                      className="pointer-events-none absolute bottom-full z-10 mb-1 w-max max-w-[50%] rounded-md border bg-popover px-2 py-1 text-xs shadow-md"
                      style={tooltipAt(x((hover.segment.from + hover.segment.to) / 2))}
                    >
                      <p className="font-medium">{hover.label}</p>
                      <p className="text-muted-foreground">{describe(hover.segment)}</p>
                    </div>
                  )}
                </div>
              </li>
            )
          })}
        </ol>
      </div>

      <p className="mt-3 text-xs text-muted-foreground">{t("timeline.note", { count: statusRows })}</p>
    </div>
  )
}

/** Where the tooltip sits over a bar whose middle is at `mid` %: it starts there on the left
 *  half and ends there on the right half, so it always has half the plot to grow into (and
 *  wraps within it) and is never cut off at an edge. */
function tooltipAt(mid: number) {
  return mid <= 50 ? { left: `${Math.max(0, mid)}%` } : { right: `${Math.max(0, 100 - mid)}%` }
}
