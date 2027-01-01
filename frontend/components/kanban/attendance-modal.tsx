'use client'

/**
 * AttendanceModal — the Appell, the board's own roll-call.
 *
 * The check-in link is an *input channel*, not the home of attendance: when the phones
 * are gone (cellar, dead battery, gloves, or a crew that will not open an app at 02:00)
 * the KP is the only input device left, and until now it could watch the roll-call happen
 * and change nothing about it. This is the writer.
 *
 * Shape decisions worth not re-deriving:
 *
 * - **One target per row, three states.** `nicht anwesend → anwesend → gegangen → anwesend`,
 *   cycled by clicking the row. "Gegangen" is a statement, not an absence — somebody who went
 *   home at 20:40 is not somebody who never came, and the Ereignis report reads the
 *   difference. A click on a «gegangen» row checks the person in again and keeps the first
 *   stint (mock pick 16B, 13.12.2026 – it replaces the cycle rule of 19.11., where that click
 *   deleted the entry): coming back is the common case. Deleting an entry – the correction
 *   «war nie da» – is the small bin at the end of a «gegangen» row. With several stints it
 *   takes the latest one only, and the row is «gegangen» at the stint before.
 * - **Every «von – bis» on the row.** Somebody who came back shows the stints that ended
 *   before the current one («18:47–20:40»), like KP Front's attendance blocks: the hours on
 *   the Ereignis report are the sum of all of them.
 * - **Alphabetical and stable.** A roll-call is read off a list. Checked-in-first would
 *   reorder the list under the operator's finger as they tick, which is unusable at 03:00.
 * - **Assignment is a warning, not a wall.** A person still assigned to an incident gets a
 *   chip and a confirmation; the check-out then proceeds and leaves the assignment intact.
 *   The board is the one surface that *can* release it, so a hard block would force a
 *   surface change just to send somebody home. `/check-in` on the phone still blocks —
 *   it has no way to release anything.
 * - **Unavailable people are shown, disabled.** The backend refuses to check them in, so
 *   offering the action would be a lie; hiding the name would make the operator hunt for it.
 * - **The plan is part of the row's one time line, not a fourth state** (feedback 19.11.2026,
 *   #3; owner pick 2C the same evening). One mono fact on the right: «18:47 – 22:00» for
 *   somebody here with a plan, «seit 18:52» without, «ab 20:00» for somebody not here yet,
 *   «gegangen 19:20» for somebody who went home; amber on the until part («20:00 · in 29'»)
 *   when the person leaves within the hour. A quiet clock button at the row's end sets it
 *   (`PlannedTimeClock` → `PlannedTimePicker`) – pale without a plan, ink with one, a blank of
 *   the same width on a «gegangen» row so the times line up. It is the row button's SIBLING,
 *   not inside it: Tab reaches both, a click on the clock never cycles the row, and the hover
 *   is the row's container, so row and clock light up as one. The record (the tick) and the
 *   plan stay separate facts.
 * - **The pencil corrects the record** (`AttendanceTimesEditor`): when somebody came and went,
 *   every stint. It stands before the clock on the row of anybody who came.
 */

import { SearchEmptyState } from "@/components/ui/empty-state"
import { PersonName } from "@/components/person-name"
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { CheckCircle2, Circle, LogIn, LogOut, Trash2 } from 'lucide-react'
import { SURFACE_ICONS } from '@/components/ui/surface-icons'
import { apiClient, type ApiAttendanceTimes, type ApiCheckInResponse, type ApiPersonnelListItem } from '@/lib/api-client'
import { ApiError } from '@/lib/api/types'
import { ResponsiveDialog, ResponsiveDialogBody, ResponsiveDialogFooter, ResponsiveDialogToolbar } from '@/components/ui/responsive-dialog'
import { useIsMobile } from '@/components/ui/use-mobile'
import { LoadingStatus } from '@/components/ui/shell-loader'
import { Button } from '@/components/ui/button'
import { SearchInput } from '@/components/ui/search-input'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { CheckOutAssignedDialog } from '@/components/attendance/check-out-assigned-dialog'
import { useCheckOutUndo } from '@/components/attendance/use-check-out-undo'
import { QuickAddPersonnel } from '@/components/quick-add-personnel'
import { DiveraIncomingBlock } from '@/components/kanban/divera-incoming-block'
import { PlannedTimeClock, PlannedTimePicker, type PlanKind } from '@/components/attendance/planned-time'
import { AttendanceTimesEditor } from '@/components/attendance/attendance-times'
import { useMinuteTick } from '@/components/ui/incident-time'
import { RetryNotice } from '@/components/ui/retry-notice'
import { wsClient } from '@/lib/websocket-client'
import { useOperations } from '@/lib/contexts/operations-context'
import { useHeldHeight } from '@/lib/hooks/use-held-height'
import { usePersonMatcher } from '@/lib/hooks/use-person-matcher'
import { formatDuration } from '@/lib/duration'
import { formatTime } from '@/lib/format-time'
import { leavesSoon, minutesUntil } from '@/lib/planned-times'
import { sortByName } from '@/lib/roster-order'
import { cn } from '@/lib/utils'

