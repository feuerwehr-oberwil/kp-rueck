"use client"

import { MessageSquareText } from "lucide-react"
import { useTranslations } from "next-intl"

import { CardPopoverContent } from "@/components/kanban/card-flag-popover"
import { NoteComposer } from "@/components/lazy-surfaces"
import type { NoteTarget } from "@/components/notes/note-composer"
import { Popover, PopoverTrigger } from "@/components/ui/popover"
import { useAfterFirstScreen } from "@/lib/first-screen"
import { keepsNoteListOpen, setNoteComposeTarget, useNoteComposeOpen, useNoteDraft } from "@/lib/note-compose"
import { cn } from "@/lib/utils"

/**
 * The note sign of a board card, and the small list it opens beside the card. Key `E` on the
 * selected card opens the same list (`lib/note-compose.ts`). For editors only – mount it
 * where the card's other buttons stand.
 *
 * The sign is red while a Notiz of this Einsatz did not save: the list then opens with the
 * kept text and «Erneut senden».
 */
export function CardNote({ target, onRequestComplete, className }: {
  target: NoteTarget
  /** Absent for a closed Einsatz: then no text offers «Einsatz abschliessen». */
  onRequestComplete?: () => void
  className?: string
}) {
  const t = useTranslations("notes")
  const open = useNoteComposeOpen(target.id)
  const unsaved = useNoteDraft(target.id)?.status === "failed"
  useAfterFirstScreen(() => void NoteComposer.prefetch())
  return (
    <Popover open={open} onOpenChange={(next) => setNoteComposeTarget(next ? target.id : null)}>
      <PopoverTrigger asChild>
        <button
          type="button"
          // The card under it opens the detail on a click: this one opens the list only.
          onClick={(e) => e.stopPropagation()}
          className={cn(className, "hover:bg-muted/80 group/noteicon")}
          title={unsaved ? t("notSaved") : t("write")}
          aria-label={unsaved ? t("notSaved") : t("write")}
          data-unsaved={unsaved || undefined}
          data-testid="card-note-button"
        >
          <MessageSquareText
            className={cn(
              "h-3.5 w-3.5 transition-colors",
              unsaved ? "text-destructive" : "text-muted-foreground group-hover/noteicon:text-foreground",
            )}
          />
        </button>
      </PopoverTrigger>
      {open && (
        <CardPopoverContent onEscapeKeyDown={keepsNoteListOpen}>
          <NoteComposer
            target={target}
            onRequestComplete={onRequestComplete}
            onDone={() => setNoteComposeTarget(null)}
          />
        </CardPopoverContent>
      )}
    </Popover>
  )
}
