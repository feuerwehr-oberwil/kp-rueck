"use client"

import { useRef, useState, type KeyboardEvent } from "react"
import { MessageSquareText } from "lucide-react"
import { useTranslations } from "next-intl"

import { Button } from "@/components/ui/button"
import { IncidentNumber } from "@/components/ui/incident-number"
import { Input } from "@/components/ui/input"
import { Kbd } from "@/components/ui/kbd"
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover"
import { apiClient, ApiError } from "@/lib/api-client"
import { useEvent } from "@/lib/contexts/event-context"
import { useOperations } from "@/lib/contexts/operations-context"
import { useIntlLocale } from "@/lib/date-locale"
import { formatTime } from "@/lib/format-time"
import { requestCompletion, useCompletionReadiness } from "@/lib/hooks/use-completion-request"
import { newClientId } from "@/lib/journal"
import { closeNoteCompose, setNoteHeld, type NoteRequest } from "@/lib/note-compose"
import { NOTE_TEXTS_KEY, parseNoteTexts, type NoteText } from "@/lib/note-texts"
import { cn } from "@/lib/utils"

/** A Notiz on its way or refused: the text, and the id every try of it carries. */
interface Unsent extends NoteText {
  clientId: string
  /** Absent while it is on its way. `again`: another try can succeed (no answer came). */
  failed?: { message: string; again: boolean }
}

/** Where the list stands: at its control while that is on screen, then where it last was. */
function anchorOf(request: NoteRequest) {
  let last = new DOMRect(window.innerWidth / 2, 96, 0, 0)
  return {
    getBoundingClientRect: () => {
      const control = document.querySelector(`[data-note-anchor="${request.anchor}:${request.incidentId}"]`)
      // Beside the whole card, so the card stays readable.
      const at = request.anchor === "card" ? (control?.closest('[data-testid="incident-card"]') ?? control) : control
      if (at) last = at.getBoundingClientRect()
      return last
    },
  }
}

/**
 * The small list that writes a Notiz on one Einsatz: a free-text line (Enter saves) and the
 * station's one-tap texts on the keys 1–8 (`NOTE_TEXTS_KEY`). The ONE writer of a Notiz, open
 * through `openNoteCompose` (`lib/note-compose.ts`).
 *
 * A number key pressed on the empty line OFFERS its text: Enter saves it, Tab puts it into the
 * line so a reason can follow, typing on makes the digit the start of a free Notiz, Backspace
 * or Esc takes the offer away. A click on a text saves it at once. A text that was PICKED and
 * ends a short call makes the list stay and offer «Einsatz abschliessen»: Enter takes it, Esc
 * leaves the Einsatz open. A typed Notiz never offers it.
 *
 * A Notiz is a Verlauf line (`POST /events/{id}/journal` with the Einsatz). The list is HELD
 * while it has anything of the operator's – text in the line, a Notiz on its way or one that
 * failed: then only a saved Notiz or «Verwerfen» closes or retargets it, also when its card
 * left the screen. Every try carries the same id and goes to the same Ereignis.
 */
export function NoteComposer({ request }: { request: NoteRequest | null }) {
  return request ? <OpenNoteComposer request={request} /> : null
}

