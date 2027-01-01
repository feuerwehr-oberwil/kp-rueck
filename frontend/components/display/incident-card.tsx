"use client"

/**
 * The command-post card, rendered for a screen nobody operates.
 *
 * `/display/board` is not a second design — it is THE board with every control
 * taken out. So this component follows `components/kanban/draggable-operation.tsx`
 * block for block and in the same order (Kopf → Meldung → Melder → Ressourcen →
 * Auftrag → Reko), down to the two section rules. A difference in CONTENT from
 * the kanban card is a bug here, unless it exists because the control it
 * belonged to was removed.
 *
 * The SETTING differs on purpose (VISUAL-07 C, 2026-10): read from 4 m, the
 * card is denser (tighter padding and rhythm) and its key facts are bigger –
 * address 1.25rem, age 1rem bold, the whole Meldung in foreground, never
 * clamped. Every size is rem, so the board's live root size (`useWallFit`)
 * scales all of it at once. And stops 2…n of one Auftrag in a column print the
 * crew once («Mannschaft wie Stopp n», `crewShownAtStop`) – on the crew's own
 * line at chip size, because it answers the same «wer ist dort».
 *
 * What was removed, and why each one is a control rather than information:
 *  * drag source, drop target, context menu, the card's own status controls;
 *  * the X on every resource chip (`RemovableChip` without `onRemove` keeps the
 *    exact chip, minus the button), the driver-stay toggle (`DriverStayGlyph`
 *    stays — it is the state, the click was the control), the «Ansicht»
 *    menu, the time-mode dropdown (`readOnly`);
 *  * the Feldmeldungen nudge, which renders nothing without `canEdit` because it
 *    is a question with two buttons, not a status;
 *  * the map link and the `tel:` link — a wall display has no pointer and no
 *    telephone; both facts are still on the card, as text.
 *
 * It takes everything it renders as props and reads no context, because the
 * share-token board mounts it with no session and therefore with empty
 * contexts: what the token payload cannot supply (the Rapport flags) is absent
 * rather than empty, and the block disappears with its rule.
 *
 * The Reko photos are NOT drawn here even though `rekoSummary` now carries
 * them. A card is the glance; a picture on it costs a row of height on every
 * card in the column and says less than the two lines of Reko text next to it.
 * They belong in the detail dialog, where somebody is already looking.
 */

import { vehicleLabel } from "@/lib/vehicle-label"
import type { VehicleDrivers } from "@/lib/hooks/use-vehicle-drivers"
import { IncidentNumber } from "@/components/ui/incident-number"
import { useTranslations } from "next-intl"
import {
  AlertTriangle, Axe, Binoculars, Building2, FileCheck, FileText, Footprints,
  Clock, Layers, LogOut, MapPin, Package, Phone, Siren, Timer, Truck, Users, Waypoints,
} from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { DriverStayGlyph } from "@/components/ui/driver-stay-glyph"
import { WallPriorityGlyph } from "@/components/display/wall-priority-glyph"
import { Card } from "@/components/ui/card"
import { RemovableChip } from "@/components/ui/removable-chip"
import { IncidentTimeRow } from "@/components/ui/incident-time"
import { LeaderBadge } from "@/components/kanban/leader-badge"
import { NewAddressBand } from "@/components/kanban/new-address-band"
import { PickupBadge } from "@/components/kanban/pickup-badge"
import { type Operation } from "@/lib/contexts/operations-context"
import { type Material, type MaterialGroup } from "@/lib/contexts/materials-context"
import { type IncidentGroup } from "@/lib/types/groups"
import { DEFAULT_CARD_VIEW, type CardViewSettings } from "@/lib/card-view"
import { groupAssignedMaterials } from "@/lib/material-grouping"
import { rapportApplies } from "@/lib/rapport-visibility"
import { sortCrewByLeader } from "@/lib/crew-order"
import { getIncidentLocationLabel, getIncidentTypeLabel } from "@/lib/incident-types"
import { PRIORITY_CARD_CLASSES } from "@/lib/priority"
import { formatClockTime } from "@/lib/incident-time"
import { formatDurationHours } from "@/lib/duration"
import { WALL_TEXT_WRAP } from "@/lib/kanban-utils"
import { metaFacts } from "@/lib/meta-line"
import { cn } from "@/lib/utils"
import { PersonName } from "@/components/person-name"

/** Same two boundaries the kanban card draws — Ressourcen and Reko — and the
 *  same rule: whichever block OPENS a section carries it, so a section that
 *  renders nothing cannot leave a line above nothing. Tighter than the desk
 *  card's `pt-3` (VISUAL-07 C): on a wall every pixel of rhythm is a pixel the
 *  fit (`useWallFit`) cannot give to the type. */
const SECTION_RULE = "border-t pt-1.5"

