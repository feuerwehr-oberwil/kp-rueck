'use client'

/**
 * The Appell row's pencil: corrects when somebody came and went («Von» / «Bis»), every stint of
 * the evening. Times only – checking in and out stays the row's own click, so somebody who is
 * still here has no «Bis» for the current stint.
 *
 * Date and time, not a bare clock: an Ereignis runs over midnight and over days, and a typed
 * «06:30» at 19:00 has two readings.
 */

import { useId, useState } from 'react'
import { useTranslations } from 'next-intl'
import { Pencil } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { FormMessage, fieldMessageProps, formMessageId } from '@/components/ui/form-message'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ShellLoader } from '@/components/ui/shell-loader'
import { PickerForm, PickerShell } from '@/components/attendance/planned-time'
import type { ApiAttendanceTimes, ApiPersonnelListItem } from '@/lib/api-client'
import { alignMinutes, attendanceTimes, fromLocalInput, timesProblem, toLocalInput } from '@/lib/attendance-times'

export function AttendanceTimesEditor({
  person,
  name,
  onSave,
}: {
  person: ApiPersonnelListItem
  name: string
  /** Writes the corrected stints over the `expected` ones and says a failure itself. True closes the editor. */
  onSave: (expected: ApiAttendanceTimes[], stints: ApiAttendanceTimes[]) => Promise<boolean>
}) {
  const t = useTranslations('kanban.attendance.times')
  const [open, setOpen] = useState(false)
  const label = t('edit')
  return (
    <PickerShell
      open={open}
      onOpenChange={setOpen}
      title={t('title', { name })}
      hint={t(person.checked_in ? 'hintHere' : 'hint')}
      trigger={
        <button
          type="button"
          aria-label={label}
          title={label}
          className="inline-flex size-7 shrink-0 items-center justify-center self-center rounded-sm border border-transparent text-muted-foreground transition-colors group-hover:border-border group-hover:bg-background hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:size-11 pointer-coarse:size-11"
        >
          <Pencil className="size-3.5" aria-hidden />
        </button>
      }
    >
      {(inSheet) => <TimesForm person={person} inSheet={inSheet} onSave={onSave} onDone={() => setOpen(false)} />}
    </PickerShell>
  )
}

function TimesForm({
  person,
  inSheet,
  onSave,
  onDone,
}: {
  person: ApiPersonnelListItem
  inSheet: boolean
  onSave: (expected: ApiAttendanceTimes[], stints: ApiAttendanceTimes[]) => Promise<boolean>
  onDone: () => void
}) {
  const t = useTranslations('kanban.attendance.times')
  const tPlan = useTranslations('common.attendancePlan')
  const id = useId()
  // As the editor opened: a tick from elsewhere must not change what the save compares against.
  const [shown] = useState(() => attendanceTimes(person))
  const [draft, setDraft] = useState(shown)
  const [problem, setProblem] = useState<ReturnType<typeof timesProblem>>(null)
  const [busy, setBusy] = useState(false)

  const change = (index: number, key: keyof ApiAttendanceTimes, value: string) => {
    setProblem(null)
    setDraft((rows) => rows.map((row, i) => (i === index ? { ...row, [key]: fromLocalInput(value, shown[i][key]) } : row)))
  }

  const submit = async () => {
    const stints = alignMinutes(draft)
    const found = timesProblem(stints, Date.now())
    setProblem(found)
    if (found) return
    setBusy(true)
    const saved = await onSave(shown, stints)
    setBusy(false)
    if (saved) onDone()
  }

  const field = (index: number, key: 'checked_in_at' | 'checked_out_at') => {
    const fieldId = `${id}-${index}-${key}`
    return (
      <div className="grid grid-cols-[2.5rem_1fr] items-center gap-2">
        <Label htmlFor={fieldId}>{t(key === 'checked_in_at' ? 'from' : 'to')}</Label>
        <Input
          id={fieldId}
          type="datetime-local"
          value={toLocalInput(draft[index][key])}
          onChange={(e) => change(index, key, e.target.value)}
          className="min-w-0 font-mono text-base"
          {...fieldMessageProps(id, problem ? 'error' : null)}
        />
      </div>
    )
  }

  return (
    <PickerForm
      inSheet={inSheet}
      onSubmit={() => void submit()}
      fields={
        <>
          {/* Many stints scroll here, in the popover and the sheet alike; the padding keeps the focus ring. */}
          <div className="-m-1 flex max-h-[50dvh] flex-col gap-4 overflow-y-auto p-1">
            {shown.map((stint, index) => (
              <div key={stint.checked_in_at} className="flex flex-col gap-2">
                {field(index, 'checked_in_at')}
                {stint.checked_out_at && field(index, 'checked_out_at')}
              </div>
            ))}
          </div>
          <FormMessage id={formMessageId(id)} className="mt-1.5">{problem && t(problem)}</FormMessage>
        </>
      }
      answers={
        <Button type="submit" size={inSheet ? 'lg' : 'sm'} disabled={busy} className={inSheet ? 'flex-1' : undefined}>
          {busy && <ShellLoader />}
          {tPlan('save')}
        </Button>
      }
    />
  )
}
