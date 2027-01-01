'use client'

/**
 * The Appell (`/appell`): who is here, as one list to read off – KP Front's way of working.
 *
 * - A tap on a row ticks the person: shown at once, and sent at once as one write that the server
 *   takes only while the record is still the one shown (`lib/appell-store.ts`). The first tick
 *   of a person starts at the Ereignisbeginn, a return at the clock.
 * - The clock at the end of a row opens every stretch of the person (`StintsSheet`).
 * - ↶ and ↷ take every step back and redo it, ⌘Z / Ctrl+Z too.
 * - A change the server did not answer is NOT saved: the row shows the server's record again
 *   and «nicht gespeichert», and «Nochmals speichern» above the list makes the change again.
 *   One the server refused is put back and said in a toast – also when somebody else changed
 *   the person meanwhile.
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
import type { AppellHooks } from '@/lib/appell-store'
import { attendanceState, summarizeAttendance } from '@/lib/attendance'
import { useOperations } from '@/lib/contexts/operations-context'
import { useAppell } from '@/lib/hooks/use-appell'
import { usePersonHeldLabels } from '@/lib/hooks/use-person-held-labels'
import { usePersonMatcher } from '@/lib/hooks/use-person-matcher'

/** A second tap on a row within this time is the same tap: it must not check in and out again. */
const DOUBLE_TAP_MS = 300

