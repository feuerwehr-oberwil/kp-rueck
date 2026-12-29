"use client"

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { dropTargetForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter'
import { cn } from '@/lib/utils'
import { PriorityGlyph } from '@/components/ui/priority-glyph'
import { COLUMN_HEADER_CLASS, STATUS_ACCENT, type BoardColumn } from '@/lib/kanban-utils'
import {
  computeEdgeOverflow,
  pageTargetFor,
  scrollTargetFor,
  type BoardScrollGeometry,
  type EdgeOverflow,
} from '@/lib/board-edge-overflow'
import type { Operation, OperationStatus } from '@/lib/contexts/operations-context'
import type { BoardDropTarget } from '@/lib/board-drag'

const NONE: EdgeOverflow = { left: [], right: [] }

function measure(scroller: HTMLElement): BoardScrollGeometry {
  const style = getComputedStyle(scroller)
  const box = scroller.getBoundingClientRect()
  const origin = box.left + scroller.clientLeft - scroller.scrollLeft
  const columns = Array.from(scroller.querySelectorAll<HTMLElement>('[data-column]'), (el) => {
    const r = el.getBoundingClientRect()
    return { id: el.dataset.column ?? '', left: r.left - origin, right: r.right - origin }
  })
  return {
    scrollLeft: scroller.scrollLeft,
    clientWidth: scroller.clientWidth,
    scrollWidth: scroller.scrollWidth,
    padLeft: parseFloat(style.paddingLeft) || 0,
    padRight: parseFloat(style.paddingRight) || 0,
    columns,
  }
}

/** Column `id`'s own control: its fold handle, or the folded strip itself. */
function columnButton(scroller: HTMLElement, id: string): HTMLElement | null {
  const column = scroller.querySelector<HTMLElement>(`[data-column="${id}"]`)
  return column?.matches('button') ? column : column?.querySelector<HTMLElement>('button') ?? null
}

/**
 * Watches the board scroller (`#kanban-main`, passed as the element once it is mounted) and
 * says which columns are hidden past each edge. Re-measures on scroll, on resize (sidebars,
 * window) and when columns are swapped in or out (a fold replaces the column with its strip).
 * `scrollToColumn` brings one back; `pageToward` moves the board one screen toward a side.
 */
export function useBoardEdgeOverflow(scroller: HTMLElement | null) {
  const [overflow, setOverflow] = useState<EdgeOverflow>(NONE)

  useEffect(() => {
    if (!scroller) return
    let frame = 0
    const update = () => {
      frame = 0
      const next = computeEdgeOverflow(measure(scroller))
      setOverflow((prev) =>
        prev.left.join() === next.left.join() && prev.right.join() === next.right.join() ? prev : next,
      )
    }
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update) }

    schedule()
    scroller.addEventListener('scroll', schedule, { passive: true })
    const resize = new ResizeObserver(schedule)
    resize.observe(scroller)
    // childList only: cards and columns coming and going, not every ticking clock.
    const mutations = new MutationObserver(schedule)
    mutations.observe(scroller, { childList: true, subtree: true })
    return () => {
      if (frame) cancelAnimationFrame(frame)
      scroller.removeEventListener('scroll', schedule)
      resize.disconnect()
      mutations.disconnect()
    }
  }, [scroller])

  const scrollToColumn = useCallback((id: string) => {
    if (!scroller) return
    const left = scrollTargetFor(measure(scroller), id)
    if (left === null) return
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    scroller.scrollTo({ left, behavior: reduce ? 'auto' : 'smooth' })
    // The chip is about to vanish under the keyboard user's focus: hand focus to the column
    // it named, without a second scroll.
    columnButton(scroller, id)?.focus({ preventScroll: true })
  }, [scroller])

  const pageToward = useCallback((side: 'left' | 'right') => {
    if (!scroller) return
    const g = measure(scroller)
    const left = pageTargetFor(g, side)
    if (left === null) return
    // The chips are fitted anew for the new page, so the summary chip leaves a keyboard
    // user's focus behind: hand it to the revealed column nearest the chip's edge whose
    // button the new page shows in full – a column can be revealed by its last 96px only.
    // Measured before the scroll: without smooth motion the scroll moves everything at once.
    const after = computeEdgeOverflow({ ...g, scrollLeft: left })[side]
    const revealed = computeEdgeOverflow(g)[side].filter((id) => !after.includes(id))
    const view = scroller.getBoundingClientRect().left + scroller.clientLeft
    const shift = left - g.scrollLeft
    const shown = (el: HTMLElement) => {
      const r = el.getBoundingClientRect()
      return r.left - shift >= view && r.right - shift <= view + g.clientWidth
    }
    const target = (side === 'right' ? [...revealed].reverse() : revealed)
      .map((id) => columnButton(scroller, id))
      .find((el) => el !== null && shown(el))
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    scroller.scrollTo({ left, behavior: reduce ? 'auto' : 'smooth' })
    target?.focus({ preventScroll: true })
  }, [scroller])

  return { ...(scroller ? overflow : NONE), scrollToColumn, pageToward }
}

