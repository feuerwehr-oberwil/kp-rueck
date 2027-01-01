"use client"

import { useRef, useState, type KeyboardEvent } from "react"
import { MessageSquareText } from "lucide-react"
import { useTranslations } from "next-intl"

import { Button } from "@/components/ui/button"
import { IncidentNumber } from "@/components/ui/incident-number"
import { Input } from "@/components/ui/input"
import { Kbd } from "@/components/ui/kbd"
import { apiClient } from "@/lib/api-client"
import { useEvent } from "@/lib/contexts/event-context"
import { useOperations } from "@/lib/contexts/operations-context"
import { useIntlLocale } from "@/lib/date-locale"
import { formatTime } from "@/lib/format-time"
import { newClientId } from "@/lib/journal"
import { NOTE_TEXTS_KEY, parseNoteTexts, type NoteText } from "@/lib/notes"

/** The Einsatz a Notiz is written on, as the small list names it. */
export interface NoteTarget {
  id: string
  number?: number | null
  /** The address as the card shows it. */
  place: string
}

interface NoteComposerProps {
  target: NoteTarget
  /** «Einsatz abschliessen» for this Einsatz, through the board's own gates. Absent when the
   *  Einsatz is closed already or the surface cannot close one: then no text offers it. */
  onRequestComplete?: () => void
  /** The list is done: a Notiz is written (and the offer answered), or Esc. */
  onDone: () => void
}

/**
 * The small list that writes a Notiz on one Einsatz: a free-text line (Enter saves) and the
 * station's one-tap texts on the keys 1–8 (`NOTE_TEXTS_KEY`). The ONE writer of a Notiz – put
 * it in a popover at the card, at the detail's «+», at a map pin.
 *
 * A number key picks its text only while the line is empty. After a text that ends a short
 * call the list stays and OFFERS «Einsatz abschliessen»: Enter takes it, Esc leaves the
 * Einsatz open. The Notiz is saved either way.
 *
 * A Notiz is a Verlauf line (`POST /events/{id}/journal` with the Einsatz): the answer is the
 * confirmation, and the board reloads the card. A write that failed stays in the line with
 * «Erneut senden»; the retry carries the same id, so it is written once.
 */
export function NoteComposer({ target, onRequestComplete, onDone }: NoteComposerProps) {
  const t = useTranslations("notes")
  const locale = useIntlLocale()
  const { selectedEvent } = useEvent()
  const { settings, refreshOperations } = useOperations()
  const texts = parseNoteTexts(settings[NOTE_TEXTS_KEY])

  const [line, setLine] = useState("")
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<NoteText | null>(null)
  const [written, setWritten] = useState<{ text: string; at: string } | null>(null)
  const [offersClose, setOffersClose] = useState(false)
  // One id per Notiz: a retry after a lost answer finds the row the first try wrote.
  const clientId = useRef(newClientId())

  const write = async (note: NoteText) => {
    const eventId = selectedEvent?.id
    if (!eventId || busy) return
    setBusy(true)
    setFailed(null)
    try {
      const entry = await apiClient.appendJournal(eventId, {
        client_id: clientId.current,
        text: note.text,
        incident_id: target.id,
      })
      clientId.current = newClientId()
      setLine("")
      void refreshOperations()
      if (note.closes && onRequestComplete) {
        setWritten({ text: entry.text ?? note.text, at: entry.occurred_at })
        setOffersClose(true)
      } else {
        onDone()
      }
    } catch {
      setLine(note.text)
      setFailed(note)
    } finally {
      setBusy(false)
    }
  }

  const takeOffer = () => {
    onRequestComplete?.()
    onDone()
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault()
      const text = line.trim()
      if (text && failed?.text === text) void write(failed)
      else if (text) {
        // Another text is another Notiz, not a retry of the one that failed.
        if (failed) clientId.current = newClientId()
        void write({ text, closes: false })
      } else if (offersClose) takeOffer()
      return
    }
    const picked = line === "" && /^[1-9]$/.test(e.key) ? texts[Number(e.key) - 1] : undefined
    if (picked) {
      e.preventDefault()
      void write(picked)
    }
  }

  return (
    <div className="flex flex-col gap-2" data-testid="note-composer">
      <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <MessageSquareText className="size-3.5 shrink-0" aria-hidden />
        <span className="shrink-0">{t("one")} ·</span>
        <IncidentNumber number={target.number} />
        <span className="truncate font-semibold text-foreground">{target.place}</span>
      </div>

      {written && (
        <p className="flex gap-2 text-sm text-success" role="status">
          <span className="font-mono text-xs leading-5 tabular-nums">{formatTime(written.at, locale)}</span>
          <span className="min-w-0 break-words">✓ {written.text}</span>
        </p>
      )}
      {offersClose && (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="xs" onClick={takeOffer}>
            {t("closeOffer")}
            <Kbd className="bg-background/20 text-background">Enter</Kbd>
          </Button>
          <span className="text-xs text-muted-foreground">{t("closeHint")}</span>
        </div>
      )}

      <div className="relative">
        <Input
          autoFocus
          autoComplete="off"
          aria-label={t("write")}
          aria-invalid={failed ? true : undefined}
          placeholder={t("placeholder")}
          maxLength={2000}
          value={line}
          // Not `disabled`: the line keeps the focus, so Enter answers the offer after the write.
          readOnly={busy}
          onChange={(e) => setLine(e.target.value)}
          onKeyDown={onKeyDown}
          className="pr-9"
        />
        <Kbd className="absolute top-1/2 right-2 -translate-y-1/2">Enter</Kbd>
      </div>
      {failed && (
        <p className="flex items-center justify-between gap-2 text-xs text-destructive" role="alert">
          <span>{t("notSaved")}</span>
          <Button type="button" variant="outline" size="xs" onClick={() => void write(failed)}>
            {t("retry")}
          </Button>
        </p>
      )}

      <ul className="flex flex-col">
        {texts.map((note, index) => (
          <li key={note.text}>
            <button
              type="button"
              disabled={busy}
              title={t("textKey", { key: index + 1, text: note.text })}
              onClick={() => void write(note)}
              className="flex min-h-7 w-full items-center gap-2 rounded-sm px-2 py-1 text-left text-sm hover:bg-muted focus-visible:bg-muted focus-visible:outline-none disabled:opacity-60"
            >
              <Kbd>{index + 1}</Kbd>
              <span className="min-w-0 break-words">{note.text}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
