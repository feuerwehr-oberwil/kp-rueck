'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { Binoculars } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { FormMessage } from '@/components/ui/form-message'
import { PickerDialog } from '@/components/ui/picker-dialog'
import { ShellLoader } from '@/components/ui/shell-loader'
import { markAsReko, REKO_PICK_MESSAGE_ID, useRekoCandidatePicker } from '@/components/incidents/assign-reko-dialog'
import { useOperations } from '@/lib/contexts/operations-context'

/**
 * The «Reko-Personen wählen» picker behind the checklist row of the same name.
 *
 * Mounted by the page, not by the checklist: the checklist lives in a footer sheet,
 * and a modal opened from inside one is unmounted the moment the sheet closes
 * under it (same reason the Divera confirmation is page-owned).
 *
 * Marks people via the SAME call every other surface uses
 * (`assignSpecialFunction(…, 'reko')` — the context menu, the map's Reko-Editor,
 * the assign dialog), so the checklist's auto-tick sees it on the next poll.
 * Stays open after each mark: a station usually names two or three Reko at
 * once, and a marked person drops out of the candidate list by itself. The
 * pickers' shape (ENT-10 A): tick a person tile, «Person als Reko markieren».
 */
export function RekoPickerDialog({
  open,
  onOpenChange,
  eventId,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  eventId: string | null
}) {
  const t = useTranslations('checklist.rekoPicker')
  const tAssign = useTranslations('incidents.assignReko')
  const tPick = useTranslations('common.personPick')
  const { personnel, operations, refreshOperations } = useOperations()
  const [marking, setMarking] = useState(false)
  const [pickMessage, setPickMessage] = useState<string | null>(null)
  const mark = useRekoCandidatePicker({ personnel, operations, disabled: marking })

  const handleMark = async () => {
    const person = mark.chosen
    if (!person) {
      setPickMessage(tPick('noneChosen'))
      return
    }
    if (!eventId) return
    setPickMessage(null)
    setMarking(true)
    try {
      await markAsReko(eventId, person)
      toast.success(t('marked', { name: person.name }))
      await refreshOperations()
      mark.reset()
    } catch (error) {
      console.error('Failed to mark Reko personnel:', error)
      toast.error(t('failed'))
    } finally {
      setMarking(false)
    }
  }

  return (
    <PickerDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('title')}
      description={t('description')}
      radioGroupLabel={t('title')}
      toolbar={
        <>
          {mark.searchField}
          <FormMessage id={REKO_PICK_MESSAGE_ID}>{pickMessage}</FormMessage>
        </>
      }
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('done')}
          </Button>
          <Button onClick={() => void handleMark()} disabled={marking}>
            {marking ? <ShellLoader className="size-4" /> : <Binoculars className="size-4" />}
            {tAssign('markExisting')}
          </Button>
        </>
      }
    >
      {mark.list}
    </PickerDialog>
  )
}