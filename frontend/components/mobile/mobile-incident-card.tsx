"use client"

/**
 * One entry of the phone's Einsatz list — the "list overview".
 *
 * Rich on purpose (sweep 27 §P5b.8, image #21): the phone is a *viewing*
 * surface, an event rarely has many Einsätze, and every fact that used to hide
 * behind a tap — who leads, what was reported, who and what is out there,
 * whether the driver comes back, which Auftrag it is a stop of, what the Reko saw — is exactly what somebody
 * glancing at their phone wants without the tap. The detail sheet stays the
 * place for editing; this card answers the questions.
 */

import { vehicleLabel } from "@/lib/vehicle-label"
import { PersonName } from "@/components/person-name"
import type { VehicleDrivers } from "@/lib/hooks/use-vehicle-drivers"
import { Fragment, memo } from "react"
import { useTranslations } from "next-intl"
import { Card } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { ChevronUp, ChevronDown, Minus, Binoculars, AlertTriangle } from "lucide-react"
import { type Operation } from "@/lib/contexts/operations-context"
import { IncidentNumber } from "@/components/ui/incident-number"
import { IncidentTimeRow } from "@/components/ui/incident-time"
import { AmWartenChip } from "@/components/mobile/am-warten-chip"
import { PickupBadge } from "@/components/kanban/pickup-badge"
import { LeaderGlyph } from "@/components/kanban/leader-badge"
import { DuplicateFlag } from "@/components/duplicates/duplicate-flag"
import { KpFrontLinkBand, linkMark } from "@/components/kanban/kp-front-link-band"
import { NewAddressBand } from "@/components/kanban/new-address-band"
import { DriverStayGlyph } from "@/components/ui/driver-stay-glyph"
import { rapportApplies } from "@/lib/rapport-visibility"
import { getIncidentRefParts, getIncidentTypeLabel } from "@/lib/incident-types"
import { AddressText } from "@/components/kanban/address-text"
import { cn } from "@/lib/utils"
import { getOperationStatusLabel } from "@/lib/status-labels"
import { PRIORITY_CARD_CLASSES, PRIORITY_ICON_CLASSES } from "@/lib/priority"
import { sameCrew, sameVehicles } from "@/lib/operation-equality"
import { sameNotes } from "@/lib/notes"
import { NewestNote } from "@/components/notes/newest-note"
import { sortCrewByLeader } from "@/lib/crew-order"
import { metaFacts } from "@/lib/meta-line"
import { auftragStopPosition } from "@/components/display/incident-card"
import type { IncidentGroup } from "@/lib/types/groups"

interface MobileIncidentCardProps {
  operation: Operation
  onClick: () => void
  formatLocation: (address: string) => string
  /** Live vehicle id → driver name map — the LIST fetches it once
   *  (`useVehicleDrivers`) rather than every card asking the API itself. */
  vehicleDrivers?: VehicleDrivers
  /** The Auftrag this Einsatz is a stop of; what it owns is on the card (`auftragResources`). */
  auftrag?: IncidentGroup
}

/** `label | value` line of the card's fact block — same reading the incident
 *  detail uses, shrunk to the phone. Renders nothing without a value. Two cells of
 *  the block's grid: the label column is as wide as the longest label in the
 *  current language («Reconnaissance» does not fit a fixed 4.5rem). */
function FactRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <span className="text-muted-foreground">{label}</span>
      <div className="min-w-0">{children}</div>
    </>
  )
}

