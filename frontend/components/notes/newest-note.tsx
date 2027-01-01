"use client"

import { useIntlLocale } from "@/lib/date-locale"
import { formatTime } from "@/lib/format-time"
import type { NoteEntry } from "@/lib/notes"
import { cn } from "@/lib/utils"

/**
 * The newest Notiz in one line, with its time: «19:26 Netzbetreiber informiert …». For a
 * board card, a phone row, a map card – the whole text is in `title`.
 */
export function NewestNote({ note, className }: { note: NoteEntry; className?: string }) {
  const locale = useIntlLocale()
  return (
    <p className={cn("flex min-w-0 items-baseline gap-1.5 text-xs", className)} title={note.text} data-testid="newest-note">
      <span className="shrink-0 font-mono tabular-nums text-muted-foreground">{formatTime(note.at, locale)}</span>
      <span className="truncate font-semibold">{note.text}</span>
    </p>
  )
}