/** The wall's ONE caption size (hill climb r3): Einsatzart, Melder, the Auftrag
 *  stop line, «vor Ort seit», Nachbarhilfe.
 *  0.8rem = 11.2px at the fit's 14px floor – the board's `type-micro` floor
 *  (11px) never undercut, and the same size as the incident number. The
 *  hierarchy stays address (1.25rem) > chips and states (1rem) > Meldung
 *  (0.84rem) > captions. Its own leading, so a caption line costs 14.6px at the
 *  floor rather than whatever the parent's line-height happens to be. */
const WALL_CAPTION = "text-[0.8rem] leading-[1.3]"

/** A line that answers «wer» or «was ist los» at chip size – «Am Warten»,
 *  «Mannschaft wie Stopp n»: 1rem on a 1.2857rem line (14/18 at the floor).
 *  Wraps, never truncates, like all wall text. */
const WALL_STATE_LINE = cn("min-w-0 text-base leading-[1.2857]", WALL_TEXT_WRAP)

/** The Auftrag's name on a stop card: the state line's 1rem on 1.2857rem
 *  (14/18 at the floor), 600, foreground – the squad's handle, a step above
 *  the stop metadata («Stopp 2 von 4 · …») that stays `WALL_CAPTION`. */
const AUFTRAG_NAME = "text-base leading-[1.2857] font-semibold text-foreground"

/** The Melder's telephone number: 1rem / 500 on a 1.2857rem line (14/18 at the
 *  floor), normal tracking and tabular figures, so «061 222 22 22» reads as
 *  digit groups from across the room rather than as a thin, spaced caption. */
const WALL_PHONE = "text-base leading-[1.2857] font-medium tracking-normal tabular-nums text-foreground"

/** The Einsatzart line and its age, the two facts of the second row. The age
 *  is the one number on the card somebody reads from the door: 1rem bold. */
const TYPE_LINE = cn("min-w-0 break-words text-foreground/80", WALL_CAPTION)
const AGE = "text-base font-bold"

/** Every chip on the wall card — crew, vehicles, material, the Reko's dangers.
 *  1rem / 500 with a ≈16px line (hill climb r2): «wer ist mit welchem Fahrzeug
 *  draussen» is what somebody walks up to the wall to read, so the names sit
 *  one step under the address, never at caption size – 14px even at the fit's
 *  floor. No vertical padding: the name is the fact, the pill around it is not.
 *  `min-w-0 max-w-full shrink`: a lone over-long chip
 *  shrinks to the card instead of shoving the row past its edge — and then its
 *  text WRAPS inside it (`CHIP_TEXT`), never ellipsises: «Müller H…» is not a
 *  name anybody at 4 m can act on, and a wall has no pointer for a `title`. */
const WALL_CHIP =
  "min-w-0 max-w-full shrink whitespace-normal justify-start text-left text-base leading-[1.15] px-1.5 py-0 font-medium flex items-center gap-1"

/** The text inside a wall chip: wraps like all wall text (`WALL_TEXT_WRAP`). */
const CHIP_TEXT = cn("min-w-0", WALL_TEXT_WRAP)

/** Where this card sits on its Auftrag, 1-based — the route's own order, or the
 *  incident's group position when the route has lost the stop. */
export function auftragStopPosition(auftrag: IncidentGroup, operationId: string, groupPosition: number): number {
  const index = auftrag.stopIds.indexOf(operationId)
  return index >= 0 ? index + 1 : groupPosition + 1
}

/**
 * The stops whose Auftrag crew another card in the same column already shows.
 *
 * One route is one squad, so stops 2…n of it in one column would repeat the
 * same three chips three times (VISUAL-07 C). The first stop of an Auftrag in a
 * column keeps the chips; every later one maps to that first stop's position
 * and says «Mannschaft wie Stopp n» instead. Not limited to adjacent cards: the
 * referenced stop is in the same column either way.
 *
 * `ops` is one column in display order; `auftragOf` resolves a card's Auftrag.
 */
export function crewShownAtStop(
  ops: readonly Operation[],
  auftragOf: (op: Operation) => IncidentGroup | undefined,
): Map<string, number> {
  const firstStop = new Map<string, number>()
  const folded = new Map<string, number>()
  for (const op of ops) {
    const auftrag = auftragOf(op)
    if (!auftrag) continue
    const shownAt = firstStop.get(auftrag.id)
    if (shownAt === undefined) firstStop.set(auftrag.id, auftragStopPosition(auftrag, op.id, op.groupPosition))
    else folded.set(op.id, shownAt)
  }
  return folded
}

/** The priority treatment comes from lib/priority.ts, not from a copy of
 *  `draggable-operation.tsx` — importing the CARD would pull the whole
 *  drag-and-drop adapter onto a wall that has nothing to drag, importing the
 *  TABLE costs nothing. The copy that used to live here was «checked whenever
 *  either card changes», which is exactly the promise that had already been
 *  broken by the time anybody looked. */

