'use client'

/**
 * The Appell (`/appell`): who is here, as one list to read off – KP Front's way of working.
 *
 * - A tap on a row ticks the person: shown at once, and sent at once as one write that the server
 *   takes only while the record is still the one shown (`lib/appell-store.ts`). The first tick
 *   of a person starts at the Ereignisbeginn, a return at the clock.
 * - Every edit hands the store the person as shown when the edit OPENED (the tap, the question
 *   about an assigned person, the wheel) – that record is the guard, never the latest row.
 * - While a person's write is on its way the row says «speichert …» and takes no tap.
 * - The clock at the end of a row opens every stretch of the person (`StintsSheet`).
 * - ↶ and ↷ take every step back and redo it, ⌘Z / Ctrl+Z too.
 * - A change the server did not answer is NOT saved: the row shows the server's record again
 *   and «nicht gespeichert», and the operator makes the change again. One the server refused is
 *   put back and said in a toast – also when somebody else changed the person meanwhile.
 * - «Mehrere» is the select mode: a tap on a row ticks the person and checks nobody in or out.
 *   The bar at the foot sets one «Von» or one «Bis» for everybody who is ticked (`SeveralBar`),
 *   as one write and one step for ↶. The ticks outlive the search and «Nur Anwesende»; leaving
 *   the mode clears them.
 * - After a tap on a search hit the search clears and takes the keys again: name, tap, next name.
 *
 * ONE column, alphabetical, on every width: a roll-call is read from top to bottom, and a list
 * that sorts by state would move under the finger.
 */

