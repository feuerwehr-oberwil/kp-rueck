"use client"

import { useState, useMemo, useRef, useEffect, useCallback } from "react"
import { useTranslations } from "next-intl"
import { SearchInput } from "@/components/ui/search-input"
import { Button } from "@/components/ui/button"
import { LoadingStatus } from "@/components/ui/shell-loader"
import { Filter, X } from "lucide-react"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { BoardLoadErrorPanel } from "@/components/board-load-error"
import { EmptyState } from "@/components/ui/empty-state"
import { type Operation, type Material } from "@/lib/contexts/operations-context"
import { useVehicleDrivers } from "@/lib/hooks/use-vehicle-drivers"
import { useGroups } from "@/lib/contexts/groups-context"
import { matchesIncidentQuery, routeOf, routeSearchIndex } from "@/lib/incident-search"
import { usePersistedState } from "@/lib/hooks/use-persisted-state"
import {
  MOBILE_INCIDENT_SORTS,
  MOBILE_INCIDENT_SORT_KEY,
  isMobileIncidentSort,
  sortMobileIncidents,
} from "@/lib/mobile-incident-sort"
import { MobileIncidentCard } from "./mobile-incident-card"
import { type DetailTarget } from "@/lib/detail-target"
import { MobileIncidentDetailSheet } from "@/components/lazy-surfaces"
import { PhoneEventPill, ViewOnlyTag } from "./phone-event-pill"
import { ConnectionNotice } from "@/components/connection-notice"
import { ArchivedEventStrip } from "@/components/archived-event-strip"
import { useEvent } from "@/lib/contexts/event-context"
import { PhoneIntakeFooter } from "./phone-intake-footer"

interface MobileIncidentListViewProps {
  operations: Operation[]
  materials: Material[]
  formatLocation: (address: string) => string
  isEditor?: boolean
  isTraining?: boolean
  /** No answer about this Ereignis yet: the list says so, never «Keine aktiven Einsätze». */
  isLoading?: boolean
  /** The first load failed and nothing has got through since (`boardNeverLoaded`). */
  loadFailed?: boolean
  /** Opens «Neuer Einsatz» (the keyboard-aware bottom sheet). Editors only — pass it only to them. */
  onNewIncident?: () => void
  /** Open this Einsatz's sheet from outside — a notification, the board's `?detail=1` link
   *  (lib/incident-detail.ts). A new `nonce` re-opens the same id. */
  openRequest?: MobileOpenRequest | null
}

/** «Open this Einsatz's sheet», with the tab the caller meant – the sheet scrolls to its block. */
export interface MobileOpenRequest {
  incidentId: string
  nonce: number
  target?: DetailTarget
}

// One row per STATUS in the funnel menu, in board order; ticking several shows
// the union. They used to be four coarser groups with names of their own
// («Aktiv», «Neu») — a third vocabulary beside the board's, and one that could
// not say «show me only the Rückfahrten». The filter now speaks exactly the
// words the columns do (kanban.columns.*).
const filterStatuses = [
  "incoming",
  "reko",
  "reko_done",
  "enroute",
  "active",
  "returning",
  "complete",
] as const