export interface DisplayIncidentCardProps {
  operation: Operation
  /** The same per-device switches the kanban card obeys — `useCardView()` is
   *  shared across the tabs of one machine, so the wall shows what the board
   *  next to it shows. Read-only here: the display offers no «Ansicht» menu. */
  cardView?: CardViewSettings
  /** For resolving material ids to names; empty is tolerated (ids are shown). */
  materials?: Material[]
  materialGroups?: MaterialGroup[]
  /** Material the crew left standing at the address (from the Rapport). Typed
   *  by the only thing the card asks of it, so the board can hand over its
   *  `materialOnSite` map without copying it into a Set. */
  materialOnSite?: { has(materialId: string): boolean }
  /** Vehicle id → driver, loaded once per board rather than per card. */
  vehicleDrivers?: VehicleDrivers
  /** Personnel ids assigned to more than one incident — the card's conflict styling. */
  doubleBookedCrewIds?: ReadonlySet<string>
  /** The Auftrag this stop belongs to, resolved by the caller (the token board
   *  has no groups context). */
  auftrag?: IncidentGroup
  /** Another card in this column already shows the Auftrag's crew: that stop's
   *  position (from `crewShownAtStop`). The crew chips fold into «Mannschaft wie
   *  Stopp n» on the stop line. */
  crewShownAt?: number
  isHighlighted?: boolean
  isFlashing?: boolean
  onClick?: () => void
}

