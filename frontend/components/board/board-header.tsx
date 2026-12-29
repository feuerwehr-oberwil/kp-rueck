"use client"

import { useTranslations } from "next-intl"
import { useRouter } from "next/navigation"
import { Plus, ChevronDown, CalendarDays } from "lucide-react"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { SearchInput } from "@/components/ui/search-input"
import { EventClock } from "@/components/ui/event-clock"
import { Kbd } from "@/components/ui/kbd"
import { TrainingBadge } from "@/components/training-mode-chrome"
import { PageNavigation } from "@/components/page-navigation"
import { BoardEdgeChipBar, type useBoardEdgeOverflow } from "@/components/kanban/board-edge-chips"
import { AbschnittFilterMenu } from "@/components/board/abschnitt-filter"
import { useOperations, type Operation } from "@/lib/contexts/operations-context"
import { ClockSlot, ConnectionNotice } from "@/components/connection-notice"
import type { AbschnittCounts, AbschnittFilter } from "@/lib/abschnitt"
import { useEvent } from "@/lib/contexts/event-context"
import { columns } from "@/lib/kanban-utils"
import { cn } from "@/lib/utils"

interface BoardHeaderProps {
  isMobile: boolean
  /** Which columns stand out of view (`useBoardEdgeOverflow` on `#kanban-main`). */
  boardEdge: ReturnType<typeof useBoardEdgeOverflow>
  /** What the board search leaves – the edge chips count these. */
  filteredOperations: Operation[]
  /** The Abschnitte in use (`abschnittCounts` over the whole Ereignis); none = no filter shown. */
  abschnitte: AbschnittCounts
  abschnittTotal: number
  abschnittFilter: AbschnittFilter
  onAbschnittFilter: (filter: AbschnittFilter) => void
  searchQuery: string
  setSearchQuery: (query: string) => void
  selectedOperationId: string | null
}

/**
 * The desktop board's top bar: the Ereignis title as an Ereignis switcher, the
 * chips for columns out of view, the board search, the Abschnitt filter (while any Einsatz
 * has an Abschnitt), the clock and the page tabs.
 * While the edge chips need it (`data-edge-room`, board-edge-chips.tsx) the header keeps their
 * room: the title side takes its natural width and the search gives way first (it does the same
 * for the Abschnitt filter, `data-abschnitt`), down to 10rem beside a summary chip and to under
 * 6rem beside named chips, where it opens over the chips while it has the focus. Only then does
 * the title truncate, down to 6rem (12rem beside named chips). Below that the header overflows
 * and the chips take their next step (board-edge-chips.tsx).
 * Desktop-only – on a phone everything routes through the bottom navbar (event
 * switching lives in its "Mehr" sheet).
 */
