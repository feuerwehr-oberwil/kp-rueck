"use client"

/**
 * The Personen-Leiste: who is checked in for this Ereignis, «Frei» above
 * «Gebunden» (or one flat list by Grad or name), with its search, the «Filter &
 * Sortierung» popover (`personnel-filter.tsx`, rule in `lib/personnel-view.ts`),
 * the check-in QR for an empty roster, and the availability counter at the foot.
 *
 * Presentational: the board page owns every value and handler and passes them
 * in under the names it uses itself, so this JSX is the page's, moved verbatim
 * (2026-09-23). Each row's pragmatic-dnd `draggable` is DraggablePerson's own,
 * on the same element as before.
 */

import { useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react"
import { useTranslations } from "next-intl"
import { QRCodeSVG } from "qrcode.react"
import { Check, ChevronLeft, Copy, RefreshCw } from "lucide-react"
import { SURFACE_ICONS } from "@/components/ui/surface-icons"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { ShortcutTooltip } from "@/components/ui/shortcut-tooltip"
import { ScrollEndFade } from "@/components/ui/scroll-end-fade"
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover"
import { SearchInput } from "@/components/ui/search-input"
import { DraggablePerson } from "@/components/kanban/draggable-person"
import { DiveraIncomingBlock } from "@/components/kanban/divera-incoming-block"
import { CrewDutyButton } from "@/components/kanban/crew-duty-sheet"
import { ResourcesNotLoaded } from "@/components/board-load-error"
import { SidebarCounter, SidebarEmpty, SidebarLoading } from "@/components/board/sidebar-parts"
import { PersonPopoverBody, type PersonPopoverBodyProps } from "@/components/board/person-popover"
import { PersonnelFilterButton, PersonnelFilterSummary } from "@/components/board/personnel-filter"
import type { BindingsPopoverState, ResourceBinding } from "@/lib/board-sidebar"
import type { Person } from "@/lib/contexts/operations-context"
import type { DoubleBookedPersons } from "@/lib/hooks/use-double-booked-persons"
import type { PersonEngagement } from "@/lib/hooks/use-person-engagements"
import { cn } from "@/lib/utils"
import {
  activeFilterCount,
  DEFAULT_PERSONNEL_VIEW,
  personnelFacets,
  viewPersonnel,
  type PersonnelViewPrefs,
} from "@/lib/personnel-view"
import { summarizeRoster } from "@/lib/resource-status"

export interface PersonnelSidebarProps {
  setShowLeftSidebar: Dispatch<SetStateAction<boolean>>
  personnelSearchQuery: string
  setPersonnelSearchQuery: Dispatch<SetStateAction<string>>
  /** The board's own search — cleared when it, not the sidebar's, hides everybody. */
  setSearchQuery: Dispatch<SetStateAction<string>>
  isMobile: boolean
  /** «Filter & Sortierung», remembered per browser by the board page. */
  personnelView: PersonnelViewPrefs
  setPersonnelView: Dispatch<SetStateAction<PersonnelViewPrefs>>
  isLoaded: boolean
  /** Loaded and failed with nothing ever shown — see `boardNeverLoaded` in the operations context. */
  boardNeverLoaded: boolean
  personnel: Person[]
  checkInUrl: string | null
  checkInLinkFailed: boolean
  retryCheckInLink: () => void
  copied: boolean
  copyCheckInUrlToClipboard: () => void
  /** Who the search left; the filters narrow this further (`viewPersonnel`). */
  filteredPersonnel: Person[]
  effectivePersonnelQuery: string
  bindingsPopover: BindingsPopoverState | null
  setBindingsPopover: Dispatch<SetStateAction<BindingsPopoverState | null>>
  handlePersonClick: (person: Person) => void
  /** A person's Einsätze and Aufträge, for the popover (`useResourceBindings`). */
  collectPersonPlaces: (person: Person) => ResourceBinding[]
  /** The board's release-with-undo, so an untick in the popover gets the usual toast. */
  release: PersonPopoverBodyProps["release"]
  doubleBookedPersons: DoubleBookedPersons
  personEngagements: Map<string, PersonEngagement>
  followBinding: (binding: ResourceBinding) => void
  /** The Ereignis whose Divera «Anrückend» block shows on top (absent without Divera). */
  eventId: string | null
  /** Editors get the one-click check-in on those rows, and change things in the person popover. */
  canCheckIn: boolean
  onDiveraCheckIn: (personnelId: string) => Promise<void>
  /** Opens the Dienstzeiten overview. */
  onOpenCrewDuty: () => void
  /** Opens the Appell (attendance-modal.tsx). */
  onOpenAttendance: () => void
}

/** «Appell» at the foot of the Personen-Leiste – the same small ghost button as
 *  `CrewDutyButton` beside it. Opens the existing Appell; who may check in there is
 *  the modal's business (`canCheckIn`). */
function AttendanceButton({ onClick }: { onClick: () => void }) {
  const t = useTranslations("kanban.attendance")
  return (
    <button
      type="button"
      onClick={onClick}
      title={t("open")}
      aria-label={t("open")}
      className="relative hit-area inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <SURFACE_ICONS.appell className="size-3.5" />
      {t("openButton")}
    </button>
  )
}

export function PersonnelSidebar({
  setShowLeftSidebar,
  personnelSearchQuery,
  setPersonnelSearchQuery,
  setSearchQuery,
  isMobile,
  personnelView,
  setPersonnelView,
  isLoaded,
  boardNeverLoaded,
  personnel,
  checkInUrl,
  checkInLinkFailed,
  retryCheckInLink,
  copied,
  copyCheckInUrlToClipboard,
  filteredPersonnel,
  effectivePersonnelQuery,
  bindingsPopover,
  setBindingsPopover,
  handlePersonClick,
  collectPersonPlaces,
  release,
  doubleBookedPersons,
  personEngagements,
  followBinding,
  eventId,
  canCheckIn,
  onDiveraCheckIn,
  onOpenCrewDuty,
  onOpenAttendance,
}: PersonnelSidebarProps) {
  const tCommon = useTranslations('kanban.common')
  const tDash = useTranslations('kanban.dashboard')
  const tLinks = useTranslations('kanban.links')
  // The popover's check-out question, per person and Ereignis: held here, above the
  // «Frei» / «Gebunden» groups, so it survives the move a refused check-out causes.
  const [confirmOutFor, setConfirmOutFor] = useState<string | null>(null)
  const closePopover = () => {
    setBindingsPopover(null)
    setConfirmOutFor(null)
  }
  // Everybody in this list is checked in; who checked out again the backend flags (`attended`).
  const checkedInIds = useMemo(() => new Set(personnel.map((person) => person.id)), [personnel])
  const { shown, layout } = useMemo(() => viewPersonnel(filteredPersonnel, personnelView), [filteredPersonnel, personnelView])
  const facets = useMemo(() => personnelFacets(filteredPersonnel, personnelView), [filteredPersonnel, personnelView])
  // The counter reads what is on screen, from the same predicate the list is split with.
  const shownSummary = useMemo(() => summarizeRoster(shown), [shown])
  const filtering = activeFilterCount(personnelView) > 0
  const resetView = () => setPersonnelView(DEFAULT_PERSONNEL_VIEW)
  const filterButtonRef = useRef<HTMLButtonElement>(null)
  const groups = layout.kind === 'grouped'
    ? [
        { key: 'free', heading: tDash('groupFree', { count: layout.free.length }), people: layout.free },
        { key: 'bound', heading: tDash('groupBound', { count: layout.bound.length }), people: layout.bound },
      ]
    : [{
        key: 'flat',
        heading: filtering
          ? tDash('personnelFilter.groupFiltered', { count: layout.people.length })
          : tDash('personnelFilter.groupAll', { count: layout.people.length }),
        people: layout.people,
      }]
  return (
      // Sized and layered by its SlideRail (app/page.tsx): no width, z-index or backdrop-blur of
      // its own – a stacking context here would put the collapse handle under the resize grip.
      <aside className="relative w-full border-r border-border bg-card/30 flex flex-col">
        {/* Collapse handle — small chevron centered on the sidebar's inner edge */}
        <ShortcutTooltip label={tDash('toggleLeftSidebar')} keys={['Q']} side="right">
          <button
            onClick={() => setShowLeftSidebar(false)}
            className="absolute hit-area right-0 top-1/2 translate-x-1/2 z-pinned flex h-12 w-5 min-w-0 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md border border-border bg-card text-muted-foreground shadow-sm transition-colors hover:bg-secondary/60 hover:text-foreground"
            aria-label={tDash('toggleLeftSidebar')}
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
        </ShortcutTooltip>
        {/* Search. px-2 / gap-1 (both sidebars): with px-3 the field was 6px too narrow for
            «Personal suchen …» beside its P hint and the filter button (overflow sweep, 03.10.).
            The filter button with its count («≡ 2») took the rest: «Person suchen …», the
            assignment dialog's words (sign-off 24.11.2026). */}
        <div className="flex items-center gap-1 px-2 pt-3 pb-2">
          <SearchInput
            id="personnel-search-input"
            size="sm"
            containerClassName="flex-1 min-w-0"
            placeholder={tDash('personnelSearch')}
            value={personnelSearchQuery}
            onValueChange={setPersonnelSearchQuery}
            className="h-8 text-sm"
            hint={!isMobile ? <Kbd>P</Kbd> : undefined}
          />
          <PersonnelFilterButton
            prefs={personnelView}
            onChange={setPersonnelView}
            facets={facets}
            shown={shown.length}
            total={personnel.length}
            buttonRef={filterButtonRef}
          />
        </div>
        <PersonnelFilterSummary prefs={personnelView} onReset={resetView} buttonRef={filterButtonRef} />
        {/* Scrollable content. No bottom padding: the `ScrollEndFade` closing it is
            the end room (24px), and while more is below it fades the list into the
            sidebar above the counter – a row cut by the footer used to look like the
            end of the list (hill climb r19). */}
        <div className="flex-1 overflow-y-auto overscroll-y-contain pl-4 pr-2 pt-1">
          {/* Divera «Anrückend» on top: at the start of an Einsatz nobody is checked in yet,
              and this is the list that fills the one below. Only once the roster is known,
              or everybody already here would be listed as still coming. */}
          {isLoaded && !boardNeverLoaded && (
            <DiveraIncomingBlock
              eventId={eventId}
              attendedIds={checkedInIds}
              canCheckIn={canCheckIn}
              onCheckIn={onDiveraCheckIn}
              className="-ml-2 mb-3"
            />
          )}
          {!isLoaded ? (
            <SidebarLoading label={tDash('personnelLoading')} />
          ) : boardNeverLoaded ? (
            <ResourcesNotLoaded label={tDash('notLoaded')} />
          ) : personnel.length === 0 ? (
            /* Nobody is checked in for this Ereignis — the QR is the way in.
               The test used to be "nobody is *available*", which meant a board
               where every checked-in person was already assigned (or driving,
               or on Reko) replaced the whole crew list with «Keine Personen
               verfügbar» and a check-in QR — hiding the very people the
               operator had just checked in, and telling them to check in
               again. Assigned people belong in the list, drawn as assigned. */
            <div className="flex flex-col items-center gap-3 py-4">
              <p className="text-sm text-muted-foreground text-center">
                {tDash('noPersonnelCheckedIn')}
              </p>
              {checkInUrl ? (
                <div className="flex flex-col items-center gap-2">
                  <div className="rounded-lg border p-2 bg-white">
                    <QRCodeSVG
                      value={checkInUrl}
                      size={120}
                      level="M"
                      includeMargin={false}
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <p className="text-xs text-muted-foreground text-center">
                      {tDash('scanCheckInQr')}
                    </p>
                    <ShortcutTooltip label={tCommon('copyLink')}>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        onClick={copyCheckInUrlToClipboard}
                        aria-label={tCommon('copyLink')}
                      >
                        {copied ? (
                          <Check className="size-3.5 text-success" />
                        ) : (
                          <Copy className="size-3.5" />
                        )}
                      </Button>
                    </ShortcutTooltip>
                  </div>
                </div>
              ) : checkInLinkFailed ? (
                <div className="flex flex-col items-center gap-2">
                  <p className="text-xs text-muted-foreground">{tLinks('notLoaded')}</p>
                  <Button variant="outline" size="sm" onClick={retryCheckInLink}>
                    <RefreshCw aria-hidden="true" />
                    {tLinks('reload')}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : shown.length === 0 ? (
            /* Nothing to list although people ARE checked in: the search or
               the filters are hiding all of them. Which of the two it is
               decides what the way out is, so it decides the wording — a
               search that matches nothing used to leave a blank box under a
               footer still claiming «10/17». The search goes first: when it
               alone leaves nobody, resetting the filters would change nothing. */
            filteredPersonnel.length === 0 ? (
              <SidebarEmpty
                message={tDash.rich('noPersonnelMatch', {
                  query: effectivePersonnelQuery,
                  term: (chunks) => <span className="text-foreground">{chunks}</span>,
                })}
                action={tDash('resetSearch')}
                // Clear whichever field is actually driving this: the
                // sidebar's own search wins over the board's (see
                // `effectivePersonnelQuery`), so clearing the board's
                // while the sidebar holds a term would change nothing.
                onAction={() => {
                  if (personnelSearchQuery) setPersonnelSearchQuery('')
                  else setSearchQuery('')
                }}
              />
            ) : (
              <SidebarEmpty
                message={tDash('personnelFilter.none')}
                action={tDash('sidebarFilter.resetAll')}
                onAction={resetView}
              />
            )
          ) : (
            <div className="space-y-4">
              {/* By default Frei first, Gebunden second — the sidebar's first
                  job is «wen kann ich noch schicken?», so availability is the
                  structure and rank is a suffix on the row. Sorted by Grad or
                  name it is one flat list. Caps, so a heading can never read
                  as a person. */}
              {groups.map(({ key, heading, people }) => people.length === 0 ? null : (
                <div key={key}>
                  <h3 className="mb-1 type-label text-muted-foreground">{heading}</h3>
                  <div className="space-y-0.5">
                    {people.map((person) => (
                      /* The row answers where the person is — completely.
                         An anchor rather than a trigger: the row's click
                         (`handlePersonClick`) opens this popover, one place
                         or many. */
                      <Popover
                        key={person.id}
                        open={bindingsPopover?.kind === 'person' && bindingsPopover.id === person.id}
                        onOpenChange={(open) => { if (!open) closePopover() }}
                      >
                        <PopoverAnchor asChild>
                          <div>
                            <DraggablePerson
                              person={person}
                              onClick={() => handlePersonClick(person)}
                              assignmentCount={doubleBookedPersons.counts.get(person.id)}
                              engagement={personEngagements.get(person.id)}
                            />
                          </div>
                        </PopoverAnchor>
                        <PopoverContent align="start" side="right" className="w-80 p-2">
                          <PersonPopoverBody
                            person={person}
                            places={collectPersonPlaces(person)}
                            onGo={followBinding}
                            onClose={closePopover}
                            canEdit={canCheckIn}
                            eventId={eventId}
                            release={release}
                            confirmOut={confirmOutFor === `${person.id}:${eventId}`}
                            onConfirmOutChange={(open) => setConfirmOutFor(open ? `${person.id}:${eventId}` : null)}
                          />
                        </PopoverContent>
                      </Popover>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
          <ScrollEndFade surface="panel" />
        </div>
        {/* Fixed availability counter at bottom. No rule above it: the
            slightly lighter bar and its own padding already read as a
            separate strip, and a line there was just chrome. */}
        <div className="px-4 py-2 bg-card/50 backdrop-blur-sm">
          <p className="text-xs text-muted-foreground text-center">
            {/* Three states, three sentences. The counter used to render
                «0/0 verfügbar» before the roster had arrived and «10/17»
                over a list showing nothing — both of them assertions about
                the station that were not true at the moment they were made.
                While loading it says nothing («–/–»); while a search or a
                filter is narrowing the list it counts what is on screen. */}
            {!isLoaded || boardNeverLoaded
              ? tCommon('counterLoading')
              : effectivePersonnelQuery || filtering
                ? tCommon('visibleCounter', { shown: shown.length, total: personnel.length })
                : null}
          </p>
          {/* One number and its counterpart, both from the SAME predicate
              the list is filtered with (`summarizeRoster` → isPersonOccupied).
              The counter used to read `status === "available"` straight off
              the API while the list went through the helpers, so people on
              Reko, driving, in the Magazin or on Telefondienst were hidden
              above and counted as free here — «14 verfügbar» over nine
              visible rows. Deliberately NOT broken down by function: this
              is the line read in half a second, not a statistic. */}
          {isLoaded && !boardNeverLoaded && !effectivePersonnelQuery && (
            <SidebarCounter summary={shownSummary} />
          )}
          {/* The Appell (who is here – also where an empty roster is filled) and who is here
              for how long, the Dienstzeiten overview. Their own line: beside the counter they
              pushed «2 frei» onto two lines. Side by side while the rail has the width, the
              second one under the first in a rail dragged narrow. The line keeps its room
              while the roster loads, or the counter would jump up when it arrives. */}
          {!boardNeverLoaded && (
            <div className={cn("mt-0.5 flex flex-wrap justify-center gap-x-1", !isLoaded && "invisible")}>
              <AttendanceButton onClick={onOpenAttendance} />
              {(!isLoaded || personnel.length > 0) && <CrewDutyButton onClick={onOpenCrewDuty} />}
            </div>
          )}
        </div>
      </aside>
  )
}
