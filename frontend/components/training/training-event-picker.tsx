"use client"

import { TrainingBadge } from "@/components/training-mode-chrome"
import { Button } from "@/components/ui/button"
import { useIsMobile } from "@/components/ui/use-mobile"
import { useAuth } from "@/lib/contexts/auth-context"
import { useEvent } from "@/lib/contexts/event-context"
import { useIntlLocale } from "@/lib/date-locale"
import { formatDateTime } from "@/lib/format-time"
import type { Event } from "@/lib/types/incidents"
import { ArrowLeft, Plus } from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"

/**
 * «Welche Übung?» – what /training shows on a real Ereignis: the Übung-Steuerung runs only in
 * an Übung, so this lists the open Übungen to switch to, offers a new one and the way back.
 * «Öffnen» selects that Übung and the page turns into the Regie in place. «Neue Übung starten»
 * opens the create dialog on /events with «Übung» set; it comes back here after the create.
 * The phone and a viewer only switch: creating an Ereignis is the desk's (see /events).
 */
export function TrainingEventPicker({ current }: { current: Event }) {
  const t = useTranslations("training.picker")
  const tKanban = useTranslations("kanban")
  const tEvents = useTranslations("events")
  const { events, setSelectedEvent } = useEvent()
  const { isViewer } = useAuth()
  const isMobile = useIsMobile()
  const locale = useIntlLocale()
  const canCreate = !isMobile && !isViewer
  const openTrainings = events.filter((event) => event.training_flag && !event.archived_at)

  return (
    <section aria-labelledby="training-picker-title" className="w-full max-w-lg space-y-4">
      <div className="space-y-1">
        <h2 id="training-picker-title" className="text-xl font-bold tracking-tight">
          {t("title")}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t("intro", { name: current.name })} {canCreate ? t("pickOrCreate") : t("pickOnly")}
        </p>
      </div>

      {openTrainings.length > 0 ? (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {openTrainings.map((event) => (
            <li key={event.id} data-testid="training-picker-row" className="flex items-center gap-3 px-4 py-3">
              <TrainingBadge square label={tKanban("dashboard.training")} />
              <div className="min-w-0 flex-1">
                <p className="break-words font-semibold">{event.name}</p>
                <p className="text-xs tabular-nums text-muted-foreground">
                  {t("opened", { at: formatDateTime(event.created_at, locale) })} ·{" "}
                  {tEvents("page.incidentCountShort", { count: event.incident_count })}
                </p>
              </div>
              <Button variant="outline" size="sm" onClick={() => setSelectedEvent(event)}>
                {t("open")}
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="rounded-lg border border-dashed border-border bg-muted/30 p-4 text-sm text-muted-foreground">
          {t("none")}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {canCreate && (
          <Button asChild>
            <Link href="/events?action=create-training">
              <Plus className="h-4 w-4" />
              {t("create")}
            </Link>
          </Button>
        )}
        <Button asChild variant="ghost">
          <Link href="/">
            <ArrowLeft className="h-4 w-4" />
            {t("back")}
          </Link>
        </Button>
      </div>
    </section>
  )
}
