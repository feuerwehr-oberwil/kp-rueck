"use client"

/**
 * The Verlauf drawer (idea R8, 08.10.2026) — `J` on the board, «Verlauf» in the
 * footer, the palette and the phone's «Mehr». One word for the Ereignis' journal in
 * both apps (XAPP-03); the per-Einsatz history in the detail is the «Chronik».
 *
 * KP Front's Verlauf, simpler: one list, newest first, four filters, one line to write in.
 * No voice, no replay. The log itself is the server's (`journal_entries`): the board writes
 * its own rows as things happen, the operator adds what belongs to no card. Append-only — a
 * wrong line is corrected by a new one, and the line then says «korrigiert» with the old
 * wording one tap away, as on paper.
 *
 * Pendenzen (block 27): the clock key in the entry line gives a line a due time. Open ones
 * stand in a block on top of the list with «Erledigt» until somebody ticks them – a tick is a
 * new row, «✓ Erledigt: …»; the bell warns when one is due. On the desk, «Zeitachse» (block 36)
 * turns the list into one bar per Einsatz, drawn from its status rows (`journal-timeline.tsx`).
 */

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react"
import { useEffectEvent } from "@/lib/hooks/use-effect-event"
import { useTranslations } from "next-intl"
import { AlarmClock, Check, ChartNoAxesGantt, Filter, Hash, Link2, List, Pencil, SendHorizontal, Undo2, X } from "lucide-react"
import { toast } from "sonner"

import { detailTargetForJournalEntry, type DetailTarget } from "@/lib/detail-target"
import { apiClient, type ApiJournalCategory, type ApiJournalEntry } from "@/lib/api-client"
import { ApiError } from "@/lib/api/types"
import type { Operation } from "@/lib/contexts/operations-context"
import {
  JOURNAL_CATEGORIES,
  dueFrom,
  filterJournal,
  foldJournal,
  formatClock,
  formatDay,
  formatJournalTime,
  incidentQuery,
  isLaterDay,
  journalCounts,
  mergedInto,
  newClientId,
  openPendenzen,
  stripIncidentQuery,
  suggestIncidents,
  ticksByPendenz,
  type IncidentChoice,
  type JournalLine,
  type OpenPendenz,
} from "@/lib/journal"
import { formatDuration, formatDurationLong } from "@/lib/duration"
import { useCurrentTime } from "@/lib/hooks/use-current-time"
import { JournalTimeline } from "@/components/journal/journal-timeline"
import { restoreDeletedIncident } from "@/lib/restore-incident"
import { JournalText } from "@/components/journal/journal-text"
import { useHeldHeight } from "@/lib/hooks/use-held-height"
import { useJournal } from "@/lib/hooks/use-journal"
import { useLastKnown } from "@/lib/hooks/use-last-known"
import { isRecord } from "@/lib/utils/safe-storage"
import { getIncidentTypeLabel } from "@/lib/incident-types"
import { cn, formatLocationForDisplay, getGlobalHomeCity } from "@/lib/utils"
import { FooterSheet } from "@/components/ui/footer-sheet"
import { SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { SearchInput } from "@/components/ui/search-input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { EmptyState } from "@/components/ui/empty-state"
import { FormMessage, fieldMessageProps, focusFirstBlockingField, formMessageId } from "@/components/ui/form-message"
import { LoadingStatus, ShellLoader } from "@/components/ui/shell-loader"
import { useIsMobile } from "@/components/ui/use-mobile"
import { useStandby } from "@/lib/contexts/standby-context"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { RetryNotice } from "@/components/ui/retry-notice"

const INPUT_ID = "journal-input"

export interface JournalSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  eventId: string | null
  /** The board's Einsätze — the `#` pick-list and the names on the incident chips. */
  operations: readonly Operation[]
  isEditor: boolean
  refreshBoard?: () => Promise<unknown>
  /** Opens the Einsatz behind an incident chip. */
  /** Opens the Einsatz on the tab that shows this row's fact (`detailTargetForJournalEntry`). */
  onOpenIncident?: (incidentId: string, target: DetailTarget | undefined) => void
  /** «Neuer Eintrag» (E): focus the line, linked to this Einsatz when one was
   *  selected. A new `at` is a new request. */
  composeRequest?: JournalComposeRequest | null
}

export interface JournalComposeRequest {
  incidentId: string | null
  at: number
}

// The number is optional until R4's operation mapping has landed, and on optimistic cards.
type NumberedOperation = Operation & Pick<IncidentChoice, "number">

function operationLabel(op: NumberedOperation): string {
  const label = (
    (op.locationDisplay ?? formatLocationForDisplay(op.location, getGlobalHomeCity())) ||
    getIncidentTypeLabel(op.incidentType)
  )
  return op.number != null ? `${op.number} · ${label}` : label
}