function OpenNoteComposer({ request }: { request: NoteRequest }) {
  const t = useTranslations("notes")
  const locale = useIntlLocale()
  // The Ereignis the list was opened in: every try of a Notiz goes there, whichever is on screen.
  const { selectedEvent } = useEvent()
  const [eventId] = useState(selectedEvent?.id)
  const { operations, settings, refreshOperations } = useOperations()
  const texts = parseNoteTexts(settings[NOTE_TEXTS_KEY])
  const [anchor] = useState(() => ({ current: anchorOf(request) }))

  // The Einsatz as the board has it; the list keeps naming it after it left the board.
  const live = operations.find((operation) => operation.id === request.incidentId)
  const [named, setNamed] = useState(live)
  if (live && live !== named) setNamed(live)
  const canClose =
    useCompletionReadiness(request.incidentId, eventId) === "ready" && live?.status !== "complete"

  const [line, setLine] = useState("")
  // The digit whose keydown came on the empty line. A digit that got into the line another
  // way (pasted, left over, held) is text.
  const [armed, setArmed] = useState<string | null>(null)
  // The text Tab put into the line: with a reason behind it, it still is the picked text.
  const [picked, setPicked] = useState<NoteText | null>(null)
  const [unsent, setUnsent] = useState<Unsent | null>(null)
  const [written, setWritten] = useState<{ text: string; at: string } | null>(null)
  // Set in the same tick as the key: a held key or a double click comes before React has
  // rendered, and must not write or close a second time.
  const sending = useRef(false)
  const answered = useRef(false)

  const offeredIndex = armed !== null && line === armed ? Number(armed) - 1 : -1
  const offered = offeredIndex >= 0 ? texts[offeredIndex] : undefined
  const busy = unsent !== null && !unsent.failed
  // Every change of the line, by the state as it stands: the key that armed the offer may
  // not be rendered yet when its character comes.
  const setText = (next: string) => {
    setLine(next)
    setNoteHeld(next !== "")
    setArmed((digit) => (digit === next ? digit : null))
    setPicked((text) => (text && next.startsWith(text.text) ? text : null))
    if (next) setWritten(null)
  }

  const write = async (note: Unsent) => {
    if (!eventId || sending.current) return
    sending.current = true
    setUnsent({ ...note, failed: undefined })
    setText(note.text)
    try {
      const entry = await apiClient.appendJournal(eventId, {
        client_id: note.clientId,
        text: note.text,
        incident_id: request.incidentId,
      })
      void refreshOperations()
      if (!note.closes || !canClose) return closeNoteCompose()
      setUnsent(null)
      setText("")
      setWritten({ text: entry.text ?? note.text, at: entry.occurred_at })
    } catch (error) {
      // The server's own sentence for a refusal (the Einsatz was deleted): a retry fails the
      // same way. A lost login is not one: the Notiz goes out again once it is back.
      const refused = error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 401
      setUnsent({ ...note, failed: { message: refused ? error.message : t("notSaved"), again: !refused } })
    } finally {
      sending.current = false
    }
  }
  const start = (note: NoteText) => void write({ ...note, clientId: newClientId() })

  // The offer stands while the Ereignis of this Einsatz is on screen, and the list closes for
  // it only when the board took the request.
  const offersClose = written !== null && selectedEvent?.id === eventId
  const takeOffer = () => {
    if (answered.current || !offersClose || !requestCompletion(request.incidentId)) return
    answered.current = true
    closeNoteCompose()
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    // The key belongs to the input method while it composes – its Enter too.
    if (e.nativeEvent.isComposing || unsent) return
    if (line === "" && !e.repeat && /^[1-9]$/.test(e.key) && texts[Number(e.key) - 1]) return setArmed(e.key)
    if (e.key === "Tab" && offered) {
      e.preventDefault()
      setPicked(offered)
      setText(`${offered.text} `)
    }
    if (e.key !== "Enter") return
    e.preventDefault()
    // A held Enter is one Enter.
    if (e.repeat) return
    const text = line.trim()
    if (offered) start(offered)
    else if (text) start({ text, closes: picked !== null && picked.closes && text.startsWith(picked.text) })
    else takeOffer()
  }

  return (
    <Popover open>
      <PopoverAnchor virtualRef={anchor} />
      <PopoverContent
        side={request.anchor === "card" ? "right" : "bottom"}
        align={request.anchor === "card" ? "start" : "end"}
        sideOffset={8}
        updatePositionStrategy="always"
        className="flex w-72 flex-col gap-2 p-3"
        data-testid="note-composer"
        // The list stands outside the dialog it may be opened from: to that dialog it is not
        // «beside», like a toast.
        data-toast-layer=""
        // Esc takes an offer away first, then discards a typed line. Not a Notiz that was sent.
        onEscapeKeyDown={(event) => {
          if (offered) setText("")
          if (offered || unsent) event.preventDefault()
          else closeNoteCompose()
        }}
        onInteractOutside={(event) => {
          // The control of this list closes it itself; another one asks for its own list.
          const onControl = event.target instanceof Element && event.target.closest("[data-note-anchor]")
          if (line || unsent || onControl) event.preventDefault()
          else closeNoteCompose()
        }}
      >
        <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <MessageSquareText className="size-3.5 shrink-0" aria-hidden />
          <span className="shrink-0">{t("one")} ·</span>
          <IncidentNumber number={named?.number} />
          <span className="truncate font-semibold text-foreground">{named?.locationDisplay ?? named?.location}</span>
        </div>

        {offersClose && (
          <>
            <p className="flex gap-2 text-sm text-success" role="status">
              <span className="font-mono text-xs leading-5 tabular-nums">{formatTime(written.at, locale)}</span>
              <span className="min-w-0 break-words">✓ {written.text}</span>
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="xs" onClick={takeOffer}>
                {t("closeOffer")}
                <Kbd className="bg-background/20 text-background">Enter</Kbd>
              </Button>
              <span className="text-xs text-muted-foreground">{t("closeHint")}</span>
            </div>
          </>
        )}

        <div className="relative">
          <Input
            autoFocus
            autoComplete="off"
            data-note-line=""
            aria-label={t("write")}
            aria-invalid={unsent?.failed ? true : undefined}
            placeholder={t("placeholder")}
            maxLength={2000}
            value={line}
            // Not `disabled`: the line keeps the focus, so Enter answers the offer after the write.
            readOnly={unsent !== null}
            onChange={(e) => setText(e.target.value)}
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
        {busy && <p className="text-xs text-muted-foreground" role="status">{t("saving")}</p>}
        {unsent?.failed && (
          <div className="flex flex-col gap-1.5 text-xs text-destructive" role="alert">
            <span>{unsent.failed.message}</span>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" size="xs" onClick={closeNoteCompose}>
                {t("discard")}
              </Button>
              {unsent.failed.again && (
                <Button type="button" variant="outline" size="xs" onClick={() => void write(unsent)}>
                  {t("retry")}
                </Button>
              )}
            </div>
          </div>
        )}

        <ul className="flex flex-col">
          {texts.map((note, index) => (
            <li key={note.text}>
              <button
                type="button"
                disabled={unsent !== null}
                title={t("textKey", { key: index + 1, text: note.text })}
                onClick={() => start(note)}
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
      </PopoverContent>
    </Popover>
  )
}
