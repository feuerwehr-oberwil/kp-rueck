"use client"

import type { VehicleDrivers } from "@/lib/hooks/use-vehicle-drivers"
import type { MoveTo } from "@/lib/move-in-list"
import { IncidentNumber } from "@/components/ui/incident-number"
import { useEffect, useRef, useState, memo } from "react"
import { useTranslations } from "next-intl"
import Link from "next/link"
import { Card } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { DuplicateFlag } from '@/components/duplicates/duplicate-flag'
import { KpFrontLinkBand, linkMark } from '@/components/kanban/kp-front-link-band'
import { NewAddressBand, NewAddressQuestion } from '@/components/kanban/new-address-band'
import { PickupBadge } from "@/components/kanban/pickup-badge"
import { FieldRequestCardRows } from "@/components/kanban/field-requests"
import { FieldStatusNudge } from "@/components/kanban/field-status-nudge"
import { CardResources } from "@/components/kanban/card-resources"
import { DanachBand } from "@/components/kanban/danach-band"
import { CardContextMenu } from "@/components/kanban/card-context-menu"
import { CardNote } from "@/components/notes/card-note"
import { NewestNote } from "@/components/notes/newest-note"
import { CardFlagPopoverContent, type CardFlag, type FlagEdit } from "@/components/kanban/card-flag-popover"
import { KpFrontChip, KpFrontRadioPopover } from "@/components/kanban/kp-front-chip"
import { Popover, PopoverAnchor } from "@/components/ui/popover"
import {
  ContextMenu,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import { Siren, AlertTriangle, Binoculars, Map, Building2, Timer, Phone, Axe, Waypoints, FileText, FileCheck, XCircle } from 'lucide-react'
import { draggable, dropTargetForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter'
import { combine } from '@atlaskit/pragmatic-drag-and-drop/combine'
import { attachClosestEdge, extractClosestEdge, type Edge } from '@atlaskit/pragmatic-drag-and-drop-hitbox/closest-edge'
import { DropIndicator } from '@atlaskit/pragmatic-drag-and-drop-react-drop-indicator/box'
import { type Operation, type Material } from "@/lib/contexts/operations-context"
import { sameCheckedOut, sameCrew, sameVehicles } from "@/lib/operation-equality"
import { takesAssignments } from "@/lib/assignable"
import { isResourceDrag, type BoardDragSource, type BoardDropTarget } from "@/lib/board-drag"
import { rapportApplies } from "@/lib/rapport-visibility"
import { useGroups } from "@/lib/contexts/groups-context"
import { useEvent } from "@/lib/contexts/event-context"
import { IncidentTimeRow } from "@/components/ui/incident-time"
import { getIncidentLocationLabel, getIncidentTypeLabel } from "@/lib/incident-types"
import { AddressText } from "./address-text"
import { PRIORITY_CARD_CLASSES } from "@/lib/priority"
import { PriorityGlyph } from "@/components/ui/priority-glyph"
import { DEFAULT_CARD_VIEW, cardViewEquals, type CardViewSettings } from "@/lib/card-view"
import { sameNotes } from "@/lib/notes"
import type { OperationDetailSection, OperationDetailTab } from "@/lib/hooks/use-operation-detail-shortcuts"
import { telHref } from "@/lib/phone"
import { isContextMenuKey, openContextMenuAt } from "@/lib/keyboard-context-menu"
import { cn } from "@/lib/utils"
import { WALL_TEXT_WRAP } from "@/lib/kanban-utils"
import { formatDurationHours } from "@/lib/duration"
import { metaFacts } from "@/lib/meta-line"
import { SIDE_PANEL_BREAKPOINT, SIDE_PANEL_MEDIA_QUERY } from "@/lib/layout-breakpoints"
import { useMediaQuery } from "@/lib/hooks/use-media-query"
import { emitAppEvent } from '@/lib/app-events'

const widthHasSidePanel = () => window.innerWidth >= SIDE_PANEL_BREAKPOINT

interface DraggableOperationProps {
  operation: Operation
  onRemoveCrew: (personnelId: string) => void
  onRemoveMaterial: (materialId: string) => void
  onRemoveVehicle: (vehicleId: string) => void
  onToggleDriverStay?: (vehicleId: string) => void
  onRemoveReko?: () => void
  /** Open the detail as a modal (small screens). `tab`/`section` carry WHERE the
   *  click was aimed — see `openDetail` below; omitted for a click on the card
   *  as a whole, which lands on whichever tab the operator was last in. */
  onClick: (tab?: OperationDetailTab, section?: OperationDetailSection) => void
  /** Same intent, expressed as a selection for the side panel (large screens). */
  onSelect?: (tab?: OperationDetailTab, section?: OperationDetailSection) => void
  onHover: (opId: string | null) => void
  isHighlighted?: boolean
  /** Clicked — the card the keys that CHANGE something act on. Also the card's
   *  one tab stop: the board is a composite widget, so exactly one card is
   *  tabbable at a time and the arrow keys move between them. */
  isSelected?: boolean
  /** The pointer is over this card. Was called `isKeyboardFocused`, which it
   *  never was — the board had no keyboard focus at all until the roving
   *  tabindex below, and a prop claiming otherwise made the two impossible to
   *  tell apart while adding it. */
  isHovered?: boolean
  isDraggingRef: React.MutableRefObject<boolean>
  materials: Material[]
  index: number
  /** No longer read by the card — the heading uses `getIncidentLocationLabel`,
   *  which prefers the server's `location_display`. Still declared because the
   *  board and `droppable-column.tsx` thread it in; drop it there and here in
   *  one go. */
  formatLocation: (address: string) => string
  onAssignResource?: (resourceType: 'crew' | 'vehicles' | 'materials', operationId: string) => void
  onAssignReko?: () => void
  onToggleNachbarhilfe?: () => void
  onToggleAmWarten?: () => void
  onToggleZuFuss?: () => void
  /** Editor-only: archive the incident (status → complete) directly from the card. */
  onRequestComplete?: () => void
  /** Editor-only: ask to DELETE the incident. «Abschliessen» is the normal way
   *  off the board; this one is for a card that was never an incident (a typo,
   *  a double entry) and must not turn up in the Ereignisbericht as handled
   *  work. The board owns the confirmation dialog. */
  onRequestDelete?: () => void
  /** Reorder inside the column without dragging; the board decides whether anything moves. */
  onMoveInColumn?: (to: MoveTo) => void
  /** Editor-only: open the "Ressourcen übertragen" dialog for this incident. */
  onTransfer?: () => void
  /** Editor-only: open the Auftrag picker to distribute this incident into a route. */
  onDistributeToAuftrag?: () => void
  /** Editor-only: «Funkdurchsage wiederholen» from the card menu. */
  onRepeatRadio?: () => void
  /** Which detail blocks this device shows. See lib/card-view.ts — the address,
   *  the priority marker and every warning/status chip are deliberately NOT in
   *  here. Pass a stable object: the memo comparator reads it field by field,
   *  but a fresh identity every render still costs nine comparisons per card. */
  cardView?: CardViewSettings
  /** The event's majority Einsatzart. When this card's type matches it, the
   *  type row is suppressed — in a storm every card saying «Elementarereignis»
   *  is ink without information, and the one deviating card should be the one
   *  that stands out. Null/undefined = no majority, every type renders. */
  dominantIncidentType?: string | null
  printerEnabled?: boolean
  /** Vehicle id → driver, as the detail panel shows it. Threaded in from the
   *  board rather than fetched here: one roster call, not one per card. */
  vehicleDrivers?: VehicleDrivers
  /** Personnel ids of crew members currently assigned to >1 incident — surface conflict styling. */
  doubleBookedCrewIds?: Set<string>
  /** False for viewers: don't register the drag source at all — a drag whose
   *  PATCH is guaranteed to 403 must not offer a working-looking affordance. */
  canDrag?: boolean
  /** Notifies the sync layer that a card drag started/ended so remote reloads
   *  queue for the duration (a mid-drag reload aborts the native drag). */
  onDragActiveChange?: (dragging: boolean) => void
}

// The boundary between the card's three sections — Kopf/Meldung, Ressourcen,
// Reko. Everything inside a section keeps the plain 8px rhythm; only these two
// boundaries get a rule, because Ressourcen and Reko are the two blocks that are
// genuinely a different kind of fact from the incident's own data.
//
// The rule belongs to whichever block OPENS a section, never to a wrapper: a
// section that renders nothing (Kompakt, a route stop whose resources live on
// the Auftrag, an incident without a Reko) then takes its rule with it and
// cannot leave an orphan line above nothing.
const SECTION_RULE = 'border-t pt-2'

// One of the card's 24px buttons in the age row (map, Reko, Rapport, and the
// source tiles drawn the same size beside them). `relative hit-area` pads the
// target to 26px without drawing more (globals.css); under 32px tall, so
// `rounded-sm` (DESIGN.md → Corners).
const CARD_ACTION = 'relative hit-area inline-flex size-6 items-center justify-center rounded-sm transition-colors'

/**
 * «Echt-Alarm» — the one legitimate per-incident training marker.
 *
 * Übung belongs to the Ereignis as a whole and is drawn on the window chrome
 * (`components/training-mode-chrome.tsx`), never repeated per card. This badge
 * is the exception, and only because it says the opposite: a genuine dispatch
 * alarm was attached to a drill, so THIS card deviates from the Ereignis around
 * it. Its Ausalarmierung is simulated and its overdue thresholds are 50% longer
 * — the same two facts the pool's attach dialog names — but the thing at the
 * address is real.
 *
 * Same warning treatment as that dialog, and the word carries it: colour alone
 * would read as one more «Übung» tint on an amber-framed board.
 *
 * Its own component so that only the handful of cards actually born from a real
 * alarm subscribe to the event context — the card body stays behind its memo.
 */
function RealAlarmBadge() {
  const t = useTranslations('kanban')
  const { selectedEvent } = useEvent()
  if (!selectedEvent?.training_flag) return null
  return (
    <div className="flex flex-wrap items-center gap-1 text-xs">
      <Badge
        data-testid="real-alarm-badge"
        variant="secondary"
        className="min-w-0 max-w-full shrink border border-warning/60 bg-warning/15 text-warning-foreground text-xs px-1.5 py-0.5 font-normal flex items-center gap-1"
        title={t('card.realAlarmTooltip')}
      >
        <AlertTriangle className="h-3 w-3 flex-shrink-0" />
        <span className="truncate">{t('card.realAlarmBadge')}</span>
      </Badge>
    </div>
  )
}

// Priority visual configuration — bold borders for quick scanning. The table
// itself lives in lib/priority.ts, which every surface that draws a priority
// now imports; the copy that used to sit here drifted from it (grey vs emerald
// low) and from the display card's copy of the copy.
// All cards always have border-l-4 to prevent layout shifts on hover/select.

function DraggableOperationBase({
  operation,
  onRemoveCrew,
  onRemoveMaterial,
  onRemoveVehicle,
  onToggleDriverStay,
  onRemoveReko,
  onClick,
  onSelect,
  onHover,
  isHighlighted,
  isSelected,
  isHovered,
  isDraggingRef,
  materials,
  index,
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
  cardView = DEFAULT_CARD_VIEW,
  dominantIncidentType,
  printerEnabled,
  vehicleDrivers,
  doubleBookedCrewIds,
  canDrag = true,
  onDragActiveChange,
}: DraggableOperationProps) {
  const t = useTranslations('kanban')
  const tFeld = useTranslations('feld.board')
  // The type row renders only when it deviates from the event's normal case —
  // see `dominantIncidentType` on the props.
  const showEinsatzartRow =
    cardView.einsatzart && operation.incidentType !== dominantIncidentType
  // The board's own wording for the Reko verdict — one label per fact, so the
  // card and the detail never disagree about what «Kein Einsatz nötig» is called.
  const tRekoSection = useTranslations('reko.reportSection')
  const ref = useRef<HTMLDivElement>(null)
  const [isDragging, setIsDragging] = useState(false)
  const [isOver, setIsOver] = useState(false)
  const [closestEdge, setClosestEdge] = useState<Edge | null>(null)
  // Does a side panel sit beside the board? The server and the hydrating render
  // answer yes: the selection frame below is gated on this, and a card that renders
  // unstyled for one frame on a board that does have the side panel is exactly the
  // flicker we are avoiding. A click only happens after hydration, so it always
  // gets the real answer. jsdom (no matchMedia) reads the width.
  const isLargeScreen = useMediaQuery(SIDE_PANEL_MEDIA_QUERY, true, widthHasSidePanel)
  const { groups } = useGroups()

  // Auftrag (route) membership chip — opening the Aufträge sheet is signalled to
  // the page via a window event, avoiding prop threading through the
  // column/side-panel render trees.
  const auftrag = operation.groupId ? groups.find((g) => g.id === operation.groupId) : undefined
  const auftragTotal = auftrag ? auftrag.stopIds.length : 0
  // This incident's 1-based position in the route (e.g. "Stop 3/5"). Derive from
  // the resolved stop order; group_position (0-based) is the fallback if the id
  // isn't in stopIds yet (optimistic add mid-sync).
  const auftragStopIndex = auftrag ? auftrag.stopIds.indexOf(operation.id) : -1
  const auftragStopPos = auftrag ? (auftragStopIndex >= 0 ? auftragStopIndex + 1 : operation.groupPosition + 1) : 0
  // Grouped incidents carry no resources themselves — the route owns them.
  const { auftragResources } = operation
  // The progress line's facts: «Stopp 1 von 4», the vehicles, «3 Pers», «1 Gerät».
  const auftragFacts = auftrag && auftragResources
    ? [
        t('card.auftragStopLine', { pos: auftragStopPos, total: auftragTotal }),
        auftragResources.vehicles.map((v) => v.name).join(', '),
        auftragResources.personnel.length ? t('card.auftragPersSummary', { count: auftragResources.personnel.length }) : '',
        auftragResources.materials.length ? t('card.auftragMatSummary', { count: auftragResources.materials.length }) : '',
      ].filter(Boolean)
    : []
  // What the row says, in full — the tooltip's job now that the row has two
  // lines that can each still truncate on a narrow column.
  const auftragTitle = auftrag ? [auftrag.name, ...auftragFacts].join(' · ') : ''

  // What this device actually renders. Resolved once, up front, because the
  // resource block owns a `border-t` divider and its own padding: if the wrapper
  // stayed conditional on "has any resources" while the rows inside became
  // conditional on the view switches, a Kompakt card kept an empty bordered box.
  // A hidden block has to take its separator and its gap with it.
  const showRekoPerson = cardView.reko && !!operation.assignedReko
  const showCrewRow = cardView.mannschaft && !auftrag && operation.crew.length > 0
  const showCheckedOut = cardView.mannschaft && !auftrag && (operation.checkedOutCrew?.length ?? 0) > 0
  const showVehicleRow = cardView.fahrzeuge && !auftrag && (operation.zuFuss || operation.vehicles.length > 0)
  const showMaterialRow = cardView.material && !auftrag && operation.materials.length > 0
  // Nachbarhilfe is a status, not a detail — it stays on every preset, same as
  // the header chips. Kompakt hides what you can look up; it does not hide who
  // else is on the address. It reads as a LABELLED CHIP next to «Am Warten» now
  // (the two are the same kind of fact), so it is no longer a row of the
  // resource block — and no longer a reason to render that block at all, which
  // it used to be for an incident carrying nothing else.
  const showResourceBlock =
    showRekoPerson || showCrewRow || showCheckedOut || showVehicleRow || showMaterialRow
  const showMeldungBlock = cardView.meldung && !!operation.notes
  const showMelderBlock = cardView.melder && !!(operation.contact || operation.contactPhone)
  const showAuftragBlock = cardView.auftrag && !!auftrag
  const showRekoSummary = cardView.reko && !!operation.rekoSummary
  const melderTel = telHref(operation.contactPhone)
  // «Am Warten · Grund», or just the label when nobody typed a reason.
  const amWartenNote = operation.amWartenNote?.trim()
  const amWartenLabel = amWartenNote
    ? `${t('common.amWarten')} · ${amWartenNote}`
    : t('common.amWarten')
  // Nachbarhilfe reads the same way, and for the same reason: «Nachbarhilfe
  // Therwil» is the half that answers whose incident this actually is. It used
  // to be a bare Building2 glyph whose only label was a hover `title` — which on
  // a board driven at speed is no label at all, and the note the operator had
  // typed was invisible on the card entirely.
  const nachbarhilfeNote = operation.nachbarhilfeNote?.trim()
  const nachbarhilfeLabel = nachbarhilfeNote
    ? `${t('common.nachbarhilfe')} · ${nachbarhilfeNote}`
    : t('common.nachbarhilfe')

  // The note popover of «Am Warten» / «Nachbarhilfe» (owner pick 5A, 24.11.2026): opened by
  // the menu row that sets the flag, or by a click on the chip. Editors only (`canDrag`).
  const [flagEdit, setFlagEdit] = useState<FlagEdit | null>(null)
  // The popover of the KP Front chip, in the same place («per Funk abgeglichen»).
  const [kpFrontOpen, setKpFrontOpen] = useState(false)
  // The menu row only queues it: the menu hands focus back to the card as it closes, which
  // would close a popover opened in the same click. `onCloseAutoFocus` opens it instead.
  const pendingFlagEdit = useRef<FlagEdit | null>(null)
  const markFlag = (flag: CardFlag, toggle: (() => void) | undefined) =>
    toggle && (() => {
      const marking = !operation[flag]
      toggle()
      if (marking && canDrag) pendingFlagEdit.current = { flag, mode: 'marked' }
    })
  const flagChipProps = (flag: CardFlag) =>
    canDrag
      ? {
          onClick: (e: React.MouseEvent) => {
            e.stopPropagation()
            setFlagEdit({ flag, mode: 'chip' })
          },
          'aria-haspopup': 'dialog' as const,
          'aria-expanded': flagEdit?.flag === flag,
        }
      : {}

  // Selection is only worth showing while a side panel is on screen to reflect
  // it. Below SIDE_PANEL_BREAKPOINT the detail opens as a modal, so the frame
  // would just sit behind the overlay.
  const showSelectionFrame = !!isSelected && isLargeScreen

  /**
   * The card's ONE way into the detail — every target on the card goes through
   * here, so the drag guard and the panel/modal decision are written once.
   *
   * `tab`/`section` are what the operator pointed AT: the card is not a single
   * click target any more, it routes. A click on the Reko block opens the Reko
   * tab, a click on a crew/vehicle/material row opens Übersicht at its
   * Ressourcen block, and a click on anything else — the address, the Meldung,
   * the Melder, the card's background — carries no target at all and lands on
   * whichever tab that incident was last left in, exactly as before.
   *
   * The guard stays where it was: a click that merely ended a drag must not
   * navigate, and now that there are several targets it has to cover all of
   * them rather than the card's own handler alone.
   */
  const openDetail = (tab?: OperationDetailTab, section?: OperationDetailSection) => {
    if (isDraggingRef.current) return
    // Large screen: select for the sidebar, small screen: open the modal.
    if (isLargeScreen) {
      onSelect?.(tab, section)
    } else {
      onClick(tab, section)
    }
  }

  /** A click handler for one block of the card. It stops the event: the card's
   *  own handler is an ancestor and would otherwise fire straight afterwards
   *  and overwrite the block's target with the untargeted default. Chips,
   *  links and toggles inside a block stop the event themselves (see
   *  RemovableChip, IncidentTime, PickupBadge), so their own action still
   *  wins over the block's. */
  const openDetailFrom =
    (tab: OperationDetailTab, section?: OperationDetailSection) =>
    (event: React.MouseEvent) => {
      event.stopPropagation()
      openDetail(tab, section)
    }


  // Get priority styling configuration
  const priority = operation.priority || 'low'
  // The heading. `getIncidentLocationLabel` prefers the server's
  // `location_display` and only falls back to formatting the raw address here —
  // which is what the map, the wall board and every list already do. The card
  // used to run its own client-side formatter through a prop, so it missed the
  // address fixes the server had (c2f97d18) AND, because a prop the memo
  // comparator ignores cannot trigger a repaint, it kept a stale label until
  // something else repainted the card. `locationDisplay` is in the comparator.
  const locationLabel = getIncidentLocationLabel(operation)

  useEffect(() => {
    const element = ref.current
    if (!element) return

    /** One place decides both hints, so they can never disagree: a card being
     *  reordered gets the edge line and no ring, anything else gets the ring
     *  and no line. */
    const setDropHint = (reorder: boolean, selfData: Record<string | symbol, unknown>) => {
      setIsOver(!reorder)
      setClosestEdge(reorder ? extractClosestEdge(selfData) : null)
    }

    return combine(
      ...(canDrag
        ? [
            draggable({
              element,
              getInitialData: () => ({ type: "operation", operation, index }) satisfies BoardDragSource,
              onDragStart: () => {
                setIsDragging(true)
                isDraggingRef.current = true
                onDragActiveChange?.(true)
              },
              onDrop: () => {
                setIsDragging(false)
                // Sync layer must know immediately — the click-suppression
                // delay below is only for the ref.
                onDragActiveChange?.(false)
                // Delay to prevent click from firing
                setTimeout(() => {
                  isDraggingRef.current = false
                }, 200)
              },
            }),
          ]
        : []),
      dropTargetForElements({
        element,
        // Cards always (a move into or within «Abgeschlossen»); a resource only
        // while the Einsatz takes new assignments – a closed card shows no ring.
        canDrop: ({ source }) => !isResourceDrag(source.data) || takesAssignments(operation),
        getData: ({ input }) => {
          return attachClosestEdge(
            { type: "operation-drop", operationId: operation.id, index } satisfies BoardDropTarget,
            { element, input, allowedEdges: ['top', 'bottom'] }
          )
        },
        // Two drops, two different questions — and until now one answer.
        //
        // Dragging a CARD over a card asks "where in the column?", and the
        // closest-edge line is the right answer. Dragging a PERSON over a card
        // asks "does this card take him?", and the same line answered "insert
        // him between two cards", which is not a thing. It also pulled the aim
        // to the gap BETWEEN cards, so the drop landed on the column instead of
        // the card and looked like drag-and-drop was broken.
        //
        // So the edge line is now for card moves only, and a resource gets a
        // ring around the card it would land on.
        // Enter and move run the SAME body on purpose. An early return in
        // `onDrag` left whatever `onDragEnter` had put there, so a card that
        // never got a clean enter (the drag started on top of it, or the
        // pointer crossed in from a sibling) kept a stale reorder line under a
        // resource drag. Setting state to the value it already holds is a
        // no-op in React, so the repetition costs nothing.
        onDragEnter: ({ self, source }) => setDropHint(source.data.type === "operation", self.data),
        onDrag: ({ self, source }) => setDropHint(source.data.type === "operation", self.data),
        onDragLeave: () => {
          setIsOver(false)
          setClosestEdge(null)
        },
        onDrop: () => {
          setIsOver(false)
          setClosestEdge(null)
        },
      })
    )
  }, [operation, index, isDraggingRef, canDrag, onDragActiveChange])

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        {/* The shell carries the Spotlight dimming, not the card: the card's own
            `transition-all` belongs to its hover/selection states, and putting the
            opacity fade here keeps the two from fighting (see globals.css). */}
        <div className="operation-card-shell relative w-full">
          {closestEdge === 'top' && <DropIndicator edge="top" gap="4px" />}
          <Card
            ref={ref}
            style={{ opacity: isDragging ? 0.5 : 1 }}
            data-testid="incident-card"
            data-incident-id={operation.id}
            // what the Aufträge sheet lets through its backdrop, to be dragged onto an Auftrag
            data-board-card=""
            className={cn(
              // Hover is deliberately faint (/20): selection is expressed by the
              // frame below, so the background is left to say one thing only —
              // "the pointer is here". At /30 the two states looked the same.
              // `scroll-m-4`: a card scrolled to by `scrollToCard` (bell, Feldmeldung,
              // Ressourcen-Bindung) otherwise lands flush against the column edge or
              // the panel beside it, and its highlight ring is what gets clipped —
              // the one part that has to be seen. Applies to both axes.
              'operation-card scroll-m-4 border border-border border-l-4 bg-card/80 backdrop-blur-sm px-4 py-3 transition-all hover:bg-muted/20 cursor-pointer',
              // Priority styling. Kept while the card is selected AND while it is
              // hovered: selection is a neutral frame now and no longer borrows
              // the priority colours, and hover has no business overwriting them
              // either — a high-priority card that loses its red edge, wash and
              // pulse the moment the pointer crosses it is hiding the one thing
              // the operator is scanning for.
              PRIORITY_CARD_CLASSES[priority],
              // The card a dragged person/Gerät would land on. A ring OUTSIDE
              // the card (`ring-offset`) rather than a fill, so it reads as
              // "this whole card takes it" and stays visible on every priority
              // tint — the old `bg-muted/20` was invisible on all of them. Same
              // treatment the side panel's Ressourcen block uses.
              isOver && 'ring-2 ring-sel-line ring-offset-2 ring-offset-background bg-sel-wash',
              // "Hier steht sie" — the answer to a click in the sidebar. The card keeps
              // its brightness while the rest of the board steps back for a moment
              // (Spotlight, see globals.css) and rings twice in ink – the one «this
              // one» signal (COL-05 A). The priority edge, wash and pulse stay: the
              // ring is an outline, which the Hoch pulse's box-shadow cannot eat.
              isHighlighted && 'is-highlighted this-one-ring',
              // Selection («A2»): a 2px selection-blue outline plus the selection
              // wash — the board's «chosen» colour (DESIGN.md → Colour roles),
              // far enough from red that it never competes with the priority a
              // high card already carries. Choices:
              //
              // 1. OUTLINE, not ring/shadow. `priority-high-pulse` animates
              //    `box-shadow` outright (globals.css), which wipes out every
              //    box-shadow utility on the element — that is why the earlier
              //    ring-based selection was invisible on exactly the cards that
              //    matter most. An outline is a separate property, survives the
              //    animation, and is out of flow: 2px of extra frame, zero layout
              //    shift. Offset 2px leaves a gap between the outline and the
              //    card's own border, so the 4px priority edge and the 1px border
              //    stay exactly as they are inside it.
              // 2. The tint is a GRADIENT, not a `bg-*` colour: a background colour
              //    would twMerge away `bg-card/80` — and, on a high-priority card,
              //    its `bg-destructive` wash. A background image layers over
              //    whatever colour the card has.
              //
              // Gated on `showSelectionFrame`, not on `isSelected`: on a screen
              // narrow enough that a click opens the modal instead of the side
              // panel there is nothing for the frame to point at. `isHighlighted`
              // (the notification Spotlight) is a different signal and stays at
              // every width.
              showSelectionFrame && !isHighlighted && 'outline-2 outline-offset-2 outline-sel-line bg-linear-to-b from-sel-wash to-sel-wash',
              // The hovered card, which the READING shortcuts act on — E and
              // Enter open this one's detail. Everything that MUTATES follows
              // the selection frame instead (a pointer wanders across the board
              // while the operator reads; a clicked card does not), so this cue
              // stays deliberately fainter than the frame. Not on the left edge,
              // which belongs to priority: brightening the other three sides
              // says "this one" without overwriting anything.
              isHovered && !isHighlighted && !showSelectionFrame && 'border-t-muted-foreground/40 border-r-muted-foreground/40 border-b-muted-foreground/40',
              // Keyboard focus is always visible, even where the selection frame is
              // suppressed (phones), because there it is the only cue there is.
              // OUTLINE for the same reason as the frame above (1): a ring is a
              // box-shadow utility, and `priority-high-pulse` animates box-shadow,
              // so a focus ring would vanish on exactly the cards that matter most.
              'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sel-line'
            )}
            onMouseEnter={() => onHover(operation.id)}
            onMouseLeave={() => onHover(null)}
            // Roving tabindex: the board is one composite widget, not 40 tab
            // stops. Tab enters at the selected card and leaves again; the
            // arrow keys move between cards (use-kanban-shortcuts.ts). Before
            // this the card root was a plain div, so `selectedOperationId` —
            // which every key that CHANGES something acts on — could only ever
            // be set by a pointer.
            tabIndex={isSelected ? 0 : -1}
            // Enter/Space on the focused card does what a click does. Handled
            // here rather than by the global listener so it follows FOCUS, not
            // the pointer: stopping propagation keeps the window-level
            // hover-Enter from opening a different card than the focused one.
            // Shift+F10 / the menu key do what a right-click does: the card menu.
            onKeyDown={(e) => {
              // Only when the CARD itself has focus. React's onKeyDown also sees
              // what bubbles up from the Reko and Rapport buttons, the «+N»
              // buttons and the map link inside the card — and preventDefault on
              // a bubbled Enter cancels the native activation of the control the
              // operator actually meant, then opens the detail instead of it.
              // Letting those through also sends them to the window listener,
              // where `isActivationTarget` already skips them.
              if (e.target !== e.currentTarget) return
              if (isContextMenuKey(e)) {
                e.preventDefault()
                e.stopPropagation()
                openContextMenuAt(e.currentTarget)
                return
              }
              if (e.key !== 'Enter' && e.key !== ' ') return
              e.preventDefault()
              e.stopPropagation()
              openDetail()
            }}
            // No target: the address, the Meldung, the Melder and the card's
            // own background all say «this incident» and nothing more precise.
            // The blocks that DO say something more precise stop the event
            // before it gets here — see `openDetailFrom`.
            onClick={() => openDetail()}
          >
        {/* The card's rhythm: 12px above and below, 8px between blocks, 8px on
            either side of a section rule, 12px between cards
            (droppable-column.tsx). Tight on purpose — a laptop column has to
            show its fifth card. The sides keep 16px: the height is what costs
            cards per column, and the text measure stays what it was. */}
        <div className="space-y-2">
          {/* The title row: priority mark, number, address — nothing else, so
              the address has the card's full width (U9 B, 08.11.2026). The
              card's buttons used to share this row and broke «Mühlematt- /
              strasse 12» at 1920; they sit in the age row below now. */}
          <div className="flex items-start gap-2">
            <div className="flex items-center flex-shrink-0 mt-0.5">
              {/* The priority mark: the shape says it, the shared mark colour
                  repeats it (Niedrig = the light slate, never a faint grey
                  that reads like a fold chevron). The card folds nowhere. */}
              <PriorityGlyph priority={priority} size="card" />
            </div>
            <div className="min-w-0 flex-1">
              {/* Wraps at a syllable (`WALL_TEXT_WRAP`), never at an arbitrary letter:
                  in a 260px column (droppable-column.tsx, `COLUMN_WIDTH`)
                  «10 Rebbergstrasse 5» has the row to itself, but the longest
                  street names still break. The house number stays with its
                  street (`AddressText`, r21). */}
              {/* `data-card-title`: what the column's «▲ n» counts as seen – number and
                  address, not the Abholung badge below (lib/column-hidden-high.ts). */}
              <h3 data-card-title className={cn("font-bold text-base text-foreground leading-tight", WALL_TEXT_WRAP)}>
                {/* The incident's number — what ⌘K takes («14 tlf meier»). Quiet
                    mono, so the address stays the heading. */}
                <IncidentNumber number={operation.number} className="mr-1.5 text-xs" />
                <AddressText text={locationLabel} />
              </h3>
              {/* Abholung. Deliberately NOT gated on status: completing the
                  card auto-releases the crew while they are still standing at
                  the address, so this is the moment it matters most. */}
              {operation.pickupNeeded && (
                <PickupBadge
                  requestedAt={operation.pickupRequestedAt}
                  note={operation.pickupNote}
                  incidentId={operation.id}
                  canEdit={canDrag}
                  className="mt-1.5"
                />
              )}
            </div>
          </div>

          {/* Directly under the address it is about. */}
          {operation.newAddress &&
            (canDrag ? (
              <NewAddressQuestion operationId={operation.id} newAddress={operation.newAddress} />
            ) : (
              <NewAddressBand newAddress={operation.newAddress} />
            ))}
          <KpFrontLinkBand operation={operation} onOpen={openDetailFrom('overview')} />

          {/* Above «Am Warten» and everything else in this stack: "the thing at
              this address is real" outranks every other qualifier on the card. */}
          {operation.fromRealAlarm && <RealAlarmBadge />}

          {/* An automatic door put this card next to an open one — answered
              right here: «Zusammenführen» or «Kein Duplikat» (R2). */}
          {operation.possibleDuplicateOf && (
            <DuplicateFlag operationId={operation.id} targetId={operation.possibleDuplicateOf} canEdit={canDrag} />
          )}

          {/* What the field asked for and nobody has handled yet (R13) —
              «Material: Tauchpumpe Gr. ×2 — offen». Opens the detail on the
              tab where the list and its buttons are. Stays until «Erledigt»;
              closing the bell entry does not take it away. */}
          {(operation.fieldRequests?.length ?? 0) > 0 && (
            <FieldRequestCardRows requests={operation.fieldRequests ?? []} onOpen={openDetailFrom('rapport')} />
          )}

          {/* «Am Warten», with what is being waited for. The flag alone was a
              tooltip on a clock glyph, which said nothing an operator can act
              on — «wartet auf DL aus Reinach» is the half that decides whether
              somebody has to phone Reinach. The wall display and the printed
              slip have carried the reason all along; this is the surface it was
              typed on. The reason wraps to a second line (12/16, the glyph level
              with the first) and only then clamps, full text in `title`: one line
              ended «bis Kräft…» exactly where the reason starts to matter. */}
          {(operation.amWarten || operation.nachbarhilfe || operation.kpFrontHandoffAt) && (
            <Popover
              open={kpFrontOpen || (!!flagEdit && operation[flagEdit.flag])}
              onOpenChange={(open) => {
                if (open) return
                setFlagEdit(null)
                setKpFrontOpen(false)
              }}
            >
            <PopoverAnchor asChild>
            <div className="flex flex-wrap items-start gap-1 text-xs">
              {operation.amWarten && (
                // For editors a button: it opens the note popover with «Aufheben».
                <Badge
                  asChild={canDrag}
                  variant="secondary"
                  className={cn(
                    "min-w-0 max-w-full shrink border border-warning/60 bg-warning/15 text-warning-foreground text-xs px-1.5 py-0.5 font-normal leading-4 whitespace-normal flex items-start gap-1 text-left",
                    canDrag && "cursor-pointer hover:bg-warning/25",
                  )}
                  title={canDrag ? `${amWartenLabel} – ${t('card.flagNote.chipHint')}` : amWartenLabel}
                >
                  {canDrag ? (
                    <button type="button" {...flagChipProps('amWarten')}>
                      <Timer className="mt-0.5 h-3 w-3 flex-shrink-0" />
                      <span className="min-w-0 line-clamp-2 break-words">{amWartenLabel}</span>
                    </button>
                  ) : (
                    <>
                      <Timer className="mt-0.5 h-3 w-3 flex-shrink-0" />
                      <span className="min-w-0 line-clamp-2 break-words">{amWartenLabel}</span>
                    </>
                  )}
                </Badge>
              )}
              {/* Neutral, not amber: «Am Warten» is a card that is STUCK and
                  wants an eye on it, Nachbarhilfe is simply a fact about whose
                  incident it is. Same shape, same place, same two-line clamp — the
                  colour is the only thing that separates a state that costs
                  something from one that does not. */}
              {operation.nachbarhilfe && (
                <Badge
                  asChild={canDrag}
                  variant="secondary"
                  className={cn(
                    "min-w-0 max-w-full shrink border border-border bg-muted/60 text-muted-foreground text-xs px-1.5 py-0.5 font-normal leading-4 whitespace-normal flex items-start gap-1 text-left",
                    canDrag && "cursor-pointer hover:bg-muted",
                  )}
                  title={canDrag ? `${nachbarhilfeLabel} – ${t('card.flagNote.chipHint')}` : nachbarhilfeLabel}
                >
                  {canDrag ? (
                    <button type="button" {...flagChipProps('nachbarhilfe')}>
                      <Building2 className="mt-0.5 h-3 w-3 flex-shrink-0" />
                      <span className="min-w-0 line-clamp-2 break-words">{nachbarhilfeLabel}</span>
                    </button>
                  ) : (
                    <>
                      <Building2 className="mt-0.5 h-3 w-3 flex-shrink-0" />
                      <span className="min-w-0 line-clamp-2 break-words">{nachbarhilfeLabel}</span>
                    </>
                  )}
                </Badge>
              )}
              <KpFrontChip
                operation={operation}
                onOpen={canDrag ? () => setKpFrontOpen(true) : undefined}
                expanded={kpFrontOpen}
              />
            </div>
            </PopoverAnchor>
            {flagEdit && <CardFlagPopoverContent operation={operation} edit={flagEdit} onDone={() => setFlagEdit(null)} />}
            {kpFrontOpen && <KpFrontRadioPopover operation={operation} onDone={() => setKpFrontOpen(false)} />}
            </Popover>
          )}

          {/* ONE meta row on every card: the Einsatzart on the left when the
              card shows it, the card's buttons, and the age always at the right
              end. The age used to
              sit left whenever the type row was off (most cards, since the
              type only shows when it deviates from the Ereignis's usual one)
              and right when it was on, so a column of cards had its clocks at
              two x positions (hill climb r18). Now every clock is in the same
              reserved slot at the end of the row – `shrink-0` after the
              buttons' `ml-auto` group, the
              digits tabular (the chip's own `font-mono tabular-nums`) – and
              read down a column they stand in one line. The label truncates with
              its full text in `title` and the time keeps its place: it is
              `shrink-0`, the label's box `min-w-0` – one line, whatever the type
              (r21 reversed r20's wrap: a wrapped «Technische / Hilfeleistung»
              doubled the row beside the clock).
              Label and time share the chip's type scale (text-xs, 3.5 icon);
              each half is independently toggleable (see lib/card-view.ts).
              The chip carries the age colouring (amber/red once it has sat too
              long), a separate signal from whichever number the mode shows —
              see components/ui/incident-time.tsx. */}
          {/* Always rendered: the map link is on every card, so the row has
              something in it even with «Zeiten» and the type row off. */}
          <div className="flex items-center gap-3">
            {/* The Einsatzabschnitt (block 34 A): muted text like the Einsatzart beside it – no
                chip, no line of its own – first in the row so a column reads «Nord, Nord, Dorf»
                down one line. At most 8rem; when the row runs short the Einsatzart beside it
                gives way first (its `shrink-[1000]`: a factor that leaves the label even a sub-pixel
                share would put an ellipsis on «Süd»; it keeps the siren, `min-w-3.5`), then the label
                truncates too – the clock and
                the buttons never leave the card. The full label is its title. (Not a fractional
                shrink here: factors summing below 1 take up only that share of the overflow.) */}
            {operation.abschnitt && (
              <span
                className="min-w-0 max-w-32 truncate text-xs text-muted-foreground"
                title={t('abschnitt.chipTitle', { label: operation.abschnitt })}
              >
                {operation.abschnitt}
              </span>
            )}
            {showEinsatzartRow && (
              <div className="flex min-w-3.5 shrink-[1000] items-center gap-1.5">
                <Siren className="h-3.5 w-3.5 text-muted-foreground flex-shrink-0" />
                <span className="min-w-0 truncate text-xs text-muted-foreground" title={getIncidentTypeLabel(operation.incidentType)}>{getIncidentTypeLabel(operation.incidentType)}</span>
              </div>
            )}
            {/* The card's buttons, left of the clock (U9 B). `-my-1`: the 24px
                buttons hang 4px into the 8px gaps above and below, so the row
                stays as tall as the clock (16px) and the card no taller than it
                was with the buttons in the title row. `hit-area` pads each to
                26px (globals.css), over the mouse floor. */}
            <div className="ml-auto -my-1 flex flex-shrink-0 items-center gap-1">
              {operation.source === 'intake' && (
                <div
                  className={cn(CARD_ACTION, 'bg-muted/60')}
                  title={t('card.intakeTooltip')}
                >
                  <Phone className="h-3.5 w-3.5 text-muted-foreground/80" />
                </div>
              )}
              {/* Where the Meldung came from, as its own glyph: the phone desk
                  took a call, a Trupp stood in front of the thing. Both are
                  "somebody outside the KP said there is something here", and the
                  difference decides how much of it the operator re-checks — so
                  it is drawn, not left to the source field in the detail.
                  Both tiles are muted like the Reko tile: sky is the Rückfahrt
                  column's hue, and the tooltip carries the meaning. */}
              {operation.source === 'feld' && (
                <div
                  className={cn(CARD_ACTION, 'bg-muted/60')}
                  title={t('card.feldTooltip')}
                >
                  <Axe className="h-3.5 w-3.5 text-muted-foreground/80" />
                </div>
              )}
              {/* Neither «Am Warten» nor «Nachbarhilfe» is in this glyph row any
                  more — both are labelled chips above, because in both cases
                  the note is the half that decides whether anyone has to act,
                  and a glyph cannot carry it. */}
              {/* Reko carries the Binoculars everywhere else in the app — a
                  second document glyph next to the Rapport's only invited the
                  operator to tell two near-identical papers apart.
                  A button, not a chip: it says a Reko-Bericht exists, so the
                  useful thing to do with it is read it — it opens the detail on
                  the Reko tab. Same faint hover as the map link beside it, which
                  is the card's established «this one is clickable» cue. */}
              {operation.hasCompletedReko && (
                <button
                  type="button"
                  onClick={openDetailFrom('reko')}
                  className={cn(CARD_ACTION, 'bg-muted/60 hover:bg-muted')}
                  title={t('card.rekoDoneTooltip')}
                  aria-label={t('card.rekoDoneTooltip')}
                >
                  <Binoculars className="h-3.5 w-3.5 text-muted-foreground/80" />
                </button>
              )}
              {/* The Schadenplatz-Rapport, filed or missing. Filed = the TICKED
                  paper in success green — it lights up the same for a crew's
                  rapport and one typed in the KP, and it must, because a grey
                  FileText next to the grey Binoculars was unreadable as
                  "erledigt". Missing on a card that already reached `complete`
                  = the plain paper dimmed, so the gap is visible without a
                  dialog and without a block (decision 10 — a blocking gate is
                  a gate people defeat with empty forms). */}
              {/* Both states open the detail's Rapport tab: on a filed one
                  that is where it is read, and on a missing one that is where it
                  gets written — the gap is the reason to click. Only the missing
                  one asks for the caret (`kurzbericht`); landing in a filed
                  Rapport's textarea would put the next keystroke into a sentence
                  the crew wrote. */}
              {operation.hasSchadenplatzRapport ? (
                <button
                  type="button"
                  onClick={openDetailFrom('rapport')}
                  className={cn(CARD_ACTION, 'bg-success/10 hover:bg-success/20')}
                  title={tFeld('cardRapportTooltip')}
                  aria-label={tFeld('cardRapportTooltip')}
                >
                  <FileCheck className="h-3.5 w-3.5 text-success" />
                </button>
              ) : operation.status === 'complete' && rapportApplies({
                  hasBeenDispatched: operation.hasBeenDispatched,
                  status: operation.status,
                  hasReport: operation.hasSchadenplatzRapportDraft,
                  rekoNotRelevant: operation.rekoSummary?.isRelevant === false,
                  frontWrites: operation.kpFrontLink?.rapport_in_front,
                }) ? (
                <button
                  type="button"
                  onClick={openDetailFrom('rapport', 'kurzbericht')}
                  className={cn(CARD_ACTION, 'bg-muted/40 hover:bg-muted')}
                  title={tFeld('cardNoRapportTooltip')}
                  aria-label={tFeld('cardNoRapportTooltip')}
                >
                  <FileText className="h-3.5 w-3.5 text-muted-foreground/40" />
                </button>
              ) : null}
              {canDrag && (
                <CardNote incidentId={operation.id} className={CARD_ACTION} />
              )}
              <Link
                href={`/map?highlight=${operation.id}`}
                onClick={(e) => e.stopPropagation()}
                className={cn(CARD_ACTION, 'hover:bg-muted/80 group/mapicon')}
                title={t('card.showOnMap')}
              >
                <Map className="h-3.5 w-3.5 text-muted-foreground group-hover/mapicon:text-foreground transition-colors" />
              </Link>
            </div>
            {cardView.zeiten && (
              <IncidentTimeRow operation={operation} colorByAge className="flex-shrink-0" />
            )}
          </div>

          {/* What the field reported, as a question instead of a second status
              display. Rendered conditionally so only the handful of cards that
              actually have a field report subscribe to the operations context —
              the card body itself stays behind its memo. */}
          {(operation.fieldCompleteReportedAt || operation.fieldArrivedAt) && (
            <FieldStatusNudge operation={operation} canEdit={canDrag} />
          )}

          {/* Meldung (notes) — what came in on the phone. Still part of the first
              section: everything down to the Melder is the incident's own data,
              8px apart and with no rule between any two of them. The card used
              to fence off every single block, which read as a hierarchy the
              content does not have; the two rules it kept (see SECTION_RULE)
              mark the only real change of subject. */}
          {showMeldungBlock && (
            <div>
              <p className="text-xs text-muted-foreground line-clamp-3 whitespace-pre-wrap">
                {operation.notes}
              </p>
            </div>
          )}

          {/* The newest Notiz with its time: why the card stands as it does («Kein Einsatz
              nötig»). In every card view – it is the newest word on this Einsatz. */}
          {operation.noteEntries.length > 0 && <NewestNote note={operation.noteEntries[0]} />}

          {/* Melder — who called, and the number to call back. Off in Standard
              because the card never showed it; on in Alles, where an operator
              working the phones wants to reach the address without opening the
              incident first. */}
          {showMelderBlock && (
            <div className="flex items-start gap-1.5 text-xs">
              {/* Name and number can wrap, so the glyph stays top-aligned and is
                  nudged onto the middle of the FIRST line: (16px line − 14px
                  icon) / 2 = 1px. Same rule for every plain-text row below. */}
              <Phone className="h-3.5 w-3.5 text-muted-foreground flex-shrink-0 mt-px" />
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
                {operation.contact && (
                  <span className="text-muted-foreground break-words">{operation.contact}</span>
                )}
                {operation.contactPhone && (
                  melderTel ? (
                    <a
                      href={melderTel}
                      onClick={(e) => e.stopPropagation()}
                      className="tabular-nums text-foreground/80 hover:text-foreground hover:underline"
                      title={t('common.callContact')}
                    >
                      {operation.contactPhone}
                    </a>
                  ) : (
                    <span className="tabular-nums text-muted-foreground">{operation.contactPhone}</span>
                  )
                )}
              </div>
            </div>
          )}

          {/* RESSOURCEN — section two, opened by the rule. Who and what is on
              this address, as opposed to the incident's own data above.
              For grouped incidents the per-incident crew/vehicle/material rows
              are suppressed (the route owns those, summarised in the Auftrag row
              below), so this block — and its rule — only renders when something
              inside it will actually show; otherwise it left an orphan line.
              Clicking anywhere in here opens Übersicht at its Ressourcen block:
              who and what is on the address is one question, and the detail
              answers it in one place. */}
          {showResourceBlock && (
            <div
              className={cn(SECTION_RULE, "space-y-2 text-xs")}
              onClick={openDetailFrom('overview', 'resources')}
            >
              <CardResources
                operation={operation}
                materials={materials}
                showRekoPerson={showRekoPerson}
                showCrewRow={showCrewRow}
                showCheckedOut={showCheckedOut}
                showVehicleRow={showVehicleRow}
                showMaterialRow={showMaterialRow}
                vehicleDrivers={vehicleDrivers}
                doubleBookedCrewIds={doubleBookedCrewIds}
                canEdit={canDrag}
                onRemoveReko={onRemoveReko}
                onRemoveCrew={onRemoveCrew}
                onRemoveVehicle={onRemoveVehicle}
                onToggleDriverStay={onToggleDriverStay}
                onToggleZuFuss={onToggleZuFuss}
                onRemoveMaterial={onRemoveMaterial}
                openDetail={openDetail}
                openDetailFrom={openDetailFrom}
              />
            </div>
          )}

          {/* DANACH: who and what comes here after their current work (Jetzt / Danach,
              24.11.2026). Reads its own context, so the memo gate below needs nothing. */}
          <DanachBand holderId={operation.id} />

          {/* Auftrag (route) membership — rendered as a labelled resource-style row
              (matching the crew/vehicle/material rows above) rather than a floating
              pill. Resources live on the route, so the row carries the route name,
              its done/total progress, and the route's resource roll-up. The whole
              row opens the Aufträge sheet — deliberately NOT the incident detail,
              even now that the card's other blocks route into it: a grouped
              stop's crew, vehicles and material are owned and edited by the
              route, and the detail can only show them read-through.
              Part of the Ressourcen section, not a fourth one: the route is where
              this stop's crew, vehicles and material actually are. It therefore
              carries the section's rule only when it OPENS the section, i.e. when
              the resource block above it rendered nothing. */}
          {showAuftragBlock && auftrag && (
            <div className={cn("text-xs", !showResourceBlock && SECTION_RULE)}>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  emitAppEvent('kp:open-auftraege', { groupId: auftrag.id })
                }}
                className="group/auftrag flex w-full min-w-0 items-start gap-1.5 text-left transition-colors"
                // The whole row, not just the name: this attribute used to carry
                // the Auftrag NAME while the row rendered «Pio · 3 …», so the
                // one thing that was actually cut off was the one thing the
                // tooltip could not give back.
                title={auftragTitle}
              >
                <Waypoints className="h-3.5 w-3.5 text-muted-foreground flex-shrink-0 mt-0.5" />
                <span
                  className="h-2 w-2 rounded-full flex-shrink-0 mt-1"
                  style={{ backgroundColor: auftrag.color ?? 'var(--muted-foreground)' }}
                />
                {/* Two lines, because one never fit: measured, the single row
                    asked for 107px of content in 49px of space (19px on the wall
                    at 1280) and rendered «Pio · 3 …». The name gets the first
                    line to itself and the progress sits under it. The card grows
                    by one line — but only on a card that is a route stop at all.
                    The progress line wraps rather than ending in «…» (r20). */}
                <span className="flex min-w-0 flex-1 flex-col gap-px">
                  <span className="truncate font-medium text-foreground/80 group-hover/auftrag:text-foreground transition-colors">
                    {auftrag.name}
                  </span>
                  {/* Breaks only between facts, the «·» going with the fact after it:
                      «1 Gerät» never wraps as «1 / Gerät» (r22, `lib/meta-line.ts`). */}
                  <span className="break-words type-micro tabular-nums text-muted-foreground">
                    {metaFacts(auftragFacts)}
                  </span>
                </span>
              </button>
            </div>
          )}

          {/* REKO — section three, and the reason the card has rules at all: what
              somebody went and looked at is a different kind of statement from
              everything above it. Its own switch, not the Meldung's (§18.12), so
              the rule disappears with the block on a card without a Reko. */}
          {/* Rendered only when the block has something to say. A «Kein Einsatz
              nötig» report used to carry no dangers and no counts, so the block
              was a section rule over nothing — the stray line under the Meldung
              (image #19). The verdict itself is now the message (§P2.5). */}
          {showRekoSummary && operation.rekoSummary && Boolean(
            operation.rekoSummary.isRelevant === false ||
            (operation.rekoSummary.hasDangers && operation.rekoSummary.dangerTypes.length > 0) ||
            operation.rekoSummary.personnelCount ||
            operation.rekoSummary.estimatedDuration
          ) && (
            // What the Reko found — so the block opens the Reko tab, which is
            // where the whole report is.
            <div className={cn(SECTION_RULE, "space-y-2")} onClick={openDetailFrom('reko')}>
              {/* The Reko's verdict, where it says «nothing to do here»: the
                  one sentence that tells an operator this card can close. */}
              {operation.rekoSummary.isRelevant === false && (
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <XCircle className="h-3.5 w-3.5 flex-shrink-0" />
                  <span>{tRekoSection('notNeeded')}</span>
                </div>
              )}
              {operation.rekoSummary.hasDangers && operation.rekoSummary.dangerTypes.length > 0 && (
                <div className="flex items-start gap-1.5">
                  {/* Chips, so the same offset the resource rows use (mt-1), and
                      the same 3.5 glyph — it used to be a smaller icon sitting
                      above its badges. */}
                  <AlertTriangle className="h-3.5 w-3.5 text-muted-foreground flex-shrink-0 mt-1" />
                  <div className="flex flex-wrap gap-1">
                    {operation.rekoSummary.dangerTypes.map((danger, idx) => (
                      <Badge key={idx} variant="outline" className="text-xs px-1.5 py-0.5">
                        {danger}
                      </Badge>
                    ))}
                  </div>
                </div>
              )}

              {/* «4 Pers. · 2h 30'» — the estimate in the board's duration
                  notation (`formatDurationHours`, shared with the wall card),
                  never the decimal «2.5h» it arrives as. */}
              {Boolean(operation.rekoSummary.personnelCount || operation.rekoSummary.estimatedDuration) && (
                <div className="text-xs tabular-nums text-muted-foreground">
                  {[
                    operation.rekoSummary.personnelCount && t('card.persCount', { count: operation.rekoSummary.personnelCount }),
                    operation.rekoSummary.estimatedDuration && formatDurationHours(operation.rekoSummary.estimatedDuration),
                  ].filter(Boolean).join(' · ')}
                </div>
              )}
            </div>
          )}
        </div>
          </Card>
          {closestEdge === 'bottom' && <DropIndicator edge="bottom" gap="4px" />}
        </div>
      </ContextMenuTrigger>
      <CardContextMenu
        operation={operation}
        auftragId={auftrag?.id}
        onEdit={() => openDetail()}
        onAssignReko={onAssignReko}
        onAssignResource={onAssignResource}
        onTransfer={onTransfer}
        onDistributeToAuftrag={onDistributeToAuftrag}
        onToggleNachbarhilfe={markFlag('nachbarhilfe', onToggleNachbarhilfe)}
        onToggleAmWarten={markFlag('amWarten', onToggleAmWarten)}
        onCloseAutoFocus={(e) => {
          const pending = pendingFlagEdit.current
          if (!pending) return
          pendingFlagEdit.current = null
          e.preventDefault()
          setFlagEdit(pending)
        }}
        onRequestComplete={onRequestComplete}
        onRequestDelete={onRequestDelete}
        onMoveInColumn={onMoveInColumn}
        onRepeatRadio={onRepeatRadio}
        printerEnabled={printerEnabled}
        canReport={canDrag}
      />
    </ContextMenu>
  )
}