export function JournalSheet({ open, onOpenChange, eventId, operations, isEditor, refreshBoard, onOpenIncident, composeRequest }: JournalSheetProps) {
  const t = useTranslations("journal")
  const isMobile = useIsMobile()
  // While a standby box leads this Ereignis, the hosted board may still add lines – not correct them.
  const { canAddNew } = useStandby()
  const canWrite = isEditor || canAddNew
  const { entries, isLoading, failed, reload, accept } = useJournal(eventId, open)
  const [ticked, setTicked] = useState<Set<ApiJournalCategory>>(new Set())
  // «Zeitachse» is a desk view: on a phone the list stays.
  const [view, setView] = useState<"list" | "timeline">("list")
  const timeline = view === "timeline" && !isMobile
  // «seit 11' offen», «in 34'» and the running bars move on while the drawer stands open.
  const now = useCurrentTime(30_000).currentTime?.getTime() ?? null

  const lines = useMemo(() => foldJournal(entries), [entries])
  const ticks = useMemo(() => ticksByPendenz(entries), [entries])
  const pendenzen = useMemo(() => openPendenzen(lines, ticks), [lines, ticks])
  const tickOff = async (line: JournalLine) => {
    if (!eventId) return
    try {
      accept(await apiClient.tickOffPendenz(eventId, line.entry.id, newClientId()))
    } catch (e) {
      console.error("pendenz tick failed", e)
      toast.error(t("pendenzen.doneFailed"))
    }
  }
  // A card can have several delete/restore cycles. Only its latest lifecycle
  // row offers recovery, even when a historical audit row was backfilled on boot.
  const recoverable = useMemo(() => {
    const seen = new Set<string>()
    const rows = new Set<string>()
    for (const { entry } of lines) {
      if (!entry.incident_id || entry.kind !== "incident" || seen.has(entry.incident_id)) continue
      const action = entry.data?.action
      if (action !== "deleted" && action !== "restored" && action !== "merged_into" && action !== "unmerge") continue
      seen.add(entry.incident_id)
      if (entry.incident_deleted && action === "deleted") rows.add(entry.id)
    }
    return rows
  }, [lines])
  const counts = useMemo(() => journalCounts(lines), [lines])
  // Until the log is in, the sheet stands at its last height and its filters at their last widths.
  const firstRead = isLoading && entries.length === 0
  const held = useHeldHeight<HTMLDivElement>("kp-journal-height", firstRead)
  const countWidths = useLastKnown("kp-journal-counts", firstRead || !open ? undefined : { all: lines.length, ...counts }, isRecord)
  const count = (key: "all" | ApiJournalCategory, value: number) => (
    <span className={cn("tabular-nums text-muted-foreground", firstRead && "invisible")}>
      {firstRead ? String(countWidths?.[key] ?? value) : value}
    </span>
  )
  const shown = useMemo(() => filterJournal(lines, ticked), [lines, ticked])
  const filtering = ticked.size > 0
  const tickedLabels = JOURNAL_CATEGORIES.filter((c) => ticked.has(c)).map((c) => t(`filters.${c}`)).join(" · ")

  const toggle = (c: ApiJournalCategory) =>
    setTicked((prev) => {
      const next = new Set(prev)
      if (next.has(c)) next.delete(c)
      else next.add(c)
      return next
    })
  const showAll = () => setTicked(new Set())

  const labels = useMemo(() => new Map(operations.map((op) => [op.id, operationLabel(op)])), [operations])
  const priorities = useMemo(() => new Map(operations.map((op) => [op.id, op.priority])), [operations])
  const boardStatus = useMemo(() => new Map(operations.map((op) => [op.id, op.status])), [operations])
  const merged = useMemo(() => mergedInto(entries), [entries])
  const [correcting, setCorrecting] = useState<JournalLine | null>(null)
  // A correction under way ends when the box takes the Ereignis over: adding stays, correcting not.
  const activeCorrection = isEditor ? correcting : null
  // E asks for a NEW line: a correction in progress gives way to it. The request is
  // handed to the composer once and then consumed, so a later remount of the composer
  // (after the next correction, say) does not replay it.
  const [pendingCompose, setPendingCompose] = useState<JournalComposeRequest | null>(null)
  // Once per request (`at`), not per new object identity.
  const composeAt = composeRequest?.at
  const takeComposeRequest = useEffectEvent(() => {
    if (!composeRequest) return
    setCorrecting(null)
    setPendingCompose(composeRequest)
  })
  useEffect(() => takeComposeRequest(), [composeAt])

  return (
    <FooterSheet
      open={open}
      onOpenChange={onOpenChange}
      ref={held.ref}
      style={held.style}
      // The same frame and header as every other footer sheet (Fahrzeuge, Aufträge,
      // Links & QR, Drucken): px-6 py-4, the plain title, controls on its right.
      className="flex flex-col gap-0 max-w-3xl mx-auto px-6 py-4 pb-sheet-safe sm:pb-4 modal-h-tall"
    >
      <SheetHeader className="flex-row flex-wrap items-start justify-between gap-x-4 gap-y-2 p-0 pr-14 sm:pr-0 shrink-0">
        {/* No visible subtitle (owner, 10.10.2026) – the list says what it is. */}
        <SheetTitle>{t("title")}</SheetTitle>
        <SheetDescription className="sr-only">{t("description")}</SheetDescription>

        {isMobile ? (
          /* Phone: ONE square funnel, never a chip row (FRONTEND.md → phone filters). */
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant={filtering ? "selected" : "outline"}
                size="icon"
                className="size-11 shrink-0"
                aria-label={filtering ? t("filterOn", { filters: tickedLabels }) : t("filter")}
                title={filtering ? t("filterOn", { filters: tickedLabels }) : t("filter")}
              >
                <Filter aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-60">
              {filtering && (
                <>
                  <DropdownMenuItem onSelect={showAll} className="min-h-[44px]">
                    <span className="flex-1">{t("showAll")}</span>
                    <span className="tabular-nums text-muted-foreground">{lines.length}</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                </>
              )}
              {JOURNAL_CATEGORIES.map((c) => (
                <DropdownMenuCheckboxItem
                  key={c}
                  checked={ticked.has(c)}
                  onCheckedChange={() => toggle(c)}
                  onSelect={(event) => event.preventDefault()}
                  className="min-h-[44px] data-[state=checked]:sel-choice"
                >
                  <span className="flex-1">{t(`filters.${c}`)}</span>
                  <span className="tabular-nums text-muted-foreground">{counts[c]}</span>
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1">
          {!timeline && (
          <div role="group" aria-label={t("filter")} className="flex shrink-0 flex-wrap items-center gap-1">
            <Button
              size="xs"
              variant={filtering ? "outline" : "selected"}
              aria-pressed={!filtering}
              onClick={showAll}
            >
              {t("filters.all")}
              {count("all", lines.length)}
            </Button>
            {JOURNAL_CATEGORIES.map((c) => (
              <Button
                key={c}
                size="xs"
                variant={ticked.has(c) ? "selected" : "outline"}
                aria-pressed={ticked.has(c)}
                onClick={() => toggle(c)}
              >
                {t(`filters.${c}`)}
                {count(c, counts[c])}
              </Button>
            ))}
          </div>
          )}
          <div role="group" aria-label={t("view.label")} className="flex shrink-0 items-center gap-1">
            <Button size="xs" variant={timeline ? "outline" : "selected"} aria-pressed={!timeline} onClick={() => setView("list")}>
              <List aria-hidden="true" />
              {t("view.list")}
            </Button>
            <Button size="xs" variant={timeline ? "selected" : "outline"} aria-pressed={timeline} onClick={() => setView("timeline")}>
              <ChartNoAxesGantt aria-hidden="true" />
              {t("view.timeline")}
            </Button>
          </div>
          </div>
        )}
      </SheetHeader>

      {isMobile && filtering && (
        <div className="mt-1 flex min-h-8 min-w-0 items-center gap-2 text-xs text-muted-foreground" data-testid="journal-filter-summary">
          <span className="min-w-0 truncate">{t("filterSummary", { filters: tickedLabels })}</span>
          <button
            type="button"
            onClick={showAll}
            className="inline-flex min-h-8 phone:min-h-11 shrink-0 cursor-pointer items-center underline underline-offset-2 decoration-muted-foreground/50 hover:text-foreground"
          >
            {t("showAll")}
          </button>
        </div>
      )}

      {!timeline && pendenzen.length > 0 && now !== null && (
        <section
          aria-labelledby="journal-pendenzen-title"
          className="mt-2 max-h-[40%] shrink-0 overflow-y-auto overscroll-contain border-b pb-1"
          data-testid="journal-pendenzen"
        >
          <h3 id="journal-pendenzen-title" className="flex items-center gap-2 py-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {t("pendenzen.title")}
            <span className="rounded-full bg-muted px-1.5 tabular-nums text-foreground">{pendenzen.length}</span>
          </h3>
          <ol className="divide-y divide-border/60">
            {pendenzen.map((p) => (
              <PendenzRow
                key={p.line.entry.id}
                pendenz={p}
                now={now}
                incidentLabel={p.line.entry.incident_id ? (labels.get(p.line.entry.incident_id) ?? p.line.entry.incident_title ?? undefined) : undefined}
                onDone={canWrite ? () => tickOff(p.line) : undefined}
              />
            ))}
          </ol>
        </section>
      )}

      <div className="relative mt-2 min-h-0 flex-1 overflow-y-auto overscroll-contain pb-2" data-testid="journal-list">
        {firstRead && !failed ? (
          <div className="flex justify-center py-8">
            <LoadingStatus size="surface">{t("loading")}</LoadingStatus>
          </div>
        ) : failed && entries.length === 0 ? (
          <RetryNotice title={t("loadFailed")} onRetry={reload} />
        ) : timeline && now !== null ? (
          <JournalTimeline
            entries={entries}
            now={now}
            labels={labels}
            priorities={priorities}
            boardStatus={boardStatus}
            onOpenIncident={onOpenIncident ? (id) => onOpenIncident(id, undefined) : undefined}
          />
        ) : lines.length === 0 ? (
          <EmptyState compact title={t("emptyTitle")} description={t(canWrite ? "emptyEditor" : "emptyViewer")} />
        ) : shown.length === 0 ? (
          <EmptyState
            compact
            title={t("emptyFilteredTitle")}
            description={t("emptyFiltered", { filters: tickedLabels })}
            action={{ label: t("resetFilter"), onClick: showAll }}
          />
        ) : (
          <ol className="divide-y divide-border/60">
            {shown.map((line) => {
              const incidentId = line.entry.incident_id
              return (
                <JournalRow
                  key={line.entry.id}
                  line={line}
                  incidentLabel={line.entry.incident_id ? labels.get(line.entry.incident_id) : undefined}
                  mergedInto={line.entry.incident_id ? merged.get(line.entry.incident_id) : undefined}
                  stacked={isMobile}
                  onOpenIncident={
                    // The phone views; a tap target there is 44px, and a 44px chip in every row
                    // is a list of chips. The desktop chip opens the Einsatz.
                    !isMobile && onOpenIncident && incidentId && labels.has(incidentId)
                      ? () => onOpenIncident(incidentId, detailTargetForJournalEntry(line.entry))
                      : undefined
                  }
                  onRestore={isEditor && refreshBoard && incidentId && recoverable.has(line.entry.id) && !labels.has(incidentId)
                    ? async () => { if (await restoreDeletedIncident(incidentId, refreshBoard)) await reload() }
                    : undefined}
                  onCorrect={isEditor && line.entry.kind === "manual" && !line.entry.resolves_id ? () => setCorrecting(line) : undefined}
                  now={now}
                  tick={ticks.get(line.entry.id)}
                />
              )
            })}
          </ol>
        )}
      </div>

      {canWrite && eventId && (
        <JournalComposer
          key={activeCorrection?.entry.id ?? "new"}
          eventId={eventId}
          operations={operations}
          correcting={activeCorrection}
          composeRequest={pendingCompose}
          onComposeHandled={() => setPendingCompose(null)}
          onCancelCorrection={() => setCorrecting(null)}
          onWritten={(entry) => {
            accept(entry)
            setCorrecting(null)
          }}
        />
      )}
    </FooterSheet>
  )
}

function JournalRow({
  line,
  incidentLabel,
  mergedInto,
  stacked = false,
  onOpenIncident,
  onCorrect,
  onRestore,
  now,
  tick,
}: {
  line: JournalLine
  /** The drawer's clock (ms) – null before the first tick. */
  now: number | null
  /** A Pendenz's «Erledigt» row, once somebody ticked it. */
  tick?: ApiJournalEntry
  incidentLabel?: string
  /** The card this Einsatz was merged into, when it was (and not unmerged since). */
  mergedInto?: string
  /** Phone: the Einsatz on a line of its own above the text, not a chip inside it. */
  stacked?: boolean
  onOpenIncident?: () => void
  onCorrect?: () => void
  /** Never rejects: a failed restore says so itself (`restoreDeletedIncident`). */
  onRestore?: () => Promise<void>
}) {
  const t = useTranslations("journal")
  const tNotes = useTranslations("notes")
  const { entry } = line
  const [restoring, setRestoring] = useState(false)
  const [showOriginal, setShowOriginal] = useState(false)
  const lastCorrection = line.corrections[line.corrections.length - 1]
  // An Einsatz that left the board keeps its lines (append-only) and says why it is gone.
  const ref = incidentLabel ?? entry.incident_title
  const incidentName = !ref
    ? null
    : mergedInto !== undefined
      ? t("refMerged", { ref, target: mergedInto || t("rows.unknown") })
      : entry.incident_deleted && !incidentLabel
        ? t("refDeleted", { ref })
        : ref
  // Who wrote it — for what a PERSON said (a manual line, a Reko report). On the board's own
  // rows it would read «Demo Bearbeiter» three hundred times (the PDF dropped it for that);
  // there it is the row's tooltip instead.
  // The free text an Einsatz had before Notizen were entries has no author: «übernommen».
  const takenOver = entry.kind === "manual" && entry.data?.origin === "taken_over"
  const author = takenOver
    ? tNotes("takenOver")
    : entry.kind === "manual" || entry.kind === "reko" ? entry.author_name : null
  return (
    <li
      className="group flex gap-3 py-2 text-sm"
      data-kind={entry.kind}
      data-testid="journal-row"
      title={!author && entry.author_name && entry.kind !== "message" ? entry.author_name : undefined}
    >
      <time
        dateTime={entry.occurred_at}
        // «dd.mm. HH:MM» on every row, in a fixed 12ch column: the text starts at one edge.
        className="w-[12ch] shrink-0 whitespace-nowrap pt-px font-mono text-xs tabular-nums text-muted-foreground"
      >
        {formatJournalTime(entry.occurred_at)}
      </time>
      <div className="min-w-0 flex-1">
        {stacked && incidentName && (
          <p className="truncate text-xs font-medium text-muted-foreground" title={incidentName}>
            {incidentName}
          </p>
        )}
        <p className="break-words">
          {!stacked &&
            incidentName &&
            (onOpenIncident ? (
              <button
                type="button"
                onClick={onOpenIncident}
                className="mr-1.5 inline-flex max-w-full cursor-pointer items-center rounded-sm bg-muted px-1.5 align-baseline text-xs font-medium text-foreground hover:bg-muted/70"
                title={incidentName}
              >
                <span className="truncate">{incidentName}</span>
              </button>
            ) : (
              <span className="mr-1.5 inline-flex max-w-full items-center rounded-sm bg-muted px-1.5 align-baseline text-xs font-medium text-muted-foreground" title={incidentName}>
                <span className="truncate">{incidentName}</span>
              </span>
            ))}
          <JournalText entry={entry} text={line.text} />
        </p>
        {onRestore && (
          <Button type="button" size="sm" variant="outline" className="mt-1" disabled={restoring}
            onClick={() => {
              setRestoring(true)
              void onRestore().finally(() => setRestoring(false))
            }}>
            {restoring ? <ShellLoader /> : <Undo2 aria-hidden="true" />}
            {t("restoreIncident")}
          </Button>
        )}
        {(author || lastCorrection || entry.due_at) && (
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            {entry.due_at && now !== null && <DueChip due={Date.parse(entry.due_at)} now={now} tick={tick} />}
            {author && <span>{author}</span>}
            {lastCorrection && (
              <button
                type="button"
                onClick={() => setShowOriginal((v) => !v)}
                aria-expanded={showOriginal}
                className="cursor-pointer underline underline-offset-2 decoration-muted-foreground/50 hover:text-foreground"
              >
                {t("corrected", { time: formatJournalTime(lastCorrection.created_at), name: lastCorrection.author_name ?? "" })}
              </button>
            )}
          </p>
        )}
        {showOriginal && lastCorrection && (
          <ul className="mt-1 space-y-0.5 border-l-2 border-border pl-2 text-xs text-muted-foreground">
            {[entry, ...line.corrections.slice(0, -1)].map((version) => (
              <li key={version.id} className="break-words">
                <span className="font-mono tabular-nums">{formatJournalTime(version.created_at)}</span>{" "}
                <span className="line-through decoration-muted-foreground/60">{version.text}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {onCorrect && (
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          className="shrink-0 text-muted-foreground opacity-60 group-hover:opacity-100 focus-visible:opacity-100"
          onClick={onCorrect}
          aria-label={t("correct")}
          title={t("correct")}
        >
          <Pencil className="size-3.5" aria-hidden="true" />
        </Button>
      )}
    </li>
  )
}

/** A Pendenz's due time under its line: «fällig 00:15 · in 34'», red «… · seit 11' offen»
 *  once it is overdue, «… · ✓ erledigt 23:33» once ticked. */
function DueChip({ due, now, tick }: { due: number; now: number; tick?: ApiJournalEntry }) {
  const t = useTranslations("journal.pendenzen")
  const overdue = !tick && due <= now
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-sm px-1.5",
        overdue ? "bg-destructive/10 text-destructive" : "bg-muted",
      )}
      data-testid="journal-due"
    >
      <AlarmClock className="size-3 shrink-0" aria-hidden="true" />
      {t("due", { time: formatClock(due) })}
      {" · "}
      {tick ? (
        <span className="text-success">✓ {t("doneAt", { time: formatClock(tick.occurred_at) })}</span>
      ) : (
        <DueWait due={due} now={now} />
      )}
    </span>
  )
}

/** «seit 11' offen» / «in 34'» – the board's short duration; the full one («seit 11 Minuten
 *  offen») is the tooltip. */
function DueWait({ due, now, className }: { due: number; now: number; className?: string }) {
  const t = useTranslations("journal.pendenzen")
  const tDuration = useTranslations("common.duration")
  const key = due <= now ? "overdue" : "in"
  const ms = Math.abs(now - due)
  return (
    <span className={className} title={t(key, { duration: formatDurationLong(ms, tDuration) })}>
      {t(key, { duration: formatDuration(ms) })}
    </span>
  )
}

/** One open Pendenz in the block on top of the Verlauf: due time, Einsatz, text, «Erledigt». */
function PendenzRow({
  pendenz: { line, due },
  now,
  incidentLabel,
  onDone,
}: {
  pendenz: OpenPendenz
  now: number
  incidentLabel?: string
  /** Never rejects: a failed tick says so itself. */
  onDone?: () => Promise<void>
}) {
  const t = useTranslations("journal.pendenzen")
  const [busy, setBusy] = useState(false)
  const overdue = due <= now
  const { entry } = line
  return (
    <li className="flex items-start gap-3 py-2 text-sm" data-testid="journal-pendenz">
      <span
        className={cn(
          "w-[12ch] shrink-0 whitespace-nowrap pt-px font-mono text-xs tabular-nums",
          overdue ? "font-semibold text-destructive" : "text-muted-foreground",
        )}
      >
        {t("due", { time: formatClock(due) })}
      </span>
      <div className="min-w-0 flex-1">
        <p className="break-words">
          {incidentLabel && (
            <span className="mr-1.5 inline-flex max-w-full items-center rounded-sm bg-muted px-1.5 align-baseline text-xs font-medium" title={incidentLabel}>
              <span className="truncate">{incidentLabel}</span>
            </span>
          )}
          {line.text}
        </p>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          {overdue ? (
            <DueWait due={due} now={now} className="font-medium text-destructive" />
          ) : (
            <span>
              <DueWait due={due} now={now} />
              {isLaterDay(due, now) && ` · ${t("tomorrow", { date: formatDay(due) })}`}
            </span>
          )}
          <span>
            {entry.author_name ? `${entry.author_name}, ` : ""}
            {formatClock(entry.occurred_at)}
          </span>
        </p>
      </div>
      {onDone && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="shrink-0"
          disabled={busy}
          aria-label={t("doneAria", { text: line.text ?? "" })}
          onClick={() => {
            setBusy(true)
            void onDone().finally(() => setBusy(false))
          }}
        >
          {busy ? <ShellLoader /> : <Check aria-hidden="true" />}
          {t("done")}
        </Button>
      )}
    </li>
  )
}

function JournalComposer({
  eventId,
  operations,
  correcting,
  composeRequest,
  onComposeHandled,
  onCancelCorrection,
  onWritten,
}: {
  eventId: string
  operations: readonly Operation[]
  correcting: JournalLine | null
  composeRequest: JournalComposeRequest | null
  onComposeHandled: () => void
  onCancelCorrection: () => void
  onWritten: (entry: ApiJournalEntry) => void
}) {
  const t = useTranslations("journal")
  // On a phone the field sits between the link button and the send button in ~130px: the
  // placeholder is short, the «#» hint is a line under it, and «Eintragen» is a send icon
  // (phone sweep 14.11.2026 – the long placeholder was clipped).
  const isPhone = useIsMobile()
  const [text, setText] = useState(correcting?.text ?? "")
  const [linked, setLinked] = useState<IncidentChoice | null>(null)
  // A Pendenz's due time (block 27), set with the clock key; desk only.
  const [due, setDue] = useState<Date | null>(null)
  const [dueOpen, setDueOpen] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [highlight, setHighlight] = useState(0)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [pickerQuery, setPickerQuery] = useState("")
  const focusInputOnClose = useRef(false)
  // One id per line until the server took it: a retry after a lost answer is the SAME line.
  const clientId = useRef(newClientId())
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (correcting) inputRef.current?.focus()
  }, [correcting])

  const choices = useMemo<IncidentChoice[]>(
    () =>
      operations.map((op: NumberedOperation) => ({
        id: op.id,
        label: operationLabel(op),
        number: op.number,
        detail: getIncidentTypeLabel(op.incidentType),
        closed: op.status === "complete",
      })),
    [operations],
  )
  // E: into the line, linked to the selected card — or to nothing when none is
  // selected, so an earlier link never rides along onto the new line. Focus after the
  // sheet's own open focus, which would otherwise take the caret straight back; not
  // tied to this effect's cleanup, since consuming the request re-runs it at once.
  // Once per request — `choices` changes with every board update, so it and the rest are
  // read through an effect event.
  const composeAt = composeRequest?.at
  const startCompose = useEffectEvent(() => {
    if (!composeRequest || correcting) return
    const choice = composeRequest.incidentId ? (choices.find((c) => c.id === composeRequest.incidentId) ?? null) : null
    if (choice?.id !== linked?.id) {
      clientId.current = newClientId() // another link is another write
      setLinked(choice)
    }
    onComposeHandled()
    setTimeout(() => inputRef.current?.focus(), 60)
  })
  useEffect(() => startCompose(), [composeAt])

  const query = correcting || pickerOpen ? null : incidentQuery(text)
  const suggestions = query === null ? [] : suggestIncidents(query, choices)
  const pickerSuggestions = suggestIncidents(pickerQuery, choices)
  const listOpen = query !== null

  const pick = (choice: IncidentChoice, shortcut = true) => {
    clientId.current = newClientId() // another link is another write
    setLinked(choice)
    if (shortcut) setText((v) => stripIncidentQuery(v) + (stripIncidentQuery(v) ? " " : ""))
    else {
      focusInputOnClose.current = true
      setPickerOpen(false)
    }
    setHighlight(0)
    inputRef.current?.focus()
  }

  const submit = async () => {
    const body = text.trim()
    if (sending) return
    // An empty send says so under the line instead of a grey button.
    if (!body) {
      setError(t("textRequired"))
      focusFirstBlockingField([INPUT_ID])
      return
    }
    setSending(true)
    setError(null)
    try {
      const entry = correcting
        ? await apiClient.correctJournal(eventId, correcting.entry.id, { client_id: clientId.current, text: body })
        : await apiClient.appendJournal(eventId, {
            client_id: clientId.current,
            text: body,
            incident_id: linked?.id ?? null,
            due_at: due?.toISOString() ?? null,
          })
      clientId.current = newClientId()
      setText("")
      setLinked(null)
      setDue(null)
      onWritten(entry)
    } catch (e) {
      console.error("journal write failed", e)
      // The line stays in the field; sending again reuses its id, so it lands once. A Pendenz
      // on an archived Ereignis fails every time: say why.
      setError(ApiError.archivedReason(e) ?? t("saveFailed"))
    } finally {
      setSending(false)
    }
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (listOpen && suggestions.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault()
        setHighlight((h) => (h + 1) % suggestions.length)
        return
      }
      if (e.key === "ArrowUp") {
        e.preventDefault()
        setHighlight((h) => (h - 1 + suggestions.length) % suggestions.length)
        return
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault()
        pick(suggestions[Math.min(highlight, suggestions.length - 1)])
        return
      }
    }
    // Backspace at the start of an empty line takes the Einsatz off, like a token field.
    if (e.key === "Backspace" && !text && linked && !correcting) {
      e.preventDefault()
      clientId.current = newClientId()
      setLinked(null)
      return
    }
    if (e.key === "Escape" && correcting) {
      e.preventDefault()
      e.stopPropagation()
      onCancelCorrection()
      return
    }
    if (e.key === "Enter") {
      e.preventDefault()
      void submit()
    }
  }

  return (
    <div className="relative shrink-0 border-t pt-2.5">
      {listOpen && (
        <div
          role="listbox"
          aria-label={t("linkTitle")}
          className="absolute inset-x-0 bottom-full mb-1 rounded-md border bg-popover p-1 shadow-md"
        >
          {suggestions.length === 0 ? (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">{t("linkNone")}</p>
          ) : (
            suggestions.map((s, i) => (
              <button
                key={s.id}
                type="button"
                role="option"
                aria-selected={i === highlight}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(s)}
                className={cn(
                  "flex w-full min-h-[44px] cursor-pointer items-center gap-2 rounded-sm px-2 text-left text-sm",
                  i === highlight ? "bg-muted" : "hover:bg-muted/60",
                )}
              >
                <Hash className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{s.label}</span>
                <span className={cn("shrink-0 text-xs text-muted-foreground", s.closed && "italic")}>
                  {s.closed ? t("linkClosed") : s.detail}
                </span>
              </button>
            ))
          )}
        </div>
      )}

      {correcting && (
        <div className="mb-1.5 flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          <span className="min-w-0 truncate">{t("correcting", { text: correcting.text ?? "" })}</span>
          <button
            type="button"
            onClick={onCancelCorrection}
            className="inline-flex min-h-8 min-w-8 phone:min-h-11 phone:min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-sm hover:bg-muted hover:text-foreground"
            aria-label={t("cancelCorrection")}
            title={t("cancelCorrection")}
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        {/* The Einsatz sits IN the line, in front of the text it belongs to: a square
            link button while there is none, the chip once there is. Was a labelled
            button on a row of its own above the field (owner, 10.10.2026: «sticks
            out like a sore thumb»). `#` in the field does the same from the keyboard. */}
        {!correcting && linked ? (
          <span
            className="inline-flex h-[var(--field-h,36px)] min-w-0 max-w-[40%] shrink-0 items-center gap-1 rounded-md border border-sel-edge bg-sel-wash pl-2 text-xs text-sel-foreground"
            data-testid="journal-linked"
          >
            <Hash className="size-3 shrink-0" aria-hidden="true" />
            <span className="truncate" title={linked.label}>{linked.label}</span>
            <button
              type="button"
              onClick={() => {
                clientId.current = newClientId()
                setLinked(null)
                inputRef.current?.focus()
              }}
              className="inline-flex h-full min-w-8 shrink-0 cursor-pointer items-center justify-center rounded-r-md hover:bg-sel-edge/30"
              aria-label={t("unlink")}
              title={t("unlink")}
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </span>
        ) : !correcting && choices.length > 0 ? (
          <Popover open={pickerOpen} onOpenChange={(open) => {
            setPickerOpen(open)
            if (open) { setPickerQuery(""); setHighlight(0) }
          }}>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="icon"
                // Exactly the field's height: `size="icon"` alone carries a 44px minimum,
                // which stood the button taller than the 36px line beside it. On touch
                // screens `--field-h` is 44px itself, so the touch target is kept there.
                className="size-(--field-h) min-h-0 min-w-0 shrink-0 text-muted-foreground"
                disabled={sending}
                aria-label={t("linkTitle")}
                title={t("linkHint")}
              >
                <Link2 className="size-4" aria-hidden="true" />
              </Button>
            </PopoverTrigger>
            <PopoverContent data-sheet-layer side="top" align="start" className="w-80 max-w-[calc(100vw-2rem)] p-2" onCloseAutoFocus={(event) => {
              if (!focusInputOnClose.current) return
              event.preventDefault()
              focusInputOnClose.current = false
              inputRef.current?.focus()
            }}>
              <SearchInput
                value={pickerQuery}
                onValueChange={(value) => { setPickerQuery(value); setHighlight(0) }}
                aria-label={t("linkSearch")}
                placeholder={t("linkSearchPlaceholder")}
                title={t("linkSearchScope")}
                onKeyDown={(event) => {
                  if (pickerSuggestions.length === 0) return
                  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                    event.preventDefault()
                    const delta = event.key === "ArrowDown" ? 1 : -1
                    setHighlight((h) => (h + delta + pickerSuggestions.length) % pickerSuggestions.length)
                  } else if (event.key === "Enter") {
                    event.preventDefault()
                    pick(pickerSuggestions[Math.min(highlight, pickerSuggestions.length - 1)], false)
                  }
                }}
              />
              <div role="listbox" aria-label={t("linkTitle")} className="mt-1">
                {pickerSuggestions.length === 0 ? (
                  <p className="px-2 py-1.5 text-xs text-muted-foreground">{t("linkNone")}</p>
                ) : pickerSuggestions.map((s, i) => (
                  <button
                    key={s.id}
                    type="button"
                    role="option"
                    aria-selected={i === highlight}
                    onClick={() => pick(s, false)}
                    className={cn(
                      "flex min-h-[44px] w-full cursor-pointer items-center gap-2 rounded-sm px-2 text-left text-sm",
                      i === highlight ? "bg-muted" : "hover:bg-muted/60",
                    )}
                  >
                    <span className="min-w-0 flex-1 break-words">{s.label}</span>
                    <span className={cn("shrink-0 text-xs text-muted-foreground", s.closed && "italic")}>
                      {s.closed ? t("linkClosed") : s.detail}
                    </span>
                  </button>
                ))}
              </div>
            </PopoverContent>
          </Popover>
        ) : null}
        {!correcting && !isPhone && (
          <DueKey
            due={due}
            open={dueOpen}
            onOpenChange={setDueOpen}
            disabled={sending}
            onChange={(next) => {
              clientId.current = newClientId() // another due time is another write
              setDue(next)
            }}
            onBackToText={() => inputRef.current?.focus()}
          />
        )}
        <Input
          ref={inputRef}
          id={INPUT_ID}
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            setHighlight(0)
            // A changed line is a new write. Only an UNCHANGED resend reuses the id — the
            // server answers a reused id with different text as a conflict (409).
            clientId.current = newClientId()
            if (error) setError(null)
          }}
          onKeyDown={onKeyDown}
          placeholder={t(correcting ? "placeholderCorrect" : isPhone ? "placeholderShort" : "placeholder")}
          aria-label={t(correcting ? "placeholderCorrect" : "inputLabel")}
          autoComplete="off"
          enterKeyHint="send"
          maxLength={2000}
          className="min-w-0 flex-1"
          {...fieldMessageProps(INPUT_ID, error ? "error" : null)}
        />
        {isPhone ? (
          <Button
            type="submit"
            size="icon"
            disabled={sending}
            className="size-(--field-h) min-h-0 min-w-0 shrink-0"
            aria-label={t(correcting ? "submitCorrect" : "submit")}
          >
            {sending ? <ShellLoader /> : <SendHorizontal className="size-4" aria-hidden="true" />}
          </Button>
        ) : (
          <Button type="submit" size="sm" disabled={sending} className="shrink-0 gap-1.5 min-h-[var(--field-h,36px)]">
            {sending && <ShellLoader />}
            {t(correcting ? "submitCorrect" : "submit")}
          </Button>
        )}
      </form>
      {isPhone && !correcting && !linked && choices.length > 0 && !error && (
        <p className="mt-1 text-xs text-muted-foreground">{t("hashHint")}</p>
      )}
      <FormMessage id={formMessageId(INPUT_ID)} className="mt-1">
        {error}
      </FormMessage>
    </div>
  )
}