export function BoardHeader({
  isMobile,
  boardEdge,
  filteredOperations,
  abschnitte,
  abschnittTotal,
  abschnittFilter,
  onAbschnittFilter,
  searchQuery,
  setSearchQuery,
  selectedOperationId,
}: BoardHeaderProps) {
  const { isLoaded, boardNeverLoaded } = useOperations()
  const { selectedEvent, isEventLoaded, restoringEvent, events, setSelectedEvent } = useEvent()
  // While the selection is being restored the title says what this device last had open, or
  // nothing – never «Kein Ereignis ausgewählt», which is an answer nobody has given yet.
  const title = selectedEvent ?? restoringEvent
  const router = useRouter()
  const tCommon = useTranslations('kanban.common')
  const tDash = useTranslations('kanban.dashboard')
  const showAbschnitt = !isMobile && isLoaded && !boardNeverLoaded && abschnitte.labels.length > 0

  return (
    // `data-abschnitt`: the Abschnitt filter stands in the fixed group, so the search gives way
    // to it as it does to a summary chip (`data-edge-room`).
    <header data-page-head data-abschnitt={showAbschnitt ? "" : undefined} className="group/header hidden md:flex items-center justify-between gap-4 border-b border-border bg-header px-4 md:px-6 demo:pl-16 py-2 min-h-14">
      <div className="flex items-center gap-3 min-w-0 flex-1 has-[[data-edge-room]]:flex-auto">
        {/* Event title doubles as an event switcher: switch events or create a
            new one without first hunting through the user menu → Ereignisse. */}
        <DropdownMenu>
          <DropdownMenuTrigger className="flex items-center gap-2 min-w-0 group-has-[[data-edge-room=summary]]/header:min-w-24 group-has-[[data-edge-room=named]]/header:min-w-48 -ml-2 rounded-lg px-2 py-1 hover:bg-secondary/60 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
            <h1 data-header-title title={title?.name} className={`text-xl md:text-2xl font-bold tracking-tight truncate ${title ? "" : "text-muted-foreground"}`}>
              {title ? title.name : isEventLoaded ? tDash('noEventSelected') : null}
            </h1>
            {/* Warning-coloured, always visible: the wall display, /alarm and
                the mobile navigation all say «Übung» in this colour, and the
                loudest signal must not sit where nobody types. */}
            {/* Its room only while the Ereignis is restored: «Übung» is said when it is known. */}
            {title?.training_flag && <TrainingBadge label={tDash('training')} className={cn(!selectedEvent && "invisible")} />}
            <ChevronDown className="h-4 w-4 text-muted-foreground flex-shrink-0" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-64">
            <DropdownMenuLabel>{tDash('switchEvent')}</DropdownMenuLabel>
            {events
              .filter((e) => !e.archived_at && e.id !== selectedEvent?.id)
              .sort((a, b) => b.last_activity_at.getTime() - a.last_activity_at.getTime())
              .slice(0, 6)
              .map((event) => (
                <DropdownMenuItem
                  key={event.id}
                  onClick={() => setSelectedEvent(event)}
                  className="cursor-pointer"
                >
                  <span className="truncate">{event.name}</span>
                  {event.training_flag && (
                    <TrainingBadge label={tDash('training')} className="ml-auto" />
                  )}
                </DropdownMenuItem>
              ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => router.push("/events?action=create")} className="cursor-pointer">
              <Plus className="mr-2 h-4 w-4" />
              {tDash('newEvent')}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => router.push("/events")} className="cursor-pointer">
              <CalendarDays className="mr-2 h-4 w-4" />
              {tDash('allEvents')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {/* Columns entirely out of view (UX-DESKTOP-07): named here, in the bar's empty
            middle, instead of over the board – left ones after the Ereignis, right ones
            before the search. A click scrolls there. Gone when every column shows. */}
        {!isMobile && isLoaded && !boardNeverLoaded && (
          <BoardEdgeChipBar
            left={boardEdge.left}
            right={boardEdge.right}
            columns={columns}
            operations={filteredOperations}
            onShow={boardEdge.scrollToColumn}
            onPage={boardEdge.pageToward}
          />
        )}
      </div>

      {/* Desktop Navigation */}
      {!isMobile && (
        // With `data-edge-room` this side takes a shortfall first (`shrink-[1000]` against the
        // title side's 1 – flex shares it out by factor × width), down to its own minimum: the
        // search at 10rem, clock and tabs at their content width. The title truncates after that.
        // Below lg with the Abschnitt filter (768px, the demo ribbon's 40px on top) the gaps
        // halve and the search may go to 9rem, or the bell left the viewport.
        <div className="flex items-center gap-4 group-has-[[data-edge-room]]/header:shrink-[1000] group-data-[abschnitt]/header:shrink-[1000] max-lg:group-data-[abschnitt]/header:gap-2">
          {/* The room the search has. Narrower below lg: at 768px the header (with the
              Alarmeingang icon) ran 20px over; on a sideways phone every button beside it is
              44px and the name keeps the room. Beside the edge chips or the Abschnitt filter a
              flex basis instead of the width, so it can shrink (a width would count in full
              toward this side's minimum). */}
          <div
            className={cn(
              "relative flex items-center self-stretch",
              "w-56 phone:w-36 lg:w-72",
              "group-has-[[data-edge-room]]/header:w-auto group-has-[[data-edge-room=summary]]/header:min-w-40 group-has-[[data-edge-room]]/header:basis-56 lg:group-has-[[data-edge-room]]/header:basis-72",
              "group-data-[abschnitt]/header:w-auto group-data-[abschnitt]/header:min-w-36 group-data-[abschnitt]/header:basis-56 lg:group-data-[abschnitt]/header:min-w-40 lg:group-data-[abschnitt]/header:basis-72",
              // The width is what counts toward this side's minimum; the basis still sets the size.
              "group-has-[[data-edge-room=named]]/header:w-23! group-has-[[data-edge-room=named]]/header:min-w-23!",
            )}
          >
            <SearchInput
              id="search-input"
              placeholder={tCommon('search')}
              value={searchQuery}
              onValueChange={setSearchQuery}
              // Beside named chips the slot can be under 6rem: while it has the focus the field opens
              // to the left over them, and nothing in the bar moves.
              containerClassName="w-full group-has-[[data-edge-room=named]]/header:has-[input:placeholder-shown:not(:focus)]:[&>svg]:hidden group-has-[[data-edge-room=named]]/header:focus-within:absolute group-has-[[data-edge-room=named]]/header:focus-within:right-0 group-has-[[data-edge-room=named]]/header:focus-within:z-raised group-has-[[data-edge-room=named]]/header:focus-within:w-72 group-has-[[data-edge-room=named]]/header:focus-within:rounded-md group-has-[[data-edge-room=named]]/header:focus-within:bg-card"
              // At rest the empty field is only the word: the hint and the magnifier give it their room.
              className="w-full placeholder-shown:text-ellipsis group-has-[[data-edge-room=named]]/header:not-focus:placeholder-shown:px-3!"
              hint={<Kbd className="group-has-[[data-edge-room=named]]/header:hidden">S</Kbd>}
            />
          </div>

          {/* What never gives way to the edge chips – they measure the room around it. The
              Abschnitt filter only while an Einsatz has one: an installation that does not use
              Abschnitte never sees it. */}
          <div data-header-fixed className="flex items-center gap-4 max-lg:group-data-[abschnitt]/header:gap-2">
            {showAbschnitt && (
              <AbschnittFilterMenu
                counts={abschnitte}
                total={abschnittTotal}
                filter={abschnittFilter}
                onFilter={onAbschnittFilter}
              />
            )}
            <ClockSlot clock={<EventClock />}>
              <ConnectionNotice compact />
            </ClockSlot>

            <PageNavigation
              currentPage="kanban"
              hasSelectedEvent={!!selectedEvent}
              selectedIncidentId={selectedOperationId}
            />
          </div>
        </div>
      )}
    </header>
  )
}
