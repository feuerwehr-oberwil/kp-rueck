'use client'

/**
 * Every stretch of one person at the Ereignis – KP Front's «Zeitblöcke» sheet in Rück's parts.
 * Opened by the clock at the end of an Appell row.
 *
 * A card per stretch, oldest first, each with «Von» and «Bis» as time wheels. There is no save
 * button: a picked time is the change, shown at once and saved in the background by the Appell's
 * store; the page's ↶ takes it back.
 *
 * - The first «Von» offers «ab Beginn»: the Ereignisbeginn, where a tick in the Appell starts.
 * - «Bis» of the running stretch can be set while the person is here: that is a check-out at that
 *   time. Left open it reads «noch da», or the Ereignisende once the Ereignis has one.
 * - A closed last stretch offers «noch da» (the person is back in), a bin takes a stretch away,
 *   and «Wieder da» starts a new one for somebody who is not here.
 * - Under the stretches: the plan («geht um» for somebody here, «kommt um» for somebody not yet).
 *
 * A time the server would refuse (backwards, overlapping, in the future) is said in the wheel and
 * never sent.
 *
 * An edit is made on the record the sheet showed when its wheel OPENED (`seen`), and the Appell
 * sends that record as the guard: a wheel that stood open while somebody else changed the person
 * writes nothing. While the person's write is on its way (`busy`) the controls wait, and a wheel
 * whose time was not taken stays open.
 */

