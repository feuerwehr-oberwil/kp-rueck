"use client"

import { EmptyState, SearchEmptyState } from "@/components/ui/empty-state"
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { PickerDialog } from "@/components/ui/picker-dialog"
import { SearchInput } from "@/components/ui/search-input"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { FormMessage } from "@/components/ui/form-message"
import { useIsMobile } from "@/components/ui/use-mobile"
import { Binoculars, ArrowLeft, ArrowRight, MapPin } from "lucide-react"
import { ListSection, PersonPickTile } from "@/components/kanban/assignment-list-section"
import { einsatzWhere, tilePlan, usePersonTileFacts } from "@/components/kanban/person-tile-facts"
import { apiClient, type ApiAvailableRekoPersonnel } from "@/lib/api-client"
import { type Operation, useOperations } from "@/lib/contexts/operations-context"
import type { Person } from "@/lib/contexts/personnel-context"
import { incidentSubject } from "@/lib/incident-types"
import { RESOURCE_STATE_BADGE_CLASSES } from "@/lib/resource-status"
import { useGroups } from "@/lib/contexts/groups-context"
import { usePersonMatcher } from "@/lib/hooks/use-person-matcher"
import { translateOutsideReact } from "@/lib/i18n-messages"
import { withNotCheckedIn } from "@/lib/not-checked-in"
import { cn } from "@/lib/utils"
import { formatDistance } from "@/lib/utils/route-geo"
import { toast } from "sonner"
import { useTranslations } from "next-intl"
import { ShellLoader, LoadingStatus } from "@/components/ui/shell-loader"
import { RetryNotice } from "@/components/ui/retry-notice"

/** «Keine Person gewählt.» – said above the list of a Reko picker whose main answer has
 *  nothing to take. */
export const REKO_PICK_MESSAGE_ID = "reko-pick-message"

/**
 * Give `person` the Reko function. Somebody picked from «Nicht eingecheckt» is checked in with
 * it, in one request, and a toast says so. Rejects as `assignSpecialFunction` does.
 */
export async function markAsReko(eventId: string, person: Person): Promise<void> {
  await apiClient.assignSpecialFunction(eventId, {
    personnel_id: person.id,
    function_type: "reko",
    vehicle_id: null,
    ...(person.notCheckedIn && { check_in: true }),
  })
  if (person.notCheckedIn) sayCheckedIn(person.name)
}

/** The toast after a pick that also checked the person in. */
export function sayCheckedIn(name: string): void {
  toast.success(translateOutsideReact("common.personPick.checkedInAndAssigned", { name }))
}

/**
 * «Person als Reko markieren» – the people of the Ereignis who are not Reko yet (checked in
 * first, then «Nicht eingecheckt»: the host's pick checks those in), as the same
 * person tiles as every picker (`PersonPickTile`), one to choose (radio dot), each with the
 * Fahrer picker's «where · roles» line (`usePersonTileFacts`: the Einsatz they are on, their
 * other roles) – facts only, nobody is refused. Used by the four Reko surfaces (Reko zuweisen,
 * Rekos übertragen, the checklist, Reko-Editor); each host places `searchField` above its list
 * and `list` in a `radiogroup`, and its own main answer marks `chosen`.
 *
 * A host that shows these people as sections of a longer list (the status gate's «Andere
 * Anwesende») takes `tiles` (checked in) and `absentTiles` (no empty messages), filters its own
 * rows by `query`, and keeps a single choice across both: `onChoose` fires when a tile here is
 * ticked, `clearChoice()` unticks.
 */