/** Finished work does not fly a Hoch signal – same reasoning as `isOverdue`. Also the
 *  column header's «▲ n» mark (droppable-column.tsx). */
export const FINISHED: readonly OperationStatus[] = ['returning', 'complete']

type ChipColumn = Pick<BoardColumn, "id">

/** What one chip shows – also what its width depends on. */
interface ChipFacts {
  column: ChipColumn
  count: number
  high: number
}

function chipFacts(columns: ReadonlyArray<ChipColumn>, ids: readonly string[], operations: readonly Operation[]): ChipFacts[] {
  return columns.filter((c) => ids.includes(c.id)).map((column) => {
    const ops = operations.filter((op) => column.id === op.status)
    const high = FINISHED.includes(column.id) ? 0 : ops.filter((op) => op.priority === 'high').length
    return { column, count: ops.length, high }
  })
}

interface EdgeChipProps extends ChipFacts {
  side: 'left' | 'right'
  onShow: (id: string) => void
  /** `named`: the short column name, no «n Hoch» and no chevron. `compact`: no name either. What is
   *  left out stays in the tooltip and the accessible name. */
  form: 'full' | 'named' | 'compact'
}

/** One hidden column: chevron toward its edge, status bar, title, count – with the card's Hoch
 *  mark (`PriorityGlyph`) before the count while the column holds a Hoch (r21: it was a red
 *  corner dot, which read as an unread badge and said it by colour alone).
 *  A real button, and a drop target for its column – a card dragged onto it lands there.
 *  `form` says how much of it shows when the bar runs short. */
function EdgeChip({ column, count, high, side, onShow, form }: EdgeChipProps) {
  const t = useTranslations('kanban')
  const ref = useRef<HTMLButtonElement | null>(null)
  const [isOver, setIsOver] = useState(false)
  const title = t(`columns.${column.id}`)

  useEffect(() => {
    const element = ref.current
    if (!element) return
    return dropTargetForElements({
      element,
      canDrop: ({ source }) => source.data.type === 'operation',
      getData: () => ({ type: 'column', columnId: column.id }) satisfies BoardDropTarget,
      onDragEnter: () => setIsOver(true),
      onDragLeave: () => setIsOver(false),
      onDrop: () => setIsOver(false),
    })
  }, [column.id])

  const chevron = form !== 'named' && <span aria-hidden className="shrink-0 text-muted-foreground">
    {side === 'right' ? <ChevronRight className="size-4" /> : <ChevronLeft className="size-4" />}
  </span>
  return (
    <button
      ref={ref}
      type="button"
      data-edge-tab={column.id}
      onClick={() => onShow(column.id)}
      aria-label={t('edgeTabs.label', { title, count, high })}
      title={t('edgeTabs.label', { title, count, high })}
      className={cn(
        'flex h-8 shrink-0 cursor-pointer items-center gap-2 rounded-sm border border-border bg-card transition-colors hover:bg-secondary',
        form === 'full' ? 'px-2.5' : 'px-1.5',
        form === 'named' && 'gap-1.5',
        isOver && 'drop-zone-active',
      )}
    >
      {side === 'left' && chevron}
      {/* The status key: a 3 × 14px bar in the column's header-line colour, 6px to the
          label (the button's 8px gap less 2). At 1–2px it read as a pipe, «| RÜCKFAHRT». */}
      <span aria-hidden className={cn('-mr-0.5 h-3.5 w-[3px] shrink-0 rounded-full', STATUS_ACCENT[column.id]?.dot)} />
      {form === 'full' && <span aria-hidden className={cn(COLUMN_HEADER_CLASS, 'whitespace-nowrap')}>{title}</span>}
      {form === 'named' && (
        <span aria-hidden className="whitespace-nowrap text-xs font-semibold">
          {column.id === 'enroute' ? t('edgeTabs.enrouteShort') : title}
        </span>
      )}
      {/* The board card's Hoch drawing (a 12px mark), 8px before the count; the button's
          name already says «n Hoch», so the glyph stays out of the accessibility tree. */}
      {high > 0 && (
        <span aria-hidden className="-mr-0.5 flex shrink-0">
          <PriorityGlyph priority="high" size="card" />
        </span>
      )}
      <span aria-hidden className="inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-sm bg-foreground/10 px-1.5 text-foreground type-label tabular-nums">
        {count}
      </span>
      {high > 0 && form === 'full' && (
        <span aria-hidden className="whitespace-nowrap text-xs font-semibold text-destructive">
          {t('edgeTabs.high', { count: high })}
        </span>
      )}
      {side === 'right' && chevron}
    </button>
  )
}

