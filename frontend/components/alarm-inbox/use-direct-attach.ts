'use client'

import { useCallback, useState } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { unmutedToast } from '@/lib/toast-lifetime'
import { undoToast } from '@/lib/toast-undo'
import { apiClient, ApiError, type ApiDiveraEmergency, type ApiIncident } from '@/lib/api-client'
import { useEvent } from '@/lib/contexts/event-context'

/**
 * «Anhängen» without a dialog: an alarm goes straight onto the Ereignis this window shows, and
 * the toast offers «Rückgängig». An alarm on another Ereignis goes on too: that one keeps its
 * card, and «Rückgängig» puts the alarm into the Alarmeingang, not back.
 *
 * The dialog (`openDialog`) still asks wherever there is something to decide:
 * - no open Ereignis in this window;
 * - a real alarm into a training Ereignis, or a training alarm into a real one;
 * - the alarm may be the same Schadenplatz as an open card – or that could not be checked.
 *
 * «Rückgängig» is a write of its own (`detach`): the server takes the alarm back only while
 * the card it made is untouched, and says so otherwise. `busyId` is the alarm on its way.
 */
export function useDirectAttach({
  openDialog,
  onChanged,
}: {
  openDialog: (alarms: readonly ApiDiveraEmergency[]) => void
  /** The pool changed – reload it. */
  onChanged: () => void
}) {
  const t = useTranslations('divera.pool')
  const { selectedEvent } = useEvent()
  const [busyId, setBusyId] = useState<string | null>(null)

  const undo = useCallback(
    async (alarmId: string, incidentId: string, eventId: string) => {
      try {
        await apiClient.detachEmergency(alarmId, incidentId, eventId)
        unmutedToast(t('detached'))
      } catch (error) {
        // A refusal carries the server's sentence («inzwischen bearbeitet»).
        toast.error(t('detachRefused'), {
          description: error instanceof ApiError && ApiError.isConflictError(error) ? error.message : t('detachRefusedFallback'),
        })
      }
      onChanged()
    },
    [t, onChanged],
  )

  const announce = useCallback(
    (alarmId: string, eventName: string, { incident, created }: { incident: ApiIncident; created: boolean }) => {
      const title = t('attachedTo', { event: eventName })
      const description = incident.number != null ? t('attachedToNumber', { number: incident.number }) : undefined
      // The undo removes the card: only the one this attach made.
      if (created) undoToast(title, { description, onUndo: () => undo(alarmId, incident.id, incident.event_id) })
      else unmutedToast(title, { description })
    },
    [t, undo],
  )

  const attach = useCallback(
    async (alarm: ApiDiveraEmergency) => {
      const event = selectedEvent
      const plain =
        !!event && !event.archived_at && !!alarm.is_training === event.training_flag
      if (!plain || busyId) {
        if (!busyId) openDialog([alarm])
        return
      }
      setBusyId(alarm.id)
      try {
        const { candidates } = await apiClient.getDuplicateCandidates({
          eventId: event.id,
          lat: alarm.latitude ? Number(alarm.latitude) : null,
          lng: alarm.longitude ? Number(alarm.longitude) : null,
          address: alarm.address,
        })
        if (candidates.length > 0) {
          openDialog([alarm])
          return
        }
      } catch {
        // Could not ask: let the dialog ask, it shows what it finds.
        openDialog([alarm])
        return
      } finally {
        setBusyId(null)
      }

      setBusyId(alarm.id)
      try {
        const result = await apiClient.attachEmergencyToEvent(alarm.id, event.id)
        announce(alarm.id, event.name, result)
        onChanged()
      } catch (error) {
        console.error('Failed to attach emergency:', error)
        toast.error(t('errorTitle'), { description: t('attachError') })
      } finally {
        setBusyId(null)
      }
    },
    [selectedEvent, busyId, openDialog, onChanged, t, announce],
  )

  return { attach, announce, busyId }
}
