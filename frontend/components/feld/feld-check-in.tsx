'use client'

import { useCallback, useState } from 'react'
import { useTranslations } from 'next-intl'
import { Clock } from 'lucide-react'

import { PlannedTimePicker } from '@/components/attendance/planned-time'
import { Button } from '@/components/ui/button'
import { FormMessage } from '@/components/ui/form-message'
import { ShellLoader } from '@/components/ui/shell-loader'
import { toast } from 'sonner'
import { apiClient } from '@/lib/api-client'
import { ApiError } from '@/lib/api/types/common'
import { formatTime } from '@/lib/format-time'

/**
 * The check-in's writes for one person: «Ich bin da» and «Ich komme um …», folded back into the
 * page's list (`onCheckedIn`, `onPlannedFrom`). Called by the page, not by `FeldCheckIn`: the
 * busy flag must outlive the section, which unmounts with the list whenever a Schadenplatz opens.
 *
 *   const checkIn = useFeldCheckIn({ personnelId, token, onCheckedIn, onPlannedFrom })
 *   <FeldCheckIn checkIn={checkIn} planFrom={planFrom} planUntil={planUntil} />
 */
export function useFeldCheckIn({
  personnelId,
  token,
  onCheckedIn,
  onPlannedFrom,
}: {
  personnelId: string | undefined
  token: string | null
  onCheckedIn: () => void
  onPlannedFrom: (iso: string | null) => void
}) {
  const [attendanceBusy, setAttendanceBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  /** Say you are here. Only ever true: checking out from a phone in a vehicle would edit the
   *  roll call the KP is keeping. */
  const toggleAttendance = useCallback(async () => {
    if (!token || !personnelId || attendanceBusy) return
    setAttendanceBusy(true)
    setFailed(false)
    const next = true
    try {
      await apiClient.setFeldAttendance(personnelId, token, next)
      onCheckedIn()
    } catch (err) {
      // A refusal («als nicht verfügbar gemeldet») is a 409, which skips the transport's toast.
      if (ApiError.isConflictError(err)) toast.error(err.message)
      else {
        console.error('Attendance toggle failed:', err)
        setFailed(true)
      }
    } finally {
      setAttendanceBusy(false)
    }
  }, [token, personnelId, attendanceBusy, onCheckedIn])

  /** Writes «Ich komme um»; rejects, so the picker says it failed. */
  const saveFrom = useCallback(async (iso: string | null) => {
    if (!token || !personnelId) return
    await apiClient.setFeldAttendancePlan(personnelId, token, { planned_from: iso })
    onPlannedFrom(iso)
  }, [token, personnelId, onPlannedFrom])

  return { busy: attendanceBusy, failed, checkIn: toggleAttendance, saveFrom }
}

/**
 * «Noch nicht da»: the individual half of the roll call (decision 10) at the top of the /feld
 * list – «Ich bin da» and «Ich komme um …». The page shows it while the person is not checked
 * in, with the writes from its `useFeldCheckIn`.
 */
export function FeldCheckIn({
  checkIn,
  planFrom,
  planUntil,
}: {
  checkIn: ReturnType<typeof useFeldCheckIn>
  planFrom: string | null
  planUntil: string | null
}) {
  const t = useTranslations('feld')
  const tPlan = useTranslations('common.attendancePlan')

  /** «Ich komme um …»: one quiet button, the bottom sheet behind it. No «Ich bin da bis …» here
   *  (owner, 20.11.2026): somebody on /feld usually stays to the end, and the button only made
   *  them wonder whether they must answer it. The KP still sets «bis» in the Appell. */
  const fromTime = formatTime(planFrom)
  const fromButton = (
    <PlannedTimePicker
      kind="from"
      value={planFrom}
      other={planUntil}
      title={tPlan('selfFrom')}
      hint={tPlan('hintSelf')}
      fieldLabel={tPlan('selfFrom')}
      onSave={checkIn.saveFrom}
      trigger={
        <Button type="button" variant="outline" className="w-full">
          <Clock className="size-4" />
          {fromTime ? tPlan('selfFromSet', { time: fromTime }) : `${tPlan('selfFrom')} …`}
        </Button>
      }
    />
  )

  return (
    <section className="rounded-xl bg-secondary/60 p-4">
      <p className="mb-3 text-base font-semibold">{t('attendance.notHereTitle')}</p>
      <Button size="lg" className="w-full" onClick={() => void checkIn.checkIn()} disabled={checkIn.busy}>
        {checkIn.busy && <ShellLoader className="size-4" />}
        {t('attendance.checkIn')}
      </Button>
      <FormMessage className="mt-2">{checkIn.failed ? t('attendance.checkInFailed') : null}</FormMessage>
      <div className="mt-2">{fromButton}</div>
    </section>
  )
}
