"use client"

import { useState } from "react"
import { Plus } from "lucide-react"
import { useTranslations } from "next-intl"

import { NoteComposer } from "@/components/lazy-surfaces"
import { NoteList } from "@/components/notes/note-lines"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import type { Operation } from "@/lib/contexts/operations-context"
import { prefetchOn } from "@/lib/lazy-surface"
import { keepsNoteListOpen } from "@/lib/note-compose"

/**
 * «Notizen» in the Einsatz detail: the entries to read, newest first, and for an editor a «+»
 * that opens the small list (`NoteComposer`) – the same one the board card opens. An entry is
 * corrected in the Verlauf, like every manual line.
 */
export function DetailNotes({ operation, canEdit, onRequestComplete }: {
  operation: Operation
  canEdit: boolean
  /** Absent for a closed Einsatz: then no text offers «Einsatz abschliessen». */
  onRequestComplete?: () => void
}) {
  const t = useTranslations("notes")
  const [open, setOpen] = useState(false)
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
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="icon-xs"
              className="min-h-7 min-w-7"
              title={t("write")}
              aria-label={t("write")}
              data-testid="detail-note-add"
              {...prefetchOn(NoteComposer.prefetch)}
            >
              <Plus className="size-3.5" />
            </Button>
          </PopoverTrigger>
          {open && (
            <PopoverContent side="bottom" align="end" className="w-72 p-3" onEscapeKeyDown={keepsNoteListOpen}>
              <NoteComposer
                target={{
                  id: operation.id,
                  number: operation.number,
                  place: operation.locationDisplay ?? operation.location,
                }}
                onRequestComplete={onRequestComplete}
                onDone={() => setOpen(false)}
              />
            </PopoverContent>
          )}
        </Popover>
      )}
    </div>
  )
}
