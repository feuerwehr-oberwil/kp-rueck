"use client"

/**
 * The board's desktop footer: «Neuer Einsatz», the Bereitschaft checklist, the
 * tool pills (with whatever does not fit behind «Mehr»), the card-view menu and
 * the command hint.
 *
 * Presentational: the board page owns every value and handler and passes them
 * in under the names it uses itself, so the JSX is the page's, moved verbatim
 * (2026-09-23) together with the one component only the footer uses.
 */

import type { ComponentProps, Dispatch, SetStateAction } from "react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { FileText, ListChecks, Plus, Printer, QrCode, Sparkles, Truck, Waypoints } from "lucide-react"
import { SURFACE_ICONS } from "@/components/ui/surface-icons"
import type { LucideIcon } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { ShortcutTooltip } from "@/components/ui/shortcut-tooltip"
import { FooterSheet as FooterSheetPanel } from "@/components/ui/footer-sheet"
import { SheetTitle } from "@/components/ui/sheet"
import { CardViewMenu } from "@/components/kanban/card-view-menu"
import type { selectFiledRapports, selectOpenRapports } from "@/components/kanban/rapport-backlog-sheet"
import { TOOLBAR_ICON, TOOLBAR_MARK, TOOLBAR_STACK, TOOLBAR_WORD, ToolbarOverflow } from "@/components/kanban/toolbar-overflow"
import { EventSetupChecklist } from "@/components/event-setup-checklist"
import { useEvent } from "@/lib/contexts/event-context"
import { cn } from "@/lib/utils"
import { useLastKnown } from "@/lib/hooks/use-last-known"
import { useOpenPendenzenCount } from "@/lib/hooks/use-open-pendenzen"
import { isRecord } from "@/lib/utils/safe-storage"

/** The footer sheets. Only one is open at a time; `'print'` is the one
 *  print/export sheet (thermal slip, A4 status print, per-event export);
 *  `'crew'` is the Dienstzeiten overview, opened from the Personen-Leiste. */
export type FooterSheet = 'links' | 'vehicles' | 'print' | 'auftraege' | 'rapporte' | 'crew' | 'journal'

/**
 * One footer-toolbar pill: icon + label, highlighted when the sheet/dialog it
 * opens is active. Replaces ~8 hand-rolled, near-identical `<Button>` blocks
 * that only differed in icon/label/state — each with its own template-literal
 * className doing the same active/inactive ternary.
 *
 * **Below `xl` (a tablet) the word stands under the glyph** (`TOOLBAR_STACK`):
 * a row of glyph-and-word pills is wider than the window there, and bare glyphs
 * name nothing on a screen without a hover.
 */
export function ToolbarToggle({
  icon: Icon,
  label,
  active,
  disabled,
  title,
  shortcut,
  count,
  countPending = false,
  onActivate,
}: {
  icon: LucideIcon
  label: string
  active: boolean
  disabled?: boolean
  /** The tooltip text when it says more than the label. */
  title?: string
  /** The board key that does the same (`lib/hooks/use-kanban-shortcuts.ts`), shown as a cap. */
  shortcut?: string
  /** Optional count badge; below `xl` it stands beside the glyph. */
  count?: number
  /** `count` is the last visit's, holding the badge's room until this one's is in. */
  countPending?: boolean
  onActivate: () => void
}) {
  return (
    <ShortcutTooltip label={title ?? label} keys={shortcut ? [shortcut] : undefined}>
    <Button
      size="xs"
      variant="ghost"
      className={cn(
        "transition-colors",
        TOOLBAR_STACK,
        // Where-you-are (an open panel) is an ink tint, not a colour: red means
        // priority/danger here, the selection blue means «chosen» (DESIGN.md → Colour roles).
        active ? "bg-foreground/[0.09] text-foreground" : "text-muted-foreground hover:text-foreground",
      )}
      // The finger or the left mouse button acts on the way down. Enter, Space and a screen
      // reader send a click without a pointer (`detail` 0), which no pointerdown came before.
      onPointerDown={(e) => {
        e.stopPropagation()
        if (e.button === 0) onActivate()
      }}
      onClick={(e) => {
        if (e.detail === 0) onActivate()
      }}
      disabled={disabled}
      aria-label={label}
    >
      <span {...TOOLBAR_MARK}>
        <Icon {...TOOLBAR_ICON} />
        {count !== undefined && (
          <Badge variant="secondary" className={cn("h-4 px-1.5 text-[11px] font-medium tabular-nums", countPending && "invisible")}>
            {count}
          </Badge>
        )}
      </span>
      <span className={TOOLBAR_WORD}>{label}</span>
    </Button>
    </ShortcutTooltip>
  )
}