function MobileIncidentCardBase({ operation, onClick, formatLocation, vehicleDrivers, auftrag }: MobileIncidentCardProps) {
  const t = useTranslations("incidents.card")
  const tCard = useTranslations("kanban.card")
  const tMobile = useTranslations("incidents.mobileCard")
  const tNotes = useTranslations("notes")
  const tDetail = useTranslations("incidents.mobileDetail")
  const tLeader = useTranslations("kanban.leader")
  const priority = operation.priority || "low"
  const chevronClass = PRIORITY_ICON_CLASSES[priority]

  // The Schadenplatz-Rapport is due but nobody has filed it (drafts count as
  // missing — the chip is a reminder, and a draft is not an answer).
  const rapportMissing =
    !operation.hasSchadenplatzRapport &&
    rapportApplies({
      hasBeenDispatched: operation.hasBeenDispatched,
      status: operation.status,
      hasReport: operation.hasSchadenplatzRapportDraft,
      frontWrites: operation.kpFrontLink?.rapport_in_front,
    })

  const rekoText = operation.rekoSummary?.summaryText?.trim()
  const newestNote = operation.noteEntries.at(0)
  // A route stop holds no crew or vehicles itself: the Auftrag does. The desk card's Auftrag
  // line, word for word – «Stopp 1 von 4 · Pio · 3 Pers · 1 Gerät».
  const route = operation.auftragResources
  const auftragFacts = auftrag
    ? [
        tCard("auftragStopLine", {
          pos: auftragStopPosition(auftrag, operation.id, operation.groupPosition),
          total: auftrag.stopIds.length,
        }),
        route?.vehicles.map((v) => v.name).join(", ") ?? "",
        route?.personnel.length ? tCard("auftragPersSummary", { count: route.personnel.length }) : "",
        route?.materials.length ? tCard("auftragMatSummary", { count: route.materials.length }) : "",
      ]
    : []

  return (
    <Card
      className={cn(
        // `gap-0`: the Card's own `gap-6` would open 24px between the header and
        // every body row; the rows carry their own 4–8px steps.
        // A tap answers with the app's press wash (`data-press`, globals.css) – nothing moves.
        // `relative`: the unseen detail button (below) stays inside the card, not the scroller;
        // its keyboard ring is the card's (an outline: the Hoch pulse animates box-shadow).
        "relative gap-0 p-3 cursor-pointer touch-manipulation",
        "has-[>button.sr-only:focus-visible]:outline-2 has-[>button.sr-only:focus-visible]:outline-offset-2 has-[>button.sr-only:focus-visible]:outline-ring",
        // The board card's own priority reading (lib/priority.ts): a 4px left
        // edge — red + wash + ring + pulse for Hoch, amber for Mittel, plain
        // border for Niedrig. No status tint: the status is the badge's job.
        "bg-card border border-border border-l-4",
        PRIORITY_CARD_CLASSES[priority],
      )}
      onClick={onClick}
      data-press
    >
      {/* The card is a div with a click, which VoiceOver does not offer as a control
          (phone sweep 24.11.2026, A2): this named button is the one it announces. Unseen –
          a finger taps the whole card. The sheet gives the focus back here when it closes. */}
      <button
        type="button"
        data-detail-opener
        className="sr-only"
        onClick={(event) => {
          event.stopPropagation()
          // Safari and VoiceOver may activate a button without focusing it; the sheet gives the
          // focus back to whatever held it when it opened.
          event.currentTarget.focus({ preventScroll: true })
          onClick()
        }}
      >
        {tMobile("openDetail", { incident: getIncidentRefParts(operation).head })}
      </button>
      {/* The chevron and the age sit beside the HEADER only (address, EL,
          Abholung, Duplikat); the status row and, from the rule down, the fact block
          runs the card's full width, as the desk card's body does.
          Indenting the whole card under the chevron cost the fact values 24px
          per line on a phone — enough to push «TLF · Fahrer: Müller Hans» and
          its stay chip onto two lines. */}
      <div className="flex items-start gap-2">
        {/* Priority indicator */}
        <div className="flex items-center flex-shrink-0 mt-0.5">
          {priority === "high" ? (
            <ChevronUp className={cn("h-4 w-4", chevronClass)} aria-label={tCard("priorityHighAria")} />
          ) : priority === "medium" ? (
            <Minus className={cn("h-4 w-4", chevronClass)} aria-label={tCard("priorityMediumAria")} />
          ) : (
            <ChevronDown className={cn("h-4 w-4", chevronClass)} aria-label={tCard("priorityLowAria")} />
          )}
        </div>

        {/* Header */}
        <div className="flex-1 min-w-0">
          {formatLocation(operation.location) && (
            // Two lines, never cut: the address is what the card is for. On a 360px phone
            // «Allschwilerstrasse 20» ended in an ellipsis (overflow sweep, 03.10.).
            <h3 className="min-w-0 font-semibold text-base line-clamp-2 break-words leading-tight">
              {/* The number the desk card, the detail and the map list put before
                  the address — what the radio says. 12/500 mono, 8px to the address. */}
              <IncidentNumber number={operation.number} className="mr-2 text-xs" />
              <AddressText text={formatLocation(operation.location)} />
            </h3>
          )}

          {/* Read-only here: the KP answers on the board. */}
          {operation.newAddress && <NewAddressBand newAddress={operation.newAddress} className="my-1.5" />}
          <KpFrontLinkBand operation={operation} className="my-1.5" />

          {/* Einsatzleiter — who to raise on the radio. The desk's «EL» mark,
              never a star (leader-badge.tsx says why). */}
          {operation.leaderName && (
            <p className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
              <LeaderGlyph />
              <span className="sr-only">{tLeader("is")}:</span>
              <span className="min-w-0 break-words">
                <PersonName name={operation.leaderName} personnelId={operation.leaderId ?? undefined} />
              </span>
            </p>
          )}

          {/* Abholung (decision 24). Same chip as the board and the wall, and
              like there it is NOT gated on status: completing a card releases
              the crew while they are still standing at the address.
              `compact` because this is the scan list — the waiting time is one
              tap away in the detail sheet. Read-only: clearing a pickup erases
              the only record of how long they stood there, and the phone is a
              viewing surface, so the KP clears it from the board. */}
          {operation.pickupNeeded && (
            <PickupBadge
              variant="compact"
              requestedAt={operation.pickupRequestedAt}
              note={operation.pickupNote}
              canEdit={false}
              className="mt-1.5"
            />
          )}

          {/* «Mögliches Duplikat» (R2): read-only here, like the pickup chip —
              the phone is a viewing surface; the KP merges on the board. */}
          {operation.possibleDuplicateOf && (
            <DuplicateFlag
              operationId={operation.id}
              targetId={operation.possibleDuplicateOf}
              canEdit={false}
              className="mt-1.5"
            />
          )}
        </div>

        {/* The age on the address row's right, as a list reads (hill climb r20: on a
            line of its own under the facts it cost a line per card). Read-only: the
            phone list is for looking, and a dropdown inside a tappable row fights the
            tap that opens the incident. 14/18 600 in the desk card's age colours
            (`colorByAge` = `ageLevel`: amber ≥ 60′, red ≥ 120′). Alone in this column,
            so it takes only the clock's width from the header beside it. */}
        <div className="flex shrink-0 flex-col items-end pt-px text-right">
          <IncidentTimeRow
            operation={operation}
            readOnly
            colorByAge
            className="gap-1.5"
            startClassName="text-sm leading-[18px] font-semibold"
            chipClassName="text-sm leading-[18px] font-semibold"
            startIconClassName="h-3.5 w-3.5"
            iconClassName="h-3.5 w-3.5"
          />
        </div>
      </div>

      {/* Status + Type: the status is the one chip; the type is a label, so it is
          plain muted text and never outshines the status. The row WRAPS (phone
          sweep 14.11.2026, owner's pick – it replaces hill climb r23's one line,
          which cut a Hoch card's type to «Elementare…»): the type goes under a long
          chip instead of losing its end, and «kein Rapport» closes the row – at its
          end when it fits, under it when not. The row runs under the clock to the
          card's edge (after-shots 14.11.: inside the header column «kein Rapport»
          dropped to a line of its own beside room it could not use); `pl-6` keeps
          it under the address, past the chevron. */}
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 pl-6">
        <Badge variant="secondary" className="text-xs px-1.5 py-0 max-w-full">
          {getOperationStatusLabel(operation.status)}
        </Badge>
        <span className="min-w-0 break-words text-xs text-muted-foreground">
          {getIncidentTypeLabel(operation.incidentType)}
        </span>
        {/* A filed Reko is the muted Binoculars, as on the board and the wall; the
            green ticked paper is the Schadenplatz-Rapport's mark only. */}
        {operation.hasCompletedReko && (
          <span className="shrink-0" title={t("rekoCompleted")}>
            <Binoculars className="h-3.5 w-3.5 text-muted-foreground" />
          </span>
        )}
        {operation.rekoSummary?.hasDangers && (
          <span className="shrink-0" title={tDetail("dangers")}>
            <AlertTriangle className="h-3.5 w-3.5 text-warning-foreground" />
          </span>
        )}
        {/* The one debt that survives completion (image #21): a quiet word, not a pill. */}
        {rapportMissing && (
          <span className="ml-auto shrink-0 text-xs text-muted-foreground">{tMobile("noRapport")}</span>
        )}
      </div>

      {operation.amWarten && (
        <div className="mt-1.5 flex pl-6">
          <AmWartenChip operation={operation} />
        </div>
      )}

      {/* The fact block (image #21): Meldung, Mannschaft, Fahrzeuge (with
          driver and the stays/returns word), Reko. Rows without a value
          disappear, so a fresh card stays two lines tall. */}
      {(operation.notes.trim() || newestNote || operation.crew.length > 0 || operation.vehicles.length > 0 || auftrag || rekoText) && (
        <div className="mt-2 grid grid-cols-[minmax(4.5rem,auto)_minmax(0,1fr)] gap-x-2 gap-y-1 border-t border-border/50 pt-2 text-xs leading-snug">
          {operation.notes.trim() && (
            <FactRow label={tMobile("meldung")}>
              <p className="line-clamp-2 whitespace-pre-wrap">{operation.notes.trim()}</p>
            </FactRow>
          )}
          {newestNote && (
            <FactRow label={tNotes("one")}>
              <NewestNote note={newestNote} />
            </FactRow>
          )}
          {operation.crew.length > 0 && (
            <FactRow label={tMobile("crew")}>
              <p className="line-clamp-2">
                {/* EL first, as in the detail sheet (decision 23): the card must not tell
                    the crew in another order than the sheet it opens. */}
                {sortCrewByLeader(operation.crew, operation.leaderId).map((m, i) => (
                  <Fragment key={m.personnelId}>
                    {i > 0 && ", "}
                    <PersonName name={m.name} personnelId={m.personnelId} />
                  </Fragment>
                ))}
              </p>
            </FactRow>
          )}
          {operation.vehicles.length > 0 && (
            <FactRow label={tMobile("vehicles")}>
              <div className="space-y-0.5">
                {operation.vehicles.map(({ vehicleId, name: vehicleName, callsign, driverStay }) => {
                  const driver = vehicleDrivers?.get(vehicleId)
                  return (
                    <div key={vehicleId} className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                      <span className="font-medium">{vehicleLabel({ name: vehicleName, callsign })}</span>
                      {driver && (
                        <span className="text-muted-foreground">
                          (<PersonName name={driver.name} personnelId={driver.personnelId} />)
                        </span>
                      )}
                      <DriverStayGlyph stays={driverStay} />
                    </div>
                  )
                })}
              </div>
            </FactRow>
          )}
          {auftrag && (
            <FactRow label={tMobile("auftrag")}>
              <p className="flex min-w-0 items-center gap-1.5">
                <span
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: auftrag.color ?? "var(--muted-foreground)" }}
                />
                <span className="min-w-0 break-words font-medium">{auftrag.name}</span>
              </p>
              <p className="break-words tabular-nums text-muted-foreground">{metaFacts(auftragFacts)}</p>
            </FactRow>
          )}
          {rekoText && (
            <FactRow label={tMobile("reko")}>
              <p className="line-clamp-2 whitespace-pre-wrap">{rekoText}</p>
            </FactRow>
          )}
        </div>
      )}

    </Card>
  )
}