/**
 * The clock key of the entry line (block 27): a popover with «in 15'», «in 30'», «in 1h» or a
 * clock time – a time not later than now means tomorrow, and says so. Once set, the key is a
 * chip «fällig 01:00 · morgen» with ✕.
 */
function DueKey({
  due,
  open,
  onOpenChange,
  disabled,
  onChange,
  onBackToText,
}: {
  due: Date | null
  open: boolean
  onOpenChange: (open: boolean) => void
  /** A line is being sent: its due time stays as it is (a retry reuses the same write). */
  disabled: boolean
  onChange: (due: Date | null) => void
  /** A choice was made and the popover closed: the caret goes back into the text. */
  onBackToText: () => void
}) {
  const t = useTranslations("journal.pendenzen")
  const [clock, setClock] = useState("")
  // Radix gives the focus back to the key on close; after a choice it goes to the text instead.
  const backToText = useRef(false)
  const onDone = () => {
    backToText.current = true
    onOpenChange(false)
  }
  const later = due !== null && isLaterDay(due.getTime(), Date.now())
  const presets = [15, 30, 60] as const
  return (
    <Popover open={open} onOpenChange={(next) => {
      onOpenChange(next)
      if (next) setClock(due ? formatClock(due.getTime()) : "")
    }}>
      {due ? (
        <span
          className="inline-flex h-[var(--field-h,36px)] shrink-0 items-center gap-1 rounded-md border border-sel-edge bg-sel-wash pl-2 text-xs text-sel-foreground"
          data-testid="journal-due-chip"
        >
          <PopoverTrigger asChild>
            <button
              type="button"
              className="inline-flex h-full cursor-pointer items-center gap-1 whitespace-nowrap disabled:cursor-default disabled:opacity-60"
              disabled={disabled}
              aria-label={t("dueKey")}
            >
              <AlarmClock className="size-3.5 shrink-0" aria-hidden="true" />
              {t(later ? "dueChipTomorrow" : "dueChip", { time: formatClock(due.getTime()) })}
            </button>
          </PopoverTrigger>
          <button
            type="button"
            onClick={() => onChange(null)}
            disabled={disabled}
            className="inline-flex h-full min-w-8 shrink-0 cursor-pointer items-center justify-center rounded-r-md hover:bg-sel-edge/30 disabled:cursor-default disabled:opacity-60"
            aria-label={t("dueClear")}
            title={t("dueClear")}
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </span>
      ) : (
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="size-(--field-h) min-h-0 min-w-0 shrink-0 text-muted-foreground"
            disabled={disabled}
            aria-label={t("dueKey")}
            title={t("dueKey")}
          >
            <AlarmClock className="size-4" aria-hidden="true" />
          </Button>
        </PopoverTrigger>
      )}
      <PopoverContent
        data-sheet-layer
        side="top"
        align="start"
        className="w-72 p-3"
        onCloseAutoFocus={(event) => {
          if (!backToText.current) return
          event.preventDefault()
          backToText.current = false
          onBackToText()
        }}
      >
        <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("dueTitle")}</p>
        <div className="grid grid-cols-3 gap-2">
          {presets.map((minutes) => (
            <Button
              key={minutes}
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                onChange(dueFrom({ minutes }, Date.now()))
                onDone()
              }}
            >
              {/* «in 1h», not the board's «1h 0'»: a round offer, not a measured time */}
              {t("in", { duration: minutes % 60 === 0 ? `${minutes / 60}h` : formatDuration(minutes * 60_000) })}
            </Button>
          ))}
        </div>
        <label className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
          {t("dueClock")}
          <Input
            type="time"
            value={clock}
            onChange={(e) => {
              setClock(e.target.value)
              const next = dueFrom({ clock: e.target.value }, Date.now())
              if (next) onChange(next)
            }}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return
              e.preventDefault()
              onDone()
            }}
            className="w-32 font-mono tabular-nums"
          />
          {due && later && <span>{t("tomorrow", { date: formatDay(due.getTime()) })}</span>}
        </label>
      </PopoverContent>
    </Popover>
  )
}