import { useRef } from 'react'
import { useTranslations } from 'next-intl'
import { Plus, Trash2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { useMinuteTick } from '@/components/ui/incident-time'
import { ResponsiveDialog, ResponsiveDialogBody } from '@/components/ui/responsive-dialog'
import { DateTimeField } from '@/components/ui/wheel-picker'
import type { ApiAttendancePlan, ApiAttendanceTimes, ApiPersonnelListItem } from '@/lib/api-client'
import { alignMinutes, attendanceTimes, timesProblem } from '@/lib/attendance-times'
import { formatDuration } from '@/lib/duration'
import { formatTime } from '@/lib/format-time'
import { daysBetween } from '@/lib/wheel-time'

const sameInstant = (a: string | null, b: string | null) => !!a && !!b && new Date(a).getTime() === new Date(b).getTime()

export function StintsSheet({
  person,
  busy,
  eventStart,
  eventEnd,
  onOpenChange,
  onStints,
  onPlan,
  onCheckIn,
}: {
  /** Whose stretches; null closes the sheet. The Appell hands in the row as it shows it. */
  person: ApiPersonnelListItem | null
  /** The person's write is on its way: nothing here takes a tap. */
  busy: boolean
  /** The Ereignisbeginn and, once it has one, the Ereignisende (ISO). */
  eventStart: string | null
  eventEnd: string | null
  onOpenChange: (open: boolean) => void
  /** The stints after a change to `seen`, the person as shown when the edit opened. False: not taken. */
  onStints: (seen: ApiPersonnelListItem, stints: ApiAttendanceTimes[]) => boolean
  onPlan: (seen: ApiPersonnelListItem, plan: ApiAttendancePlan) => boolean
  /** «Wieder da» / a first arrival: the same step as a tick on the row. */
  onCheckIn: (seen: ApiPersonnelListItem) => void
}) {
  const t = useTranslations('kanban.attendance')
  const tCommon = useTranslations('kanban.common')
  const tPlan = useTranslations('common.attendancePlan')
  // The durations and the day wheels follow the clock.
  useMinuteTick()
  const now = Date.now()
  const today = new Date(now)
  // The day wheel: the days of the Ereignis, and for a plan today and tomorrow.
  const days = daysBetween(eventStart ? new Date(eventStart) : today, today)
  const planDays = daysBetween(today, new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1))
  // The person as shown when the wheel that is open now was opened.
  const opened = useRef(person)

  if (!person) return null
  const capture = () => {
    opened.current = person
  }
  const name = person.name.trim() || tCommon('unknownResource')
  const stints = attendanceTimes(person)
  const present = person.checked_in
  // The hours as the report counts them: at an Ereignis that has ended, none after its end.
  const limit = eventEnd ? new Date(eventEnd).getTime() : Infinity
  const spanOf = (stint: ApiAttendanceTimes) =>
    Math.max(0, Math.min(new Date(stint.checked_out_at ?? eventEnd ?? now).getTime(), limit) - new Date(stint.checked_in_at).getTime())
  const total = stints.reduce((sum, stint) => sum + spanOf(stint), 0)

  const withTime = (index: number, end: 'checked_in_at' | 'checked_out_at', iso: string | null) =>
    alignMinutes(attendanceTimes(opened.current ?? person).map((stint, i) => (i === index ? { ...stint, [end]: iso } : stint)))
  /** What the wheel says about a time before it takes it. */
  const problemOf = (candidate: ApiAttendanceTimes[]) => {
    const problem = timesProblem(candidate, Date.now(), eventEnd)
    return problem ? t(`times.${problem}`) : null
  }
  const commit = (candidate: ApiAttendanceTimes[]) =>
    !timesProblem(candidate, Date.now(), eventEnd) && onStints(opened.current ?? person, candidate)

  const planKind = present ? 'until' : stints.length === 0 ? 'from' : null
  const planKey = planKind === 'until' ? 'planned_until' : 'planned_from'
  const planValue = planKind ? (person[planKey] ?? null) : null

  return (
    <ResponsiveDialog
      open
      onOpenChange={onOpenChange}
      title={name}
      description={stints.length > 0 ? t('sheet.total', { duration: formatDuration(total) }) : t('sheet.never')}
      size="md"
    >
      <ResponsiveDialogBody>
        {/* The gap lives on a box of its own: the phone sheet's body is not a flex column. */}
        <div className="flex flex-col gap-3">
        {stints.map((stint, index) => {
          const first = index === 0
          const last = index === stints.length - 1
          const open = stint.checked_out_at === null
          const fromStart = first && sameInstant(stint.checked_in_at, eventStart)
          const removeLabel = t('sheet.remove', { from: formatTime(stint.checked_in_at) || '–', to: formatTime(stint.checked_out_at) || t('sheet.stillHere') })
          const subject = `${name}, ${t('sheet.stint', { number: index + 1 })}`
          return (
            // Stretches have no id; their place in the record is their identity.
            <section key={index} data-stint={index} className="rounded-md border p-3">
              <div className="flex items-center gap-2">
                <h3 className="min-w-0 flex-1 truncate text-sm font-medium">{t('sheet.stint', { number: index + 1 })}</h3>
                <span className="font-mono text-xs tabular-nums text-muted-foreground">{formatDuration(spanOf(stint))}</span>
                <button
                  type="button"
                  onClick={() => onStints(person, stints.filter((_, i) => i !== index))}
                  disabled={busy}
                  aria-label={removeLabel}
                  title={removeLabel}
                  className="inline-flex size-8 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:size-11 pointer-coarse:size-11"
                >
                  <Trash2 className="size-4" aria-hidden />
                </button>
              </div>
              <div className="mt-2 flex gap-2">
                <DateTimeField
                  label={t('times.from')}
                  subject={subject}
                  value={stint.checked_in_at}
                  days={days}
                  token={fromStart ? { label: t('sheet.fromStart'), value: formatTime(stint.checked_in_at) } : undefined}
                  shortcut={
                    first && eventStart
                      ? {
                          label: t('sheet.fromStart'),
                          value: formatTime(eventStart),
                          active: fromStart,
                          onPick: () => commit(withTime(index, 'checked_in_at', eventStart)),
                        }
                      : undefined
                  }
                  note={(at) => problemOf(withTime(index, 'checked_in_at', at.toISOString()))}
                  onCommit={(iso) => commit(withTime(index, 'checked_in_at', iso))}
                  onOpen={capture}
                  disabled={busy}
                />
                <DateTimeField
                  label={t('times.to')}
                  subject={subject}
                  value={stint.checked_out_at ?? null}
                  days={days}
                  token={
                    open
                      ? eventEnd
                        ? { label: t('sheet.eventEnd'), value: formatTime(eventEnd) }
                        : { label: t('sheet.stillHere') }
                      : undefined
                  }
                  clear={
                    last
                      ? { label: t('sheet.stillHere'), active: open, onPick: () => commit(withTime(index, 'checked_out_at', null)) }
                      : undefined
                  }
                  note={(at) => problemOf(withTime(index, 'checked_out_at', at.toISOString()))}
                  onCommit={(iso) => commit(withTime(index, 'checked_out_at', iso))}
                  onOpen={capture}
                  disabled={busy}
                />
              </div>
            </section>
          )
        })}

        {!present && person.status !== 'unavailable' && (
          <Button type="button" variant="outline" className="h-11 justify-start gap-2" disabled={busy} onClick={() => onCheckIn(person)}>
            <Plus className="size-4" aria-hidden />
            {stints.length === 0 && eventStart ? t('sheet.firstStint', { time: formatTime(eventStart) }) : t('sheet.addStint')}
          </Button>
        )}

        {planKind && (
          <section className="rounded-md border p-3">
            <h3 className="text-sm font-medium">{t('sheet.plan')}</h3>
            <p className="mt-0.5 text-xs text-muted-foreground">{tPlan('hintKp')}</p>
            <div className="mt-2 flex">
              <DateTimeField
                label={tPlan(planKind === 'until' ? 'fieldUntil' : 'fieldFrom')}
                subject={name}
                value={planValue}
                opensOn={new Date(now + 3_600_000).toISOString()}
                days={planDays}
                token={planValue ? undefined : { label: t('sheet.noPlan') }}
                clear={{ label: t('sheet.noPlan'), active: !planValue, onPick: () => onPlan(opened.current ?? person, { [planKey]: null }) }}
                note={(at) => (at.getTime() < Date.now() ? t('sheet.planPast') : null)}
                onCommit={(iso) => onPlan(opened.current ?? person, { [planKey]: iso })}
                onOpen={capture}
                disabled={busy}
              />
            </div>
          </section>
        )}
        </div>
      </ResponsiveDialogBody>
    </ResponsiveDialog>
  )
}