/** What the row says besides its tools – the parts that arrive with the board's data. */
interface FooterCounts {
  checklist: { completed: number; total: number }
  openRapports: number
  filedRapports: number
  openPendenzen: number
}

const isFooterCounts = (value: unknown): value is FooterCounts =>
  isRecord(value) && isRecord(value.checklist)
  && [value.checklist.completed, value.checklist.total, value.openRapports, value.filedRapports, value.openPendenzen]
    .every((count) => typeof count === 'number')

type CardViewMenuProps = ComponentProps<typeof CardViewMenu>

export interface BoardFooterProps {
  applyCardViewPreset: CardViewMenuProps["onApplyPreset"]
  auftraegeSheetOpen: boolean
  cardView: CardViewMenuProps["view"]
  cardViewPreset: CardViewMenuProps["preset"]
  checklistPopoverOpen: boolean
  checklistProgress: { completed: number; total: number; open: string[] }
  /** A calm call: the button says what is still open instead of counting what is done. */
  checklistReminds: boolean
  cmdHint: string
  filedRapports: ReturnType<typeof selectFiledRapports>
  handleChecklistOpenChange: (open: boolean) => void
  journalSheetOpen: boolean
  linksSheetOpen: boolean
  openRapports: ReturnType<typeof selectOpenRapports>
  printSheetOpen: boolean
  rapportBacklogSheetOpen: boolean
  selectedEvent: ReturnType<typeof useEvent>["selectedEvent"]
  /** The start panel of a call (`useStartPanel`); null = this Ereignis has none. */
  startPanel: { open: boolean; toggle: () => void } | null
  /** The checklist and the Rapporte of `selectedEvent` are in (or there is no Ereignis). */
  answered: boolean
  setActiveFooterSheet: Dispatch<SetStateAction<FooterSheet | null>>
  setAttendanceOpen: Dispatch<SetStateAction<boolean>>
  setAuftraegeFocusGroupId: Dispatch<SetStateAction<string | null>>
  setChecklistOverridesVersion: Dispatch<SetStateAction<number>>
  setDiveraMessageText: Dispatch<SetStateAction<string | null>>
  setNewEmergencyModalOpen: Dispatch<SetStateAction<boolean>>
  setRekoPickerOpen: Dispatch<SetStateAction<boolean>>
  toggleCardViewKey: CardViewMenuProps["onToggleKey"]
  vehicleStatusSheetOpen: boolean
}