/** The check-out the Appell asks about first: the person is still bound. `stints` when it came
 *  from a «Bis» in the sheet, else the row's own check-out. */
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
  const says = useMemo<Omit<AppellHooks, 'reload'>>(() => {
    const names = (people: ApiPersonnelListItem[]) => people.map((person) => person.name).join(', ')
    return {
      onRefused: (people, why) => {
        if (why === 'changed') toast.error(people.length > 0 ? t('changed', { names: names(people) }) : t('changedStep'))
        // Shown free, bound after all: the server refused, the Appell asks.
        else if (why.code === 'person_still_assigned' && people.length === 1) setConfirmOut({ person: people[0], where: '' })
        else toast.error(t('writeFailed'), { description: ApiError.archivedReason(why) ?? why.message })
      },
      onUnsaved: (people) => toast.error(people.length > 0 ? t('notSaved', { names: names(people) }) : t('notSavedStep')),
    }
  }, [t])
  const { store, rows, unsaved, saving, canUndo, canRedo, loading, failed, reload } = useAppell(eventId, eventStart, says)
  const held = usePersonHeldLabels()
  const [search, setSearch] = useState('')
  const [onlyPresent, setOnlyPresent] = useState(false)
  const [timesOf, setTimesOf] = useState<string | null>(null)
  const [confirmOutAll, setConfirmOutAll] = useState(false)
  const searchField = useRef<HTMLInputElement>(null)
  const lastTap = useRef(new Map<string, number>())

  const stats = useMemo(() => summarizeAttendance([...rows]), [rows])
  // Anybody with an attendance record – in now, or in and out again – is not «anrückend».
  const attendedIds = useMemo(() => new Set(rows.filter((row) => row.checked_in_at).map((row) => row.id)), [rows])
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
    (personId: string) => {
      const person = store.row(personId)
      if (!person || person.status === 'unavailable') return
      const tapped = performance.now()
      if (tapped - (lastTap.current.get(personId) ?? -Infinity) < DOUBLE_TAP_MS) return
      lastTap.current.set(personId, tapped)
      const at = new Date().toISOString()
      if (attendanceState(person) !== 'present') {
        store.act(personId, { kind: 'in', at, fromStart: true })
      } else {
        const where = held.get(personId)
        // Warn, then proceed – and never release the assignment behind their back.
        if (where) setConfirmOut({ person, where })
        else store.act(personId, { kind: 'out', at, onlyIfFree: true })
      }
      // The hit is ticked: the next name can be typed.
      if (searchField.current?.value) {
        setSearch('')
        searchField.current.focus()
      }
    },
    [store, held],
  )
  const openTimes = useCallback((personId: string) => setTimesOf(personId), [])

  /** A change from the sheet. A «Bis» on the running stretch is a check-out: it asks like one. */
  const setStints = (person: ApiPersonnelListItem, stints: ApiAttendanceTimes[]) => {
    const where = held.get(person.id)
    const leaves = person.checked_in && stints.at(-1)?.checked_out_at != null
    if (leaves && where) setConfirmOut({ person, where, stints })
    else store.act(person.id, { kind: 'stints', stints })
  }

  /** The tick of somebody the list may not have yet – a guest just added, a name from Divera: the
   *  list is read first, then it is the same guarded write as a tap on the row. */
  const checkIn = async (personId: string, fromStart: boolean) => {
    if (!store.row(personId)) await reload()
    store.act(personId, { kind: 'in', at: new Date().toISOString(), fromStart })
  }

  const isNameTaken = (name: string) => rows.some((person) => person.name.trim().toLowerCase() === name.trim().toLowerCase())
  const sheetPerson = timesOf ? (store.row(timesOf) ?? null) : null

  const quickAdd = (
    <div>
      <QuickAddPersonnel
        // A guest comes now, not at the Ereignisbeginn.
        onPersonAdded={async (added) => {
          if (added) await checkIn(added.id, false)
        }}
        guestEventId={eventId}
        isNameTaken={isNameTaken}
      />
      <p className="mt-1 text-center text-xs text-muted-foreground">{t('quickAddHint')}</p>
    </div>
  )

  return (
    <main className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-2xl flex-col px-4 pb-nav-reserve md:pb-6">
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
              disabled={stats.present === 0 || saving > 0}
            >
              <LogOut className="size-3.5" />
              {t('checkOutAll')}
            </Button>
          </div>
          <div className="flex items-center gap-2">
            <SearchInput ref={searchField} value={search} onValueChange={setSearch} placeholder={tCommon('search')} containerClassName="min-w-0 flex-1" />
            <Button
              variant={onlyPresent ? 'selected' : 'outline'}
              aria-pressed={onlyPresent}
              className="h-9 shrink-0 max-md:h-11"
              onClick={() => setOnlyPresent((on) => !on)}
            >
              {t('onlyPresent')}
            </Button>
          </div>
          {unsaved.size > 0 && (
            <RetryNotice
              tone="warning"
              title={t('unsynced', { count: unsaved.size })}
              label={t('retryUnsaved')}
              // The operator's own step: each is a new write, guarded by the record shown now.
              onRetry={() => {
                for (const personId of unsaved) store.retry(personId)
                return store.settled()
              }}
            />
          )}
        </div>

        {/* Who Divera says is coming, above the roll-call. Out of the way while a search narrows
            the list: that is a different question, and the name is below anyway. */}
        {!loading && !search.trim() && (
          <DiveraIncomingBlock eventId={eventId} attendedIds={attendedIds} canCheckIn onCheckIn={(personId) => checkIn(personId, true)} className="mb-3" />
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
                unsynced={unsaved.has(person.id)}
                onCycle={cycle}
                onTimes={openTimes}
              />
            ))}
          </div>
        )}
        {!loading && !failed && !(visible.length === 0 && search.trim()) && <div className="mt-4 border-t pt-3">{quickAdd}</div>}
      </div>

      <StintsSheet
        person={sheetPerson}
        eventStart={eventStart}
        eventEnd={eventEnd}
        onOpenChange={(open) => !open && setTimesOf(null)}
        onStints={setStints}
        onPlan={(person, plan) => store.act(person.id, { kind: 'plan', plan })}
        onCheckIn={(person) => store.act(person.id, { kind: 'in', at: new Date().toISOString(), fromStart: true })}
      />

      <CheckOutAssignedDialog
        open={!!confirmOut}
        onOpenChange={(next) => !next && setConfirmOut(null)}
        name={confirmOut?.person.name ?? ''}
        where={confirmOut?.where ?? ''}
        onConfirm={() => {
          if (!confirmOut) return
          const { person, stints } = confirmOut
          store.act(person.id, stints ? { kind: 'stints', stints } : { kind: 'out', at: new Date().toISOString(), onlyIfFree: false })
          setConfirmOut(null)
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