/** What a row shows. Derived, never stored — the two timestamps already say it. */
export type AttendanceState = 'absent' | 'present' | 'left'

export function attendanceState(person: ApiPersonnelListItem): AttendanceState {
  if (person.checked_in) return 'present'
  // Only somebody who actually left has a departure stamp. No row at all, or a row
  // without one, is "never came" — which the Ereignis report must not confuse with
  // "went home".
  return person.checked_out_at ? 'left' : 'absent'
}

/**
 * The header's three numbers: `{present} anwesend · {left} gegangen · {total} Mannschaft`.
 * `total` is the whole roster the roll-call offers, unavailable people included — they are
 * still Mannschaft, they are just not available tonight.
 */
export function summarizeAttendance(people: ApiPersonnelListItem[]): {
  present: number
  left: number
  total: number
} {
  let present = 0
  let left = 0
  for (const person of people) {
    const state = attendanceState(person)
    if (state === 'present') present += 1
    else if (state === 'left') left += 1
  }
  return { present, left, total: people.length }
}

/**
 * Alphabetical by the name as written ("Nachname Vorname" here), stable across every
 * refresh and every tick. Sorting by state would be the natural instinct and is exactly
 * wrong: the list must not move while it is being read out.
 *
 * The comparator itself is shared with `/check-in` and the `/feld` picker
 * (`lib/roster-order.ts`) — the same people, the same order, whichever surface
 * somebody is looking for their name on.
 */
export function sortAttendance(people: ApiPersonnelListItem[]): ApiPersonnelListItem[] {
  return sortByName(people)
}

/** One fact a row states besides the name. Times are already «17:22» clock strings.
 *  `stay` = here, with a plan: «18:47 – 22:00» (in since – planned until). */
export type AttendanceFact =
  | { kind: 'unavailable' }
  | { kind: 'since'; time: string }
  | { kind: 'stay'; from: string | null; until: string }
  | { kind: 'from'; time: string }
  | { kind: 'left'; time: string }
  | { kind: 'assigned'; where: string }
  | { kind: 'earlier'; spans: string[] }

/**
 * What a row says about a person, in reading order – the phone's second line
 * («seit 17:22 · zugewiesen: 14 · Talstrasse 25») and the desktop row's chip + time.
 * Present: `stay` with a plan, else `since`; not here yet: `from` with a plan, else nothing
 * (the open circle already says it); went home: `left`. `assignedAt` counts only while the
 * person is in – somebody who went home is not «zugewiesen» here. Somebody who came back
 * starts with `earlier`: the ended stints, «18:47–20:40», oldest first.
 */
export function attendanceFacts(person: ApiPersonnelListItem, assignedAt: string | null): AttendanceFact[] {
  if (person.status === 'unavailable') return [{ kind: 'unavailable' }]
  const spans = person.earlier_stints.map(
    (stint) => `${formatTime(stint.checked_in_at)}–${formatTime(stint.checked_out_at)}`,
  )
  const earlier: AttendanceFact[] = spans.length > 0 ? [{ kind: 'earlier', spans }] : []
  return [...earlier, ...currentFacts(person, assignedAt)]
}

