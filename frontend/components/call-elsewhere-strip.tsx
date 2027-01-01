"use client"

/**
 * «Ein echter Alarm läuft in «…»» – a strip under the header while a call runs on another Ereignis
 * than the one on this screen (`callElsewhere`): during an Übung, or when the alarm went to a newer
 * Ereignis. «Öffnen» changes to it; a wall, which has no button (`canOpen` off), only names it.
 */

import { useNow, useTranslations } from "next-intl"
import { Siren } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useEvent } from "@/lib/contexts/event-context"
import { callElsewhere } from "@/lib/recent-events"
import { cn } from "@/lib/utils"

export function CallElsewhereStrip({ canOpen = true, className }: { canOpen?: boolean; className?: string }) {
  const t = useTranslations("events.callElsewhere")
  const now = useNow({ updateInterval: 60_000 })
  const { events, selectedEvent, setSelectedEvent } = useEvent()
  const call = callElsewhere(events, selectedEvent, now)
  if (!call) return null
  return (
    <div
      role="status"
      data-call-elsewhere
      className={cn(
        "flex shrink-0 items-center gap-3 border-b border-warning/40 bg-warning/10 px-4 py-2 text-sm md:px-6",
        className,
      )}
    >
      <Siren aria-hidden className="size-4 shrink-0 text-warning-foreground" />
      <span className="min-w-0 break-words font-semibold">{t("title", { name: call.name })}</span>
      <span className="hidden shrink-0 text-muted-foreground md:inline">{t("count", { count: call.incident_count })}</span>
      {canOpen && (
        <Button size="xs" className="ml-auto shrink-0" onClick={() => setSelectedEvent(call)}>
          {t("open")}
        </Button>
      )}
    </div>
  )
}
