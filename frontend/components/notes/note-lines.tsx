"use client"

import { useState } from "react"
import { useTranslations } from "next-intl"

import { useIntlLocale } from "@/lib/date-locale"
import { formatTime } from "@/lib/format-time"
import type { NoteEntry } from "@/lib/notes"
import { cn } from "@/lib/utils"

/** Who stands behind a Notiz: its author, or «übernommen» for the text of the old free-text field. */
function useNoteAuthor(): (note: NoteEntry) => string {
  const t = useTranslations("notes")
  return (note) => note.author ?? (note.origin === "taken_over" ? t("takenOver") : "")
}

/** One Notiz with time, text and author, to read. */
export function NoteLine({ note, className }: { note: NoteEntry; className?: string }) {
  const t = useTranslations("notes")
  const locale = useIntlLocale()
  const author = useNoteAuthor()(note)
  return (
    <li className={cn("flex min-w-0 gap-2 text-sm leading-5", className)}>
      <span className="shrink-0 font-mono text-xs leading-5 tabular-nums text-muted-foreground">
        {formatTime(note.at, locale)}
      </span>
      <span className="min-w-0 whitespace-pre-wrap break-words">
        {note.text}
        {(author || note.corrected) && (
          <span className="text-xs text-muted-foreground">
            {" "}
            · {[author, note.corrected ? t("corrected") : ""].filter(Boolean).join(" · ")}
          </span>
        )}
      </span>
    </li>
  )
}

/**
 * The Notizen of one Einsatz, newest first, to read: the first `shown` stand open and
 * «n frühere» opens the rest. Renders nothing for an Einsatz without any.
 */
export function NoteList({ notes, shown = 3, className }: { notes: readonly NoteEntry[]; shown?: number; className?: string }) {
  const t = useTranslations("notes")
  const [all, setAll] = useState(false)
  if (notes.length === 0) return null
  const hidden = notes.length - shown
  return (
    <div className={cn("min-w-0", className)}>
      <ul className="flex flex-col gap-1" data-testid="note-list">
        {(all ? notes : notes.slice(0, shown)).map((note) => (
          <NoteLine key={note.id} note={note} />
        ))}
      </ul>
      {hidden > 0 && (
        <button
          type="button"
          onClick={() => setAll((open) => !open)}
          aria-expanded={all}
          className="mt-1 rounded-sm text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
        >
          {all ? t("fewer") : t("earlier", { count: hidden })}
        </button>
      )}
    </div>
  )
}
