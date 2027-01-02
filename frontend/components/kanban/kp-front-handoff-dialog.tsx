'use client'

import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslations } from 'next-intl'
import { Forward } from 'lucide-react'
import { toast } from 'sonner'
import { apiClient } from '@/lib/api-client'
import type { ApiKpFrontHandoffResponse, ApiKpFrontPreview } from '@/lib/api/types'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { FormMessage } from '@/components/ui/form-message'
import { RetryNotice } from '@/components/ui/retry-notice'
import { useFieldSave } from '@/components/kanban/field-save-status'
import { useEvent } from '@/lib/contexts/event-context'
import { useOperations, type Operation } from '@/lib/contexts/operations-context'
import { useIntlLocale } from '@/lib/date-locale'
import { formatDateTime, formatTime } from '@/lib/format-time'
import { useKpFrontHandoff } from '@/lib/hooks/use-integrations'
import { incidentSubject } from '@/lib/incident-types'
import { queryKeys } from '@/lib/query/keys'
import { useReader } from '@/lib/query/reader'
import { failedRead } from '@/lib/query/failed-read'

/**
 * Whether the detail offers «An KP Front übergeben», and why it cannot send right now.
 *
 * `shown`: an editor, on a deployment where the hand-over is configured, the demo (which shows
 * it switched off) – and every Übung (mock pick 19 B): the pair rehearses the hand-over by radio
 * on a training laptop too, where KP Front is not set up. `offReason`: the sentence the confirm
 * puts above a disabled «An KP Front senden» – an Übung (in the demo too: its words replace «Im
 * Demo aus»), the demo, a deployment role that refuses it. `null` = it sends. A card KP Front
 * already has is the dialog's own call: its preview says whether a correction goes. Not shown while the
 * live link connects the card: KP Front has the Einsatz and follows it, and a send could open a second one.
 */
export function useKpFrontHandoffOffer(operation: Operation, canEdit: boolean): { shown: boolean; offReason: string | null } {
  const t = useTranslations('kanban.kpFront')
  const state = useKpFrontHandoff()?.state
  const training = !!useEvent().selectedEvent?.training_flag
  const connected = operation.kpFrontLink?.status === 'linked'
  const shown = canEdit && !connected && (training || state === 'ready' || state === 'demo' || state === 'blocked')
  const offReason = training
    ? t('offTraining')
    : state === 'demo'
      ? t('offDemo')
      : state === 'blocked'
        ? t('offBlocked')
        : null
  return { shown, offReason }
}

/** Handed over and nothing to send: what the confirm says instead. */
const DONE = {
  same: 'done',
  unknown: 'done',
  changed: 'doneChanged',
  unconfirmed: 'doneUnconfirmed',
  correction_unconfirmed: 'doneCorrectionUnconfirmed',
  radio: 'doneRadio',
} as const satisfies Record<NonNullable<ApiKpFrontPreview['sent']>, string>

/**
 * The confirm of «An KP Front übergeben» (owner pick 33 A, 04.12.2026): what KP Front gets and
 * what stays here. The list is the server's preview – the alarm itself, as it would go now, in
 * full – and the send carries the preview's fingerprint back: an Einsatz changed since (another
 * operator typed into the Meldung) is refused with `kp_front_changed`, and the list reads again
 * for a second look. What the operator reads is what goes.
 *
 * «An KP Front senden» waits for KP Front's answer; a refusal is said under the list and the
 * question stays open for a second try (KP Front makes one Einsatz per reference, so a retry is
 * safe). After a refusal the list is read anew before the send is offered again. When KP Front
 * had the Einsatz already (the answer to an earlier send was lost), it keeps THAT version – a
 * toast says so after the confirm closed. So does a card another desk handed over while this
 * confirm was open: nothing went, and the toast says when the earlier send was.
 *
 * After the hand-over the same action opens the correction (mock pick 23 A, kp-front #995) when
 * the address moved since the last send: «Korrektur an KP Front senden?» with the old address and
 * pin next to the new ones. KP Front offers them to its crew while the Einsatz is open there and
 * never confirms it, so the toast and the card say «gesendet, nicht bestätigt» and point to the
 * radio (owner, 22.12.2026). Anything else changed goes by radio – the confirm says so and sends
 * nothing. Opened by the detail's footer (`OperationDetailActionBar`); with an `offReason` the
 * list still shows and the send is disabled, with the reason in words. While a Meldung edit of
 * this tab is on its way the send waits and the list reads again once it landed; a Meldung that
 * did not reach the server blocks it («Synchronisiert», lib/field-save.ts).
 */
