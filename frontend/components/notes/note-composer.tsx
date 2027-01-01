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
import { getNoteDraft, setNoteDraft, useNoteDraft } from "@/lib/note-compose"
import { NOTE_TEXTS_KEY, parseNoteTexts, type NoteText } from "@/lib/note-texts"
import { cn } from "@/lib/utils"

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
 * A number key on the empty line OFFERS its text: Enter saves it, Tab puts it into the line so
 * a reason can follow, typing on makes the digit the start of a free Notiz, Backspace or Esc
 * takes the offer away. A click on a text saves it at once. After a text that ends a short call
 * the list stays and offers «Einsatz abschliessen»: Enter takes it, Esc leaves the Einsatz open.
 * The Notiz is saved either way.
 *
 * A Notiz is a Verlauf line (`POST /events/{id}/journal` with the Einsatz): the answer is the
 * confirmation, and the board reloads the card. Until then the Notiz is a draft of its Einsatz
 * (`lib/note-compose.ts`): a write that failed stays in the line with «Erneut senden», also
 * after the list was closed, and the retry carries the same id, so it is written once.
 */
export function NoteComposer({ target, onRequestComplete, onDone }: NoteComposerProps) {
  const t = useTranslations("notes")
  const locale = useIntlLocale()
  const { selectedEvent } = useEvent()
  const { settings, refreshOperations } = useOperations()
  const texts = parseNoteTexts(settings[NOTE_TEXTS_KEY])

  const draft = useNoteDraft(target.id)
  const busy = draft?.status === "sending"
  const failed = draft?.status === "failed" ? draft : null
  const [line, setLine] = useState(() => getNoteDraft(target.id)?.text ?? "")
  // The write may end while another list of this Einsatz is open (closed and opened again):
  // the line follows the draft – empty once the server has it, the kept text after a failure.
  const [seen, setSeen] = useState(draft)
  if (seen !== draft) {
    setSeen(draft)
    if (draft?.status === "failed") setLine(draft.text)
    else if (!draft && seen?.status === "sending") setLine("")
  }
  const [written, setWritten] = useState<{ text: string; at: string } | null>(null)
  const [offersClose, setOffersClose] = useState(false)
  // Set in the same tick as the key: a held key or a double click comes before React has
  // rendered `busy`, and must not write or close a second time.
  const sending = useRef(false)
  const answered = useRef(false)

  const write = async (note: NoteText) => {
    const eventId = selectedEvent?.id
    if (!eventId || sending.current || getNoteDraft(target.id)?.status === "sending") return
    sending.current = true
    const kept = getNoteDraft(target.id)
    // The same text again is the retry of the write that failed; another text is another Notiz.
    const clientId = kept?.text === note.text ? kept.clientId : newClientId()
    setNoteDraft(target.id, { ...note, clientId, status: "sending" })
    setLine(note.text)
    try {
      const entry = await apiClient.appendJournal(eventId, { client_id: clientId, text: note.text, incident_id: target.id })
      setNoteDraft(target.id, null)
      void refreshOperations()
      if (note.closes && onRequestComplete) {
        setWritten({ text: entry.text ?? note.text, at: entry.occurred_at })
        setOffersClose(true)
      } else {
        onDone()
      }
    } catch {
      setNoteDraft(target.id, { ...note, clientId, status: "failed" })
    } finally {
      sending.current = false
    }
  }

  const takeOffer = () => {
    if (answered.current) return
    answered.current = true
    onRequestComplete?.()
    onDone()
  }

  // A lone digit in the line offers the text on that key; any other line is a free Notiz.
  const offeredIndex = /^[1-9]$/.test(line) && !busy ? Number(line) - 1 : -1
  const offered = offeredIndex >= 0 ? texts.at(offeredIndex) : undefined

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault()
      // A held Enter is one Enter.
      if (e.repeat) return
      const text = line.trim()
      if (offered) void write(offered)
      else if (text) {
        // A one-tap text with a reason behind it settles the call like the text alone.
        const closes = texts.some((preset) => preset.closes && text.startsWith(preset.text))
        void write(failed?.text === text ? failed : { text, closes })
      }
      else if (offersClose) takeOffer()
      return
    }
    if (!offered) return
    if (e.key === "Tab") {
      // The text into the line, to add the reason behind it.
      e.preventDefault()
      setLine(`${offered.text} `)
    } else if (e.key === "Escape") {
      // Esc takes the offer away first; the next one closes the list (`keepsNoteListOpen`).
      setLine("")
    }
  }

  return (
    <div className="flex flex-col gap-2" data-testid="note-composer" data-note-offer={offered ? "" : undefined}>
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
      {offered && (
        <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground" data-testid="note-offer">
          <span className="font-semibold text-foreground">{offered.text}</span>
          <Kbd>Enter</Kbd>
          <span>{t("offerSave")}</span>
          <Kbd>Tab</Kbd>
          <span>{t("offerExtend")}</span>
        </p>
      )}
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
              aria-current={index === offeredIndex ? true : undefined}
              className={cn(
                "flex min-h-7 w-full items-center gap-2 rounded-sm px-2 py-1 text-left text-sm hover:bg-muted focus-visible:bg-muted focus-visible:outline-none disabled:opacity-60",
                index === offeredIndex && "bg-muted",
              )}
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