export function useRekoCandidatePicker({
  personnel,
  operations,
  disabled,
  onChoose,
}: {
  personnel: Person[]
  /** The board's Einsätze – where a candidate is now. */
  operations: readonly Operation[]
  disabled?: boolean
  onChoose?: () => void
}): {
  chosen: Person | null
  searchField: ReactNode
  list: ReactNode
  tiles: ReactNode[]
  absentTiles: ReactNode[]
  query: string
  clearSearch: () => void
  clearChoice: () => void
  reset: () => void
} {
  const t = useTranslations("incidents.assignReko")
  const isMobile = useIsMobile()
  const [search, setSearch] = useState("")
  const [chosenId, setChosenId] = useState<string | null>(null)
  const factsOf = usePersonTileFacts()
  const { groups } = useGroups()
  const matchesPerson = usePersonMatcher()
  const { notCheckedIn } = useOperations()
  const eligible = withNotCheckedIn(personnel, notCheckedIn).filter((person) => !person.isReko)
  const candidates = search.trim() ? eligible.filter((person) => matchesPerson(person, search)) : eligible

  const searchField = (
    <SearchInput
      // A phone sheet raises no keyboard by itself (ui/sheet.tsx).
      autoFocus={!isMobile}
      value={search}
      onValueChange={setSearch}
      placeholder={t("markSearchPlaceholder")}
    />
  )
  const tile = (person: Person) => {
    const { where, roles, plan } = factsOf(person, { elsewhere: einsatzWhere(person.id, operations, groups) })
    return (
      <PersonPickTile
        key={person.id}
        name={person.name}
        personnelId={person.id}
        kennung={person.kennung ?? null}
        rank={person.role}
        where={where}
        roles={roles}
        plan={plan}
        single
        checked={chosenId === person.id}
        disabled={disabled}
        onClick={() => {
          setChosenId((current) => (current === person.id ? null : person.id))
          onChoose?.()
        }}
      />
    )
  }
  const tiles = candidates.filter((person) => !person.notCheckedIn).map(tile)
  const absentTiles = candidates.filter((person) => person.notCheckedIn).map(tile)
  const list =
    candidates.length === 0 && search.trim() ? (
      <SearchEmptyState query={search} onClear={() => setSearch("")} />
    ) : candidates.length === 0 ? (
      <p className="px-4 py-6 text-center text-xs text-muted-foreground">
        {personnel.length + notCheckedIn.length === 0 ? t("markNoCheckedIn") : t("markAllReko")}
      </p>
    ) : (
      <>
        {tiles}
        <NotCheckedInTiles>{absentTiles}</NotCheckedInTiles>
      </>
    )

  // Stable, so a host may reset from an effect.
  const reset = useCallback(() => {
    setSearch("")
    setChosenId(null)
  }, [])

  const clearSearch = useCallback(() => setSearch(""), [])
  const clearChoice = useCallback(() => setChosenId(null), [])

  return {
    chosen: eligible.find((person) => person.id === chosenId) ?? null,
    searchField,
    list,
    tiles,
    absentTiles,
    query: search,
    clearSearch,
    clearChoice,
    reset,
  }
}

/** The last group of every Reko list: «Nicht eingecheckt · n» over its tiles, nothing when empty. */
export function NotCheckedInTiles({ children }: { children: ReactNode[] }) {
  const tPick = useTranslations("common.personPick")
  if (children.length === 0) return null
  return (
    <>
      <p className="px-1 pt-3 text-xs font-medium tracking-wide text-muted-foreground" title={tPick("checksInFull")}>
        {tPick("notCheckedInSection", { count: children.length })}
      </p>
      {children}
    </>
  )
}

/** The dashed «Person als Reko markieren» row above a Reko picker's list – the same
 *  shape as the driver picker's «Person hinzufügen». */
export function MarkRekoRow({ onClick }: { onClick: () => void }) {
  const t = useTranslations("incidents.assignReko")
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full cursor-pointer items-center gap-2 rounded-lg border border-dashed border-border/70 px-3 py-2 text-sm text-muted-foreground transition-colors hover:border-sel-edge hover:text-foreground"
    >
      <Binoculars className="h-4 w-4" />
      <span>{t("markExisting")}</span>
    </button>
  )
}

