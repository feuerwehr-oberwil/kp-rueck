"use client"

/**
 * Kennzahlen of one Ereignis — the live Lage numbers and the Reaktionszeiten.
 *
 * One view for three places: the board's «Kennzahlen» footer sheet (on a training
 * Ereignis it is the Übungsauswertung), the status wall (`/display/status`) and the
 * Ereignisse list (any past Ereignis). Presentational: the numbers come from the
 * backend (`services/reaction_times.py`), which computes the stage times the PDF's
 * Reaktionszeiten table prints — the wall and the debrief cannot disagree.
 *
 * Calm on purpose: neutral bars and numbers, red only where the board uses it
 * (a «hoch» Einsatz still waiting). Priority is always named in words beside its dot.
 */

import type { ReactNode } from "react"
import { useTranslations } from "next-intl"
import { Info } from "lucide-react"
import type { ApiEventFigures, ApiPriorityFigures, ApiStageFigures } from "@/lib/api-client"
import { formatDuration } from "@/lib/duration"
import { ageLevel } from "@/lib/kanban-utils"
import { PRIORITY_DOT_CLASSES, type Priority } from "@/lib/priority"
import { cn } from "@/lib/utils"
import { useEventFigures } from "@/lib/hooks/use-event-figures"
import { useHeldHeight } from "@/lib/hooks/use-held-height"
import { LoadingStatus } from "@/components/ui/shell-loader"
import { EmptyState } from "@/components/ui/empty-state"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"

export type EventFiguresDensity = "panel" | "wall"

/**
 * The wall's type steps for the Reaktionszeiten table and the dispatch chart, read across a room
 * (hill climb r6: at 14/12px the two read as one uniform texture). Principal = what a row says
 * (priority, median) 16/20 600; supporting = what qualifies it (counts, P90, column heads) 14/18.
 * The panel keeps its denser 14/12px steps.
 */
const WALL_TYPE = {
  principal: "text-base leading-5 font-semibold",
  supporting: "text-sm leading-4.5",
} as const

export interface EventFiguresViewProps {
  figures: ApiEventFigures
  /** Turns the oldest waiting «hoch» Einsatz into a button that opens it. */
  onOpenIncident?: (incidentId: string) => void
  /** How the oldest waiting Einsatz is named — the board's location label when
   *  the caller has the incident, else its title. */
  incidentLabel?: (incidentId: string) => string | undefined
  /** `wall` = the status display's column: tighter tiles, the table and chart a step larger
   *  (`WALL_TYPE`), no definitions button. */
  density?: EventFiguresDensity
  /** Which half to draw: `summary` = the count tiles + the oldest waiting «hoch»,
   *  `reactions` = the Reaktionszeiten table + the dispatch chart, `all` = both. The
   *  status wall folds the reactions on their own (owner pick U6 C); there the fold's
   *  head already says «Reaktionszeiten · Median ab Eingang», so `reactions` leaves
   *  out its own heading row. */
  part?: "all" | "summary" | "reactions"
  /** Stands between the counts and the Reaktionszeiten: the board's «Lagemeldung». */
  lagemeldung?: ReactNode
  className?: string
}

const STAGES = ["dispatched", "on_scene", "closed"] as const
type StageKey = (typeof STAGES)[number]

function seconds(value: number | null): string {
  return value === null ? "–" : formatDuration(value * 1000)
}

