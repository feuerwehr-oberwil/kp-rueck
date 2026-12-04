'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { Forward } from 'lucide-react'
import { apiClient } from '@/lib/api-client'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { FormMessage } from '@/components/ui/form-message'
import { useFieldSave } from '@/components/kanban/field-save-status'
import { useEvent } from '@/lib/contexts/event-context'
import { useOperations, type Operation } from '@/lib/contexts/operations-context'
import { useIntlLocale } from '@/lib/date-locale'
import { formatTime } from '@/lib/format-time'
import { useKpFrontHandoff } from '@/lib/hooks/use-integrations'
import { getIncidentTypeLabel, incidentSubject } from '@/lib/incident-types'

/**
 * Whether the detail offers «An KP Front übergeben», and why it cannot send right now.
 *
 * `shown`: an editor, on a deployment where the hand-over is configured – or the demo, which
 * shows it switched off. `offReason`: the sentence the confirm puts above a disabled «An KP
 * Front senden» – the demo, an Übung, a deployment role that refuses it, or a card KP Front
 * already has. `null` = it sends.
 */
export function useKpFrontHandoffOffer(operation: Operation, canEdit: boolean): { shown: boolean; offReason: string | null } {
  const t = useTranslations('kanban.kpFront')
  const locale = useIntlLocale()
  const capability = useKpFrontHandoff()
  const { selectedEvent } = useEvent()
  const state = capability?.state
  const shown = canEdit && (state === 'ready' || state === 'demo' || state === 'blocked')
  const offReason = operation.kpFrontHandoffAt
    ? t('done', { time: formatTime(operation.kpFrontHandoffAt, locale) })
    : state === 'demo'
      ? t('offDemo')
      : state === 'blocked'
        ? t('offBlocked')
        : selectedEvent?.training_flag
          ? t('offTraining')
          : null
  return { shown, offReason }
}

/**
 * The confirm of «An KP Front übergeben» (owner pick 33 A, 04.12.2026): what KP Front gets –
 * the fields of the alarm payload both apps share, in full, so what the operator reads is what
 * goes – and what stays here. «An KP Front senden» waits for KP Front's answer; a refusal is
 * said under the list and the question stays open for a second try (KP Front makes one
 * Einsatz per reference, so a retry is safe). Opened by the detail's footer
 * (`OperationDetailActionBar`); with an `offReason` the list still shows and the send is
 * disabled, with the reason in words.
 *
 * The server sends the Meldung it has stored: while a Meldung edit is on its way the send
 * waits, and a Meldung that did not reach the server blocks it («Synchronisiert», lib/field-save.ts).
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
  const tPriority = useTranslations('incidents.priority')
  const locale = useIntlLocale()
  const { refreshOperations } = useOperations()
  const [error, setError] = useState<string | null>(null)
  const meldung = useFieldSave(operation.id, 'notes', operation.notes)
  const meldungSaving = meldung.entry?.status === 'pending' || meldung.entry?.status === 'saving'
  const blockedBy = offReason ?? (meldung.failed ? t('meldungUnsaved') : null)

  const send = async () => {
    setError(null)
    try {
      await apiClient.handOverToKpFront(operation.id)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      throw e
    }
    // The broadcast marks every board; this one does not wait for it.
    void refreshOperations()
  }

  const place = operation.location.trim()
  const title = operation.title?.trim() ?? ''
  const rows: Array<[label: string, value: string, extra?: string]> = [
    // An alarm's keyword line goes as KP Front's title; on a card made here it is the place.
    ...(title && title !== place ? [[t('titleRow'), title] as [string, string]] : []),
    [t('place'), place || '–', place && operation.coordinates ? `· ${t('withCoordinates')}` : undefined],
    [t('meldung'), meldung.value.trim() || '–'],
    [t('type'), getIncidentTypeLabel(operation.incidentType)],
    [t('priority'), tPriority(operation.priority)],
    [t('received'), formatTime(operation.dispatchTime, locale)],
    [t('reference'), t('referenceValue', { number: operation.number ?? '–' })],
  ]

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setError(null)
        onOpenChange(next)
      }}
      icon={<Forward className="size-5 text-muted-foreground" aria-hidden />}
      title={t('title')}
      subject={incidentSubject(operation)}
      description={t('description')}
      confirmText={t('confirm')}
      confirmIcon={<Forward aria-hidden />}
      confirmDisabled={blockedBy !== null || (meldungSaving ? 'waiting' : false)}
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
      <p className="text-sm text-muted-foreground">{t('staysHere')}</p>
      <FormMessage tone="advice">{blockedBy}</FormMessage>
      <FormMessage>{error}</FormMessage>
    </ConfirmDialog>
  )
}