interface AssignRekoDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  incidentId: string
  /** The Einsatz's name while the board has not loaded it – the subject line's fallback. */
  incidentTitle: string
  /**
   * A Reko person is now on this incident — **the caller closes the dialog.**
   *
   * The dialog used to fire this and then call `onOpenChange(false)` itself,
   * which was wrong for the status gate: there, closing the dialog *means*
   * "backed out", and backing out reverts the card to the status it came from.
   * React batches both calls, so `cancelGate("rekoAssignment")` still saw the old
   * operation id and undid the very move the assignment had just justified —
   * the card jumped back to «Eingegangen» right after a successful assignment.
   */
  onAssigned?: () => void
  /**
   * The status gate's frame (#4 A, 19.11.2026): the card was moved into «Reko» without a Reko
   * person and the picker opens in place of a question. Its own title and line, one search, a
   * quiet dashed «Ohne Reko-Person verschieben» row (`onWithout` – the caller closes), then
   * «Reko-Personen» and «Andere Anwesende» as one radio list – picking somebody from the second
   * marks them Reko for the Ereignis and assigns them in the same «Zuweisen» (`confirmLabel`).
   * Closing (Abbrechen, Esc, ✕) stays `onOpenChange(false)`.
   */
  gate?: {
    title: string
    description: string
    confirmLabel: string
    withoutLabel: string
    onWithout: () => void
  }
}

/**
 * «Reko-Person zuweisen»: the Ereignis' Reko people as person tiles (ENT-10 A), the one
 * already on this Einsatz ticked with «aktuell»; a tap ticks, «Übernehmen» assigns – or,
 * on the current person, keeps it (the status gate's way forward when the answer is
 * already on screen). Open Rekos are each tile's where-note; the right column says how
 * busy and how far. «Person als Reko markieren» switches the list to the checked-in people
 * who are not Reko yet. A bottom sheet on the phone (`PickerDialog`).
 */
