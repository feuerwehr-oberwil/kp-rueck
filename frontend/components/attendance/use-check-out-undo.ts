import { useTranslations } from 'next-intl'
import { toast } from 'sonner'

import { ApiError } from '@/lib/api/types'
import { apiClient, type ApiCheckInResponse } from '@/lib/api-client'
import { undoToast } from '@/lib/toast-undo'

/**
 * «{name} ausgecheckt» with «Rückgängig» – the toast after every check-out by the KP (person
 * popover, Appell). The undo is the same stint again: «anwesend seit» and the plan stay (backend
 * `resume`), but only this departure; a later check-in or check-out answers 409. Somebody else's
 * check-out (`changed` false) is not ours to take back: then the toast has no button.
 *
 * `onBack` gets the row after the undo, or nothing when the undo was refused: read it again.
 * `key`: one standing undo for a surface that checks many people out in a row.
 */
export function useCheckOutUndo(eventId: string | null) {
  const t = useTranslations('kanban.personPopover')
  const tAttendance = useTranslations('kanban.attendance')

  return (
    person: { id: string; name: string },
    result: ApiCheckInResponse,
    { onBack, key }: { onBack: (row?: ApiCheckInResponse) => void; key?: string },
  ) => {
    const { name } = person
    const resume = result.changed ? result.checked_out_at : null
    if (!resume || !eventId) {
      toast.success(t('checkedOut', { name }))
      return
    }
    undoToast(t('checkedOut', { name }), {
      key,
      onUndo: async () => {
        try {
          onBack(await apiClient.checkInPersonnelForEvent(person.id, eventId, { resume }))
        } catch (error) {
          const archived = ApiError.archivedReason(error)
          if (!archived && ApiError.isConflictError(error)) {
            toast.error(t('undoGone', { name }))
          } else {
            // Archived meanwhile is not «somebody changed it»: the server's sentence says so.
            if (!archived) console.error('Undo check-out failed:', error)
            toast.error(tAttendance('writeFailed'), { description: archived })
          }
          onBack()
        }
      },
    })
  }
}