import { useCallback, useMemo, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { LogOut, Redo2, Undo2 } from 'lucide-react'
import { toast } from 'sonner'

import { AppellRow } from '@/components/attendance/appell-row'
import { CheckOutAssignedDialog } from '@/components/attendance/check-out-assigned-dialog'
import { SeveralBar } from '@/components/attendance/several-bar'
import { StintsSheet } from '@/components/attendance/stints-sheet'
import { DiveraIncomingBlock } from '@/components/kanban/divera-incoming-block'
import { QuickAddPersonnel } from '@/components/quick-add-personnel'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { SearchEmptyState } from '@/components/ui/empty-state'
import { RetryNotice } from '@/components/ui/retry-notice'
import { SearchInput } from '@/components/ui/search-input'
import { LoadingStatus } from '@/components/ui/shell-loader'
import { useIsMobile } from '@/components/ui/use-mobile'
import type { ApiAttendanceTimes, ApiPersonnelListItem } from '@/lib/api-client'
import { ApiError } from '@/lib/api/types'
import { neverHere } from '@/lib/appell-store'
import { attendanceState, summarizeAttendance } from '@/lib/attendance'
import { useOperations } from '@/lib/contexts/operations-context'
import { formatTime } from '@/lib/format-time'
import { unmutedToast } from '@/lib/toast-lifetime'
import { useAppell, type AppellSays } from '@/lib/hooks/use-appell'
import { usePersonHeldLabels } from '@/lib/hooks/use-person-held-labels'
import { usePersonMatcher } from '@/lib/hooks/use-person-matcher'

/** A second tap on a row within this time is the same tap: it must not check in and out again. */
const DOUBLE_TAP_MS = 300

/** The links over the list in the select mode. */
const SELECT_LINK = 'rounded-sm underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11'

/** The check-out the Appell asks about first: the person is still bound. `stints` when it came
 *  from a «Bis» in the sheet, else the row's own check-out. `person` is the row as shown when
 *  the question opened: the answer is a write on that record. */
interface PendingOut {
  person: ApiPersonnelListItem
  where: string
  stints?: ApiAttendanceTimes[]
}

export function AppellView({ eventId, eventStart, eventEnd }: { eventId: string; eventStart: string | null; eventEnd: string | null }) {
  const t = useTranslations('kanban.attendance')
  const tCommon = useTranslations('kanban.common')
  const tDash = useTranslations('kanban.dashboard')
  const isMobile = useIsMobile()
  const [confirmOut, setConfirmOut] = useState<PendingOut | null>(null)
  const says = useMemo<AppellSays>(() => {
    const names = (people: ApiPersonnelListItem[]) => people.map((person) => person.name).join(', ')
    // A toast names a few people; «Alle auschecken» is the whole crew.
    const few = (people: ApiPersonnelListItem[]) => people.length > 0 && people.length <= 3 && people.every((person) => person.name)
    return {
      onRefused: (people, why, left) => {
        if (why === 'changed') toast.error(few(people) ? t('changed', { names: names(people) }) : t('changedStep'))
        // Shown free, bound after all: the server refused, the Appell asks – while it is open.
        else if (why.code === 'person_still_assigned' && people.length === 1 && !left) setConfirmOut({ person: people[0], where: '' })
        else toast.error(t('writeFailed'), { description: ApiError.archivedReason(why) ?? why.message })
      },
      onUnsaved: (people) => (few(people) ? toast.error(t('notSaved', { names: names(people) })) : toast.error(t('notSavedStep'), { description: t('notSavedStepHint') })),
      // Who was left alone must be named on the phone too, where a warning is muted.
      onPartial: (done, skipped) => (isMobile ? unmutedToast : toast.warning)(t('partial', { count: done.length, names: names(skipped) })),
    }
  }, [t, isMobile])
  const { store, rows, busy, unsaved, canUndo, canRedo, loading, failed, reload } = useAppell(eventId, eventStart, says)
  const held = usePersonHeldLabels()
  const [search, setSearch] = useState('')
  const [onlyPresent, setOnlyPresent] = useState(false)
  const [timesOf, setTimesOf] = useState<string | null>(null)
  // The select mode: who is ticked, or null while it is off.
  const [ticked, setTicked] = useState<ReadonlySet<string> | null>(null)
  const [confirmOutAll, setConfirmOutAll] = useState(false)
  const searchField = useRef<HTMLInputElement>(null)
  const lastTap = useRef(new Map<string, number>())

  const stats = useMemo(() => summarizeAttendance([...rows]), [rows])
  // Anybody with an attendance record – in now, or in and out again – is not «anrückend».
  const attendedIds = useMemo(() => new Set(rows.filter((row) => row.checked_in_at).map((row) => row.id)), [rows])
  const listedIds = useMemo(() => new Set(rows.map((row) => row.id)), [rows])
  // The board's one person search (Grad, tags, functions, where the person is now). The board's
  // roster row carries the functions; the Appell row's name, Grad and tags win.
  const matchesPerson = usePersonMatcher()
  const { personnel: boardPersonnel } = useOperations()
  const visible = useMemo(() => {
    const shown = onlyPresent ? rows.filter((row) => row.checked_in) : rows
    if (!search.trim()) return shown
    const boardById = new Map(boardPersonnel.map((person) => [person.id, person]))
    return shown.filter((person) =>
      matchesPerson({ ...boardById.get(person.id), id: person.id, name: person.name, role: person.role, tags: person.tags }, search),
    )
  }, [rows, onlyPresent, search, matchesPerson, boardPersonnel])

  const cycle = useCallback(
    (person: ApiPersonnelListItem) => {
      const personId = person.id
      if (person.status === 'unavailable') return
      const tapped = performance.now()
      if (tapped - (lastTap.current.get(personId) ?? -Infinity) < DOUBLE_TAP_MS) return
      lastTap.current.set(personId, tapped)
      const at = new Date().toISOString()
      if (attendanceState(person) !== 'present') {
        store.act(person, { kind: 'in', at, fromStart: true })
      } else {
        const where = held.get(personId)
        // Warn, then proceed – and never release the assignment behind their back.
        if (where) setConfirmOut({ person, where })
        else store.act(person, { kind: 'out', at, onlyIfFree: true })
      }
      // The hit is ticked: the next name can be typed.
      if (searchField.current?.value) {
        setSearch('')
        searchField.current.focus()
      }
    },
    [store, held],
  )
  const tick = useCallback((person: ApiPersonnelListItem) => {
    setTicked((before) => {
      const next = new Set(before)
      if (!next.delete(person.id)) next.add(person.id)
      return next
    })
  }, [])
  const openTimes = useCallback((personId: string) => setTimesOf(personId), [])

  /** A change from the sheet to `seen`, the person as the sheet showed them when the wheel
   *  opened. A «Bis» on the running stretch is a check-out: it asks like one. */
  const setStints = (seen: ApiPersonnelListItem, stints: ApiAttendanceTimes[]) => {
    const where = held.get(seen.id)
    // No open stretch left – closed, or removed – is leaving.
    const leaves = seen.checked_in && stints.at(-1)?.checked_out_at !== null
    if (!leaves || !where) return store.act(seen, { kind: 'set', stints })
    setConfirmOut({ person: seen, where, stints })
    return true
  }

  /** «Anrückend» → present: the same one guarded write as a tap on the row. Somebody the list
   *  does not show is checked in as «never here»; the answer is their row. */
  const checkInFromDivera = async (personId: string) => {
    store.act(store.row(personId) ?? neverHere(personId), { kind: 'in', at: new Date().toISOString(), fromStart: true })
  }

  // Everybody who is ticked, also behind the search and «Nur Anwesende».
  const tickedRows = useMemo(() => (ticked ? rows.filter((row) => ticked.has(row.id)) : []), [rows, ticked])
  const canTick = (row: ApiPersonnelListItem) => row.status !== 'unavailable'
  const present = rows.filter((row) => row.checked_in && canTick(row))
  // The people a tap in the Appell put at the Ereignisbeginn: the ones a late «Von» is about.
  const sinceStart = present.filter((row) => !!eventStart && !!row.checked_in_at && new Date(row.checked_in_at).getTime() === new Date(eventStart).getTime())
  const tickAlso = (people: ApiPersonnelListItem[]) => setTicked((before) => new Set([...(before ?? []), ...people.map((person) => person.id)]))

  const isNameTaken = (name: string) => rows.some((person) => person.name.trim().toLowerCase() === name.trim().toLowerCase())
  const sheetPerson = timesOf ? (store.row(timesOf) ?? null) : null

  const quickAdd = (
    <div>
      <QuickAddPersonnel
        // One request makes the guest and checks them in, at the clock.
        add={(name) => store.addGuest(name)}
        guestEventId={eventId}
        isNameTaken={isNameTaken}
      />
      <p className="mt-1 text-center text-xs text-muted-foreground">{t('quickAddHint')}</p>
    </div>
  )

  return (
    <main className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col px-4 pb-nav-reserve md:pb-6">
        {/* Stays in view while the list scrolls: the numbers, the way back and the search. */}
        <div className="sticky top-0 z-10 flex flex-col gap-2 bg-background pb-3 pt-4">
          <div className="flex items-center gap-1">
            <p className="min-w-0 flex-1 text-sm text-muted-foreground" aria-live="polite">
              {failed ? tDash('notLoaded') : t('summary', { present: stats.present, left: stats.left, total: stats.total })}
            </p>
            <Button
              variant="ghost"
              size="icon"
              className="size-8 max-md:size-11 pointer-coarse:size-11"
              disabled={!canUndo}
              onClick={() => store.undo()}
              aria-label={t('undo')}
              title={t('undo')}
            >
              <Undo2 className="size-4" aria-hidden />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="size-8 max-md:size-11 pointer-coarse:size-11"
              disabled={!canRedo}
              onClick={() => store.redo()}
              aria-label={t('redo')}
              title={t('redo')}
            >
              <Redo2 className="size-4" aria-hidden />
            </Button>
            {/* Desk only: sending everybody home is the end of the Ereignis, done at the board's desk. */}
            <Button
              variant="outline"
              size="sm"
              className="ml-1 max-md:hidden"
              onClick={() => setConfirmOutAll(true)}
              disabled={stats.present === 0 || busy.size > 0}
            >
              <LogOut className="size-3.5" />
              {t('checkOutAll')}
            </Button>
          </div>
          {/* The phone gives the search a line of its own: two buttons beside it leave it no room. */}
          <div className="flex items-center gap-2 max-md:flex-wrap">
            <SearchInput ref={searchField} value={search} onValueChange={setSearch} placeholder={tCommon('search')} containerClassName="min-w-0 flex-1 max-md:basis-full" />
            <Button
              variant={onlyPresent ? 'selected' : 'outline'}
              aria-pressed={onlyPresent}
              className="h-9 shrink-0 max-md:h-11 max-md:flex-1"
              onClick={() => setOnlyPresent((on) => !on)}
            >
              {t('onlyPresent')}
            </Button>
            <Button
              variant={ticked ? 'selected' : 'outline'}
              aria-pressed={!!ticked}
              className="h-9 shrink-0 max-md:h-11 max-md:flex-1"
              onClick={() => setTicked((on) => (on ? null : new Set()))}
            >
              {t('several.toggle')}
            </Button>
          </div>
          {ticked && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
              {/* The phone reads the count in the bar: the three links need the line. */}
              <span aria-live="polite" className="max-md:hidden">
                {t('several.count', { count: tickedRows.length, total: stats.total })}
              </span>
              <button type="button" className={SELECT_LINK} onClick={() => tickAlso(present)}>
                {t('several.allPresent')}
              </button>
              {sinceStart.length > 0 && (
                <button type="button" className={SELECT_LINK} onClick={() => tickAlso(sinceStart)}>
                  {t('several.sinceStart', { time: formatTime(eventStart) })}
                </button>
              )}
              <button type="button" className={SELECT_LINK} onClick={() => setTicked(new Set())}>
                {t('several.none')}
              </button>
            </div>
          )}
        </div>

        {/* Who Divera says is coming, above the roll-call. Out of the way while a search narrows
            the list: that is a different question, and the name is below anyway. */}
        {!loading && !search.trim() && (
          <DiveraIncomingBlock
            eventId={eventId}
            attendedIds={attendedIds}
            listedIds={listedIds}
            canCheckIn
            onCheckIn={checkInFromDivera}
            className="mb-3"
          />
        )}
        {loading ? (
          <div className="flex justify-center py-6">
            <LoadingStatus className="text-sm">{t('loading')}</LoadingStatus>
          </div>
        ) : failed ? (
          <RetryNotice title={tDash('notLoaded')} onRetry={reload} />
        ) : visible.length === 0 && search.trim() ? (
          <div className="flex flex-col gap-3">
            <SearchEmptyState query={search} onClear={() => setSearch('')} />
            {quickAdd}
          </div>
        ) : visible.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{onlyPresent ? t('nobodyPresent') : t('noneFound')}</p>
        ) : (
          <div data-testid="appell-list" className="grid grid-cols-1 gap-1.5">
            {visible.map((person) => (
              <AppellRow
                key={person.id}
                person={person}
                assignedAt={held.get(person.id) ?? null}
                twoLines={isMobile}
                busy={busy.has(person.id)}
                unsynced={unsaved.has(person.id)}
                ticked={ticked ? ticked.has(person.id) : null}
                onCycle={ticked ? tick : cycle}
                onTimes={openTimes}
              />
            ))}
          </div>
        )}
        {!loading && !failed && !(visible.length === 0 && search.trim()) && <div className="mt-4 border-t pt-3">{quickAdd}</div>}
        {/* At the foot of the page, above the phone's tab bar and the keyboard. */}
        {ticked && (
          <div className="sticky z-10 mt-auto pt-3" style={{ bottom: 'calc(max(var(--nav-reserve, 0px), var(--kb-inset, 0px)) + 0.5rem)' }}>
            <SeveralBar
              people={tickedRows}
              held={held}
              busy={store.inFlight > 0}
              eventStart={eventStart}
              eventEnd={eventEnd}
              // One request and one step; the job is done, so the mode ends.
              onSet={(changes) => {
                const taken = store.setMany(changes)
                if (taken) setTicked(null)
                return taken
              }}
              onCancel={() => setTicked(null)}
            />
          </div>
        )}
      </div>

      <StintsSheet
        person={sheetPerson}
        busy={!!sheetPerson && busy.has(sheetPerson.id)}
        eventStart={eventStart}
        eventEnd={eventEnd}
        onOpenChange={(open) => !open && setTimesOf(null)}
        onStints={setStints}
        onPlan={(seen, plan) => store.act(seen, { kind: 'set', ...plan })}
        onCheckIn={(seen) => store.act(seen, { kind: 'in', at: new Date().toISOString(), fromStart: true })}
      />

      <CheckOutAssignedDialog
        open={!!confirmOut}
        onOpenChange={(next) => !next && setConfirmOut(null)}
        name={confirmOut?.person.name ?? ''}
        where={confirmOut?.where ?? ''}
        waiting={!!confirmOut && busy.has(confirmOut.person.id)}
        onConfirm={() => {
          if (!confirmOut) return
          const { person, stints } = confirmOut
          // Not taken while the person's write is on its way: the question stays.
          if (store.act(person, stints ? { kind: 'set', stints } : { kind: 'out', at: new Date().toISOString(), onlyIfFree: false })) setConfirmOut(null)
        }}
      />

      <ConfirmDialog
        open={confirmOutAll}
        onOpenChange={setConfirmOutAll}
        title={t('checkOutAllTitle')}
        description={t('checkOutAllDescription', { count: stats.present })}
        confirmText={t('checkOutAll')}
        // One Enter would check out the whole crew.
        initialFocus="cancel"
        onConfirm={() => store.checkOutAll(new Date().toISOString())}
      />
    </main>
  )
}