/** Every hidden column of one side as ONE chip (sweep 04.12.2026, block 5 A) – the step after
 *  compact, when the bar has no room for a chip per column: one status bar per column,
 *  «4 Spalten», the Hoch mark, the Einsätze count, «2 Hoch». A click moves the board one screen
 *  toward that side. Not a drop target: it stands for several columns. The header keeps its
 *  room – the search gives way first (`data-edge-room` on the bar, board-header.tsx). */
function EdgeSummaryChip({ facts, side, onPage }: { facts: ChipFacts[]; side: 'left' | 'right'; onPage: (side: 'left' | 'right') => void }) {
  const t = useTranslations('kanban')
  const count = facts.reduce((sum, f) => sum + f.count, 0)
  const high = facts.reduce((sum, f) => sum + f.high, 0)
  const columns = facts.map((f) => t(`columns.${f.column.id}`)).join(', ')
  const label = t('edgeTabs.summaryLabel', { columns, count, high, side })
  const chevron = <span aria-hidden className="shrink-0 text-muted-foreground">
    {side === 'right' ? <ChevronRight className="size-4" /> : <ChevronLeft className="size-4" />}
  </span>
  return (
    <button
      type="button"
      data-edge-summary={side}
      onClick={() => onPage(side)}
      aria-label={label}
      title={label}
      className="flex h-8 shrink-0 cursor-pointer items-center gap-2 rounded-sm border border-border bg-card px-2.5 transition-colors hover:bg-secondary"
    >
      {side === 'left' && chevron}
      {/* One status key per hidden column, in board order – the same bars the single chips carry. */}
      <span aria-hidden className="-mr-0.5 flex shrink-0 gap-0.5">
        {facts.map((f) => (
          <span key={f.column.id} className={cn('h-3.5 w-[3px] rounded-full', STATUS_ACCENT[f.column.id]?.dot)} />
        ))}
      </span>
      <span aria-hidden className={cn(COLUMN_HEADER_CLASS, 'whitespace-nowrap')}>{t('edgeTabs.summary', { count: facts.length })}</span>
      {high > 0 && (
        <span aria-hidden className="-mr-0.5 flex shrink-0">
          <PriorityGlyph priority="high" size="card" />
        </span>
      )}
      <span aria-hidden className="inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-sm bg-foreground/10 px-1.5 text-foreground type-label tabular-nums">
        {count}
      </span>
      {high > 0 && (
        <span aria-hidden className="whitespace-nowrap text-xs font-semibold text-destructive">
          {t('edgeTabs.high', { count: high })}
        </span>
      )}
      {side === 'right' && chevron}
    </button>
  )
}

/** The steps the bar goes down until it fits. On `named` and `summary` the header makes the room
 *  (`data-edge-room`, board-header.tsx). */
const NEXT_FIT = { full: 'named', named: 'compact', compact: 'summary', summary: 'none', none: 'none' } as const
type Fit = keyof typeof NEXT_FIT

interface BoardEdgeChipBarProps {
  /** The hidden column ids per side, from `useBoardEdgeOverflow`. */
  left: readonly string[]
  right: readonly string[]
  columns: ReadonlyArray<ChipColumn>
  /** The operations the board draws (after search/filter) – the chip counts match the columns. */
  operations: readonly Operation[]
  onShow: (id: string) => void
  /** The summary chip's click: one screen toward its side (`pageToward`). */
  onPage: (side: 'left' | 'right') => void
}

