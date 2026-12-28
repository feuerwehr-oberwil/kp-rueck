import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { DeleteConfirmDialog } from '@/components/ui/delete-confirm-dialog'
import { useIntlLocale } from '@/lib/date-locale'
import { formatTime } from '@/lib/format-time'
import { DraftSummary } from './draft-summary'
import { compareNote, isNothing, type OldNote } from './old-notes'
import type { RekoFormData } from './reko-report-form'

const SHOWN_CHARS = 140
/** In the question after «Verwerfen», enough to know the note again. */
const NAMED_CHARS = 60

/** The start of a long note, cut between two words. */
function startOf(text: string, chars = SHOWN_CHARS): string {
  if (text.length <= chars) return text
  return `${text.slice(0, chars).replace(/\s+\S*$/, '')} …`
}

/** One old, unsent note above the Reko form (`old-notes.ts`). It stays until one of its two taps;
 *  «Übernehmen» is there only while it has something to give. */
export function OldNoteBox({ note, form, saving, onTake, onDiscard }: {
  note: OldNote
  /** The form as it stands: the box says what the note adds to it and where it differs. */
  form: RekoFormData
  saving: boolean
  onTake: () => void
  onDiscard: () => void
}) {
  const t = useTranslations('reko.form')
  const locale = useIntlLocale()
  const [asking, setAsking] = useState(false)
  const at = note.savedAt === null ? null : new Date(note.savedAt)
  const when = at && { date: at.toLocaleDateString(locale, { day: 'numeric', month: 'long' }), time: formatTime(at, locale) }
  const { adds, differs } = compareNote(form, note)
  // Everything is in the form already, by hand or after a failed «Übernehmen»: the whole note.
  const done = isNothing(adds) && isNothing(differs) && !note.unknownText.length
  const news = done ? note.answers : adds
  const text = (news.summary_text && note.answers.summary_text) || (news.additional_notes && note.answers.additional_notes) ||
    (news.dangers_json?.other_notes && note.answers.dangers_json?.other_notes) || ''
  const named = text || (when ? '' : note.unknownText[0] ?? '')
  return (
    <Alert className="border-warning/40 bg-warning/10">
      <AlertTitle className="line-clamp-none font-semibold">{t('oldNoteTitle')}</AlertTitle>
      <AlertDescription>
        <p className="text-xs">
          {when ? t('oldNoteAt', when) : t('oldNoteUnknown')}
        </p>
        <div className="mt-1 min-w-0 text-foreground">
          {text
            ? <p className="whitespace-pre-line break-words">{t('oldNoteText', { text: startOf(text) })}</p>
            : <DraftSummary changes={news} />}
          {note.unknownText.map((unknown, index) => (
            <p key={index} className="whitespace-pre-line break-words">{t('oldNoteText', { text: unknown })}</p>
          ))}
          {!isNothing(differs) && (
            <div className="mt-1 first:mt-0">
              <p>{t('oldNoteDiffers')}</p>
              <DraftSummary changes={differs} />
            </div>
          )}
        </div>
        <div className="mt-2 flex flex-wrap gap-2">
          {(done || !isNothing(adds)) && (
            <Button type="button" disabled={saving} onClick={onTake}>{t('oldNoteTake')}</Button>
          )}
          <Button type="button" variant="outline" className="text-foreground" onClick={() => setAsking(true)}>{t('oldNoteDiscard')}</Button>
        </div>
      </AlertDescription>
      <DeleteConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t('oldNoteDiscardTitle')}
        description={named ? t('oldNoteDiscardText', { text: startOf(named, NAMED_CHARS) })
          : when ? t('oldNoteDiscardAt', when) : t('oldNoteDiscardUnknown')}
        confirmText={t('oldNoteDiscard')}
        onConfirm={onDiscard}
      />
    </Alert>
  )
}
