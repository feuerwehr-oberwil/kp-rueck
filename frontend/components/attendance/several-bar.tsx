'use client'

/**
 * The bar of the Appell's select mode: one «Von» or one «Bis» for everybody who is ticked.
 *
 * «Von setzen» and «Bis setzen» open the time field of the single editor (`DateTimeField`) at
 * the bar. The time goes onto the LATEST stay of each person. Above «OK» it says how many people
 * get the time and who is left out, with the reason; what is possible is the single editor's
 * rule (`timeForSeveral`).
 *
 * The edit is made on the people as the page showed them when the field OPENED: the count, the
 * line above «OK» and the write all come from that snapshot, and its records are the guards of
 * the one request, so somebody who was changed meanwhile is left alone.
 * A «Bis» for somebody who is still bound is a check-out that keeps the assignment: the field
 * names them, and «OK» is the answer.
 */

import { useRef, useState, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'
import { X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { DateTimeField } from '@/components/ui/wheel-picker'
import type { ApiAttendanceTimes, ApiPersonnelListItem } from '@/lib/api-client'
import { timeForSeveral, type LeftOut } from '@/lib/attendance-times'
import { formatTime } from '@/lib/format-time'
import { daysBetween, pickedIso } from '@/lib/wheel-time'

type Person = ApiPersonnelListItem
type End = 'checked_in_at' | 'checked_out_at'

export function SeveralBar({
  people,
  held,
  busy,
  eventStart,
  eventEnd,
  onSet,
  onCancel,
}: {
  /** Everybody who is ticked, as the page shows them – also the ones a filter hides. */
  people: readonly Person[]
  /** What still binds a person («14 · Talstrasse 25»), by person. */
  held: ReadonlyMap<string, string>
  /** A write is on its way: the fields wait. */
  busy: boolean
  eventStart: string | null
  eventEnd: string | null
  /** The new stints per person, each made on `seen`. False: not taken, the field stays open. */
  onSet: (changes: { seen: Person; stints: ApiAttendanceTimes[] }[]) => boolean
  onCancel: () => void
}) {
  const t = useTranslations('kanban.attendance')
  const tCommon = useTranslations('kanban.common')
  const today = new Date()
  const days = daysBetween(eventStart ? new Date(eventStart) : today, today)
  // The people as shown when the field that is open now was opened.
  const [opened, setOpened] = useState(people)
  // The plan of the time on show, per field: «OK» takes exactly what the line above it said,
  // also when the clock moved on since.
  const onShow = useRef<Record<End, ReturnType<typeof timeForSeveral<Person>> | null>>({ checked_in_at: null, checked_out_at: null })
  const names = (list: readonly Person[]) => list.map((person) => person.name.trim() || tCommon('unknownResource')).join(', ')

  const why = (out: LeftOut<Person>): string => {
    if (!('stint' in out)) return t(`several.why.${out.why}`)
    if (out.why === 'earlier') return t('several.why.earlier', { from: formatTime(out.stint.checked_in_at), to: formatTime(out.stint.checked_out_at) })
    return out.why === 'left' ? t('several.why.left', { time: formatTime(out.stint.checked_out_at) }) : t('several.why.came', { time: formatTime(out.stint.checked_in_at) })
  }

  const field = (end: End, label: string, action: string) => {
    // «Von» opens on the Ereignisbeginn; its minute, confirmed, is that instant with its seconds.
    const preview = (at: Date | null): ReactNode => {
      onShow.current[end] = at && timeForSeveral(opened, end, pickedIso(at, end === 'checked_in_at' ? eventStart : null), Date.now(), eventEnd)
      const plan = onShow.current[end]
      if (!at || !plan) return null
      const { take, leftOut } = plan
      // One line per reason, the people it holds side by side.
      const reasons = new Map<string, Person[]>()
      for (const out of leftOut) reasons.set(why(out), [...(reasons.get(why(out)) ?? []), out.person])
      // A «Bis» ends the running stay of somebody who is still bound.
      const bound = end === 'checked_out_at' ? take.filter(({ seen }) => seen.checked_in && held.has(seen.id)).map(({ seen }) => seen) : []
      return (
        <div data-testid="several-preview" className="flex max-h-40 flex-col gap-1 overflow-y-auto text-sm" aria-live="polite">
          <p>{t('several.gets', { count: take.length, end: label, time: formatTime(at) })}</p>
          {[...reasons].map(([reason, left]) => (
            <p key={reason} className="text-muted-foreground">
              {t('several.leftOut')} <b className="font-medium text-foreground">{names(left)}</b> – {reason}.
            </p>
          ))}
          {bound.length > 0 && (
            <p className="text-warning-foreground">
              {t('several.assigned')} <b className="font-medium">{names(bound)}</b>
            </p>
          )}
        </div>
      )
    }
    return (
      <DateTimeField
        label={label}
        subject={t('several.barCount', { count: opened.length })}
        heading={t('several.heading', { end: label, count: opened.length })}
        value={null}
        // «Von» opens where most of the ticked people stand: the Ereignisbeginn.
        opensOn={end === 'checked_in_at' ? eventStart : null}
        days={days}
        onOpen={() => setOpened(people)}
        note={() => (onShow.current[end]?.take.length ? null : t('several.nobody'))}
        preview={preview}
        onCommit={() => onSet(onShow.current[end]?.take ?? [])}
        trigger={
          <Button type="button" variant="secondary" className="h-9 shrink-0 max-md:h-11" disabled={busy || people.length === 0}>
            {action}
          </Button>
        }
      />
    )
  }

  return (
    <div
      role="toolbar"
      aria-label={t('several.toggle')}
      data-testid="several-bar"
      className="flex items-center gap-2 rounded-lg bg-foreground px-3 py-2 text-sm text-background shadow-lg"
    >
      <span className="shrink-0 font-medium tabular-nums" aria-live="polite">
        <span className="md:hidden">{people.length}</span>
        <span className="max-md:hidden">{t('several.barCount', { count: people.length })}</span>
      </span>
      {field('checked_in_at', t('times.from'), t('several.setFrom'))}
      {field('checked_out_at', t('times.to'), t('several.setTo'))}
      <span className="min-w-0 flex-1" />
      {/* The phone has room for the two actions and a cross. */}
      <Button
        type="button"
        variant="ghost"
        className="h-9 shrink-0 text-background hover:bg-background/15 hover:text-background max-md:size-11 max-md:px-0"
        onClick={onCancel}
        aria-label={tCommon('cancel')}
      >
        <X className="size-4 md:hidden" aria-hidden />
        <span className="max-md:hidden">{tCommon('cancel')}</span>
      </Button>
    </div>
  )
}
