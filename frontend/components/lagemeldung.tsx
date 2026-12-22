"use client"

/**
 * «Lagemeldung» in Kennzahlen: the Lage in up to four lines with «Kopieren», for whoever asks
 * «wie ist die Lage?» by phone or in a chat (owner pick 29 A). It stands under the numbers it is
 * made of, so the operator reads what goes out before it goes out.
 *
 * The lines are messages with `<b>` around the variable parts: shown bold like a Funkdurchsage
 * (`RadioQuote`), copied as plain text. An Übung says so in its first word – the text leaves the
 * app without the hatched badge.
 */

import { useTranslations } from "next-intl"
import { Copy } from "lucide-react"
import { toast } from "sonner"
import type { ApiEventFigures } from "@/lib/api-client"
import { useEvent } from "@/lib/contexts/event-context"
import { useOperations } from "@/lib/contexts/operations-context"
import { usePersonnel } from "@/lib/contexts/personnel-context"
import { formatDuration } from "@/lib/duration"
import { getIncidentTypeLabel } from "@/lib/incident-types"
import { formatClock, formatDay } from "@/lib/journal"
import { summarizeRoster } from "@/lib/resource-status"
import { copyToClipboard } from "@/lib/utils"
import { Button } from "@/components/ui/button"

type Line = [key: "head" | "counts" | "oldestHigh" | "noOpenHigh" | "personnel", values: Record<string, string | number>]

/** Of the selected Ereignis. `loadedAt` = when `figures` was loaded: the «Stand» of the text. */
export function Lagemeldung({ figures, loadedAt }: { figures: ApiEventFigures; loadedAt: Date }) {
  const t = useTranslations("events.lagemeldung")
  const tCommon = useTranslations("kanban.common")
  const { selectedEvent } = useEvent()
  const { operations, paintedEventId } = useOperations()
  const { personnel } = usePersonnel()
  if (!selectedEvent) return null

  const waiting = Object.fromEntries(figures.by_priority.map((row) => [row.priority, row.waiting]))
  const oldest = figures.oldest_waiting_high
  const oldestCard = operations.find((op) => op.id === oldest?.incident_id)
  const roster = summarizeRoster(personnel)
  // Until the board of THIS Ereignis is in, the roster is empty or still the last one's, and the
  // oldest «Hoch» may not be on it yet: their lines wait, and so does the copy.
  const boardLoaded = paintedEventId === selectedEvent.id && (!oldest || !!oldestCard)

  const lines: Line[] = [
    ["head", {
      training: String(selectedEvent.training_flag),
      event: selectedEvent.name,
      at: `${formatDay(loadedAt.getTime())} ${formatClock(loadedAt.getTime())}`,
    }],
    ["counts", {
      total: figures.total,
      waiting: figures.waiting,
      high: waiting.high ?? 0,
      medium: waiting.medium ?? 0,
      low: waiting.low ?? 0,
      inProgress: figures.in_progress,
      done: figures.done,
    }],
  ]
  if (boardLoaded) {
    lines.push(
      oldest && oldestCard
        ? ["oldestHigh", {
            // Only the server's address label. Without an address `location` holds the title, which
            // can be the Meldung with a name or a phone number – and this line leaves the app.
            // No Einsatz number either: outside the KP nobody knows it.
            place: oldestCard.locationDisplay || getIncidentTypeLabel(oldestCard.incidentType),
            age: formatDuration(loadedAt.getTime() - new Date(oldest.created_at).getTime()),
          }]
        : ["noOpenHigh", {}],
      ["personnel", { present: roster.total, free: roster.free }],
    )
  }

  const copy = async () => {
    try {
      await copyToClipboard(lines.map(([key, values]) => t.markup(key, { ...values, b: (chunks) => chunks })).join("\n"))
      toast.success(t("copied"))
    } catch {
      toast.error(tCommon("copyFailed"))
    }
  }

  return (
    <section aria-labelledby="lagemeldung-title" className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-3">
        <h3 id="lagemeldung-title" className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          {t("title")}
        </h3>
        <Button variant="outline" size="sm" disabled={!boardLoaded} onClick={() => void copy()}>
          <Copy aria-hidden />
          {t("copy")}
        </Button>
      </div>
      <div className="border-l-2 border-border/70 pl-3 text-sm leading-relaxed text-muted-foreground italic">
        {lines.map(([key, values]) => (
          <p key={key}>
            {t.rich(key, { ...values, b: (chunks) => <span className="font-semibold text-foreground">{chunks}</span> })}
          </p>
        ))}
      </div>
    </section>
  )
}
