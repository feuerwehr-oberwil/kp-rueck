"use client"

import { MessageSquareText } from "lucide-react"
import { useTranslations } from "next-intl"

import { noteAnchorProps, openNoteCompose } from "@/lib/note-compose"
import { cn } from "@/lib/utils"

/** The note sign of a board card: it opens the Notiz list beside the card, as key `E` on the
 *  selected card does. For editors only – mount it where the card's other buttons stand. */
export function CardNote({ incidentId, className }: { incidentId: string; className?: string }) {
  const t = useTranslations("notes")
  return (
    <button
      type="button"
      onClick={(e) => {
        // The card under it opens the detail on a click: this one opens the list only.
        e.stopPropagation()
        openNoteCompose(incidentId, "card")
      }}
      className={cn(className, "hover:bg-muted/80 group/noteicon")}
      title={t("write")}
      aria-label={t("write")}
      data-testid="card-note-button"
      {...noteAnchorProps(incidentId, "card")}
    >
      <MessageSquareText className="h-3.5 w-3.5 text-muted-foreground transition-colors group-hover/noteicon:text-foreground" />
    </button>
  )
}
