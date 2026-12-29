'use client'

import { useEffect } from 'react'
import { closeAlarmInbox, useAlarmInboxOpen } from '@/components/alarm-inbox/alarm-inbox-store'
import { AppPrompts } from '@/components/lazy-surfaces'
import { closeAuftragStop, useAuftragStopQuestion } from '@/lib/auftrag-stop-question'
import { useAuth } from '@/lib/contexts/auth-context'
import { useOperations } from '@/lib/contexts/operations-context'
import { dismissStatusConflict, useStatusConflict } from '@/lib/status-conflict'

/**
 * Mounts the lazy `AppPrompts` in the root layout and tells it which of them is asked for. The
 * prompts read that themselves once they are in; until then the loading window needs it, and a way
 * to cancel. Cancelling here changes nothing on the board.
 */
export function AppPromptsHost() {
  const { user, isAuthenticated, isViewer } = useAuth()
  const { vehicleNeedingDriver, clearVehicleNeedingDriver, resourceConflict, cancelResourceConflict } = useOperations()
  const auftragStop = useAuftragStopQuestion()
  const statusConflict = useStatusConflict()
  const inboxOpen = useAlarmInboxOpen() && isAuthenticated && !isViewer

  // Signed out: the next sign-in starts with the Alarmeingang closed.
  useEffect(() => {
    if (!user) closeAlarmInbox()
  }, [user])

  return (
    <AppPrompts
      asked={[
        [statusConflict, dismissStatusConflict],
        [resourceConflict, cancelResourceConflict],
        [auftragStop, closeAuftragStop],
        [vehicleNeedingDriver, clearVehicleNeedingDriver],
        [inboxOpen, closeAlarmInbox],
      ]}
    />
  )
}