/** The current stint and the plan: what `attendanceFacts` says after the earlier stints. */
function currentFacts(person: ApiPersonnelListItem, assignedAt: string | null): AttendanceFact[] {
  const state = attendanceState(person)
  if (state === 'present') {
    const since = formatTime(person.checked_in_at) || null
    const until = formatTime(person.planned_until) || null
    const facts: AttendanceFact[] = until
      ? [{ kind: 'stay', from: since, until }]
      : since
        ? [{ kind: 'since', time: since }]
        : []
    if (assignedAt) facts.push({ kind: 'assigned', where: assignedAt })
    return facts
  }
  if (state === 'left') {
    const time = formatTime(person.checked_out_at)
    return time ? [{ kind: 'left', time }] : []
  }
  const from = formatTime(person.planned_from)
  return from ? [{ kind: 'from', time: from }] : []
}


interface AttendanceModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  eventId: string
  eventName: string
  /** Where this person is still assigned, for the check-out warning. Injected rather than
   *  read from the operations context so the modal stays a pure view of attendance. */
  assignmentLabelFor?: (person: ApiPersonnelListItem) => string | null
  /** Fired after every successful attendance write. The board's roster is
   *  "everybody checked in", so ticking somebody here adds them to the sidebar —
   *  and waiting for the socket round-trip to say so made the Appell look like
   *  it had not worked. The modal keeps its own optimistic state either way. */
  onAttendanceChange?: () => void
  /** Editors: offer the one-click check-in on the Divera «Anrückend» rows. */
  canCheckIn?: boolean
}

/** One instance per Ereignis: a list, a question or a failure of the last one never stands under
 *  the next one's title. */
export function AttendanceModal(props: AttendanceModalProps) {
  return <AttendanceOfEvent key={props.eventId} {...props} />
}