export function AssignRekoDialog({
  open,
  onOpenChange,
  incidentId,
  incidentTitle,
  onAssigned,
  gate,
}: AssignRekoDialogProps) {
  const t = useTranslations('incidents.assignReko')
  const tCommon = useTranslations('incidents.common')
  const tPick = useTranslations('common.personPick')
  const { personnel: allPersonnel, notCheckedIn, operations, formatLocation } = useOperations()
  const matchesPerson = usePersonMatcher()
  /** What the server knows about the Reko people: how busy, how far. Who IS one comes from the board. */
  const [loaded, setLoaded] = useState<ApiAvailableRekoPersonnel[]>([])
  /** The operator ticked a tile themselves – the tick the dialog opens with is not a pick. */
  const [explicit, setExplicit] = useState(false)
  const [currentlyAssignedId, setCurrentlyAssignedId] = useState<string | null>(null)
  const [chosenId, setChosenId] = useState<string | null>(null)
  const [pickMessage, setPickMessage] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [markMode, setMarkMode] = useState(false)
  const mark = useRekoCandidatePicker({
    personnel: allPersonnel,
    operations,
    disabled: busy,
    // The gate's one choice spans both sections: ticking somebody under «Andere Anwesende»
    // unticks the Reko person.
    onChoose: () => {
      setChosenId(null)
      setPickMessage(null)
    },
  })
  const resetMark = mark.reset
  // The Einsatz under the title (#14), from the board – `incidentTitle` only while it has not loaded.
  const incident = operations.find((op) => op.id === incidentId)
  const subject = incident ? incidentSubject(incident) : { place: incidentTitle }

  // Backend sorts by (open work, distance, name). Mark the top candidate as
  // "Empfohlen" only when it is measurably better than the runner-up — a
  // recommendation between indistinguishable options would be arbitrary.
  /** A Reko person of the Ereignis who is not checked in (any more): the pick checks them in. */
  const absentIds = useMemo(() => new Set(notCheckedIn.map((person) => person.id)), [notCheckedIn])
  const roster = useMemo(() => withNotCheckedIn(allPersonnel, notCheckedIn), [allPersonnel, notCheckedIn])
  // The Reko people are the board's current function holders – the membership the candidate
  // list uses too, so a function given or taken while the dialog is open moves a person from
  // one list to the other. A holder the load does not know yet has no open work to show.
  const personnel = useMemo(() => {
    const holders = roster.filter((person) => person.isReko)
    const known = loaded.filter((row) => holders.some((person) => person.id === row.personnel_id))
    const fresh = holders
      .filter((person) => !known.some((row) => row.personnel_id === person.id))
      .map((person): ApiAvailableRekoPersonnel => ({
        personnel_id: person.id,
        name: person.name,
        role: person.role ?? null,
        assignment_count: 0,
        open_count: 0,
        done_count: 0,
        open_assignments: [],
        distance_m: null,
        distance_source: null,
      }))
    return [...known, ...fresh]
  }, [roster, loaded])
  // The tick counts while its person is still listed.
  const chosenRekoId = personnel.some((row) => row.personnel_id === chosenId) ? chosenId : null
  const recommendedId = useMemo(() => {
    const candidates = personnel.filter((p) => p.personnel_id !== currentlyAssignedId && !absentIds.has(p.personnel_id))
    if (candidates.length < 2) return null
    const [first, second] = candidates
    const lessOpenWork = first.open_count < second.open_count
    const closer =
      first.open_count === second.open_count &&
      first.distance_m !== null &&
      (second.distance_m === null || first.distance_m < second.distance_m)
    return lessOpenWork || closer ? first.personnel_id : null
  }, [personnel, currentlyAssignedId, absentIds])

  /** Only the newest load counts: a late answer for the Einsatz before says nothing here. */
  const newestLoad = useRef(0)
  const loadAvailablePersonnel = useCallback(async () => {
    const load = ++newestLoad.current
    setLoading(true)
    try {
      const response = await apiClient.getAvailableRekoPersonnel(incidentId)
      if (load !== newestLoad.current) return
      setError(null)
      setLoaded(response.personnel)
      setCurrentlyAssignedId(response.currently_assigned_id)
      setChosenId(response.currently_assigned_id)
      setExplicit(false)
    } catch (err) {
      console.error('Failed to load Reko personnel:', err)
      if (load === newestLoad.current) setError(t('loadError'))
    } finally {
      if (load === newestLoad.current) setLoading(false)
    }
  }, [incidentId, t])

  // Load available Reko personnel when dialog opens
  useEffect(() => {
    if (open) {
      setError(null)
      void loadAvailablePersonnel()
      setMarkMode(false)
      setPickMessage(null)
      resetMark()
    }
  }, [open, loadAvailablePersonnel, resetMark])

  // See `onAssigned`: the caller owns the close. The fallback is for a caller
  // that passes no handler at all — a dialog that stays open after a successful
  // assignment would be the worse failure.
  const finishAssigned = useCallback(() => {
    if (onAssigned) onAssigned()
    else onOpenChange(false)
  }, [onAssigned, onOpenChange])

  /** Mark + assign, with the check-in of somebody from «Nicht eingecheckt»: one request. */
  const handleMarkAndAssign = async (person: Person) => {
    try {
      await apiClient.assignRekoPersonnel(incidentId, person.id, { markAsReko: true, checkIn: !!person.notCheckedIn })
      if (person.notCheckedIn) sayCheckedIn(person.name)
      finishAssigned()
    } catch (err) {
      console.error('Failed to mark/assign Reko personnel:', err)
      toast.error(t('assignErrorTitle'), { description: t('markError') })
    }
  }

  const handleAssign = async (personnelId: string) => {
    const absent = notCheckedIn.find((person) => person.id === personnelId)
    try {
      await apiClient.assignRekoPersonnel(incidentId, personnelId, { checkIn: !!absent })
      if (absent) sayCheckedIn(absent.name)
      finishAssigned()
    } catch (err) {
      console.error('Failed to assign Reko personnel:', err)
      toast.error(t('assignErrorTitle'), { description: t('assignErrorDescription') })
    }
  }

  /** «Übernehmen»: mark + assign the ticked candidate, keep the current Reko, or assign
   *  the ticked one. In the gate a candidate under «Andere Anwesende» is marked + assigned in
   *  the same click. Nothing ticked is said above the list, never a greyed-out button. */
  const applyChoice = async () => {
    const candidate = (markMode || gate) ? mark.chosen : null
    if (markMode ? !candidate : !candidate && !chosenRekoId) {
      setPickMessage(tPick('noneChosen'))
      return
    }
    setBusy(true)
    try {
      if (candidate) await handleMarkAndAssign(candidate)
      // The current Reko stays – and is checked in when the operator picked them while they are not.
      else if (chosenRekoId && chosenRekoId === currentlyAssignedId && !(explicit && absentIds.has(chosenRekoId))) finishAssigned()
      else if (chosenRekoId) await handleAssign(chosenRekoId)
    } finally {
      setBusy(false)
    }
  }

  const choose = (personnelId: string) => {
    // A tap on the tile the dialog opened with confirms it; after that a tap toggles.
    const confirms = !explicit && chosenId === personnelId
    setChosenId((current) => (current === personnelId && !confirms ? null : personnelId))
    setExplicit(true)
    mark.clearChoice()
    setPickMessage(null)
  }

  const switchMode = (next: boolean) => {
    setMarkMode(next)
    setPickMessage(null)
    mark.clearSearch()
  }

  // The gate's way on without anybody – quiet, at the top, never the main answer.
  const withoutRow = gate && !markMode && (
    <button
      type="button"
      onClick={gate.onWithout}
      className="flex w-full cursor-pointer items-center gap-2 rounded-lg border border-dashed border-border/70 px-3 py-2 text-sm text-muted-foreground transition-colors hover:border-sel-edge hover:text-foreground"
    >
      <Binoculars className="h-4 w-4" />
      <span className="min-w-0 flex-1 text-left">{gate.withoutLabel}</span>
      <ArrowRight className="h-4 w-4" />
    </button>
  )

  // The gate shows both lists at once (mock 1a A): the Ereignis' Reko people, then the other
  // checked-in people, one search over both – so no «Person als Reko markieren» detour. Without
  // the gate the same search filters the Reko people.
  const gateQuery = mark.query.trim()
  const rekoHits = gateQuery
    ? personnel.filter((person) => {
        // The board's roster row carries the tags.
        const boardPerson = roster.find((p) => p.id === person.personnel_id)
        return matchesPerson({ ...boardPerson, id: person.personnel_id, name: person.name, role: person.role, isReko: true }, gateQuery)
      })
    : personnel

  const toolbar = gate && !markMode ? (
    <>
      {!loading && !error && mark.searchField}
      {withoutRow}
      <FormMessage id={REKO_PICK_MESSAGE_ID}>{pickMessage}</FormMessage>
    </>
  ) : markMode ? (
    <>
      <Button variant="ghost" size="sm" className="-ml-2 self-start" onClick={() => switchMode(false)}>
        <ArrowLeft className="size-3.5" />
        {t('back')}
      </Button>
      {mark.searchField}
      <FormMessage id={REKO_PICK_MESSAGE_ID}>{pickMessage}</FormMessage>
    </>
  ) : !loading && !error && personnel.length > 0 ? (
    // Here, not only in the empty state: with exactly one Reko person on the Ereignis the
    // list is never empty, so the only way to put a second one on the board was to close
    // this dialog and right-click somebody in the sidebar.
    <>
      {mark.searchField}
      {withoutRow}
      <MarkRekoRow onClick={() => switchMode(true)} />
      <FormMessage id={REKO_PICK_MESSAGE_ID}>{pickMessage}</FormMessage>
    </>
  ) : withoutRow || undefined

  const renderTile = (person: ApiAvailableRekoPersonnel) => {
    const isCurrent = person.personnel_id === currentlyAssignedId
    const openLabels = (person.open_assignments ?? []).map(
      (assignment) => formatLocation(assignment.location_address ?? '') || assignment.incident_title,
    )
    // The plan lives on the board's roster row, not on the Reko list's.
    const boardPerson = allPersonnel.find((p) => p.id === person.personnel_id)
    return (
      <PersonPickTile
        key={person.personnel_id}
        name={person.name}
        personnelId={person.personnel_id}
        rank={person.role}
        plan={boardPerson ? tilePlan(boardPerson, Date.now(), tPick) : null}
        // Its open Rekos are where the person is besides here – the where-note.
        where={openLabels.length > 0 && !isCurrent ? {
          head: openLabels.length > 1 ? `${openLabels[0]} +${openLabels.length - 1}` : openLabels[0],
          full: openLabels.join(', '),
          Icon: MapPin,
        } : null}
        single
        checked={chosenRekoId === person.personnel_id}
        current={isCurrent}
        disabled={busy}
        onClick={() => choose(person.personnel_id)}
        badge={person.personnel_id === recommendedId && (
          <Badge variant="outline" className="shrink-0 px-1.5 py-0 text-2xs">{t('recommended')}</Badge>
        )}
        aside={!isCurrent && (
          <>
            {absentIds.has(person.personnel_id) && (
              <span className="whitespace-nowrap text-muted-foreground">{tPick('checksIn')}</span>
            )}
            {/* Open Rekos are a fact, not a warning: muted beside the green «frei» (VISUAL-03). */}
            {person.open_count > 0 ? (
              <span className="whitespace-nowrap font-medium text-muted-foreground">
                {t('openCount', { count: person.open_count })}
                {person.done_count > 0 && ` · ${t('doneCount', { count: person.done_count })}`}
              </span>
            ) : (
              <Badge variant="outline" className={cn('text-xs', RESOURCE_STATE_BADGE_CLASSES.available)}>
                {t('noOpenWork')}
              </Badge>
            )}
            {person.distance_m !== null && (
              <span
                className="whitespace-nowrap text-2xs text-muted-foreground"
                title={person.distance_source === 'last' ? t('distanceLastTooltip') : t('distanceOpenTooltip')}
              >
                ≈ {formatDistance(person.distance_m)}
                {person.distance_source === 'last' && ` ${t('distanceLastSuffix')}`}
              </span>
            )}
          </>
        )}
      />
    )
  }

  const presentReko = rekoHits.filter((person) => !absentIds.has(person.personnel_id)).map(renderTile)
  const absentReko = rekoHits.filter((person) => absentIds.has(person.personnel_id)).map(renderTile)

  return (
    <PickerDialog
      open={open}
      onOpenChange={onOpenChange}
      title={markMode ? t('markExisting') : gate?.title ?? t('title')}
      subject={subject}
      description={gate?.description ?? t('pickLine')}
      radioGroupLabel={markMode ? t('markExisting') : t('title')}
      toolbar={toolbar}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tCommon('cancel')}
          </Button>
          <Button onClick={() => void applyChoice()} disabled={busy}>
            {busy && <ShellLoader className="size-4" />}
            {gate?.confirmLabel ?? tPick('apply')}
          </Button>
        </>
      }
    >
      {markMode ? (
        mark.list
      ) : loading && !error ? (
        <div className="flex h-full min-h-40 items-center justify-center">
          <LoadingStatus size="surface" className="text-sm">{t('loading')}</LoadingStatus>
        </div>
      ) : error ? (
        <RetryNotice title={error} onRetry={loadAvailablePersonnel} />
      ) : gate ? (
        rekoHits.length === 0 && mark.tiles.length + mark.absentTiles.length === 0 ? (
          gateQuery ? (
            <SearchEmptyState query={mark.query} onClear={mark.clearSearch} />
          ) : (
            <EmptyState title={t('emptyTitle')} description={t('markNoCheckedIn')} />
          )
        ) : (
          <div className="space-y-4">
            {presentReko.length > 0 && (
              <ListSection label={t('sectionReko')} tone="free">
                <div className="space-y-2">{presentReko}</div>
              </ListSection>
            )}
            {mark.tiles.length > 0 && (
              <ListSection label={t('sectionOthers')} tone="free">
                <div className="space-y-2">{mark.tiles}</div>
              </ListSection>
            )}
            {/* Everybody who is not checked in comes last, the Reko people among them first. */}
            <div className="space-y-2">
              <NotCheckedInTiles>{[...absentReko, ...mark.absentTiles]}</NotCheckedInTiles>
            </div>
          </div>
        )
      ) : personnel.length === 0 ? (
        <EmptyState
          title={t('emptyTitle')}
          description={t('emptyHint')}
          action={{ label: t('markExisting'), icon: Binoculars, onClick: () => switchMode(true) }}
        />
      ) : rekoHits.length === 0 ? (
        <SearchEmptyState query={mark.query} onClear={mark.clearSearch} />
      ) : (
        <>
          {presentReko}
          <NotCheckedInTiles>{absentReko}</NotCheckedInTiles>
        </>
      )}
    </PickerDialog>
  )
}