export function KpFrontHandoffDialog({
  operation,
  offReason,
  open,
  onOpenChange,
}: {
  operation: Operation
  offReason: string | null
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const t = useTranslations('kanban.kpFront')
  const locale = useIntlLocale()
  const reader = useReader()
  const queryClient = useQueryClient()
  const { refreshOperations } = useOperations()
  const [error, setError] = useState<string | null>(null)
  const meldung = useFieldSave(operation.id, 'notes', operation.notes)
  const meldungSaving = meldung.entry?.status === 'pending' || meldung.entry?.status === 'saving'
  // Off while a Meldung save is on its way: switched on again once it landed, the list reads
  // the stored Meldung anew (a stale entry refetches when its query is enabled again).
  // In an Übung on a system without KP Front: the list shows what would go, and says why not.
  const notSetUp = useKpFrontHandoff()?.state === 'off'
  const preview = useQuery({
    queryKey: queryKeys.kpFrontPreview.of(reader, operation.id),
    queryFn: () => apiClient.getKpFrontPreview(operation.id),
    enabled: open && !meldungSaving,
  })
  const shown = preview.data
  // The preview's own word on the hand-over: the board's card can still predate another desk's.
  const handedAt = shown?.handed_at ? formatTime(shown.handed_at, locale) : null
  const correction = !!shown?.correction
  // Handed over, and no address to correct: the rest goes by radio, nothing is sent.
  const done = handedAt !== null && !correction
    ? t(DONE[shown?.sent ?? 'same'], { time: handedAt })
    : null
  const blockedBy = offReason ?? done ?? (meldung.failed ? t('meldungUnsaved') : null)

  const send = async () => {
    if (!shown) return
    setError(null)
    let answer: ApiKpFrontHandoffResponse
    try {
      answer = await apiClient.handOverToKpFront(operation.id, shown.fingerprint)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      // Drop the list that was refused and read it anew – `kp_front_changed` shows the new
      // version; until it is in, nothing can be sent with the old fingerprint.
      void queryClient.resetQueries({ predicate: queryKeys.kpFrontPreview.byId(operation.id) })
      throw e
    }
    if (answer.corrected) toast.warning(t('corrected'))
    else if (answer.created === false) toast.warning(t('alreadyThere'))
    // Marked before this send (another desk was quicker): this version did not go.
    if (answer.created === null) {
      const at = answer.incident.kp_front_handoff_at
      toast.warning(at ? t('alreadySent', { time: formatTime(at, locale) }) : t('alreadySentUntimed'))
    }
    // The broadcast marks every board; this one does not wait for it.
    void refreshOperations()
  }

  const pin = (lat: number | null | undefined, lng: number | null | undefined) =>
    lat != null && lng != null ? `${lat.toFixed(5)}, ${lng.toFixed(5)}` : null
  const rows: Array<[label: string, value: string, extra?: string]> = []
  if (shown && correction && shown.previous) {
    // Old → new: what was sent last, what goes now. The Meldung for reference.
    const { alarm, previous } = shown
    rows.push([t('place'), `${previous.address ?? '–'} → ${alarm.address ?? '–'}`])
    const before = pin(previous.lat, previous.lng)
    const after = pin(alarm.lat, alarm.lng)
    if (before || after) rows.push([t('pin'), before === after ? (after ?? '–') : `${before ?? '–'} → ${after ?? '–'}`])
    rows.push([t('meldung'), alarm.text])
  } else if (shown) {
    const { alarm } = shown
    const place = alarm.address ?? ''
    // An alarm's keyword line goes as KP Front's title; on a card made here it is the place.
    if (alarm.title !== place) rows.push([t('titleRow'), alarm.title])
    rows.push(
      // The pair itself: two pins at the same address differ only here.
      [t('place'), place || '–', alarm.lat != null && alarm.lng != null ? `· ${alarm.lat.toFixed(5)}, ${alarm.lng.toFixed(5)}` : undefined],
      // With the reference back under it («Übergeben von KP Rück · Einsatz 14»).
      [t('meldung'), alarm.text],
      // KP Front's own words: its German label, its two priorities.
      [t('type'), alarm.type],
      // KP Front has no «Mittel»: say where the distinction disappears (kp-rueck-X8).
      [
        t('priority'),
        // The server's card, read with the payload: a stale local card could still say «Mittel».
        alarm.priority === 'HIGH' ? t('priorityHigh') : shown.source_priority === 'medium' ? t('priorityMediumToLow') : t('priorityLow'),
      ],
      // The alarm's time, or – for a card made here – its creation, labelled as such.
      [shown.alarm_time_known ? t('received') : t('receivedHere'), alarm.started_at ? formatDateTime(alarm.started_at, locale) : '–'],
    )
    // The alarm this Einsatz came from: KP Front answers with the Einsatz that has it already.
    if (alarm.upstream_source && alarm.upstream_id) {
      rows.push([t('alarm'), `${alarm.upstream_source === 'divera' ? 'Divera' : alarm.upstream_source} ${alarm.upstream_id}`])
    }
  }
  const fromAlarm = Boolean(shown?.alarm.upstream_source && shown.alarm.upstream_id)

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setError(null)
        onOpenChange(next)
      }}
      icon={<Forward className="size-5 text-muted-foreground" aria-hidden />}
      title={correction ? t('correctionTitle') : t('title')}
      subject={incidentSubject(operation)}
      description={
        correction
          ? t('correctionDescription')
          : fromAlarm
            ? t('descriptionAlarm')
            : t('description')
      }
      confirmText={correction ? t('correctionConfirm') : t('confirm')}
      confirmIcon={<Forward aria-hidden />}
      // A list that could not be read again (`isError`, even with an older one cached) offers
      // no send: the older one's fingerprint would only be refused.
      confirmDisabled={
        blockedBy !== null || (meldungSaving || preview.isFetching ? 'waiting' : !shown || preview.isError)
      }
      onConfirm={send}
    >
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 rounded-lg bg-muted/60 px-3 py-2.5 text-sm">
        {rows.map(([label, value, extra]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 max-h-40 overflow-y-auto whitespace-pre-line break-words">
              {value}
              {extra && <span className="text-muted-foreground"> {extra}</span>}
            </dd>
          </div>
        ))}
      </dl>
      {/* On an Einsatz it still has, KP Front looks only at the address and pin. */}
      <p className="text-sm text-muted-foreground">{t(correction ? 'staysHereCorrection' : 'staysHere')}</p>
      <FormMessage tone="advice">{blockedBy}</FormMessage>
      {notSetUp && <FormMessage tone="advice">{t('notSetUp')}</FormMessage>}
      <FormMessage>{error}</FormMessage>
      {failedRead(preview) && (
        <RetryNotice title={t('previewNotLoaded')} detail={preview.error?.message} onRetry={() => preview.refetch()} />
      )}
    </ConfirmDialog>
  )
}