function AttendanceOfEvent({
  open,
  onOpenChange,
  eventId,
  eventName,
  assignmentLabelFor,
  onAttendanceChange,
  canCheckIn = false,
}: AttendanceModalProps) {
  const t = useTranslations('kanban.attendance')
  const tCommon = useTranslations('kanban.common')
  const tDash = useTranslations('kanban.dashboard')
  const isMobile = useIsMobile()
  const [people, setPeople] = useState<ApiPersonnelListItem[]>([])
  const [search, setSearch] = useState('')
  const [isLoading, setIsLoading] = useState(true)
  /** No list has come yet: «Keine Personen gefunden» would be a statement about the station. */
  const [loadFailed, setLoadFailed] = useState(false)
  const held = useHeldHeight<HTMLDivElement>('kp-attendance-height', isLoading)
  const [confirmOut, setConfirmOut] = useState<{ person: ApiPersonnelListItem; where: string } | null>(null)
  const [confirmOutAll, setConfirmOutAll] = useState(false)
  // Per-person in-flight guard, same reasoning as the phone's: a fast double-click must
  // not check somebody in and straight back out.
  const busyRef = useRef<Set<string>>(new Set())

  // A list asked for before a write (or before a newer read) shows the row as it was: a late one
  // must not put it back, or the next tap acts on it.
  const readSeq = useRef(0)
  const writeSeq = useRef(0)
  const load = useCallback(async () => {
    const read = ++readSeq.current
    try {
      let writes: number
      let personnel: ApiPersonnelListItem[]
      do {
        writes = writeSeq.current
        personnel = (await apiClient.getEventCheckInList(eventId)).personnel
      } while (read === readSeq.current && writes !== writeSeq.current)
      if (read !== readSeq.current) return
      setPeople(personnel)
      setLoadFailed(false)
    } catch (error) {
      console.error('Failed to load attendance:', error)
      if (read === readSeq.current) setLoadFailed(true)
    } finally {
      if (read === readSeq.current) setIsLoading(false)
    }
  }, [eventId])

  useEffect(() => {
    if (!open) return
    setIsLoading(true)
    void load()
    // Live: the same `personnel_update` events the check-in link already emits, so a
    // tablet in the corridor and the board never disagree about who is here.
    const unsubscribe = wsClient.on('personnel_update', () => void load())
    return unsubscribe
  }, [open, load])

  const sorted = useMemo(() => sortAttendance(people), [people])
  // Anybody with an attendance record — in now, or in and out again — is not «anrückend».
  const attendedIds = useMemo(
    () => new Set(people.filter((p) => attendanceState(p) !== 'absent' || p.checked_in_at).map((p) => p.id)),
    [people]
  )
  const stats = useMemo(() => summarizeAttendance(people), [people])
  // The board's one person search (Grad, tags, functions, where the person is now). The
  // board's roster row carries the functions; the Appell row's name, Grad and tags win.
  const matchesPerson = usePersonMatcher()
  const { personnel: boardPersonnel } = useOperations()
  const offerUndo = useCheckOutUndo(eventId)
  const visible = useMemo(() => {
    if (!search.trim()) return sorted
    const boardById = new Map(boardPersonnel.map((p) => [p.id, p]))
    return sorted.filter((person) =>
      matchesPerson({ ...boardById.get(person.id), id: person.id, name: person.name, role: person.role, tags: person.tags }, search)
    )
  }, [sorted, search, matchesPerson, boardPersonnel])

  const applyLocally = (personId: string, patch: Partial<ApiPersonnelListItem>) => {
    writeSeq.current++
    setPeople((previous) => previous.map((p) => (p.id === personId ? { ...p, ...patch } : p)))
  }

  /** The row as the server answered the write: arrival, departure, earlier stints and plan –
   *  a return clears the old plan there, and the times are the server's, not this clock's. */
  const applyAnswer = (answer: ApiCheckInResponse) => {
    applyLocally(answer.id, {
      checked_in: answer.checked_in,
      checked_in_at: answer.checked_in_at ?? null,
      checked_out_at: answer.checked_out_at ?? null,
      earlier_stints: answer.earlier_stints,
      planned_from: answer.planned_from ?? null,
      planned_until: answer.planned_until ?? null,
    })
    onAttendanceChange?.()
  }

  /** One attendance write; a failure says so and reads the list again. */
  const write = async (request: Promise<ApiCheckInResponse>, what: string) => {
    try {
      applyAnswer(await request)
    } catch (error) {
      writeFailed(what, error)
    }
  }
  const writeFailed = (what: string, error: unknown) => {
    console.error(`${what} failed:`, error)
    toast.error(t('writeFailed'), { description: ApiError.archivedReason(error) })
    void load()
  }

  const checkIn = (person: ApiPersonnelListItem) => write(apiClient.checkInPersonnelForEvent(person.id, eventId), 'Check-in')

  /**
   * `onlyIfFree`: the row's own click on somebody shown free – the server refuses (409) when they
   * are bound after all, and the Appell asks. After the question it goes without it. The toast's
   * «Rückgängig» puts the same stint back.
   */
  const checkOut = async (person: ApiPersonnelListItem, { onlyIfFree = false }: { onlyIfFree?: boolean } = {}) => {
    try {
      const answer = await apiClient.checkOutPersonnelForEvent(person.id, eventId, { onlyIfFree })
      applyAnswer(answer)
      offerUndo(person, answer, { key: 'appell-check-out', onBack: (row) => (row ? applyAnswer(row) : void load()) })
    } catch (error) {
      if (onlyIfFree && ApiError.isConflictError(error) && !ApiError.archivedReason(error)) {
        setConfirmOut({ person, where: assignmentLabelFor?.(person) ?? '' })
        return
      }
      writeFailed('Check-out', error)
    }
  }

  /** The bin: names the stint it shows by its departure, so a stale click takes nothing else. */
  const clearAttendance = (person: ApiPersonnelListItem) =>
    person.checked_out_at
      ? write(apiClient.clearPersonnelAttendance(person.id, eventId, person.checked_out_at), 'Clearing attendance')
      : Promise.resolve()

  /** «kommt um» / «geht um» from the row's chip. Rejects, so the picker can say it failed. */
  const setPlan = async (person: ApiPersonnelListItem, kind: PlanKind, iso: string | null) => {
    const key = kind === 'until' ? 'planned_until' : 'planned_from'
    const updated = await apiClient.setAttendancePlan(person.id, { eventId }, { [key]: iso })
    applyLocally(person.id, { planned_from: updated.planned_from ?? null, planned_until: updated.planned_until ?? null })
    onAttendanceChange?.()
  }

  /** The pencil. False keeps the editor open with what was typed; a 409 closes it, because what
   *  it shows is not the record any more. */
  const correctTimes = async (person: ApiPersonnelListItem, expected: ApiAttendanceTimes[], stints: ApiAttendanceTimes[]) => {
    try {
      applyAnswer(await apiClient.correctAttendanceTimes(person.id, eventId, { expected, stints }))
      return true
    } catch (error) {
      if (ApiError.isConflictError(error)) {
        toast.error(t('times.conflict'))
        void load()
        return true
      }
      writeFailed('Correcting times', error)
      return false
    }
  }

  /** One write per person at a time; the row stays deaf 300 ms after it, so a double tap is one. */
  const oncePerPerson = async (person: ApiPersonnelListItem, write: () => Promise<void>) => {
    if (busyRef.current.has(person.id)) return
    busyRef.current.add(person.id)
    try {
      await write()
    } finally {
      setTimeout(() => busyRef.current.delete(person.id), 300)
    }
  }

  /**
   * The row cycles `nicht anwesend → anwesend → gegangen → anwesend`: a click on «gegangen»
   * is a return, a new stint (mock pick 16B). «War nie da» is the row's bin (`remove`).
   */
  const cycle = async (person: ApiPersonnelListItem) => {
    if (person.status === 'unavailable') return
    await oncePerPerson(person, async () => {
      if (attendanceState(person) !== 'present') return checkIn(person)
      const where = assignmentLabelFor?.(person)
      // Warn, then proceed — and never release the assignment behind their back.
      if (where) setConfirmOut({ person, where })
      else await checkOut(person, { onlyIfFree: true })
    })
  }

  /** The bin on a «gegangen» row: the latest stint goes (all of it when it is the only one). */
  const remove = (person: ApiPersonnelListItem) => oncePerPerson(person, () => clearAttendance(person))

  const checkOutAll = async () => {
    try {
      await apiClient.checkOutAllPersonnel(eventId)
      await load()
      onAttendanceChange?.()
    } catch (error) {
      console.error('Check-out-all failed:', error)
      toast.error(t('writeFailed'))
    }
  }

  /** «Anrückend» → present: the roll-call's own check-in, so the row below ticks too. */
  const checkInFromDivera = async (personnelId: string) => {
    const person = people.find((p) => p.id === personnelId)
    if (person) {
      await oncePerPerson(person, () => checkIn(person))
      return
    }
    await apiClient.checkInPersonnelForEvent(personnelId, eventId)
    await load()
    onAttendanceChange?.()
  }

  const isNameTaken = (name: string) =>
    people.some((person) => person.name.trim().toLowerCase() === name.trim().toLowerCase())

  const title = t('title', { event: eventName })
  const notLoaded = loadFailed && people.length === 0
  const summary = notLoaded ? tDash('notLoaded') : t('summary', { present: stats.present, left: stats.left, total: stats.total })

  const searchField = (
    <SearchInput
      value={search}
      onValueChange={setSearch}
      placeholder={tCommon('search')}
      containerClassName="min-w-0 flex-1"
    />
  )

  const list = (
    <>
      {/* Who Divera says is coming, above the roll-call. Out of the way while a search
          narrows the list: that is a different question, and the name is below anyway. */}
      {!isLoading && !search.trim() && (
        <DiveraIncomingBlock
          eventId={eventId}
          enabled={open}
          attendedIds={attendedIds}
          canCheckIn={canCheckIn}
          onCheckIn={checkInFromDivera}
          className="mb-3"
        />
      )}
      {isLoading ? (
        <div className="flex items-start justify-center py-6" style={held.style}>
          <LoadingStatus className="text-sm">{t('loading')}</LoadingStatus>
        </div>
      ) : notLoaded ? (
        <RetryNotice title={tDash('notLoaded')} onRetry={load} />
      ) : visible.length === 0 && search.trim() ? (
        <SearchEmptyState query={search} onClear={() => setSearch('')} />
      ) : visible.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">{t('noneFound')}</p>
      ) : (
        // ONE column, on every width. Two columns meant the roll-call ran
        // down the left half and back up the right, so the name after
        // «Aebi» was «Ammann» two rows down and «Aebischer» sat on the
        // other side — read aloud from top to bottom, that is how somebody
        // gets skipped. A roll-call is a single list.
        <div ref={held.ref} className="grid grid-cols-1 gap-1.5">
          {visible.map((person) => (
            <AttendanceRow
              key={person.id}
              person={person}
              assignedAt={person.checked_in ? (assignmentLabelFor?.(person) ?? null) : null}
              twoLines={isMobile}
              onClick={() => void cycle(person)}
              onPlan={canCheckIn ? (kind, iso) => setPlan(person, kind, iso) : undefined}
              onTimes={canCheckIn ? (expected, stints) => correctTimes(person, expected, stints) : undefined}
              onRemove={canCheckIn ? () => void remove(person) : undefined}
            />
          ))}
        </div>
      )}
    </>
  )

  const quickAdd = (
    <>
      <QuickAddPersonnel
        onPersonAdded={async () => {
          await load()
        }}
        checkInEventId={eventId}
        guestEventId={eventId}
        isNameTaken={isNameTaken}
        // The sheet footer is already the frame on the phone; the desktop dialog keeps
        // today's boxed form.
        framed={!isMobile}
      />
      <p className="mt-1 text-center text-xs text-muted-foreground">{t('quickAddHint')}</p>
    </>
  )

  return (
    <>
      {/* The phone: the one bottom sheet (FRONTEND.md «Phone geometry») – search on top, the
          list scrolls, «Neue Person hinzufügen» stays in the footer above the keys. It opens
          without focusing the search and swipes down to close. A row there is two lines (the
          full name, then the facts): one line cut every name that had a «zugewiesen» chip and
          a time beside it. «Alle auschecken» is desktop-only: a list screen on the phone has
          one action, and sending everybody home is the end of the Ereignis, done at the board.
          The height is fixed (`fill`), so the search field does not jump while a search
          narrows the list. The desk: an M window on the modal height scale, the list scrolling
          inside it. */}
      <ResponsiveDialog
        open={open}
        onOpenChange={onOpenChange}
        title={
          isMobile ? title : (
            <>
              <SURFACE_ICONS.appell className="size-4" />
              {title}
            </>
          )
        }
        titleClassName="flex items-center gap-2"
        description={summary}
        size="md"
        fill
        className="flex modal-h-tall flex-col"
      >
        <ResponsiveDialogToolbar className="flex flex-row items-center gap-2">
          {searchField}
          {!isMobile && (
            <Button variant="outline" size="sm" onClick={() => setConfirmOutAll(true)} disabled={stats.present === 0}>
              <LogOut className="size-3.5" />
              {t('checkOutAll')}
            </Button>
          )}
        </ResponsiveDialogToolbar>
        <ResponsiveDialogBody className="min-h-0 flex-1 overflow-y-auto pr-1">
          {list}
        </ResponsiveDialogBody>
        <ResponsiveDialogFooter className="block border-t pt-3">
          <div>{quickAdd}</div>
        </ResponsiveDialogFooter>
      </ResponsiveDialog>

      <CheckOutAssignedDialog
        open={!!confirmOut}
        onOpenChange={(next) => !next && setConfirmOut(null)}
        name={confirmOut?.person.name ?? ''}
        where={confirmOut?.where ?? ''}
        onConfirm={async () => {
          if (confirmOut) await checkOut(confirmOut.person)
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
        onConfirm={checkOutAll}
      />
    </>
  )
}

/**
 * One person, one target: a click on the row cycles the state (see `cycle`). The glyph on the
 * left says the state, the mono time line on the right what the times are (`attendanceFacts`),
 * and an editor gets the plan's clock button at the very end – a sibling of the row button, so
 * it is its own Tab stop and never cycles the row; the container carries the border and the
 * ONE hover for both. `twoLines` is the phone: line 1 the full name (wraps, never truncates),
 * line 2 the facts in mono. The desktop row keeps everything on one line – it has the width –
 * with «zugewiesen» as a chip before the time. A «gegangen» row says what its click does
 * («Klick: erneut einchecken») and puts the bin where the clock would be.
 */
function AttendanceRow({
  person,
  assignedAt,
  twoLines,
  onClick,
  onPlan,
  onTimes,
  onRemove,
}: {
  person: ApiPersonnelListItem
  assignedAt: string | null
  twoLines: boolean
  onClick: () => void
  /** Editors: the clock button writes the plan through this. Without it there is no clock. */
  onPlan?: (kind: PlanKind, iso: string | null) => Promise<void>
  /** Editors: the pencil on the row of somebody who came. Without it there is no pencil. */
  onTimes?: (expected: ApiAttendanceTimes[], stints: ApiAttendanceTimes[]) => Promise<boolean>
  /** Editors: the bin on a «gegangen» row. Without it there is no bin. */
  onRemove?: () => void
}) {
  const t = useTranslations('kanban.attendance')
  const tCommon = useTranslations('kanban.common')
  const tPlan = useTranslations('common.attendancePlan')
  // «in 29'» counts down on the shared minute timer, like the crew's time on duty.
  useMinuteTick()
  const now = Date.now()
  const state = attendanceState(person)
  const unavailable = person.status === 'unavailable'
  const facts = attendanceFacts(person, assignedAt)
  const name = person.name.trim() || tCommon('unknownResource')

  const factText = (fact: AttendanceFact): ReactNode => {
    switch (fact.kind) {
      case 'unavailable':
        return t('unavailable')
      case 'since':
        return t('since', { time: fact.time })
      case 'from':
        return tPlan('rowFrom', { time: fact.time })
      case 'left':
        return t('leftAt', { time: fact.time })
      case 'assigned':
        return twoLines ? t('assignedTo', { where: fact.where }) : t('assignedChip')
      case 'earlier':
        return fact.spans.join(' · ')
      case 'stay': {
        // Leaving within the hour (`leavesSoon`): amber on the until part, with the time left.
        if (!leavesSoon(person.planned_until, now)) {
          return fact.from ? `${fact.from} – ${fact.until}` : tPlan('rowUntil', { time: fact.until })
        }
        const left = minutesUntil(person.planned_until, now) ?? 0
        const soon = (
          <span className="rounded-sm bg-warning/15 px-1 text-warning-foreground">
            {left > 0
              ? tPlan('rowSoon', { time: fact.until, duration: formatDuration(left * 60_000) })
              : tPlan('rowPast', { time: fact.until })}
          </span>
        )
        return fact.from ? <>{fact.from} – {soon}</> : soon
      }
    }
  }
  // A plan is a fact the operator set: ink. Everything else the line says is a record: muted.
  const factTone = (fact: AttendanceFact) =>
    fact.kind === 'stay' || fact.kind === 'from' ? 'text-foreground' : 'text-muted-foreground'

  const glyph =
    state === 'present' ? (
      <CheckCircle2 className="size-4 shrink-0 text-success" />
    ) : state === 'left' ? (
      <LogOut className="size-4 shrink-0" />
    ) : (
      <Circle className="size-4 shrink-0 text-muted-foreground" />
    )

  const assigned = facts.find((fact) => fact.kind === 'assigned')
  const earlier = facts.find((fact): fact is Extract<AttendanceFact, { kind: 'earlier' }> => fact.kind === 'earlier')
  const time = facts.find((fact) => fact.kind !== 'assigned' && fact.kind !== 'earlier')
  // A «gegangen» row's click is a return: the row says so.
  const again = state === 'left' && !unavailable

  // The clock: «geht um» for somebody here, «kommt um» for somebody not yet. Somebody who went
  // home or is not available tonight gets a blank of the same width, so the times line up.
  const planKind: PlanKind | null =
    unavailable || state === 'left' ? null : state === 'present' ? 'until' : 'from'
  const planValue = planKind === 'until' ? person.planned_until : person.planned_from
  // The bin names the stint it takes: the latest one.
  const removeLabel = t('removeEntry', {
    from: formatTime(person.checked_in_at) || '–',
    to: formatTime(person.checked_out_at) || '–',
  })
  const planCell = again && onRemove ? (
    <button
      type="button"
      onClick={onRemove}
      aria-label={removeLabel}
      title={removeLabel}
      className={cn(
        'mr-2 inline-flex size-7 shrink-0 items-center justify-center self-center rounded-sm border bg-card text-muted-foreground transition-colors',
        'max-md:size-11 pointer-coarse:size-11',
        'hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
      )}
    >
      <Trash2 className="size-3.5" aria-hidden />
    </button>
  ) : !onPlan ? null : planKind ? (
    <PlannedTimePicker
      kind={planKind}
      value={planValue}
      other={planKind === 'until' ? person.planned_from : person.planned_until}
      title={tPlan(planKind === 'until' ? 'titleUntil' : 'titleFrom', { name })}
      hint={tPlan('hintKp')}
      fieldLabel={tPlan(planKind === 'until' ? 'fieldUntil' : 'fieldFrom')}
      onSave={(iso) => onPlan(planKind, iso)}
      trigger={<PlannedTimeClock kind={planKind} at={planValue} className="mr-2 self-center" />}
    />
  ) : (
    <span aria-hidden className="mr-2 size-7 shrink-0 max-md:size-11 pointer-coarse:size-11" />
  )

  return (
    <div
      className={cn(
        // `group`: the clock's edge shows on the row's hover (`PlannedTimeClock`).
        'group flex w-full rounded-md border text-sm transition-colors',
        twoLines ? 'items-start' : 'items-center',
        state === 'present' && 'border-success/40 bg-success/5',
        state === 'left' && 'border-dashed text-muted-foreground',
        state === 'absent' && 'border-border',
        unavailable ? 'opacity-50' : state === 'present' ? 'hover:bg-success/10' : 'hover:bg-muted'
      )}
    >
      <button
        type="button"
        onClick={onClick}
        disabled={unavailable}
        aria-pressed={state === 'present'}
        className={cn(
          'flex min-w-0 flex-1 gap-2.5 self-stretch rounded-md px-3 text-left',
          twoLines ? 'min-h-11 items-start py-2' : 'items-center py-2',
          // ring-inset: the focus ring must not grow the row's footprint — an outset ring made
          // the focused row sit 2px proud of its neighbours (field test 08.09.)
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
          unavailable && 'cursor-not-allowed'
        )}
      >
        {twoLines ? (
          <>
            {/* As high as the name's first line (text-base): the glyph sits on its middle. */}
            <span className="flex h-6 shrink-0 items-center">{glyph}</span>
            <span className="min-w-0 flex-1">
              <span className="block text-base break-words">
                <PersonName name={person.name} personnelId={person.id} kennung={person.kennung} display={name} />
              </span>
              {facts.length > 0 && (
                // Each fact an inline-block: a wrap falls between «seit 17:22» and
                // «zugewiesen: 14 · Talstrasse 25», not inside the Einsatz, unless one alone
                // is wider than the row.
                <span className="mt-0.5 block font-mono text-xs break-words text-muted-foreground">
                  {facts.map((fact, i) => (
                    <Fragment key={fact.kind}>
                      {i > 0 && ' '}
                      <span className={cn('inline-block max-w-full', factTone(fact))}>
                        {factText(fact)}
                        {i < facts.length - 1 && ' ·'}
                      </span>
                    </Fragment>
                  ))}
                </span>
              )}
              {again && (
                <span className="mt-0.5 flex items-center gap-1 text-xs font-medium text-foreground">
                  <LogIn className="size-3" aria-hidden />
                  {t('againTap')}
                </span>
              )}
            </span>
          </>
        ) : (
          <>
            {glyph}
            <span className="min-w-24 flex-1 truncate" title={name}>
              <PersonName name={person.name} personnelId={person.id} kennung={person.kennung} display={name} />
            </span>
            {assigned && (
              <span className="shrink-0 rounded-sm bg-warning/15 px-1.5 py-0.5 text-2xs font-medium text-warning-foreground">
                {factText(assigned)}
              </span>
            )}
            {earlier && (
              <span className="min-w-0 max-w-[40%] truncate font-mono text-xs text-muted-foreground" title={earlier.spans.join(' · ')}>
                {factText(earlier)}
              </span>
            )}
            {time && <span className={cn('shrink-0 font-mono text-xs', factTone(time))}>{factText(time)}</span>}
            {again && (
              <span className="flex shrink-0 items-center gap-1 text-xs font-medium text-foreground">
                <LogIn className="size-3.5" aria-hidden />
                {t('againClick')}
              </span>
            )}
          </>
        )}
      </button>
      {onTimes && person.checked_in_at && (
        <AttendanceTimesEditor person={person} name={name} onSave={onTimes} />
      )}
      {planCell}
    </div>
  )
}