/**
 * Same strings, same order — the card draws lists of text, so a comparator that
 * only counted them would hold a stale label whenever one value is swapped for
 * another (Einsturz → Brandgefahr: still one chip, still the old word).
 */
export function sameStrings(prev: readonly string[], next: readonly string[]): boolean {
  return prev.length === next.length && prev.every((value, i) => value === next[i])
}

// Memoize the component to prevent unnecessary re-renders
// Only re-render if props actually change (deep comparison)
// This is the ONLY gate for the whole card: `CardResources` and
// `CardContextMenu` are plain children, so every prop they draw from has to be
// compared here, exactly as if their JSX were still inline.
export const DraggableOperation = memo(DraggableOperationBase, (prevProps, nextProps) => {
  // Check if REKO summary has changed. Only what the card draws: the chips,
  // the head count and the duration — not `summaryText` or `photos`, which
  // live in the detail view.
  const rekoSummaryChanged =
    prevProps.operation.hasCompletedReko !== nextProps.operation.hasCompletedReko ||
    prevProps.operation.rekoArrivedAt?.getTime() !== nextProps.operation.rekoArrivedAt?.getTime() ||
    (prevProps.operation.rekoSummary?.hasDangers !== nextProps.operation.rekoSummary?.hasDangers) ||
    !sameStrings(
      prevProps.operation.rekoSummary?.dangerTypes ?? [],
      nextProps.operation.rekoSummary?.dangerTypes ?? []
    ) ||
    (prevProps.operation.rekoSummary?.personnelCount !== nextProps.operation.rekoSummary?.personnelCount) ||
    (prevProps.operation.rekoSummary?.estimatedDuration !== nextProps.operation.rekoSummary?.estimatedDuration) ||
    // The card renders the verdict now («Kein Einsatz nötig», §P2.5).
    (prevProps.operation.rekoSummary?.isRelevant !== nextProps.operation.rekoSummary?.isRelevant)

  // Check if assigned reko has changed. The card draws the name, so a person
  // renamed under the same id has to get through here too.
  const assignedRekoChanged =
    prevProps.operation.assignedReko?.id !== nextProps.operation.assignedReko?.id ||
    prevProps.operation.assignedReko?.name !== nextProps.operation.assignedReko?.name

  return (
    prevProps.operation.id === nextProps.operation.id &&
    prevProps.operation.number === nextProps.operation.number &&
    prevProps.operation.status === nextProps.operation.status &&
    prevProps.operation.priority === nextProps.operation.priority &&
    prevProps.operation.location === nextProps.operation.location &&
    // The heading IS `locationDisplay` whenever the server has one, so a
    // re-geocoded address that only changes the server label has to get through
    // here — otherwise the card keeps the old street until something unrelated
    // repaints it.
    prevProps.operation.locationDisplay === nextProps.operation.locationDisplay &&
    prevProps.operation.notes === nextProps.operation.notes &&
    sameNotes(prevProps.operation.noteEntries, nextProps.operation.noteEntries) &&
    // The Melder block reads both — without them a corrected callback number
    // would sit stale on the card until something else forced a repaint.
    prevProps.operation.contact === nextProps.operation.contact &&
    prevProps.operation.contactPhone === nextProps.operation.contactPhone &&
    prevProps.operation.incidentType === nextProps.operation.incidentType &&
    prevProps.operation.nachbarhilfe === nextProps.operation.nachbarhilfe &&
    // The note IS the chip's label when there is one — the flag alone would
    // leave a corrected «Nachbarhilfe Therwil» reading as the old town.
    prevProps.operation.nachbarhilfeNote === nextProps.operation.nachbarhilfeNote &&
    prevProps.operation.amWarten === nextProps.operation.amWarten &&
    // The reason IS the chip's label when there is one, so a corrected
    // «wartet auf DL aus Reinach» has to reach the card.
    prevProps.operation.amWartenNote === nextProps.operation.amWartenNote &&
    prevProps.operation.zuFuss === nextProps.operation.zuFuss &&
    // The «an KP Front hh:mm» chip.
    prevProps.operation.kpFrontHandoffAt?.getTime() === nextProps.operation.kpFrontHandoffAt?.getTime() &&
    prevProps.operation.kpFrontStatus === nextProps.operation.kpFrontStatus &&
    prevProps.operation.kpFrontRadioAt?.getTime() === nextProps.operation.kpFrontRadioAt?.getTime() &&
    prevProps.operation.abschnitt === nextProps.operation.abschnitt &&
    prevProps.operation.source === nextProps.operation.source &&
    // Server-derived and fixed at creation today, but it draws a badge — so it
    // is compared like every other thing the card draws rather than trusted to
    // stay constant.
    prevProps.operation.fromRealAlarm === nextProps.operation.fromRealAlarm &&
    prevProps.operation.possibleDuplicateOf === nextProps.operation.possibleDuplicateOf &&
    prevProps.operation.newAddress?.address === nextProps.operation.newAddress?.address &&
    prevProps.operation.newAddress?.pin === nextProps.operation.newAddress?.pin &&
    // The answer names it: a newer place under the same address is another question.
    prevProps.operation.newAddress?.rev === nextProps.operation.newAddress?.rev &&
    linkMark(prevProps.operation) === linkMark(nextProps.operation) &&
    // The field reports drive two card badges; without them here a card that
    // just got "Abholung nötig" over the WebSocket would not repaint.
    prevProps.operation.pickupNeeded === nextProps.operation.pickupNeeded &&
    prevProps.operation.pickupNote === nextProps.operation.pickupNote &&
    prevProps.operation.pickupRequestedAt?.getTime() === nextProps.operation.pickupRequestedAt?.getTime() &&
    prevProps.operation.fieldCompleteReportedAt?.getTime() ===
      nextProps.operation.fieldCompleteReportedAt?.getTime() &&
    // Both field reports drive the nudge row, so an arrival that lands over the
    // WebSocket has to get through this comparator too.
    prevProps.operation.fieldArrivedAt?.getTime() ===
      nextProps.operation.fieldArrivedAt?.getTime() &&
    prevProps.operation.hasSchadenplatzRapport === nextProps.operation.hasSchadenplatzRapport &&
    // "Kein Rapport" is only shown on a Schadenplatz somebody was actually sent
    // to, so the answer to that has to reach the card as well.
    prevProps.operation.hasSchadenplatzRapportDraft === nextProps.operation.hasSchadenplatzRapportDraft &&
    prevProps.operation.hasBeenDispatched === nextProps.operation.hasBeenDispatched &&
    prevProps.operation.groupId === nextProps.operation.groupId &&
    prevProps.operation.groupPosition === nextProps.operation.groupPosition &&
    // The progress line names the route's vehicles and counts its crew and Geräte.
    prevProps.operation.auftragResources === nextProps.operation.auftragResources &&
    prevProps.operation.leaderId === nextProps.operation.leaderId &&
    prevProps.operation.leaderName === nextProps.operation.leaderName &&
    sameCrew(prevProps.operation.crew, nextProps.operation.crew) &&
    sameCheckedOut(prevProps.operation.checkedOutCrew, nextProps.operation.checkedOutCrew) &&
    sameStrings(prevProps.operation.materials, nextProps.operation.materials) &&
    sameVehicles(prevProps.operation.vehicles, nextProps.operation.vehicles) &&
    // The driver in «Name · Funkrufname (Fahrer)» lives OUTSIDE the operation —
    // useVehicleDrivers hands out a new Map identity per load, so identity is
    // the change signal. Without this a reassigned driver stayed stale on the
    // card until the incident itself changed.
    prevProps.vehicleDrivers === nextProps.vehicleDrivers &&
    prevProps.isHighlighted === nextProps.isHighlighted &&
    prevProps.isSelected === nextProps.isSelected &&
    prevProps.isHovered === nextProps.isHovered &&
    prevProps.index === nextProps.index &&
    // Every view switch, field by field. `cardViewEquals` iterates
    // CARD_VIEW_KEYS and CardViewSettings is derived from that same list, so a
    // flag added later cannot exist without landing in this comparison — the one
    // failure mode of a hand-written comparator (a switch that flips but never
    // repaints) is closed by the type, not by remembering.
    cardViewEquals(prevProps.cardView ?? DEFAULT_CARD_VIEW, nextProps.cardView ?? DEFAULT_CARD_VIEW) &&
    // The type row's visibility depends on the board's majority type, so a
    // storm tipping over the 50% line must repaint the cards.
    prevProps.dominantIncidentType === nextProps.dominantIncidentType &&
    // The editor gate: it registers the drag source, and it decides whether the
    // chip menu offers «Als Einsatzleiter markieren». A role change alone must
    // repaint the card, or a viewer keeps an editor's row.
    prevProps.canDrag === nextProps.canDrag &&
    !rekoSummaryChanged &&
    !assignedRekoChanged &&
    // Conflict set: identity check is enough — page.tsx memoizes the Set
    // via useMemo, so a new reference means the underlying value changed.
    prevProps.doubleBookedCrewIds === nextProps.doubleBookedCrewIds
  )
})