export function MobileIncidentListView({
  operations,
  materials,
  formatLocation,
  isEditor = false,
  isTraining = false,
  isLoading = false,
  loadFailed = false,
  onNewIncident,
  openRequest = null,
}: MobileIncidentListViewProps) {
  const t = useTranslations('incidents.mobileList')
  // The board's own words for a status — the single vocabulary.
  const tStatus = useTranslations('kanban.columns')
  const tEmpty = useTranslations('common.emptyState')
  const tLoading = useTranslations('common.loadingWhat')
  const { selectedEvent } = useEvent()
  // Fetched ONCE for the list and passed into every card — the rich card rows
  // (image #21) name each vehicle's driver.
  const vehicleDrivers = useVehicleDrivers()
  // groupId → Auftrag name, so a stop is found by its route's name too.
  const { groups, getGroupResources } = useGroups()
  const routeIndex = useMemo(() => routeSearchIndex(groups, getGroupResources), [groups, getGroupResources])
  const auftraege = useMemo(() => new Map(groups.map((group) => [group.id, group])), [groups])
  // The board's one incident search (lib/incident-search.ts) — the phone used to
  // keep its own copy that knew no Meldung. Also asked on its own, so an empty
  // list can tell «the search found nothing» from «the status filter hides what it found».
  const matchesSearch = useCallback(
    (op: Operation, query: string) =>
      matchesIncidentQuery(op, query, materials, routeOf(op, routeIndex)),
    [materials, routeIndex],
  )
  const [searchQuery, setSearchQuery] = useState("")
  // The id, not the object: the sheet used to hold a snapshot taken at tap
  // time, so anything that changed underneath it while it was open (a status
  // moved on the board, a pickup the KP cleared) stayed on screen until it was
  // closed and re-opened.
  const [selectedOperationId, setSelectedOperationId] = useState<string | null>(null)
  const [detailSheetOpen, setDetailSheetOpen] = useState(false)
  // The ticked statuses (keys from `filterStatuses`); empty = everything.
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set())
  const filtering = ticked.size > 0
  // «Sortieren» (lib/mobile-incident-sort.ts), remembered on this device. Anything but the
  // default order turns the funnel on just like a tick does: the list is not as it was.
  const [sort, setSort] = usePersistedState(MOBILE_INCIDENT_SORT_KEY, "status", isMobileIncidentSort)
  const sorted = sort !== "status"
  const searchRef = useRef<HTMLInputElement>(null)
  // The footer's measured height, published on the root as `--list-foot` so the list's scroll
  // reserve can account for it while the keyboard is up (see the scroller's padding).
  const rootRef = useRef<HTMLDivElement>(null)
  const footRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const root = rootRef.current
    const foot = footRef.current
    if (!root) return
    if (!foot) {
      root.style.setProperty('--list-foot', '0px')
      return
    }
    const measure = () => root.style.setProperty('--list-foot', `${foot.getBoundingClientRect().height}px`)
    measure()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    ro?.observe(foot)
    return () => ro?.disconnect()
  }, [onNewIncident])

  // Filter and sort operations
  const filteredOperations = useMemo(() => {
    let filtered = operations

    // Apply the status filter: any ticked group
    if (ticked.size > 0) {
      filtered = filtered.filter(op => ticked.has(op.status))
    }

    // Apply search filter
    if (searchQuery.trim()) {
      filtered = filtered.filter((op) => matchesSearch(op, searchQuery))
    }

    return sortMobileIncidents(filtered, sort)
  }, [operations, searchQuery, ticked, matchesSearch, sort])

  // The menu's counts: over what the list would show WITHOUT the ticks (the search applies), so
  // a row's number is what ticking it adds — KP Front's Verlauf filter does the same.
  const searchHits = useMemo(
    () => operations.filter(op => matchesSearch(op, searchQuery)),
    [operations, searchQuery, matchesSearch],
  )
  const statusCounts = useMemo(() => {
    const counts: Record<string, number> = {}
    filterStatuses.forEach(status => {
      counts[status] = searchHits.filter(op => op.status === status).length
    })
    return counts
  }, [searchHits])
  const tickedLabels = filterStatuses.filter(status => ticked.has(status)).map(status => tStatus(status)).join(' · ')
  // The menu's state in words – the line under the search and the funnel's name:
  // «Sortiert: Längste Wartezeit · Gefiltert: Im Einsatz».
  const menuSummary = [
    sorted && t('sortSummary', { sort: t(`sort.${sort}`) }),
    filtering && t('filterSummary', { filters: tickedLabels }),
  ].filter(Boolean).join(' · ')
  const toggleGroup = (id: string, on: boolean) =>
    setTicked(prev => {
      const next = new Set(prev)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
  const showAll = () => setTicked(new Set())

  const selectedOperation = useMemo(
    () => operations.find((op) => op.id === selectedOperationId) ?? null,
    [operations, selectedOperationId],
  )

  // The block the sheet lands on: the request's target; a tap on a card names none.
  const [landOn, setLandOn] = useState<DetailTarget | undefined>(undefined)

  useEffect(() => {
    if (!openRequest) return
    setSelectedOperationId(openRequest.incidentId)
    setLandOn(openRequest.target)
    setDetailSheetOpen(true)
  }, [openRequest])

  const handleCardClick = (operation: Operation) => {
    setSelectedOperationId(operation.id)
    setLandOn(undefined)
    setDetailSheetOpen(true)
  }

  return (
    // Stands ABOVE the fixed bottom nav: its measured height is this column's bottom padding,
    // so the footer and the list's end sit on the nav's top edge, never behind it.
    <div ref={rootRef} className="flex flex-col h-full pb-[var(--nav-reserve,0px)]">
      {/* Fixed Header with Search */}
      <div data-page-head className="flex-shrink-0 px-4 pt-4 pb-3 bg-background sticky top-0 z-raised border-b border-border/50">
        {/* The Ereignis pill: the phone frame's head on every page, and its menu (owner picks
            1A + 2A, phone sweep 24.11.2026). The Übung intake is in the footer (5B). */}
        <div className="mb-3 flex items-center gap-2 demo:pl-10">
          <PhoneEventPill className="min-w-0" />
          {/* A viewer's head says why nothing here writes (owner pick 4A, 24.11.2026). */}
          <ViewOnlyTag className="ml-auto" />
          <ConnectionNotice />
        </div>
        {/* Archived while open (another desk): the strip's first line, under the head as on
            the desk (mock pick 14). */}
        {selectedEvent?.archived_at && (
          <ArchivedEventStrip archivedAt={selectedEvent.archived_at} className="-mx-4 mb-3 border-t" />
        )}

        {/* Search + ONE funnel (owner, 02.10.2026 — like KP Front's Verlauf): the chip row it
            replaces ran off the right edge at 390px. The funnel is a square that never changes
            width; an active filter is the selection choice state, and WHAT is ticked is in its name
            and in the line below — never printed on the button. */}
        <div className="flex items-center gap-2">
          <SearchInput
            ref={searchRef}
            containerClassName="min-w-0 flex-1"
            placeholder={t('searchPlaceholder')}
            value={searchQuery}
            onValueChange={setSearchQuery}
          />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant={menuSummary ? "selected" : "outline"}
                size="icon"
                className="size-11 shrink-0"
                aria-label={menuSummary ? t('filterOn', { filters: menuSummary }) : t('filter')}
                title={menuSummary ? t('filterOn', { filters: menuSummary }) : t('filter')}
              >
                <Filter aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              {/* The order first, one choice of three; picking one keeps the menu open like a
                  tick does (the owner's mock, 14.11.2026). */}
              <DropdownMenuLabel className="text-xs text-muted-foreground">{t('sortGroup')}</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={sort} onValueChange={(value) => isMobileIncidentSort(value) && setSort(value)}>
                {MOBILE_INCIDENT_SORTS.map(option => (
                  <DropdownMenuRadioItem
                    key={option}
                    value={option}
                    onSelect={(event) => event.preventDefault()}
                    className="min-h-11 data-[state=checked]:sel-choice"
                  >
                    {t(`sort.${option}`)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
              {/* «Alle zeigen» only while something is ticked; it is an action and closes the menu.
                  The rows are checkboxes and keep it open — a selection is several ticks. */}
              {filtering && (
                <>
                  <DropdownMenuItem onSelect={showAll} className="min-h-11">
                    <span className="flex-1">{t('showAll')}</span>
                    <span className="tabular-nums text-muted-foreground">{searchHits.length}</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                </>
              )}
              <DropdownMenuLabel className="text-xs text-muted-foreground">{t('filterGroupStatus')}</DropdownMenuLabel>
              {filterStatuses.map(status => (
                <DropdownMenuCheckboxItem
                  key={status}
                  checked={ticked.has(status)}
                  onCheckedChange={(on) => toggleGroup(status, on === true)}
                  onSelect={(event) => event.preventDefault()}
                  className="min-h-11 data-[state=checked]:sel-choice"
                >
                  <span className="flex-1">{tStatus(status)}</span>
                  <span className="tabular-nums text-muted-foreground">{statusCounts[status]}</span>
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {/* How the list is sorted and what is filtered, readable without opening the menu, and the
            one way back from a filter — not twice: an emptied list offers the same «Alle zeigen»
            as its one action. The order is changed back in the menu. */}
        {menuSummary ? (
          <div className="mt-1 -mb-1 flex min-h-8 min-w-0 items-center gap-2 text-xs text-muted-foreground" data-testid="filter-summary">
            <span className="min-w-0 truncate" title={menuSummary}>{menuSummary}</span>
            {filtering && filteredOperations.length > 0 && (
              <button
                type="button"
                onClick={showAll}
                className="inline-flex min-h-8 shrink-0 cursor-pointer items-center underline underline-offset-2 decoration-muted-foreground/50 hover:text-foreground"
              >
                {t('showAll')}
              </button>
            )}
          </div>
        ) : null}
      </div>

      {/* Scrollable Incident List. The root already stands above the fixed bottom nav (its
          `--nav-reserve` padding) and the footer is in flow, so the list ends at the footer by
          itself. What is left to reserve is the keyboard: it covers the nav AND the footer, so
          only what it covers beyond both — `--kb-inset − --nav-reserve − --list-foot` — plus the
          usual small gap. `relative` keeps the cards' `sr-only` texts inside this scroller: as
          absolute boxes with no positioned ancestor they escaped to the document and made the
          whole page scroll (2500px on a 21-card list). */}
      <div
        className="relative flex-1 overflow-y-auto px-4"
        style={{
          paddingBottom:
            'calc(max(var(--kb-inset, 0px) - var(--nav-reserve, 0px) - var(--list-foot, 0px), 0px) + 0.75rem)',
        }}
      >
        {isLoading ? (
          <LoadingStatus size="surface" className="flex w-full py-8 text-sm">{tLoading("incidents")}</LoadingStatus>
        ) : loadFailed ? (
          <BoardLoadErrorPanel />
        ) : filteredOperations.length === 0 ? (
          // Why it is empty, and the one way out (#3): the search found
          // nothing → «Suche leeren»; the status chip hides what it found →
          // «Alle zeigen»; there is nothing at all → one quiet line.
          searchQuery.trim() && !operations.some((op) => matchesSearch(op, searchQuery)) ? (
            <EmptyState
              title={tEmpty('noHitsFor', { query: searchQuery.trim() })}
              description={t('searchScope')}
              action={{
                label: tEmpty('clearSearch'),
                icon: X,
                onClick: () => {
                  setSearchQuery("")
                  searchRef.current?.focus()
                },
              }}
            />
          ) : filtering ? (
            <EmptyState
              title={t('noneInFilter', { filter: tickedLabels })}
              action={{ label: t('showAll'), onClick: showAll }}
            />
          ) : (
            <EmptyState title={t('noActive')} />
          )
        ) : (
          <div className="space-y-3 mt-4">
            {filteredOperations.map(operation => (
              <MobileIncidentCard
                key={operation.id}
                operation={operation}
                onClick={() => handleCardClick(operation)}
                formatLocation={formatLocation}
                vehicleDrivers={vehicleDrivers}
                auftrag={operation.groupId ? auftraege.get(operation.groupId) : undefined}
              />
            ))}
          </div>
        )}
      </div>

      {/* The list's ONE action, in a footer directly above the bottom nav (owner, 02.10.2026):
          under the thumb, and in flow — the list ends at its top edge instead of scrolling under a
          floating button. Editors only (the caller passes the handler only to them); in an Übung
          an editor's footer is the split button with the Übung menu (owner pick 5B). */}
      {onNewIncident && (
        <div ref={footRef} className="flex-shrink-0 border-t border-border/50 bg-background px-4 py-3">
          <PhoneIntakeFooter onNewIncident={onNewIncident} training={isTraining && isEditor} />
        </div>
      )}

      {/* Detail Sheet */}
      <MobileIncidentDetailSheet
        operation={selectedOperation}
        open={detailSheetOpen}
        onOpenChange={setDetailSheetOpen}
        target={landOn}
        materials={materials}
        formatLocation={formatLocation}
      />
    </div>
  )
}
