'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { DetailField } from '@/components/kanban/detail-field'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { fieldMessageProps, focusFirstBlockingField } from '@/components/ui/form-message'
import { Input } from '@/components/ui/input'
import { ShellLoader } from '@/components/ui/shell-loader'
import { UnsavedChangesDialog } from '@/components/ui/unsaved-changes-dialog'
import { useEvent } from '@/lib/contexts/event-context'
import { useUnsavedChangesWarning } from '@/lib/hooks/use-unsaved-changes-warning'
import type { Event } from '@/lib/types/incidents'

/**
 * «Umbenennen» of one Ereignis, running or archived. Mount it while the dialog is open: the field
 * starts with the name of that moment. A failed save keeps the dialog and the typed name.
 */
export function RenameEventDialog({ event, onClose }: { event: Event; onClose: () => void }) {
  const t = useTranslations('events')
  const { updateEvent } = useEvent()
  const [name, setName] = useState(event.name)
  const [isSaving, setIsSaving] = useState(false)
  const typed = name.trim()
  const guard = useUnsavedChangesWarning({
    isDirty: !isSaving && typed !== '' && typed !== event.name,
    isOpen: true,
    onClose,
  })

  const save = async () => {
    if (isSaving) return
    if (!typed) {
      focusFirstBlockingField(['rename-event-name'])
      return
    }
    if (typed === event.name) {
      onClose()
      return
    }
    setIsSaving(true)
    try {
      await updateEvent(event.id, { name: typed })
      onClose()
    } catch (error) {
      toast.error(t('renameDialog.failed'), {
        description: error instanceof Error ? error.message : undefined,
      })
      setIsSaving(false)
    }
  }

  return (
    <>
      <Dialog open onOpenChange={(open) => { if (!isSaving) guard.handleOpenChange(open) }}>
        <DialogContent size="md" aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>{t('renameDialog.title')}</DialogTitle>
          </DialogHeader>
          <div className="py-2">
            <DetailField
              label={t('createDialog.nameLabel')}
              htmlFor="rename-event-name"
              required
              error={typed ? undefined : t('renameDialog.nameRequired')}
            >
              <Input
                id="rename-event-name"
                value={name}
                maxLength={255}
                readOnly={isSaving}
                autoFocus
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void save()
                }}
                {...fieldMessageProps('rename-event-name', typed ? null : 'error')}
              />
            </DetailField>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={guard.requestClose} disabled={isSaving}>
              {t('createDialog.cancel')}
            </Button>
            <Button onClick={() => void save()} disabled={isSaving}>
              {isSaving && <ShellLoader className="size-4" />}
              {t('renameDialog.save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <UnsavedChangesDialog {...guard.dialogProps} />
    </>
  )
}