/**
 * The columns out of view – or showing less than `MIN_READABLE_PX` (D7, 08.11.2026) – as
 * chips in the board's top bar (UX-DESKTOP-07, owner pick «C», 2026-10-25): left-hidden ones
 * at the bar's start, right-hidden ones at its end, nothing laid over the board – a partly
 * visible column, its cards and the sidebar handles stay clear. Fills the free room between
 * the Ereignis title and the search. When the full chips do not fit there, they keep their short
 * names and the search gives up the room (`named`, «Disponiert ▲ 6»); then they turn compact
 * («6 ›»); and when not even those fit (a laptop with both sidebars) each side becomes one
 * summary chip («4 Spalten · 11 · 2 Hoch ›», `EdgeSummaryChip`) whose room the header keeps.
 * Only when the header cannot hold even that (a very narrow window) does the bar stay empty
 * rather than show a clipped chip. Empty when every column shows.
 */
export function BoardEdgeChipBar({ left, right, columns, operations, onShow, onPage }: BoardEdgeChipBarProps) {
  const t = useTranslations('kanban')
  const ref = useRef<HTMLDivElement | null>(null)
  const [room, setRoom] = useState(0)
  const [fit, setFit] = useState<Fit>('full')

  const chips = { left: chipFacts(columns, left, operations), right: chipFacts(columns, right, operations) }

  // Fit again from full whenever what the chips show or the room changes – a count gaining
  // a digit or a new «1 Hoch» widens a chip (state reset during render, so the check below
  // always sees the full chips first).
  const shown = (facts: ChipFacts[]) => facts.map((f) => `${f.column.id}:${f.count}:${f.high}`).join()
  const fitKey = `${shown(chips.left)}|${shown(chips.right)}|${room}`
  const [fittedFor, setFittedFor] = useState(fitKey)
  if (fittedFor !== fitKey) {
    setFittedFor(fitKey)
    setFit('full')
  }

  // The room, from what the steps do not move: the header's width less the clock
  // and tabs (`data-header-fixed`) and the title's full text (`data-header-title`, its
  // scrollWidth whether cut or not) – board-header.tsx. The bar's own width will not do:
  // two of the steps change how the header shares out its width.
  useEffect(() => {
    const header = ref.current?.closest('header')
    if (!header) return
    const fixed = header.querySelector<HTMLElement>('[data-header-fixed]')
    const title = header.querySelector<HTMLElement>('[data-header-title]')
    const measure = () =>
      setRoom(Math.round(header.clientWidth - (fixed?.offsetWidth ?? 0) - (title?.scrollWidth ?? 0)))
    const resize = new ResizeObserver(measure)
    for (const el of [header, fixed, title]) if (el) resize.observe(el)
    return () => resize.disconnect()
  }, [])

  const keepsRoom = fit === 'named' || fit === 'summary'

  // Before paint: chips that overflow the room step down (`NEXT_FIT`). Where the header makes the
  // room the chips do not shrink, so that step overflows only when the title side they stand in
  // (the bar's parent) cannot hold them beside the shortest title.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || fit === 'none') return
    const side = el.parentElement
    const over = keepsRoom
      ? !!side && side.scrollWidth > side.clientWidth
      : el.scrollWidth > el.clientWidth
    if (over) setFit(NEXT_FIT[fit])
  }, [fit, keepsRoom, fitKey])

  const nav = (side: 'left' | 'right') => chips[side].length > 0 && fit !== 'none' && (
    <nav
      aria-label={t(side === 'left' ? 'edgeTabs.navLeft' : 'edgeTabs.navRight')}
      className={cn('flex shrink-0 items-center gap-1.5', side === 'right' && 'ml-auto')}
    >
      {/* A side with one hidden column keeps that column's own chip: it names it. */}
      {fit === 'summary' && chips[side].length > 1
        ? <EdgeSummaryChip facts={chips[side]} side={side} onPage={onPage} />
        : chips[side].map((facts) => (
          <EdgeChip key={facts.column.id} {...facts} side={side} onShow={onShow} form={fit === 'named' || fit === 'compact' ? fit : 'full'} />
        ))}
    </nav>
  )

  // `overflow-hidden` keeps the overflowing step from showing for the one measuring render;
  // the padding keeps the focus ring unclipped (and `-mx-1` the chips in line). Where the
  // header makes the room the bar takes its chips' width (`shrink-0`, nothing to clip, no negative
  // margin – it would count as overflow above) and the header makes the room for it
  // (`data-edge-room`, board-header.tsx).
  return (
    <div
      ref={ref}
      data-edge-room={keepsRoom ? fit : undefined}
      className={cn(
        'flex items-center gap-1.5 overflow-hidden px-1 py-1',
        keepsRoom ? 'shrink-0' : '-mx-1 min-w-0 flex-1',
      )}
    >
      {nav('left')}
      {nav('right')}
    </div>
  )
}