export function DisplayIncidentCard({
  operation,
  cardView = DEFAULT_CARD_VIEW,
  materials = [],
  materialGroups = [],
  materialOnSite,
  vehicleDrivers,
  doubleBookedCrewIds,
  auftrag,
  crewShownAt,
  isHighlighted = false,
  isFlashing = false,
  onClick,
}: DisplayIncidentCardProps) {
  const t = useTranslations("kanban")
  const tFeld = useTranslations("feld.board")
  const tBoard = useTranslations("display.board")

  const priority = operation.priority || "low"
  // «Am Warten · Grund», or just the label – the desk card's wording, word for word.
  const amWartenNote = operation.amWartenNote?.trim()
  const amWartenLabel = amWartenNote ? `${t("common.amWarten")} · ${amWartenNote}` : t("common.amWarten")

  const auftragTotal = auftrag ? auftrag.stopIds.length : 0
  const auftragStopPos = auftrag ? auftragStopPosition(auftrag, operation.id, operation.groupPosition) : 0
  // The route's resources – a stop owns none of its own.
  const { auftragResources } = operation
  const auftragCrew = auftragResources?.personnel ?? []
  // Only a crew that would be drawn can be «wie Stopp n».
  const auftragCrewFolded = crewShownAt !== undefined && auftragCrew.length > 0
  // Vehicles and material only — ONE FIELD FEWER THAN THE KANBAN CARD, on purpose.
  // The kanban card also names «3 Pers» here because its crew chips stop at six
  // and hand the rest to «+N weitere», so the count is the only place the true
  // number survives. The wall draws every name uncapped, 4px below this line
  // (see the AUFTRAG block), which makes «3 Pers» a caption for a list the reader
  // is already looking at — and buys back the width the untruncated names need.
  const auftragStopLine = auftrag ? t("card.auftragStopLine", { pos: auftragStopPos, total: auftragTotal }) : ""
  const auftragSummary = auftragResources
    ? [
        auftragResources.vehicles.map((v) => v.name).join(", "),
        auftragResources.materials.length ? t("card.auftragMatSummary", { count: auftragResources.materials.length }) : "",
      ]
    : []
  // The stop metadata under the Auftrag's name, «Stopp 1 von 4 · Pio · 1 Gerät»:
  // each fact one unbreakable run, a wrap only before a «·» (lib/meta-line).
  const auftragMeta = metaFacts([auftragStopLine, ...auftragSummary])
  // The whole row as one string. Kept even though a wall has no pointer: the
  // logged-in /display/board is also opened on a desk, and the attribute used to
  // carry the Auftrag NAME — the one part of the row that was never cut off.
  const auftragTitle = auftrag
    ? [
        auftrag.name,
        auftragStopLine,
        auftragCrewFolded ? t("card.auftragCrewAsStop", { pos: crewShownAt }) : "",
        ...auftragSummary,
      ]
        .filter(Boolean)
        .join(" · ")
    : ""

  // The card's title: the number the radio says, then the address, as one run of text.
  // The space between them is real: a screen reader says «7 Talstrasse 11», and a narrow card
  // may break there rather than inside the street name. It has no width – the number's margin
  // is the gap.
  const title = (
    <>
      <IncidentNumber number={operation.number} className="mr-1.5 text-[0.8rem]" />
      <span className="text-[0px]">{" "}</span>
      {getIncidentLocationLabel(operation)}
    </>
  )

  // Resolved up front for the same reason the kanban card does it: the resource
  // block owns a rule and a gap, so a block whose every row is switched off has
  // to take both with it.
  const showRekoPerson = cardView.reko && !!operation.assignedReko
  const showCrewRow = cardView.mannschaft && !auftrag && operation.crew.length > 0
  // People who went home while still assigned: a count, never names (mock pick 15B) – the
  // wall and the share link report that the desk has something to release, not who.
  const away = cardView.mannschaft && !auftrag ? (operation.checkedOutCrew ?? []) : []
  const checkedOutCount = away.filter((member) => member.wentHome).length
  // Assigned but never checked in (the Appell's bin took their only stint): not «ausgecheckt».
  const notCheckedInCount = away.length - checkedOutCount
  const showVehicleRow = cardView.fahrzeuge && !auftrag && (operation.zuFuss || operation.vehicles.length > 0)
  const showMaterialRow = cardView.material && !auftrag && operation.materials.length > 0
  const showNachbarhilfeRow = !!operation.nachbarhilfe
  const showResourceBlock =
    showRekoPerson || showCrewRow || away.length > 0 || showVehicleRow || showMaterialRow || showNachbarhilfeRow
  const showMeldungBlock = cardView.meldung && !!operation.notes
  const showMelderBlock = cardView.melder && !!(operation.contact || operation.contactPhone)
  const showAuftragBlock = cardView.auftrag && !!auftrag
  const showRekoSummary = cardView.reko && !!operation.rekoSummary
  // The free text the Reko dictated. The kanban card leaves it to the detail —
  // on a wall there is nobody to click, so the finding itself stays, two lines
  // of it, at the bottom of the block it belongs to.

  return (
    <Card
      data-incident-id={operation.id}
      className={cn(
        // px-3 py-2, not the desk's p-4 (VISUAL-07 C): the denser card is what
        // lets a full storm column fit the wall at a readable root size.
        // Named properties, never `transition-all`: the board fits the page's root size to the cards,
        // and a card that animates its own text size and padding keeps moving after the fit.
        "operation-card border border-border border-l-4 bg-card/80 backdrop-blur-sm px-3 py-2 transition-[background-color,border-color,box-shadow]",
        PRIORITY_CARD_CLASSES[priority],
        onClick && "cursor-pointer hover:bg-muted/20",
        // The other window said "this one", or the status just changed: the one
        // «this one» ring the board uses (globals.css, COL-05 A).
        (isHighlighted || isFlashing) && "this-one-ring",
        isHighlighted && "is-highlighted",
      )}
      onClick={onClick}
    >
      <div className="space-y-1.5">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-start gap-2 min-w-0 flex-1">
            {/* Centred on the address's first line (text-xl, leading 1.15),
                the same glyph the wall status rows draw. */}
            <WallPriorityGlyph priority={priority} lineClassName="text-xl h-[1.15em]" />
            <div className="min-w-0 flex-1">
              {/* 1.25rem (VISUAL-07 C): the address is what the room reads
                  first. It hyphenates rather than truncating (WALL_TEXT_WRAP). */}
              <h3 className={cn("font-bold text-xl text-foreground leading-[1.15]", WALL_TEXT_WRAP)}>
                {/* An open-able card's title is a real button: Tab reaches it and Enter or
                    Space opens the detail. The whole card stays the pointer target; the
                    button only adds the keyboard's way in. The number is inside it: a button
                    is one box on its line, so an address that wraps would start on the line
                    below a number that stands before the button. `max-w-full`: that box
                    otherwise grows to its longest unbreakable piece and runs past the card
                    instead of breaking the piece. */}
                {onClick ? (
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation()
                      onClick()
                    }}
                    className="max-w-full rounded-sm text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  >
                    {title}
                  </button>
                ) : (
                  title
                )}
              </h3>
              {/* A crew standing at the kerb is the last thing a wall display
                  may keep to itself. No `incidentId`: the chip stays a label. */}
              {operation.pickupNeeded && (
                <PickupBadge
                  requestedAt={operation.pickupRequestedAt}
                  note={operation.pickupNote}
                  canEdit={false}
                  className="mt-1.5"
                />
              )}
            </div>
          </div>
          {/* The status glyphs — the row that told the operator at a glance what
              kind of card this is, and was missing here entirely. */}
          {/* `empty:hidden`: with no glyph to show, the empty box still took
              the head's 8px gap away from the title. */}
          <div className="flex items-center gap-1.5 flex-shrink-0 empty:hidden">
            {operation.source === "intake" && (
              <div className="p-1.5 rounded-sm bg-muted/60" title={t("card.intakeTooltip")}>
                <Phone className="h-4 w-4 text-muted-foreground/80" />
              </div>
            )}
            {operation.source === "feld" && (
              <div className="p-1.5 rounded-sm bg-muted/60" title={t("card.feldTooltip")}>
                <Axe className="h-4 w-4 text-muted-foreground/80" />
              </div>
            )}
            {/* «Am Warten» is not in this glyph row: it is a labelled line
                under the head, as on the desk card (see below). */}
            {operation.nachbarhilfe && (
              <div className="p-1.5 rounded-sm bg-muted/60" title={t("common.nachbarhilfe")}>
                <Building2 className="h-4 w-4 text-muted-foreground/80" />
              </div>
            )}
            {operation.hasCompletedReko && (
              <div className="p-1.5 rounded-sm bg-muted/60" title={t("card.rekoDoneTooltip")}>
                <Binoculars className="h-4 w-4 text-muted-foreground/80" />
              </div>
            )}
            {/* Filed = the TICKED paper in success green, exactly like the board
                card and the backlog sheet — the wall must not keep reading a
                filed rapport as the same grey paper as a missing one. */}
            {operation.hasSchadenplatzRapport ? (
              <div className="p-1.5 rounded-sm bg-success/10" title={tFeld("cardRapportTooltip")}>
                <FileCheck className="h-4 w-4 text-success" />
              </div>
            ) : operation.status === "complete" && rapportApplies({
                hasBeenDispatched: operation.hasBeenDispatched,
                status: operation.status,
                hasReport: operation.hasSchadenplatzRapportDraft,
                // «Kein Einsatz nötig» + closed = no rapport is due (§P2.7).
                rekoNotRelevant: operation.rekoSummary?.isRelevant === false,
                frontWrites: operation.kpFrontLink?.rapport_in_front,
              }) ? (
              <div className="p-1.5 rounded-sm bg-muted/40" title={tFeld("cardNoRapportTooltip")}>
                <FileText className="h-4 w-4 text-muted-foreground/40" />
              </div>
            ) : null}
          </div>
        </div>

        {/* The desk card's band without its buttons, the address at the state lines' size. */}
        {operation.newAddress && (
          <NewAddressBand
            newAddress={operation.newAddress}
            addressClassName={WALL_STATE_LINE}
            className={cn("px-1.5 py-1", WALL_CAPTION)}
          />
        )}

        {/* «Am Warten», in words, where the desk card says it: a stuck card is
            the one the room has to notice, and a 16px amber stopwatch in the
            corner said so to nobody at 4 m. The shared amber tokens (amber =
            «schau hin»), the desk card's copy with the reason, 1rem / 600, and
            it wraps instead of truncating – a wall has no pointer for a title. */}
        {operation.amWarten && (
          <div className="flex w-fit max-w-full items-start gap-1.5 rounded-sm border border-warning/60 bg-warning/15 px-1.5 py-px text-warning-foreground">
            <Timer className="h-4 w-4 flex-shrink-0 mt-0.5" />
            <span className={cn(WALL_STATE_LINE, "font-semibold")}>{amWartenLabel}</span>
          </div>
        )}

        {/* Einsatzart and time on one row, each half independently switchable —
            the board's own three branches. `readOnly`: the mode follows the
            station setting, and nobody works a dropdown on a wall. */}
        {/* Unlike the kanban card, the label WRAPS instead of truncating: a wall
            has nobody to hover the tooltip, and at 1280 the shared line left
            «Brandbekämpfung» ~40px («Bran…»). `flex-wrap` keeps label and time
            on one line wherever both fit (a 1920 wall, bar the longest labels);
            where they don't, the time moves under the label, right-aligned and
            never cut, and the label gets the full width — wrapping onto a second
            line itself only for the longest labels in a 1280 column. */}
        {cardView.einsatzart && cardView.zeiten ? (
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <div className="flex min-w-0 items-start gap-1.5">
              <Siren className="h-3.5 w-3.5 text-muted-foreground flex-shrink-0 mt-px" />
              <span className={TYPE_LINE}>
                {getIncidentTypeLabel(operation.incidentType)}
              </span>
            </div>
            <IncidentTimeRow operation={operation} readOnly colorByAge className="ml-auto flex-shrink-0" startClassName={AGE} chipClassName={AGE} />
          </div>
        ) : cardView.einsatzart ? (
          <div className="flex items-start gap-1.5">
            <Siren className="h-3.5 w-3.5 text-muted-foreground flex-shrink-0 mt-px" />
            <span className={TYPE_LINE}>{getIncidentTypeLabel(operation.incidentType)}</span>
          </div>
        ) : cardView.zeiten ? (
          <IncidentTimeRow operation={operation} readOnly colorByAge className="justify-between" startClassName={AGE} chipClassName={AGE} />
        ) : null}

        {showMeldungBlock && (
          <div>
            {/* Foreground and never clamped (VISUAL-07 C): the Meldung is what
                somebody walks up to the wall to read, and nobody there can
                open the card to finish a sentence cut at three lines. `pre-line`
                keeps the operator's line breaks; `pre-wrap` would also keep the
                space at each wrap, which hangs past the card's edge. */}
            <p className={cn("text-[0.84rem] leading-[1.28] text-foreground whitespace-pre-line", WALL_TEXT_WRAP)}>{operation.notes}</p>
          </div>
        )}

        {/* Melder — the name and the number, as text: there is nothing to dial
            from a wall, and a link the room cannot click is a control. The
            number is what somebody copies down from 4 m, so it takes its own
            line at chip size (`WALL_PHONE`); who answers it stays a caption
            above it (hill climb r5). */}
        {showMelderBlock && (
          <div className="flex items-start gap-1.5">
            <Phone
              className={cn(
                "h-3.5 w-3.5 text-muted-foreground flex-shrink-0",
                // Centred on whichever line comes first: the caption, or the number.
                operation.contact ? "mt-px" : "mt-0.5",
              )}
            />
            <div className="flex min-w-0 flex-col">
              {operation.contact && <span className={cn("text-foreground/80 break-words", WALL_CAPTION)}>{operation.contact}</span>}
              {operation.contactPhone && <span className={WALL_PHONE}>{operation.contactPhone}</span>}
            </div>
          </div>
        )}

        {/* RESSOURCEN — who and what is at this address. */}
        {showResourceBlock && (
          <div className={cn(SECTION_RULE, "space-y-1", WALL_CAPTION)}>
            {showRekoPerson && operation.assignedReko && (
              <div className="flex items-start gap-1.5">
                <Binoculars className="h-3.5 w-3.5 text-muted-foreground flex-shrink-0 mt-0.5" />
                <div className="flex flex-wrap items-center gap-1 min-w-0">
                  {/* `WALL_CHIP` + `CHIP_TEXT`: a lone over-long chip shrinks
                      to the card and wraps, it never shoves the row past the
                      card edge. And never an empty pill — a lost name reads as
                      «Unbekannt». Applies to every chip row below. */}
                  <RemovableChip
                    variant="secondary"
                    className={WALL_CHIP}
                  >
                    <span className={CHIP_TEXT}>
                      <PersonName
                        name={operation.assignedReko.name}
                        personnelId={operation.assignedReko.id}
                        display={operation.assignedReko.name.trim() || t("common.unknownResource")}
                      />
                    </span>
                  </RemovableChip>
                  {operation.rekoArrivedAt && !operation.hasCompletedReko && (
                    <span className="text-muted-foreground">
                      {t("card.onSiteSince", { time: formatClockTime(operation.rekoArrivedAt) })}
                    </span>
                  )}
                </div>
              </div>
            )}
            {showCrewRow && (
              <div className="flex items-start gap-1.5">
                <Users className="h-3.5 w-3.5 text-muted-foreground flex-shrink-0 mt-0.5" />
                <div className="flex flex-wrap gap-1 min-w-0">
                  {/* EL first (decision 23) — off a wall at distance, the first
                      badge is the one that gets read at all. */}
                  {sortCrewByLeader(operation.crew, operation.leaderId).map(({ personnelId, name: crewName }) => {
                    const isConflict = doubleBookedCrewIds?.has(personnelId) ?? false
                    return (
                      <RemovableChip
                        key={personnelId}
                        variant="secondary"
                        className={cn(
                          WALL_CHIP,
                          isConflict && "border border-warning/60 text-warning-foreground bg-warning/10",
                        )}
                        title={isConflict ? t("card.doubleBookedTooltip", { name: crewName }) : undefined}
                      >
                        {isConflict && <AlertTriangle className="h-3.5 w-3.5 flex-shrink-0" />}
                        <LeaderBadge isLeader={operation.leaderId === personnelId} />
                        <span className={CHIP_TEXT}>
                          <PersonName name={crewName} personnelId={personnelId} display={crewName.trim() || t("common.unknownResource")} />
                        </span>
                      </RemovableChip>
                    )
                  })}
                </div>
              </div>
            )}
            {([["card.checkedOutCount", checkedOutCount], ["card.notCheckedInCount", notCheckedInCount]] as const).map(
              ([key, count]) =>
                count > 0 && (
                  <div key={key} data-checked-out className="flex items-center gap-1.5 rounded-sm bg-warning/15 px-1.5 py-1 text-warning-foreground">
                    <LogOut className="h-3.5 w-3.5 flex-shrink-0" aria-hidden />
                    <span className="min-w-0 break-words">{t(key, { count })}</span>
                  </div>
                ),
            )}
            {showVehicleRow && (
              <div className="flex items-start gap-1.5">
                <Truck className="h-3.5 w-3.5 text-muted-foreground flex-shrink-0 mt-0.5" />
                <div className="flex flex-wrap gap-1 min-w-0">
                  {operation.zuFuss && (
                    <RemovableChip variant="secondary" className={WALL_CHIP}>
                      <Footprints className="h-3.5 w-3.5 flex-shrink-0" />
                      <span className={CHIP_TEXT}>{t("common.zuFuss")}</span>
                    </RemovableChip>
                  )}
                  {operation.vehicles.map(({ vehicleId, name: vehicleName, callsign, driverStay }) => {
                    const driver = vehicleDrivers?.get(vehicleId)
                    return (
                      <RemovableChip
                        key={vehicleId}
                        variant="secondary"
                        className={WALL_CHIP}
                        title={callsign ? t("common.funkrufname", { callsign }) : undefined}
                      >
                        {/* Three facts that each stay whole: vehicle + call
                            sign, the driver, the stay state. They share a line
                            while they fit and wrap one under the other when they
                            don't — the stay chip used to eat the width and leave
                            «Müller H…» behind. 6px between them (`gap-x-1.5`):
                            at 4px «Omega 1(Müller Hans)» read as one word. */}
                        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 py-px">
                          <span className={CHIP_TEXT}>{vehicleLabel({ name: vehicleName, callsign })}</span>
                          {driver && (
                            <span className={cn(CHIP_TEXT, "text-muted-foreground")}>
                              (<PersonName name={driver.name} personnelId={driver.personnelId} />)
                            </span>
                          )}
                          {/* The state, in full, on a screen that is only ever
                              read — and read from across the room. The click was
                              already gone; the two 12px glyphs that stood for it
                              have gone too. At the chip's own size: it wraps
                              onto its own line rather than shrink. */}
                          <DriverStayGlyph stays={driverStay} size="wall" />
                        </span>
                      </RemovableChip>
                    )
                  })}
                </div>
              </div>
            )}
            {showMaterialRow && (
              <div className="flex items-start gap-1.5">
                <Package className="h-3.5 w-3.5 text-muted-foreground flex-shrink-0 mt-0.5" />
                <div className="flex flex-wrap gap-1 min-w-0">
                  {(() => {
                    const { completeGroups, ungrouped } = groupAssignedMaterials(operation.materials, materials, materialGroups)
                    return (
                      <>
                        {completeGroups.map(({ group }) => (
                          <RemovableChip
                            key={`group-${group.id}`}
                            variant="secondary"
                            className={WALL_CHIP}
                          >
                            <Layers className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />
                            <span className={CHIP_TEXT}>{group.name}</span>
                          </RemovableChip>
                        ))}
                        {ungrouped.map((materialId) => {
                          const material = materials.find((m) => m.id === materialId)
                          const onSite = materialOnSite?.has(materialId) ?? false
                          return (
                            <RemovableChip
                              key={materialId}
                              variant="secondary"
                              className={cn(
                                WALL_CHIP,
                                onSite && "bg-warning/15 text-warning-foreground",
                              )}
                            >
                              {onSite && <MapPin className="h-3.5 w-3.5 flex-shrink-0" />}
                              <span className={CHIP_TEXT}>{material?.name || materialId}</span>
                            </RemovableChip>
                          )
                        })}
                      </>
                    )
                  })()}
                </div>
              </div>
            )}
            {showNachbarhilfeRow && (
              <div className="flex items-start gap-1.5">
                <Building2 className="h-3.5 w-3.5 text-muted-foreground flex-shrink-0 mt-px" />
                <div className="flex flex-wrap items-center gap-1 min-w-0">
                  <span className="text-muted-foreground break-words">
                    {operation.nachbarhilfeNote || t("common.nachbarhilfe")}
                  </span>
                </div>
              </div>
            )}
          </div>
        )}

        {/* AUFTRAG — part of the Ressourcen section (the route is where this
            stop's crew and vehicles actually are), so it carries the rule only
            when nothing above it opened the section. Not a button here: the
            Aufträge sheet it opens is an editing surface.
            The crew names ride underneath, which the kanban card leaves to its
            sheet: a route is one squad, and «wer ist dort» is the question
            somebody walks up to the wall to answer — a count cannot. Which is
            also why the summary line above deliberately carries one field fewer
            than the kanban card's: no «N Pers» over a list of the same names. */}
        {showAuftragBlock && auftrag && (
          <div className={cn(WALL_CAPTION, !showResourceBlock && SECTION_RULE)}>
            <div className="flex w-full min-w-0 items-start gap-1.5" title={auftragTitle}>
              {/* Icon and swatch centred on the NAME's 1.2857rem line. */}
              <Waypoints className="h-3.5 w-3.5 text-muted-foreground flex-shrink-0 mt-[0.2rem]" />
              <span
                className="h-2 w-2 rounded-full flex-shrink-0 mt-[0.39rem]"
                style={{ backgroundColor: auftrag.color ?? "var(--muted-foreground)" }}
              />
              {/* Two lines, the same shape as the kanban card — and needed here
                  more, not less. Measured on this board (at text-xs): one line gave the
                  summary 19px of the 264px card at 1280 (39px of 284px at 1920)
                  for 106px of content, so it rendered «P…», and a wall has
                  nobody to hover the tooltip that could give it back. Split, the
                  second line has 193px at 1280 (213px at 1920) for 135.4px of
                  «Stopp 6 von 7 · Pio · 1 Gerät» — 174.9px before the crew count
                  came out of `auftragSummary` above. Neither line truncates:
                  both WRAP, as wall text does – the metadata only before a «·»,
                  never between a figure and its unit (`auftragMeta`, hill climb r22).
                  The NAME is the squad's handle and reads at the state line's
                  14/18 in 600 foreground (hill climb r12) – at caption size and
                  muted it sank into the stop metadata under it, which stays the
                  wall caption. */}
              <span className="flex min-w-0 flex-1 flex-col gap-px">
                <span className={cn(AUFTRAG_NAME, WALL_TEXT_WRAP)}>{auftrag.name}</span>
                <span className={cn("tabular-nums text-muted-foreground", WALL_TEXT_WRAP)}>{auftragMeta}</span>
              </span>
            </div>
            {/* Folded when an earlier card of this column already names the
                same squad (`crewShownAt`): the crew's line then says «Mannschaft
                wie Stopp n» – in the chips' place and at their size, not as a
                caption among the stop metadata, because it answers the same
                question the chips do. */}
            {auftragCrewFolded && (
              <div className="mt-1 flex items-start gap-1.5">
                <Users className="h-3.5 w-3.5 text-muted-foreground flex-shrink-0 mt-[0.2rem]" />
                <span className={cn(WALL_STATE_LINE, "font-medium text-foreground")}>
                  {t("card.auftragCrewAsStop", { pos: crewShownAt })}
                </span>
              </div>
            )}
            {auftragCrew.length > 0 && !auftragCrewFolded && (
              <div className="mt-1 flex items-start gap-1.5">
                <Users className="h-3.5 w-3.5 text-muted-foreground flex-shrink-0 mt-0.5" />
                <div className="flex flex-wrap gap-1 min-w-0">
                  {sortCrewByLeader(auftragCrew, (p) => Boolean(p.isLeader)).map((p) => (
                    <RemovableChip
                      key={p.assignmentId}
                      variant="secondary"
                      className={WALL_CHIP}
                    >
                      <LeaderBadge isLeader={Boolean(p.isLeader)} />
                      <span className={CHIP_TEXT}>
                        <PersonName name={p.name} personnelId={p.resourceId} display={p.name.trim() || t("common.unknownResource")} />
                      </span>
                    </RemovableChip>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* REKO — section three: what somebody went and looked at is a different
            kind of statement from everything above it. */}
        {showRekoSummary && operation.rekoSummary && (
          <div className={cn(SECTION_RULE, "space-y-1")}>
            {operation.rekoSummary.hasDangers && operation.rekoSummary.dangerTypes.length > 0 && (
              <div className="flex items-start gap-1.5">
                <AlertTriangle className="h-3.5 w-3.5 text-muted-foreground flex-shrink-0 mt-0.5" />
                <div className="flex flex-wrap gap-1">
                  {operation.rekoSummary.dangerTypes.map((danger, idx) => (
                    <Badge key={idx} variant="outline" className={WALL_CHIP}>
                      {danger}
                    </Badge>
                  ))}
                </div>
              </div>
            )}

            {/* What the Reko asks for – people and time – at the state line's
                14/18, 600 ink with a glyph per fact (hill climb r18), like the
                Melder's number: at the caption's muted 11px it was the one
                result on the card nobody at 4 m could read. The duration goes
                through `formatDurationHours` («2h 30'», never «2.5h»), the same
                formatter as the desk card. */}
            {(operation.rekoSummary.personnelCount || operation.rekoSummary.estimatedDuration) && (
              <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-0.5 font-semibold text-foreground", WALL_STATE_LINE)}>
                {operation.rekoSummary.personnelCount && (
                  <span className="inline-flex items-center gap-1.5">
                    <Users aria-hidden className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />
                    {metaFacts([t("card.persCount", { count: operation.rekoSummary.personnelCount })])}
                  </span>
                )}
                {operation.rekoSummary.estimatedDuration && (() => {
                  const duration = metaFacts([formatDurationHours(operation.rekoSummary.estimatedDuration)])
                  return (
                    <span className="inline-flex items-center gap-1.5 tabular-nums" title={`${tBoard("estimatedDuration")} ${duration}`}>
                      <Clock aria-hidden className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />
                      {duration}
                    </span>
                  )
                })()}
              </div>
            )}

            {/* The Reko's own words are NOT on the card. They were, briefly, on
                the theory that a wall is scanned rather than clicked — but the
                command-post card does not carry them either, and a sentence
                clamped to two lines is a sentence you have to open the incident
                to finish anyway. Dangers and Aufwand stay: those are the facts
                you scan for. The full finding is the first thing in the detail's
                Reko block. */}
          </div>
        )}
      </div>
    </Card>
  )
}
