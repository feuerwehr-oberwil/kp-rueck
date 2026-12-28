import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { DeleteConfirmDialog } from '@/components/ui/delete-confirm-dialog'
import { useIntlLocale } from '@/lib/date-locale'
import { formatTime } from '@/lib/format-time'
import { DraftSummary } from './draft-summary'
import type { OldNote } from './old-notes'

const SHOWN_CHARS = 140

/** The start of a long note, cut between two words. */
function startOf(text: string): string {
  if (text.length <= SHOWN_CHARS) return text
  return `${text.slice(0, SHOWN_CHARS).replace(/\s+\S*$/, '')} …`
}

/** One old, unsent note above the Reko form (`old-notes.ts`). It stays until one of its two taps. */
export function OldNoteBox({ note, disabled, onTake, onDiscard }: {
  note: OldNote
  disabled: boolean
  onTake: () => void
  onDiscard: () => void
}) {
  const t = useTranslations('reko.form')
  const locale = useIntlLocale()
  const [asking, setAsking] = useState(false)
  const at = note.savedAt === null ? null : new Date(note.savedAt)
  return (
    <Alert className="border-warning/40 bg-warning/10">
      <AlertTitle className="line-clamp-none font-semibold">{t('oldNoteTitle')}</AlertTitle>
      <AlertDescription>
        <p className="text-xs">
          {at
            ? t('oldNoteAt', { date: at.toLocaleDateString(locale, { day: 'numeric', month: 'long' }), time: formatTime(at, locale) })
            : t('oldNoteUnknown')}
        </p>
        <div className="mt-1 min-w-0 text-foreground">
          {note.text
            ? <p className="whitespace-pre-line break-words">{t('oldNoteText', { text: startOf(note.text) })}</p>
            : <DraftSummary changes={note.adds} />}
          {note.unknownText.map((text, index) => (
            <p key={index} className="whitespace-pre-line break-words">{t('oldNoteText', { text })}</p>
          ))}
        </div>
        <div className="mt-2 flex flex-wrap gap-2">
          {Object.keys(note.adds).length > 0 && (
            <Button type="button" disabled={disabled} onClick={onTake}>{t('oldNoteTake')}</Button>
          )}
          <Button type="button" variant="outline" className="text-foreground" disabled={disabled} onClick={() => setAsking(true)}>{t('oldNoteDiscard')}</Button>
        </div>
      </AlertDescription>
      <DeleteConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t('oldNoteDiscardTitle')}
        description={t('oldNoteDiscardDescription')}
        confirmText={t('oldNoteDiscard')}
        onConfirm={onDiscard}
      />
    </Alert>
  )
}