export function BoardFooter({
  applyCardViewPreset,
  auftraegeSheetOpen,
  cardView,
  cardViewPreset,
  checklistPopoverOpen,
  checklistProgress,
  checklistReminds,
  cmdHint,
  filedRapports,
  handleChecklistOpenChange,
  journalSheetOpen,
  linksSheetOpen,
  openRapports,
  printSheetOpen,
  rapportBacklogSheetOpen,
  selectedEvent,
  startPanel,
  answered,
  setActiveFooterSheet,
  setAttendanceOpen,
  setAuftraegeFocusGroupId,
  setChecklistOverridesVersion,
  setDiveraMessageText,
  setNewEmergencyModalOpen,
  setRekoPickerOpen,
  toggleCardViewKey,
  vehicleStatusSheetOpen,
}: BoardFooterProps) {
  const tCommon = useTranslations('kanban.common')
  const tDash = useTranslations('kanban.dashboard')
  const tChecklist = useTranslations('checklist.setup')
  // While the Ereignis is restored the training tool only keeps its room (`pending` below).
  const { restoringEvent } = useEvent()
  const training = (selectedEvent ?? restoringEvent)?.training_flag ?? false
  const openPendenzen = useOpenPendenzenCount(selectedEvent?.id ?? null)
  // The checklist button, the Rapporte pill and the Verlauf badge arrive with the data, in the
  // middle of a centred row: until they do, the row keeps the room they took on the last visit,
  // or every tool would step aside as somebody reaches for it.
  const pending = !answered || (!!selectedEvent && openPendenzen === undefined)
  const live: FooterCounts = {
    checklist: checklistProgress,
    openRapports: openRapports.length,
    filedRapports: filedRapports.length,
    openPendenzen: openPendenzen ?? 0,
  }
  const lastKnown = useLastKnown('kp-board-footerCounts', pending ? undefined : live, isFooterCounts)
  const counts = answered ? live : lastKnown ?? live
  const pendenzen = openPendenzen ?? lastKnown?.openPendenzen ?? 0
  const checklist = counts.checklist
  const checklistShown = checklist.total > 0 && checklist.completed < checklist.total
  const checklistCount = checklistReminds
    ? tDash('readinessOpen', { count: checklist.total - checklist.completed })
    : `${checklist.completed}/${checklist.total}`
  const checklistName = `${tDash('readiness')} ${checklistCount}`
  const stillOpen = checklistReminds && checklistProgress.open.length > 0 ? `: ${checklistProgress.open.join(', ')}` : ''
  return (
    <>
    {/* Desktop Footer.

        `z-footer` keeps it above the footer-sheet layer (`z-overlay`), so a
        sheet slides up from behind it instead of sweeping across it. Going
        UNDER a modal dialog is no longer this element's business: it used to be
        a hand-kept list of three modals here, which left the other ~20
        dialogs with a bright, inert toolbar over a dimmed board. The rule
        now keys off the dialog overlay itself and sends the toolbar back down
        to `z-page-chrome` — see the `html[data-modal] footer` block at the
        end of app/globals.css, and the z-order block near its top for the rungs. */}
    <footer className="relative z-footer bg-background/95 backdrop-blur-sm px-4 md:px-6 py-2 shadow-[0_-1px_3px_rgba(0,0,0,0.05)] border-t border-border">
      {/* `min-w-0` on the row and on the middle group is what actually keeps
          the page from scrolling sideways. A flex item defaults to
          `min-width: auto`, i.e. it refuses to shrink below its content —
          so a toolbar wider than the window made the whole column wider
          than the window, and `<main>`'s own `overflow-auto` then scrolled
          the board, both sidebars and the header together.

          Below xl each word stands under its glyph. From xl up it stands
          beside it, in two stages, because measurement says one
          breakpoint cannot serve both cases (widths from Chrome, de-DE):

            fully labelled, training event ....... 1414px needed
            fully labelled, live event ........... 1262px needed

          A single `xl` (1280) therefore clipped every training board — the
          middle strip overflowed by 78px at 1280 and 35px at 1366 — while a
          single `2xl` (1536) would have made a 1366 and even a 1440 laptop
          icon-only on live boards that fit their labels comfortably today.
          So:

            xl  (1280) — the nine tool pills + Ansicht (unchanged)
            2xl (1536) — "Bereitschaft" and "Übungs-Steuerung"

          which leaves 1280 needing 1217px and 1536 needing 1414px. Both fit,
          with the 2xl stage sized off the real 1414 rather than off a guess. */}
      <div className="flex min-w-0 items-center justify-between gap-4">
        {/* Left: Primary action.
            "Neuer Einsatz" keeps its label at every width on purpose. It is
            the only control down here that *creates* something, it is what
            gets reached for under time pressure, and a bare "+" next to a
            board that has add affordances on every column is genuinely
            ambiguous. It costs 134px — the two labels below give back more
            than that, so the primary action never has to pay. */}
        <div className="flex shrink-0 items-center gap-3">
          {/* Locked on an archived Ereignis (the strip under the header says why): it takes
              no new Einsatz. */}
          <ShortcutTooltip label={tCommon('newIncident')} keys={['N']}>
            <Button
              size="sm"
              className="shadow-sm"
              disabled={!!selectedEvent?.archived_at}
              onClick={() => setNewEmergencyModalOpen(true)}
            >
              <Plus {...TOOLBAR_ICON} />
              {tCommon('newIncident')}
            </Button>
          </ShortcutTooltip>

          {/* Event Setup Checklist — shown only while setup is incomplete; disappears once done.
              It opens a footer sheet like every other tool down here (owner, 09.11.2026): it
              used to be a popover that popped up above the toolbar, the one panel that did not
              come out from behind it. Opening it closes whichever footer sheet is open (and
              the page closes it when another one opens). */}
          {checklistShown && (
            <Button
              size="sm"
              variant="outline"
              className={cn("px-2.5 max-xl:flex-col max-xl:gap-0", checklistPopoverOpen && "bg-foreground/[0.09]", !answered && "invisible")}
              onClick={() => {
                if (!checklistPopoverOpen) setActiveFooterSheet(null)
                handleChecklistOpenChange(!checklistPopoverOpen)
              }}
              aria-expanded={checklistPopoverOpen}
              // Icon-only from xl to 2xl, so the tooltip has to carry the name.
              title={checklistName + stillOpen}
              aria-label={checklistName}
            >
              {/* The word goes between xl and 2xl; the badge never does — `n/m`
                  is the informative half, and the clipboard icon alone does not
                  carry a count. */}
              <span {...TOOLBAR_MARK}>
                <SURFACE_ICONS.checkliste {...TOOLBAR_ICON} />
                <Badge
                  variant="secondary"
                  className={cn(
                    "h-5 max-xl:h-4 px-1.5 text-xs font-medium tabular-nums",
                    checklistReminds && "bg-foreground text-background",
                  )}
                >
                  {checklistCount}
                </Badge>
              </span>
              <span className="text-2xs xl:hidden 2xl:inline 2xl:text-sm">{tDash('readiness')}</span>
            </Button>
          )}
        </div>

        {/* Center: Secondary actions, in order, with whatever does not fit
            behind «Mehr».

            The strip used to rely on the label collapse alone, and the
            measurements above were the proof that one row of pills cannot be
            made to fit by choosing breakpoints: with the Meldungs-Leiste open
            at 1280 four controls fell off the end entirely and a fifth
            rendered as «Ansic». `ToolbarOverflow` measures instead of
            guessing — see the note there.

            Order is the contract. Items overflow from the end, so the pill
            an operator reaches for on a live board (Links & QR) is the
            last to go. */}
        <ToolbarOverflow
          moreLabel={tDash('more')}
          moreTitle={(count) => tDash('moreTitle', { count })}
          items={[
            // The steps of the start panel, after «Später» too.
            ...(startPanel
              ? [{
                  key: 'start',
                  node: (
                    <ToolbarToggle
                      icon={ListChecks}
                      label={tDash('start')}
                      title={tDash('startTitle')}
                      active={startPanel.open}
                      onActivate={startPanel.toggle}
                    />
                  ),
                }]
              : []),
            {
              // Every link the board hands out, in ONE sheet (decision 29).
              // Was five pills — Check-In, Reko, Feld, Anzeige, Alarm —
              // each opening its own sheet that did the same three things.
              // Check-In and Anzeige held out for a while as pills of their
              // own (the Appell; the display picker), but the Appell is a
              // row in this sheet now and the display share is just the
              // base /display link, so one pill covers everything.
              key: 'links',
              node: (
                <ToolbarToggle
                  icon={QrCode}
                  label={tDash('linksAndQr')}
                  shortcut="T"
                  active={linksSheetOpen}
                  onActivate={() => setActiveFooterSheet(linksSheetOpen ? null : 'links')}
                />
              ),
            },
            {
              key: 'vehicles',
              separatorBefore: true,
              node: (
                <ToolbarToggle
                  icon={Truck}
                  label={tDash('vehicles')}
                  shortcut="F"
                  active={vehicleStatusSheetOpen}
                  disabled={!selectedEvent}
                  onActivate={() => {
                    if (!selectedEvent) return
                    setActiveFooterSheet(vehicleStatusSheetOpen ? null : 'vehicles')
                  }}
                />
              ),
            },
            {
              key: 'auftraege',
              node: (
                <ToolbarToggle
                  icon={Waypoints}
                  label={tDash('auftraege')}
                  shortcut="A"
                  active={auftraegeSheetOpen}
                  disabled={!selectedEvent}
                  onActivate={() => {
                    if (!selectedEvent) return
                    if (!auftraegeSheetOpen) setAuftraegeFocusGroupId(null)
                    setActiveFooterSheet(auftraegeSheetOpen ? null : 'auftraege')
                  }}
                />
              ),
            },
            /* Schadenplatz-Rapporte, offen und erfasst. Absent only when
               there is NEITHER: the Bereitschaft button next door sets the
               precedent — a control with nothing to say leaves the row.
               An empty backlog on its own is no longer that case, because
               the sheet's second tab still answers "was haben wir letzte
               Woche geschrieben?". The badge is omitted at zero rather
               than shown as «0»: it counts OFFEN and nothing else. */
            ...(counts.openRapports > 0 || counts.filedRapports > 0
              ? [{
                  key: 'rapporte',
                  pending: !answered,
                  node: (
                    <ToolbarToggle
                      icon={FileText}
                      label={tDash('rapporte')}
                      shortcut="O"
                      active={rapportBacklogSheetOpen}
                      count={counts.openRapports > 0 ? counts.openRapports : undefined}
                      title={tDash('rapportBacklog.toggleTitle', { count: counts.openRapports })}
                      onActivate={() => setActiveFooterSheet(rapportBacklogSheetOpen ? null : 'rapporte')}
                    />
                  ),
                }]
              : []),
            /* The Verlauf (idea R8): the Ereignis' log — the board's own
               facts plus the lines that belong to no card. Always there: an
               empty log is still where the first line gets written. */
            {
              key: 'journal',
              node: (
                <ToolbarToggle
                  icon={SURFACE_ICONS.verlauf}
                  label={tDash('journal')}
                  shortcut="J"
                  active={journalSheetOpen}
                  count={pendenzen > 0 ? pendenzen : undefined}
                  countPending={openPendenzen === undefined}
                  title={openPendenzen ? tDash('journalOpenTitle', { count: openPendenzen }) : undefined}
                  disabled={!selectedEvent}
                  onActivate={() => {
                    if (!selectedEvent) return
                    setActiveFooterSheet(journalSheetOpen ? null : 'journal')
                  }}
                />
              ),
            },
            /* No Kennzahlen pill: they open as a modal from the user menu
               (and `Z`), since 10.10.2026 — looked at now and then, not
               worked in, so not a toolbar control. */
            /* One pill for every way onto paper. "Drucken" and "Thermo"
               used to sit here as two near-identical printer icons; they
               are now two columns inside the one sheet. */
            {
              key: 'print',
              node: (
                <ToolbarToggle
                  icon={Printer}
                  label={tDash('print')}
                  shortcut="D"
                  active={printSheetOpen}
                  disabled={!selectedEvent}
                  title={tDash('printTitle')}
                  onActivate={() => {
                    if (!selectedEvent) return
                    setActiveFooterSheet(printSheetOpen ? null : 'print')
                  }}
                />
              ),
            },
            ...(training
              ? [{
                  key: 'training',
                  separatorBefore: true,
                  pending: !selectedEvent,
                  node: (
                    <Link href="/training" className="shrink-0">
                      <Button
                        size="xs"
                        variant="ghost"
                        // A tool like its neighbours, in their ink: amber means «schau hin»,
                        // and Übung has no hue (DESIGN.md → Colour roles).
                        className={cn(TOOLBAR_STACK, "text-muted-foreground hover:text-foreground")}
                        title={tDash('trainingControl')}
                        aria-label={tDash('trainingControl')}
                      >
                        <span {...TOOLBAR_MARK}>
                          <Sparkles {...TOOLBAR_ICON} />
                        </span>
                        {/* On a tablet the short word «Übung» under the glyph; the panel
                            («Mehr») has the whole name. */}
                        <span data-toolbar-short className="text-2xs xl:hidden">{tDash('training')}</span>
                        {/* Second collapse stage, at 2xl rather than xl. This is the
                            longest label in the row (143px) and the only pill that
                            is not part of the everyday live board — dropping its
                            word first buys the most width for the least loss. */}
                        <span className="hidden font-medium 2xl:inline">{tDash('trainingControl')}</span>
                      </Button>
                    </Link>
                  ),
                }]
              : []),
            {
              key: 'cardview',
              separatorBefore: true,
              // One control where the two pills used to be. The pills only
              // ever reached two of the nine card blocks — and never the long
              // ones (Mannschaft, Fahrzeuge, Material) that decide whether
              // forty cards fit on the screen.
              node: (
                <CardViewMenu
                  view={cardView}
                  preset={cardViewPreset}
                  onApplyPreset={applyCardViewPreset}
                  onToggleKey={toggleCardViewKey}
                />
              ),
              // `data-keep-open`: this one opens a popover of its own from
              // inside the panel, so the panel must not close under it.
              panelNode: (
                <div data-keep-open>
                  <CardViewMenu
                    view={cardView}
                    preset={cardViewPreset}
                    onApplyPreset={applyCardViewPreset}
                    onToggleKey={toggleCardViewKey}
                  />
                </div>
              ),
            },
          ]}
        />

        {/* Right: Help hint */}
        <div className="flex shrink-0 items-center gap-3">
          <button
            onClick={() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true }))}
            className="relative hit-area flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors"
          >
            <Kbd className="h-5 text-2xs px-1.5">{cmdHint}</Kbd>
            <span className="hidden lg:inline">{tDash('commands')}</span>
          </button>
        </div>
      </div>
    </footer>

    {/* The Checkliste's sheet – the frame of the other footer sheets; its own header carries
        the title, the progress and the ✕. */}
    {selectedEvent && (
      <FooterSheetPanel
        open={checklistShown && checklistPopoverOpen}
        onOpenChange={handleChecklistOpenChange}
        className="flex flex-col gap-0 max-w-3xl mx-auto p-0 modal-h-tall"
      >
        <SheetTitle className="sr-only">{tChecklist('title')}</SheetTitle>
        <div className="min-h-0 overflow-y-auto px-2">
          <EventSetupChecklist
            eventId={selectedEvent.id}
            eventName={selectedEvent.name}
            onDismiss={() => handleChecklistOpenChange(false)}
            onAllTasksComplete={() => handleChecklistOpenChange(false)}
            onOpenVehicles={() => setActiveFooterSheet('vehicles')}
            onOpenAttendance={() => setAttendanceOpen(true)}
            onSendDiveraMessage={(text) => setDiveraMessageText(text)}
            onOpenRekoPicker={() => setRekoPickerOpen(true)}
            onOverridesChange={() => setChecklistOverridesVersion((v) => v + 1)}
          />
        </div>
      </FooterSheetPanel>
    )}
    </>
  )
}
