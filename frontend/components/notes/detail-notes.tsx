"use client"

import { Plus } from "lucide-react"
import { useTranslations } from "next-intl"

import { NoteList } from "@/components/notes/note-lines"
import { Button } from "@/components/ui/button"
import type { Operation } from "@/lib/contexts/operations-context"
import { noteAnchorProps, openNoteCompose } from "@/lib/note-compose"

/**
 * «Notizen» in the Einsatz detail: the entries to read, newest first, and for an editor a «+»
 * that opens the Notiz list – the same one the board card opens. An entry is corrected in the
 * Verlauf, like every manual line.
 */
export function DetailNotes({ operation, canEdit }: { operation: Operation; canEdit: boolean }) {
  const t = useTranslations("notes")
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-1">
      <div className="min-w-0 py-1">
        {operation.noteEntries.length > 0 ? (
          <NoteList notes={operation.noteEntries} />
        ) : (
          <p className="text-sm leading-5 text-muted-foreground">{t("none")}</p>
        )}
      </div>
      {canEdit && (
        <Button
          type="button"
          variant="outline"
          size="icon-xs"
          className="min-h-7 min-w-7"
          title={t("write")}
          aria-label={t("write")}
          data-testid="detail-note-add"
          onClick={() => openNoteCompose(operation.id, "detail")}
          {...noteAnchorProps(operation.id, "detail")}
        >
          <Plus className="size-3.5" />
        </Button>
      )}
    </div>
  )
}
