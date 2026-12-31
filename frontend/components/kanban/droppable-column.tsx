"use client"

import type { VehicleDrivers } from "@/lib/hooks/use-vehicle-drivers"
import type { MoveTo } from "@/lib/move-in-list"
import { useCallback, useEffect, useRef, useState, memo } from "react"
import { useTranslations } from "next-intl"
import { dropTargetForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter'
import { type Operation, type Material } from "@/lib/contexts/operations-context"
import { DraggableOperation } from "./draggable-operation"
import { type CardViewSettings } from "@/lib/card-view"
import type { OperationDetailSection, OperationDetailTab } from "@/lib/hooks/use-operation-detail-shortcuts"
import { useMinuteTick } from "@/components/ui/incident-time"
import { COLUMN_HEADER_CLASS, STATUS_ACCENT, isOverdue, type BoardColumn } from "@/lib/kanban-utils"
import { getIncidentLocationLabel } from "@/lib/incident-types"
import { cn } from "@/lib/utils"
import { areOperationListsEqual } from "@/lib/operation-equality"
import { Button } from "@/components/ui/button"
import { ShortcutTooltip } from "@/components/ui/shortcut-tooltip"
import { ScrollEndFade } from "@/components/ui/scroll-end-fade"
import { ArrowUpDown, ChevronLeft, ChevronRight } from "lucide-react"
import { SIDE_PANEL_MEDIA_QUERY } from "@/lib/layout-breakpoints"
import { useMediaQuery } from "@/lib/hooks/use-media-query"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import type { BoardDropTarget } from "@/lib/board-drag"
import { PriorityGlyph } from "@/components/ui/priority-glyph"
import { nextHidden, useHiddenCards, type JumpDirection } from "@/lib/column-hidden-high"
import { requestIncidentHighlight } from "@/lib/notification-highlight"
import { FINISHED } from "./board-edge-chips"

interface DroppableColumnProps {
  column: BoardColumn
  operations: Operation[]
  onRemoveCrew: (operationId: string, personnelId: string) => void
  onRemoveMaterial: (operationId: string, materialId: string) => void
  onRemoveVehicle: (operationId: string, vehicleId: string) => void
  onToggleDriverStay?: (operationId: string, vehicleId: string) => void
  onRemoveReko?: (operationId: string) => void
  /** A card was clicked. `tab`/`section` are the block that was hit — the card
   *  routes now (Reko block → Reko tab, a resource row → Übersicht/Ressourcen);
   *  undefined means "the card as a whole". Plumbing only, see
   *  draggable-operation.tsx. */
  onCardClick: (operation: Operation, tab?: OperationDetailTab, section?: OperationDetailSection) => void
  onCardSelect?: (operation: Operation, tab?: OperationDetailTab, section?: OperationDetailSection) => void
  onCardHover: (opId: string | null) => void
  highlightedOperationId: string | null
  selectedOperationId?: string | null
  hoveredOperationId?: string | null
  isDraggingRef: React.MutableRefObject<boolean>
  materials: Material[]
  formatLocation: (address: string) => string
  setOperationRef?: (id: string, element: HTMLDivElement | null) => void
  onAssignResource?: (resourceType: 'crew' | 'vehicles' | 'materials', operationId: string) => void
  onAssignReko?: (operationId: string) => void
  onToggleNachbarhilfe?: (operationId: string) => void
  onToggleAmWarten?: (operationId: string) => void
  onToggleZuFuss?: (operationId: string) => void
  /** Editor-only: archive the incident (status → complete) directly from the card. */
  onRequestComplete?: (operationId: string) => void
  /** Editor-only: ask to DELETE the incident — for a card that was never an
   *  incident (a typo, a double entry). Confirmed by the board's delete dialog. */
  onRequestDelete?: (operationId: string) => void
  /** Reorder a card inside its column without dragging («Nach oben / Nach unten»). */
  onMoveInColumn?: (operationId: string, to: MoveTo) => void
  /** Editor-only: open the "Ressourcen übertragen" dialog for an incident. */
  onTransfer?: (operationId: string) => void
  /** Editor-only: open the Auftrag picker to distribute an incident into a route. */
  onDistributeToAuftrag?: (operationId: string) => void
  /** Editor-only: «Funkdurchsage wiederholen» for an incident already out. */
  onRepeatRadio?: (operationId: string) => void
  /** Which card blocks this device shows — plumbing only, see lib/card-view.ts. */
  cardView?: CardViewSettings
  /** The event's majority Einsatzart; cards whose type matches suppress their
   *  type row. See the computation on the board (app/page.tsx). */
  dominantIncidentType?: string | null
  printerEnabled?: boolean
  /** Vehicle id → driver, loaded ONCE on the board and threaded down. Per-card
   *  it would be one roster fetch per card. */
  vehicleDrivers?: VehicleDrivers
  doubleBookedCrewIds?: Set<string>
  /** False for viewers: cards render without a drag source (read-only board). */
  canDrag?: boolean
  /** Forwarded to cards: notifies the sync layer of drag start/end. */
  onDragActiveChange?: (dragging: boolean) => void
  /** Editor-only: apply a one-shot persisted sort to this column. */
  onSort?: (columnId: string, key: 'priority' | 'age' | 'auftrag' | 'type') => void
  /** Folded away by the operator. The board owns this (one per-device set for
   *  all seven columns, see BOARD_COLUMN_COLLAPSE_KEY) rather than each column
   *  keeping its own key — a fold is a statement about the whole board's width. */
  isCollapsed?: boolean
  /** Fold / unfold. Absent = this board does not offer folding at all. */
  onToggleCollapsed?: (columnId: string) => void
  /** A board search or the Abschnitt filter is narrowing the cards: an empty column
   *  then says «Keine Treffer.», not «Noch keine Einsätze.» – false with 21 on the board. */
  searchActive?: boolean
  /** An Übung with no Einsatz yet: this column (the board passes it to «Eingegangen») says
   *  where the Einsätze come from instead of «Noch keine Einsätze.», and stays open for it. */
  trainingEmptyHint?: boolean
}

/**
 * An open column's width: as many WHOLE columns as the board's view holds at 260–320px, up
 * to five – at rest no column shows as a sliver at the edge (hill climb r20: at 1920 with
 * both sidebars «Im Einsatz», the one column with crews out, was a 30px strip). n columns
 * share the view = `#kanban-main`'s content box (`100cqw`, it is the `@container`) plus its
 * right padding (`--board-pr`), less n − 1 gaps of 12px and 6px more, so the n-th ends just
 * inside the view and the next starts just past it. n = 5 from a 1338px box (1920 with both
 * sidebars: Eingegangen … Im Einsatz at 261px), 4 from 1066, 3 from 794 (a 1536 laptop with
 * both sidebars: 315px); the step is where n columns get 260 (272n − 22, for the 16px pad).
 * Never wider at rest than the 320px the board always had, so a board with room for all
 * seven still shows them; a board too narrow for three (the detail panel open on a laptop)
 * keeps 320 rather than going narrow for nothing. Below 260 the cards stop surviving
 * (address, chips): the 1536 laptop would need 232 for four. A fold (48px strip) shifts the
 * sum; a column cut by the edge then draws as always (board-edge-chips.tsx).
 * Whole pixels (`round(down, …, 1px)`): a fractional width left the board's scroll position
 * to rounding – the detail-open board landed 1px apart between two identical renders.
 */
const COLUMN_WIDTH = [
  "min-w-[320px]",
  "@min-[794px]:min-w-[round(down,clamp(260px,calc((100cqw+var(--board-pr,1rem)-30px)/3),320px),1px)]",
  "@min-[1066px]:min-w-[round(down,clamp(260px,calc((100cqw+var(--board-pr,1rem)-42px)/4),320px),1px)]",
  "@min-[1338px]:min-w-[round(down,clamp(260px,calc((100cqw+var(--board-pr,1rem)-54px)/5),320px),1px)]",
].join(" ")

/** How long a jump to a hidden Hoch card takes to land: `scrollToCard` waits 100 + 300 ms,
 *  then scrolls smoothly. */
const JUMP_LANDS_MS = 1500

// Custom comparison: skip re-render if operations for this column haven't actually changed
function arePropsEqual(prev: DroppableColumnProps, next: DroppableColumnProps): boolean {
  // Always re-render if non-operation props changed
  if (
    prev.column !== next.column ||
    prev.highlightedOperationId !== next.highlightedOperationId ||
    prev.selectedOperationId !== next.selectedOperationId ||
    prev.hoveredOperationId !== next.hoveredOperationId ||
    // Identity is enough here — the store hands out one stable object per
    // settings value, and the card runs the field-by-field comparison anyway.
    prev.cardView !== next.cardView ||
    prev.dominantIncidentType !== next.dominantIncidentType ||
    prev.printerEnabled !== next.printerEnabled ||
    prev.vehicleDrivers !== next.vehicleDrivers ||
    prev.materials !== next.materials ||
    prev.doubleBookedCrewIds !== next.doubleBookedCrewIds ||
    prev.canDrag !== next.canDrag ||
    prev.onSort !== next.onSort ||
    prev.isCollapsed !== next.isCollapsed ||
    prev.onToggleCollapsed !== next.onToggleCollapsed ||
    prev.searchActive !== next.searchActive ||
    prev.trainingEmptyHint !== next.trainingEmptyHint
  ) {
    return false
  }

  // Structural compare (lib/operation-equality.ts) rather than a hand-written field list.
  // This comparator is the OUTER memo gate: a field the list forgot never reached the
  // card's own comparator at all, and the hand list here had drifted well behind what the
  // cards draw (nachbarhilfeNote, locationDisplay, contactPhone, the pickup fields,
  // the vehicle call signs, …). The walk compares by value, which is also what the data needs —
  // the ApiIncident → Operation mapper rebuilds arrays, Dates and Maps on every sync, so
  // identity checks would report "changed" on every poll.
  return areOperationListsEqual(prev.operations, next.operations)
}

export const DroppableColumn = memo(function DroppableColumn({
  column,
  operations,
  onRemoveCrew,
  onRemoveMaterial,
  onRemoveVehicle,
  onToggleDriverStay,
  onRemoveReko,
  onCardClick,
  onCardSelect,
  onCardHover,
  highlightedOperationId,
  selectedOperationId,
  hoveredOperationId,
  isDraggingRef,
  materials,
  formatLocation,
  setOperationRef,
  onAssignResource,
  onAssignReko,
  onToggleNachbarhilfe,
  onToggleAmWarten,
  onToggleZuFuss,
  onRequestComplete,
  onRequestDelete,
  onMoveInColumn,
  onTransfer,
  onDistributeToAuftrag,
  onRepeatRadio,
  cardView,
  dominantIncidentType,
  printerEnabled,
  vehicleDrivers,
  doubleBookedCrewIds,
  canDrag,
  onDragActiveChange,
  onSort,
  isCollapsed: isFoldedByOperator = false,
  onToggleCollapsed,
  searchActive = false,
  trainingEmptyHint = false,
}: DroppableColumnProps) {
  const t = useTranslations('kanban')
  const tDash = useTranslations('kanban.dashboard')
  const columnTitle = t(`columns.${column.id}`)
  // User tests kept mixing up the two right-most columns, so their header
  // tooltip spells out the distinction instead of repeating the title.
  const columnTooltip = column.id === 'returning' || column.id === 'complete'
    ? t('column.statusDistinctionHint')
    : columnTitle
  // The column's accent, worn as a 2px rule and a dot instead of the old
  // pastel wash: the hue still identifies the column at a glance, but stops
  // painting a seventh of the screen behind the cards. `column.id` IS a status
  // (see kanban-utils), so the lookup cannot miss.
  const accent = STATUS_ACCENT[column.id]
  /** What accepts a dropped card: the column body when the column is open, the
   *  folded strip when it is not. One ref for both — they are two different
   *  elements and only ever one of them is mounted, so a callback ref keeps the
   *  drop-target effect honest without branching on element type. */
  const dropRef = useRef<HTMLElement | null>(null)
  const [isOver, setIsOver] = useState(false)
  const [isManuallyExpanded, setIsManuallyExpanded] = useState(false)
  // On large screens (2xl+), columns stay expanded — collapsing only helps on smaller screens
  const isLargeScreen = useMediaQuery(SIDE_PANEL_MEDIA_QUERY, false)

  // Only a *click* scrolls; a column that was already folded at load must not
  // yank the board sideways on every mount.
  const keepInViewRef = useRef(false)
  const requestKeepInView = () => {
    keepInViewRef.current = true
  }

  const isEmpty = operations.length === 0
  // Two ways a column ends up narrow, and the operator's wins:
  //  1. they folded it (persisted, whole-board set — `isFoldedByOperator`);
  //  2. it is empty and the board is too narrow to spend a column on nothing.
  //
  // `isOver` is deliberately NOT in here any more. It used to expand an
  // auto-folded column the moment a card was dragged over it, which swapped the
  // strip for a full column mid-drag — the drop target unmounted under the
  // pointer and re-registered somewhere else. The strip is a real drop target
  // instead (it lights up), so a drag can land on a folded column
  // without the board re-laying itself out under the cursor.
  const isCollapsed =
    isFoldedByOperator || (isEmpty && !trainingEmptyHint && !isManuallyExpanded && !isLargeScreen)

  // The open body as state as well: the Hoch watch below needs the element, not a ref.
  // A stable callback, or every render would detach and attach it (null, then el).
  const [body, setBody] = useState<HTMLElement | null>(null)
  const bodyRef = useCallback((el: HTMLDivElement | null) => {
    dropRef.current = el
    setBody(el)
  }, [])

  // Hoch cards scrolled out of the open column (kp-rueck-9): «▲ n» beside the count, a
  // click jumps to the next one. Finished columns fly no Hoch signal, as on the edge chips.
  const highIds = isCollapsed || FINISHED.includes(column.id)
    ? []
    : operations.filter((op) => op.priority === 'high').map((op) => op.id)
  const measuredHigh = useHiddenCards(body, highIds)
  // The measure lags a live move by a frame: a card that just left the column or Hoch is out.
  const stillHigh = (id: string) => highIds.includes(id)
  const hiddenHigh = { above: measuredHigh.above.filter(stillHigh), below: measuredHigh.below.filter(stillHigh) }
  const hiddenHighCount = hiddenHigh.above.length + hiddenHigh.below.length
  const hiddenHighLabel = t('column.hiddenHigh', {
    count: hiddenHighCount,
    where: hiddenHigh.above.length === 0 ? 'below' : hiddenHigh.below.length === 0 ? 'above' : 'both',
  })
  // Which way the last jump went: the next click keeps going that way while there is more.
  const jumpDirectionRef = useRef<JumpDirection>('down')
  // The cards jumps are still on their way to (id → when): clicks before they land go on to
  // the next card each time. A card leaves the set once its heading shows (it landed – a
  // later scroll that hides it again makes it a target again), or after `JUMP_LANDS_MS`.
  const pendingJumpsRef = useRef(new Map<string, number>())
  for (const id of pendingJumpsRef.current.keys()) {
    if (!hiddenHigh.above.includes(id) && !hiddenHigh.below.includes(id)) pendingJumpsRef.current.delete(id)
  }
  /** Scroll to, ring and open the next hidden Hoch card – what pointing at a card does on the
   *  board (notification-highlight.ts). `allowModal: false`, as for a sidebar binding: on a
   *  narrow desktop a modal would cover the card the jump just ringed. The mark may vanish
   *  under a keyboard user's focus, so focus goes to the card (its roving tab stop). */
  const showHiddenHigh = () => {
    const pending = pendingJumpsRef.current
    const now = Date.now()
    for (const [id, at] of pending) if (now - at >= JUMP_LANDS_MS) pending.delete(id)
    const target = nextHidden(hiddenHigh, jumpDirectionRef.current, new Set(pending.keys()))
    if (!target) return
    jumpDirectionRef.current = target.direction
    pending.set(target.id, now)
    requestIncidentHighlight(target.id, { allowModal: false })
    body?.querySelector<HTMLElement>(`[data-incident-id="${target.id}"]`)?.focus({ preventScroll: true })
  }

  /** Fold from the open header. */
  const collapse = () => {
    requestKeepInView()
    onToggleCollapsed?.(column.id)
  }

  /** Unfold from the strip. Clears BOTH reasons a column can be narrow — an
   *  empty column that the operator had also folded would otherwise stay a
   *  strip and the click would read as «nothing happened». */
  const expand = () => {
    requestKeepInView()
    if (isFoldedByOperator) onToggleCollapsed?.(column.id)
    setIsManuallyExpanded(true)
  }

  // Something in here has sat past the board's own warning threshold. It stays
  // visible on the folded strip: a column that hides its overdue incident
  // behind a title is exactly what folding must not do. The dot alone only says
  // "something", which is the one thing nobody can act on — so it carries the
  // names of the incidents that tripped it, up to three, on hover. Same
  // treatment as the wall board.
  //
  // `isOverdue` and not the bare age: finished work (`complete`, `returning`)
  // has no overdue state, so the folded ABGESCHLOSSEN column stops flying a red
  // dot for incidents that were dealt with two hours ago.
  useMinuteTick()
  const overdueOps = isCollapsed ? operations.filter(isOverdue) : []
  const overdueTitle = overdueOps.length > 0
    ? t('column.overdueTitle', {
        count: overdueOps.length,
        titles: overdueOps.slice(0, 3).map((op) => getIncidentLocationLabel(op)).join(', ')
          + (overdueOps.length > 3 ? ` ${t('column.overdueMore', { count: overdueOps.length - 3 })}` : ''),
      })
    : undefined

  // Folding a column changes its width by hundreds of pixels, which shoves every
  // column after it sideways — so the one you just clicked can end up outside the
  // scrollport and the click reads as "the column disappeared". «Abgeschlossen»
  // showed this worst, sitting at the far right, but an empty column folding in
  // the middle of a wide board does it too.
  //
  // BOTH directions, not just opening: closing moves the board just as far.
  // And a DOM query rather than a ref, because the collapsed strip and the
  // expanded column are two different elements — the ref that survives the
  // toggle is whichever one is not mounted. `data-column` is on both.
  useEffect(() => {
    if (!keepInViewRef.current) return
    keepInViewRef.current = false
    document
      .querySelector(`[data-column="${column.id}"]`)
      // `nearest`, not `end`: bring it back only as far as it takes to be
      // visible, so a column that never left the viewport does not jump.
      ?.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' })
  }, [isCollapsed, column.id])

  // The manual expand only ever answers the auto-fold, so it is spent the
  // moment the column has cards of its own. An operator fold is untouched by
  // this — it lives in the board's persisted set, not here.
  useEffect(() => {
    if (!isEmpty) setIsManuallyExpanded(false)
  }, [isEmpty])

  useEffect(() => {
    const element = dropRef.current
    if (!element) return

    return dropTargetForElements({
      element,
      canDrop: ({ source }) => {
        return source.data.type === "operation"
      },
      getData: () => ({ type: "column", columnId: column.id }) satisfies BoardDropTarget,
      onDragEnter: () => setIsOver(true),
      onDragLeave: () => setIsOver(false),
      onDrop: () => setIsOver(false),
    })
  }, [column.id, isCollapsed])

  // Folded view — a narrow strip, and still a full drop target: an incident can
  // be dragged straight onto it (the strip lights up on drag-over)
  // without the column having to unfold first.
  //
  // A real <button>, so the fold is reachable and reversible from the keyboard
  // — the strip is the ONLY way back for a column the operator has folded.
  if (isCollapsed) {
    return (
      <button
        type="button"
        ref={(el) => { dropRef.current = el }}
        data-column={column.id}
        className={cn(
          // Width is CONSTANT: hover and drag-over speak through colour only.
          // The strip used to grow to w-16 on both, which shifted every column
          // to its right whenever the pointer crossed it — nothing on the board
          // may move because the pointer moved.
          // Neutral body, accent as a 2px top rule — the strip follows the
          // open header's no-wash treatment.
          "flex w-12 flex-shrink-0 cursor-pointer flex-col items-center gap-2 overflow-hidden rounded-lg border border-border bg-card pb-3 transition-colors hover:bg-foreground/10",
          isOver && "drop-zone-active"
        )}
        onClick={expand}
        aria-expanded={false}
        aria-label={t('column.ariaLabelWithCount', { title: columnTitle, count: operations.length })}
        title={t('column.collapsedHint', { title: columnTitle, count: operations.length })}
      >
        <span aria-hidden className={cn("h-0.5 w-full", accent?.dot)} />
        <ChevronRight className="size-4 text-muted-foreground" />
        {/* The count is the whole safety case for folding: the strip must never
            let the board hide that something is sitting in here. Same badge as
            the open header, not a quieter one. */}
        <span className="relative inline-flex items-center justify-center h-6 min-w-6 px-1.5 rounded-sm bg-foreground/10 text-foreground type-label tabular-nums">
          {operations.length}
          {overdueTitle && (
            <span
              title={overdueTitle}
              aria-label={overdueTitle}
              className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-destructive"
            />
          )}
        </span>
        {/* Same title as the expanded header, so the same treatment. */}
        <span className={cn(COLUMN_HEADER_CLASS, "[writing-mode:vertical-rl]")}>
          {columnTitle}
        </span>
      </button>
    )
  }

  // No width transition: the column fits the board (`COLUMN_WIDTH`), so opening the detail
  // panel resizes it, and an animated width moved the cards under `scrollToCard`'s target.
  return (
    <div data-column={column.id} className={cn("flex max-w-[420px] flex-1 flex-col transition-[opacity,background-color,box-shadow]", COLUMN_WIDTH)}>
      <div className="mb-2">
        {/* The accent as a 2px rule above the header, not a wash behind it. */}
        <div aria-hidden className={cn("h-0.5 rounded-full", accent?.dot)} />
        <div className="flex items-center justify-between gap-1 px-1 pt-1.5">
          {/* The fold handle sits left of the title, where the wall board puts
              it — same disclosure chevron, same place, so the two screens teach
              one gesture. Its own <button> rather than the whole header, which
              the wall board can afford but this one cannot: the header also
              carries the sort menu, and a button inside a button is not a
              control. */}
          {/* `-ml-2` / the right group's `gap-1`: the 32px buttons draw a 14px glyph, so
              their blank sides give back the 12px a 260px column needs for «REKO
              ABGESCHLOSSEN» and «DISPONIERT / ANFAHRT» whole (r20); the chevron then
              stands over the cards' left edge. */}
          {onToggleCollapsed && (
            <ShortcutTooltip label={t('column.collapse')}>
              <Button
                variant="ghost"
                size="icon-xs"
                className="-ml-2"
                onClick={collapse}
                aria-expanded
                aria-label={`${columnTitle}: ${t('column.collapse')}`}
              >
                <ChevronLeft className="size-3.5" />
              </Button>
            </ShortcutTooltip>
          )}
          {/* min-w-0 + truncate: the title is the only part that may give way. A long
              column name must not push the sort/collapse controls off the header. */}
          {/* COLUMN_HEADER_CLASS — caps, like every header: a label must not
              read like an item (Bastian's verdict from the field round). */}
          <h2 className={cn("min-w-0 flex-1 truncate", COLUMN_HEADER_CLASS)} title={columnTooltip}>{columnTitle}</h2>
          <div className="flex items-center gap-1">
            {onSort && (
              <DropdownMenu>
                <ShortcutTooltip label={tDash('sort.label')}>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`${columnTitle}: ${tDash('sort.label')}`}
                    >
                      <ArrowUpDown className="size-3.5" />
                    </Button>
                  </DropdownMenuTrigger>
                </ShortcutTooltip>
                <DropdownMenuContent align="end">
                  <DropdownMenuLabel>{tDash('sort.label')}</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => onSort(column.id, 'priority')}>{tDash('sort.priority')}</DropdownMenuItem>
                  <DropdownMenuItem onClick={() => onSort(column.id, 'age')}>{tDash('sort.age')}</DropdownMenuItem>
                  <DropdownMenuItem onClick={() => onSort(column.id, 'auftrag')}>{tDash('sort.auftrag')}</DropdownMenuItem>
                  <DropdownMenuItem onClick={() => onSort(column.id, 'type')}>{tDash('sort.type')}</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            {/* The card's own Hoch mark and how many are out of sight, in the
                destructive tint – red means priority on this board. */}
            {hiddenHighCount > 0 && (
              <button
                type="button"
                data-hidden-high
                onClick={showHiddenHigh}
                title={hiddenHighLabel}
                aria-label={`${columnTitle}: ${hiddenHighLabel}`}
                className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-sm bg-destructive/10 px-1.5 text-destructive type-label tabular-nums transition-colors hover:bg-destructive/20"
              >
                <PriorityGlyph priority="high" size="card" decorative />
                {hiddenHighCount}
              </button>
            )}
            {/* No overdue dot here, unlike the folded strip and the wall board:
                every card in an open column already carries its own age chip,
                and a second signal for the same fact is noise. */}
            <span className="inline-flex items-center justify-center h-6 min-w-6 px-1.5 rounded-sm bg-foreground/10 text-foreground type-label tabular-nums">
              {operations.length}
            </span>
          </div>
        </div>
      </div>

      <div
        ref={bodyRef}
        data-board-scroll
        // Takes the focus back when a card's ✕ goes with what it deleted (`useReturnFocus`) – not
        // the card: a focused card reads as the selected one, and the keys act on that.
        data-focus-home
        tabIndex={-1}
        className={cn(
          // `overscroll-y-contain`, NOT `overscroll-contain`: a column body with
          // `overflow-y: auto` has its `overflow-x: visible` computed to `auto`,
          // so it counts as a horizontal scroll container with nothing to
          // scroll. Containing BOTH axes made it swallow every horizontal
          // trackpad delta instead of chaining it to `#kanban-main`, which left
          // the board's own scrollbar as the only way to pan sideways.
          // Horizontal inset is px-1 (4px), not the old p-2: cards span the
          // column, and 4px is exactly what the card's drag-over cue needs —
          // ring-2 + ring-offset-2 sit outside the card's border box and this
          // container clips (overflow-y:auto computes overflow-x to auto, and a
          // box-shadow never scrolls). The right 4px doubles as the scrollbar
          // gutter so the bar does not sit on the cards.
          // No bottom padding: the `ScrollEndFade` closing the list is its end room.
          "flex-1 space-y-3 overflow-y-auto overscroll-y-contain pt-2 px-1 rounded-lg outline-none transition-all min-h-[200px] relative",
          isOver && operations.length === 0 && "drop-zone-active"
        )}
        role="region"
        aria-label={t('column.ariaLabel', { title: columnTitle })}
      >
        {/* Empty state hint when dragging over */}
        {isOver && operations.length === 0 && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <p className="text-sm text-foreground/70 font-medium">{t('column.dropHere')}</p>
          </div>
        )}

        {/* Empty state. Plain text, no hover/cursor affordance: it used to be a
            button that folded the column, but nothing about it said so — it read
            as something clickable that "doesn't work". Folding lives on the
            header's own control, where it is labelled. */}
        {isEmpty && !isOver && trainingEmptyHint && !searchActive && (
          <div data-testid="training-empty-hint" className="rounded-lg border border-dashed border-border bg-muted/30 p-4 text-sm">
            <p className="font-medium text-foreground">{t('column.empty')}</p>
            <p className="mt-1.5 text-muted-foreground">{t('column.trainingEmpty')}</p>
            <p className="mt-1.5 text-muted-foreground">{t('column.trainingEmptyOwn')}</p>
          </div>
        )}
        {isEmpty && !isOver && !(trainingEmptyHint && !searchActive) && (
          <div className="flex items-center justify-center h-32">
            <p className="text-sm text-muted-foreground select-none">
              {searchActive ? t('column.noMatches') : t('column.empty')}
            </p>
          </div>
        )}

        {/* flex gap instead of space-y: gap is applied by the container and
            can't be lost to sibling-selector/margin edge cases when cards are
            re-parented by live (websocket) status moves */}
        <div className="flex flex-col gap-3">
          {operations.map((operation, index) => (
            <div
              key={operation.id}
              ref={(el) => setOperationRef?.(operation.id, el)}
            >
              <DraggableOperation
                operation={operation}
                onRemoveCrew={(personnelId) => onRemoveCrew(operation.id, personnelId)}
                onRemoveMaterial={(materialId) => onRemoveMaterial(operation.id, materialId)}
                onRemoveVehicle={(vehicleId) => onRemoveVehicle(operation.id, vehicleId)}
                onToggleDriverStay={onToggleDriverStay ? (vehicleId) => onToggleDriverStay(operation.id, vehicleId) : undefined}
                onRemoveReko={onRemoveReko ? () => onRemoveReko(operation.id) : undefined}
                onClick={(tab, section) => onCardClick(operation, tab, section)}
                onSelect={(tab, section) => onCardSelect?.(operation, tab, section)}
                onHover={onCardHover}
                isHighlighted={highlightedOperationId === operation.id}
                isSelected={selectedOperationId === operation.id}
                isHovered={hoveredOperationId === operation.id}
                isDraggingRef={isDraggingRef}
                materials={materials}
                index={index}
                formatLocation={formatLocation}
                onAssignResource={onAssignResource}
                onAssignReko={onAssignReko ? () => onAssignReko(operation.id) : undefined}
                onToggleNachbarhilfe={onToggleNachbarhilfe ? () => onToggleNachbarhilfe(operation.id) : undefined}
                onToggleAmWarten={onToggleAmWarten ? () => onToggleAmWarten(operation.id) : undefined}
                onToggleZuFuss={onToggleZuFuss ? () => onToggleZuFuss(operation.id) : undefined}
                onRequestComplete={onRequestComplete ? () => onRequestComplete(operation.id) : undefined}
                onRequestDelete={onRequestDelete ? () => onRequestDelete(operation.id) : undefined}
                onMoveInColumn={onMoveInColumn ? (to) => onMoveInColumn(operation.id, to) : undefined}
                onTransfer={onTransfer ? () => onTransfer(operation.id) : undefined}
                onDistributeToAuftrag={onDistributeToAuftrag ? () => onDistributeToAuftrag(operation.id) : undefined}
                onRepeatRadio={onRepeatRadio ? () => onRepeatRadio(operation.id) : undefined}
                cardView={cardView}
                dominantIncidentType={dominantIncidentType}
                printerEnabled={printerEnabled}
                vehicleDrivers={vehicleDrivers}
                doubleBookedCrewIds={doubleBookedCrewIds}
                canDrag={canDrag}
                onDragActiveChange={onDragActiveChange}
              />
            </div>
          ))}
        </div>
        {/* While cards wait below, the last 24px fade into the board instead of a card
            cut flat at the footer (hill climb r21, the sidebars' and the detail's ramp).
            `-mt-3` takes back the 12px `space-y-3` puts before it, so at the end it is
            the column's whole end room. */}
        <ScrollEndFade surface="board" className="-mt-3" />
      </div>
    </div>
  )
}, arePropsEqual)