export function EventFiguresView({
  figures,
  onOpenIncident,
  incidentLabel,
  density = "panel",
  part = "all",
  lagemeldung,
  className,
}: EventFiguresViewProps) {
  const t = useTranslations("events.figures")
  const wall = density === "wall"
  const priorityLabel: Record<Priority | "all", string> = {
    high: t("priorityHigh"),
    medium: t("priorityMedium"),
    low: t("priorityLow"),
    all: t("priorityAll"),
  }
  const stageLabel: Record<StageKey, string> = {
    dispatched: t("toDispatched"),
    on_scene: t("toOnScene"),
    closed: t("toClosed"),
  }
  const byPriority = new Map(figures.by_priority.map((p) => [p.priority, p]))
  const waitingOf = (p: Priority) => byPriority.get(p)?.waiting ?? 0

  // Counted from Eingang (`created_at`), like the Reaktionszeiten under it – not
  // the card's clock (by default time in its column), so the label names it:
  // «seit Eingang 45′» beside a card reading 40′ is two clocks, not a mistake.
  const oldest = figures.oldest_waiting_high
  const oldestSince = oldest ? new Date(oldest.created_at) : null
  const oldestAge = oldestSince ? formatDuration(Date.now() - oldestSince.getTime()) : null
  const oldestName = oldest ? incidentLabel?.(oldest.incident_id) || oldest.title : null

  const rows: ApiPriorityFigures[] = [
    ...(["high", "medium", "low"] as const).map((p) => byPriority.get(p)).filter((r): r is ApiPriorityFigures => !!r),
    figures.overall,
  ]

  return (
    // `@container`: the same view sits in a 720px sheet, a 300–480px wall column and a
    // phone dialog — the count tiles go 2×2 by the room they get, not the window.
    <div className={cn("@container flex flex-col", wall ? "gap-3 p-3 xl:p-4" : "gap-4", className)} data-testid="event-figures">
      {part !== "reactions" && (
        <>
          {/* ── Counts ── */}
          <dl className="grid grid-cols-2 gap-2 @xl:grid-cols-4">
            <Count label={t("total")} value={figures.total} wall={wall} />
            <Count
              label={t("waiting")}
              value={figures.waiting}
              wall={wall}
              detail={t("waitingByPriority", { high: waitingOf("high"), medium: waitingOf("medium"), low: waitingOf("low") })}
            />
            <Count label={t("inProgress")} value={figures.in_progress} wall={wall} />
            <Count label={t("done")} value={figures.done} wall={wall} />
          </dl>

          {/* ── Oldest waiting «hoch» ── the one number somebody should act on. */}
          {oldest && oldestSince ? (
            <OldestWaiting
              label={t("oldestHigh")}
              name={oldestName ?? ""}
              age={t("waitingSince", { age: oldestAge ?? "" })}
              overdue={ageLevel(oldestSince) !== "normal"}
              openLabel={t("openIncident")}
              onOpen={onOpenIncident ? () => onOpenIncident(oldest.incident_id) : undefined}
              wall={wall}
            />
          ) : (
            figures.total > 0 && <p className="text-sm text-muted-foreground">{t("noWaitingHigh")}</p>
          )}
        </>
      )}

      {lagemeldung}

      {part !== "summary" && (
        <>
          {/* ── Reaktionszeiten: median, P90 underneath ── */}
          <section
            aria-labelledby={part === "reactions" ? undefined : "figures-reaction-title"}
            aria-label={part === "reactions" ? t("reactionTitle") : undefined}
            className="flex flex-col gap-1.5"
          >
            {part !== "reactions" && (
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <h3 id="figures-reaction-title" className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  {t("reactionTitle")}
                </h3>
                <span className="flex items-center gap-1 text-xs text-muted-foreground">
                  {t("reactionHint")}
                  {/* How it is counted, one tap away instead of a paragraph under every view
                      (owner, 10.10.2026: «I don't want to see this much stuff»). */}
                  {!wall && (
                    <Popover>
                      <PopoverTrigger asChild>
                        <button
                          type="button"
                          className="inline-flex size-6 cursor-pointer items-center justify-center rounded-sm hover:bg-muted hover:text-foreground"
                          aria-label={t("definitionsButton")}
                          title={t("definitionsButton")}
                        >
                          <Info className="size-3.5" aria-hidden />
                        </button>
                      </PopoverTrigger>
                      <PopoverContent align="end" className="w-80 max-w-[calc(100vw-2rem)] text-xs leading-relaxed text-muted-foreground">
                        {t("definitions")}
                      </PopoverContent>
                    </Popover>
                  )}
                </span>
              </div>
            )}
            {/* Fixed columns, so a word longer than its column must be allowed to break:
                at 360px «Disponiert» and the count under a priority ran 1px out of their cells in WebKit.
                Hyphenated first (the page's `lang`), mid-word only as the last resort. */}
            <table className="w-full table-fixed border-collapse text-sm tabular-nums break-words hyphens-auto">
              <thead>
                <tr className={cn("text-left text-muted-foreground", wall ? WALL_TYPE.supporting : "text-xs")}>
                  <th scope="col" className="w-[28%] py-1 pr-2 font-medium">{t("colPriority")}</th>
                  {STAGES.map((stage) => (
                    <th key={stage} scope="col" className="py-1 pr-2 font-medium">{stageLabel[stage]}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr
                    key={row.priority}
                    className={cn("border-t border-border align-top", row.priority === "all" && "font-medium")}
                  >
                    <th scope="row" className="py-1.5 pr-2 text-left font-medium">
                      <span className={cn("inline-flex items-center gap-1.5", wall && WALL_TYPE.principal)}>
                        {row.priority !== "all" && (
                          <span className={cn("size-2 shrink-0 rounded-full", PRIORITY_DOT_CLASSES[row.priority])} aria-hidden />
                        )}
                        {priorityLabel[row.priority]}
                      </span>
                      <span className={cn("block font-normal text-muted-foreground", wall ? WALL_TYPE.supporting : "text-xs")}>
                        {t("incidentCount", { count: row.total })}
                      </span>
                    </th>
                    {STAGES.map((stage) => (
                      <StageCell
                        key={stage}
                        stage={row[stage]}
                        title={t("cellTitle", {
                          stage: stageLabel[stage],
                          priority: priorityLabel[row.priority],
                          median: seconds(row[stage].median_seconds),
                          p90: seconds(row[stage].p90_seconds),
                          count: row[stage].count,
                        })}
                        p90Label={(value) => t("p90", { value })}
                        wall={wall}
                      />
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {/* ── One bar per priority: Eingang → Disponiert ── */}
          <DispatchBars
            rows={figures.by_priority}
            title={t("chartTitle")}
            legendMedian={t("legendMedian")}
            legendP90={t("legendP90")}
            priorityLabel={priorityLabel}
            noneLabel={t("noneYet")}
            wall={wall}
          />
        </>
      )}

    </div>
  )
}

/**
 * The view with its own data: loads and polls the Kennzahlen of `eventId` while
 * `enabled` (the board sheet passes its `open`), and says what it is doing while it
 * has nothing to show.
 */
export function EventFiguresPanel({
  eventId,
  enabled = true,
  lagemeldung,
  ...view
}: Omit<EventFiguresViewProps, "figures" | "lagemeldung"> & {
  eventId: string | null | undefined
  enabled?: boolean
  lagemeldung?: (figures: ApiEventFigures, loadedAt: Date) => ReactNode
}) {
  const t = useTranslations("events.figures")
  const { figures, loadedAt, failed } = useEventFigures(eventId, { enabled })
  const held = useHeldHeight<HTMLDivElement>("kp-figures-height", !!eventId && !figures && !failed)
  if (!eventId) return <EmptyState compact title={t("noEvent")} />
  if (!figures) {
    return failed ? (
      <p role="alert" className="py-6 text-center text-sm text-destructive">{t("loadFailed")}</p>
    ) : (
      <div className="flex justify-center py-8" style={held.style}>
        <LoadingStatus size="surface" className="text-sm">{t("loading")}</LoadingStatus>
      </div>
    )
  }
  if (figures.total === 0) return <EmptyState compact title={t("empty")} />
  return (
    <>
      {failed && <p role="status" className="mb-2 text-xs text-muted-foreground">{t("stale")}</p>}
      <div ref={held.ref}>
        <EventFiguresView figures={figures} lagemeldung={lagemeldung?.(figures, loadedAt)} {...view} />
      </div>
    </>
  )
}

/** One count tile. On the wall it steps back (10px padding, a 20px figure under
 *  its muted 12px caption): four equal tiles must not out-shout the free
 *  resources and the oldest waiting «hoch» beside them. */
function Count({ label, value, detail, wall }: { label: string; value: number; detail?: string; wall: boolean }) {
  return (
    <div className={cn("flex min-w-0 flex-col rounded-md border border-border bg-muted/30", wall ? "p-2.5" : "px-3 py-2")}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn("font-semibold tabular-nums leading-tight", wall ? "text-lg xl:text-xl" : "text-2xl")}>{value}</dd>
      {detail && <dd className="break-words text-xs text-muted-foreground">{detail}</dd>}
    </div>
  )
}

function OldestWaiting({
  label,
  name,
  age,
  overdue,
  openLabel,
  onOpen,
  wall,
}: {
  label: string
  name: string
  age: string
  overdue: boolean
  openLabel: string
  onOpen?: () => void
  /** The wall reads the address and its wait at 18/600 – the one row to act on. */
  wall: boolean
}) {
  const body = (
    <>
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className={cn("flex flex-wrap items-baseline justify-between gap-x-3", wall && "text-base xl:text-lg font-semibold")}>
        <span className={cn("min-w-0 break-words", !wall && "font-medium")}>{name}</span>
        <span className={cn("shrink-0 tabular-nums", !wall && "text-sm font-semibold", overdue ? "text-destructive" : "text-foreground")}>
          {age}
        </span>
      </span>
    </>
  )
  // Hoch keeps its red edge here like on the board card (DESIGN.md → Colour roles).
  const frame = "flex w-full flex-col gap-0.5 rounded-md border border-border border-l-[3px] border-l-destructive bg-destructive/5 px-3 py-2 text-left"
  return onOpen ? (
    <button type="button" onClick={onOpen} className={cn(frame, "hover:bg-destructive/10")} title={openLabel}>
      {body}
    </button>
  ) : (
    <div className={frame}>{body}</div>
  )
}

function StageCell({
  stage,
  title,
  p90Label,
  wall,
}: {
  stage: ApiStageFigures
  title: string
  p90Label: (value: string) => string
  /** The wall's steps (`WALL_TYPE`): median 16/20, P90 14/18. */
  wall: boolean
}) {
  if (stage.count === 0) {
    return <td className={cn("py-1.5 pr-2 text-muted-foreground", wall && WALL_TYPE.principal)} title={title}>–</td>
  }
  return (
    <td className="py-1.5 pr-2" title={title}>
      <span className={cn("block font-semibold", wall && WALL_TYPE.principal)}>{seconds(stage.median_seconds)}</span>
      <span className={cn("block text-muted-foreground", wall ? WALL_TYPE.supporting : "text-xs")}>
        {p90Label(seconds(stage.p90_seconds))}
      </span>
    </td>
  )
}

/**
 * Median (solid) and the stretch to P90 (faint) on one shared scale, so «hoch is
 * dispatched faster than niedrig» reads without a number. Neutral ink: the bars
 * carry magnitude, the label beside them carries the priority. On the wall the row
 * reads at 16px with the median in ink and its P90 muted, like the faint bar it names.
 */
function DispatchBars({
  rows,
  title,
  legendMedian,
  legendP90,
  priorityLabel,
  noneLabel,
  wall,
}: {
  rows: ApiPriorityFigures[]
  title: string
  legendMedian: string
  legendP90: string
  priorityLabel: Record<Priority | "all", string>
  noneLabel: string
  wall: boolean
}) {
  const max = Math.max(1, ...rows.map((r) => r.dispatched.p90_seconds ?? 0))
  return (
    <section aria-label={title} className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{title}</h3>
        <span className="flex items-center gap-3 text-xs text-muted-foreground" aria-hidden>
          <span className="inline-flex items-center gap-1"><span className="h-2 w-3 rounded-sm bg-foreground/70" />{legendMedian}</span>
          <span className="inline-flex items-center gap-1"><span className="h-2 w-3 rounded-sm bg-foreground/25" />{legendP90}</span>
        </span>
      </div>
      <ul className="flex flex-col gap-1.5">
        {rows.map((row) => {
          const median = row.dispatched.median_seconds
          const p90 = row.dispatched.p90_seconds
          const label = priorityLabel[row.priority]
          return (
            <li
              key={row.priority}
              className={cn("grid grid-cols-[5.5rem_1fr_auto] items-center gap-2", wall ? "text-base leading-5" : "text-sm")}
            >
              {/* Wall text wraps, it doesn't truncate (FRONTEND.md). */}
              <span className={wall ? "min-w-0 break-words" : "truncate"} title={label}>{label}</span>
              <span className={cn("relative overflow-hidden rounded-sm bg-foreground/[0.06]", wall ? "h-4" : "h-3")} aria-hidden>
                {p90 !== null && (
                  <span className="absolute inset-y-0 left-0 rounded-sm bg-foreground/25" style={{ width: `${(p90 / max) * 100}%` }} />
                )}
                {median !== null && (
                  <span
                    className="absolute inset-y-0 left-0 rounded-sm bg-foreground/70"
                    // A 0' median still gets a sliver, so «instant» is not mistaken for «no data».
                    style={{ width: `max(3px, ${(median / max) * 100}%)` }}
                  />
                )}
              </span>
              <span className="min-w-[4.5rem] text-right tabular-nums text-muted-foreground">
                {median === null ? (
                  noneLabel
                ) : wall ? (
                  <>
                    <span className="font-semibold text-foreground">{seconds(median)}</span> · {seconds(p90)}
                  </>
                ) : (
                  `${seconds(median)} · ${seconds(p90)}`
                )}
              </span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
