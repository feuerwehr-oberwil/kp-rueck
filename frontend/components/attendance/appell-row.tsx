'use client'

import { Fragment, memo, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'
import { Check, CheckCircle2, Circle, Clock, CloudOff, LogIn, LogOut } from 'lucide-react'

import { ShellLoader } from '@/components/ui/shell-loader'

import { PersonName } from '@/components/person-name'
import { useMinuteTick } from '@/components/ui/incident-time'
import type { ApiPersonnelListItem } from '@/lib/api-client'
import { attendanceFacts, attendanceState, type AttendanceFact } from '@/lib/attendance'
import { formatDuration } from '@/lib/duration'
import { leavesSoon, minutesUntil } from '@/lib/planned-times'
import { cn } from '@/lib/utils'

/**
 * One person in the Appell. Two targets: the row cycles the state (`nicht anwesend → anwesend →
 * gegangen → anwesend`, a click on «gegangen» is a return), the clock at its end opens every
 * stretch of the person (`StintsSheet`). The glyph on the left says the state, the mono line what
 * the times are (`attendanceFacts`).
 *
 * `twoLines` is the phone: line 1 the full name (wraps, never truncates), line 2 the facts. The
 * desk row keeps one line, with «zugewiesen» as a chip before the time.
 *
 * Memoised on primitive props and the person's own object: a tap renders the tapped row and no
 * other (`appell-view.test.tsx` pins it). So `onCycle` and `onTimes` must keep their identity; `onCycle` gets
 * the person as this row shows them, the record the tap is made on.
 *
 * `ticked` is the select mode (null: off): the row has a box, and its click ticks the person
 * for «Von setzen» / «Bis setzen» – it checks nobody in or out. The page hands in another
 * `onCycle` for it.
 *
 * `busy`: the person's write is on its way. The row says so and takes no tap until it settled –
 * one write per person at a time.
 */
export const AppellRow = memo(function AppellRow({
  person,
  assignedAt,
  twoLines,
  busy,
  unsynced,
  ticked = null,
  onCycle,
  onTimes,
}: {
  person: ApiPersonnelListItem
  /** What still binds the person («14 · Talstrasse 25»), or null. */
  assignedAt: string | null
  twoLines: boolean
  busy: boolean
  /** The last change to this person got no answer from the server: it is not saved. */
  unsynced: boolean
  /** Select mode: whether the person is ticked. Null: the mode is off. */
  ticked?: boolean | null
  onCycle: (person: ApiPersonnelListItem) => void
  onTimes: (personId: string) => void
}) {
  const t = useTranslations('kanban.attendance')
  const tCommon = useTranslations('kanban.common')
  const tPlan = useTranslations('common.attendancePlan')
  // «in 29'» counts down on the shared minute timer.
  useMinuteTick()
  const now = Date.now()
  const state = attendanceState(person)
  const unavailable = person.status === 'unavailable'
  const facts = attendanceFacts(person, state === 'present' ? assignedAt : null)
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
        return fact.spans.join(' · ')
      case 'stay': {
        // Leaving within the hour: amber on the until part, with the time left.
        if (!leavesSoon(person.planned_until, now)) {
          return fact.from ? `${fact.from} – ${fact.until}` : tPlan('rowUntil', { time: fact.until })
        }
        const left = minutesUntil(person.planned_until, now) ?? 0
        const soon = (
          <span className="rounded-sm bg-warning/15 px-1 text-warning-foreground">
            {left > 0 ? tPlan('rowSoon', { time: fact.until, duration: formatDuration(left * 60_000) }) : tPlan('rowPast', { time: fact.until })}
          </span>
        )
        return fact.from ? (
          <>
            {fact.from} – {soon}
          </>
        ) : (
          soon
        )
      }
    }
  }
  // A plan is a fact the operator set: ink. Everything else the line says is a record: muted.
  const factTone = (fact: AttendanceFact) => (fact.kind === 'stay' || fact.kind === 'from' ? 'text-foreground' : 'text-muted-foreground')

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
  const selecting = ticked !== null
  const again = state === 'left' && !unavailable && !selecting
  const box = selecting && (
    <span
      data-ticked={ticked || undefined}
      className={cn(
        'flex size-4 shrink-0 items-center justify-center rounded-[4px] border',
        ticked ? 'border-sel-edge bg-sel-wash text-sel-foreground' : 'border-input bg-background',
      )}
    >
      {ticked && <Check className="size-3" strokeWidth={3} aria-hidden />}
    </span>
  )
  const notSaved = busy ? (
    <span data-saving className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
      <ShellLoader />
      {t('savingRow')}
    </span>
  ) : (
    unsynced && (
      <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-warning-foreground">
        <CloudOff className="size-3.5" aria-hidden />
        {t('unsyncedRow')}
      </span>
    )
  )
  const timesLabel = t('timesOf', { name })

  return (
    <div
      data-person={person.id}
      data-state={state}
      data-unavailable={unavailable || undefined}
      className={cn(
        'flex w-full rounded-md border text-sm transition-colors',
        twoLines ? 'items-start' : 'items-center',
        state === 'present' && 'border-success/40 bg-success/5',
        state === 'left' && 'border-dashed text-muted-foreground',
        state === 'absent' && 'border-border',
        unavailable ? 'opacity-50' : state === 'present' ? 'hover:bg-success/10' : 'hover:bg-muted',
      )}
    >
      <button
        type="button"
        onClick={() => onCycle(person)}
        disabled={unavailable || busy}
        aria-pressed={selecting ? ticked : state === 'present'}
        className={cn(
          'flex min-w-0 flex-1 gap-2.5 self-stretch rounded-md px-3 text-left',
          twoLines ? 'min-h-11 items-start py-2' : 'items-center py-2',
          // Inset: an outset ring makes the focused row sit proud of its neighbours.
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
          unavailable && 'cursor-not-allowed',
        )}
      >
        {twoLines ? (
          <>
            {/* As high as the name's first line (text-base): the glyph sits on its middle. */}
            <span className="flex h-6 shrink-0 items-center gap-2.5">
              {box}
              {glyph}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-base break-words">
                <PersonName name={person.name} personnelId={person.id} kennung={person.kennung} display={name} />
              </span>
              {facts.length > 0 && (
                // Each fact an inline-block: a wrap falls between two facts, not inside one.
                <span className="mt-0.5 block font-mono text-xs break-words text-muted-foreground">
                  {facts.map((fact, i) => (
                    <Fragment key={fact.kind}>
                      {i > 0 && ' '}
                      <span className={cn('inline-block max-w-full', factTone(fact))}>
                        {factText(fact)}
                        {i < facts.length - 1 && ' ·'}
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
              {notSaved && <span className="mt-0.5 block">{notSaved}</span>}
            </span>
          </>
        ) : (
          <>
            {box}
            {glyph}
            <span className="min-w-24 flex-1 truncate" title={name}>
              <PersonName name={person.name} personnelId={person.id} kennung={person.kennung} display={name} />
            </span>
            {notSaved}
            {assigned && (
              <span
                className="shrink-0 rounded-sm bg-warning/15 px-1.5 py-0.5 text-2xs font-medium text-warning-foreground"
                title={assignedAt ?? undefined}
              >
                {factText(assigned)}
              </span>
            )}
            {earlier && (
              <span className="min-w-0 max-w-[40%] truncate font-mono text-xs text-muted-foreground" title={earlier.spans.join(' · ')}>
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
      {!unavailable && (
        <button
          type="button"
          onClick={() => onTimes(person.id)}
          disabled={busy}
          aria-label={timesLabel}
          title={timesLabel}
          className={cn(
            'mr-2 inline-flex size-8 shrink-0 items-center justify-center self-center rounded-sm border bg-card text-muted-foreground transition-colors',
            'max-md:size-11 pointer-coarse:size-11',
            'hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          )}
        >
          <Clock className="size-4" aria-hidden />
        </button>
      )}
    </div>
  )
})