export const MobileIncidentCard = memo(MobileIncidentCardBase, (prevProps, nextProps) => {
  const prev = prevProps.operation
  const next = nextProps.operation
  return (
    // The hook hands out a NEW Map only when a driver actually changed, so
    // reference equality is the honest comparison here.
    prevProps.vehicleDrivers === nextProps.vehicleDrivers &&
    prevProps.auftrag === nextProps.auftrag &&
    prev.auftragResources === next.auftragResources &&
    prev.groupPosition === next.groupPosition &&
    prev.id === next.id &&
    prev.number === next.number &&
    prev.status === next.status &&
    prev.priority === next.priority &&
    prev.amWarten === next.amWarten &&
    prev.amWartenNote === next.amWartenNote &&
    prev.location === next.location &&
    // The fact block renders these, so they all gate the memo — a comparator
    // that ignores a field leaves stale text on screen after a poll.
    prev.notes === next.notes &&
    sameNotes(prev.noteEntries, next.noteEntries) &&
    prev.leaderName === next.leaderName &&
    prev.leaderId === next.leaderId &&
    sameCrew(prev.crew, next.crew) &&
    sameVehicles(prev.vehicles, next.vehicles) &&
    prev.hasCompletedReko === next.hasCompletedReko &&
    prev.rekoSummary?.hasDangers === next.rekoSummary?.hasDangers &&
    prev.rekoSummary?.summaryText === next.rekoSummary?.summaryText &&
    prev.hasSchadenplatzRapport === next.hasSchadenplatzRapport &&
    prev.hasSchadenplatzRapportDraft === next.hasSchadenplatzRapportDraft &&
    prev.hasBeenDispatched === next.hasBeenDispatched &&
    // The pickup chip is rendered above, so it has to be compared here too —
    // a memo that ignores it leaves an amber chip on screen after the KP
    // cleared it (or never shows one that just arrived).
    prev.pickupNeeded === next.pickupNeeded &&
    prev.pickupNote === next.pickupNote &&
    prev.pickupRequestedAt?.getTime() === next.pickupRequestedAt?.getTime() &&
    prev.possibleDuplicateOf === next.possibleDuplicateOf &&
    prev.newAddress?.address === next.newAddress?.address &&
    prev.newAddress?.pin === next.newAddress?.pin &&
    linkMark(prev) === linkMark(next)
  )
})
