"use client"

/**
 * «Ereignis archiviert · Stand 04:12» – a strip under the header while the open Ereignis is
 * archived (astra mock pick 14 A, 13.12.2026). Desk A archives; desk B and a phone still on
 * it see the strip at once (the `event_update` push, event-context.tsx), with who archived
 * and that nothing new comes in while corrections stay possible (the server refuses a new
 * Einsatz, #489; «Neuer Einsatz» is locked, app/page.tsx).
 *
 * Usage: the board (`archivedBy` + `chooseHref`) and the wall/phone display, whose share link
 * gets the first line only (`firstLineOnly`) – who archived stays off a forwarded link
 * (api/viewer.py).
 * Below `md` the strip is its first line: the phone has its Ereignis pill to switch.
 */

import Link from "next/link"
import { Archive } from "lucide-react"
import { useTranslations } from "next-intl"
import { Button } from "@/components/ui/button"
import { formatDateTime, formatTime } from "@/lib/format-time"
import { cn } from "@/lib/utils"

/** The archive's clock time, with the date once it is not today. */
const stand = (at: Date) => (at.toDateString() === new Date().toDateString() ? formatTime(at) : formatDateTime(at))

export function ArchivedEventStrip({
  archivedAt,
  archivedBy,
  chooseHref,
  firstLineOnly = false,
  className,
}: {
  archivedAt: Date
  archivedBy?: string | null
  /** Where «Aktuelles Ereignis wählen» leads; no button without it. */
  chooseHref?: string
  /** The title alone, on every width: the share links. */
  firstLineOnly?: boolean
  className?: string
}) {
  const t = useTranslations("events.archivedStrip")
  return (
    <div
      role="status"
      data-archived-strip
      className={cn(
        "flex shrink-0 items-center gap-3 border-b border-border bg-muted px-4 py-2 text-sm md:px-6",
        className,
      )}
    >
      <Archive aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="shrink-0 font-semibold">{t("title", { time: stand(archivedAt) })}</span>
      {!firstLineOnly && (
        <span className="hidden min-w-0 truncate text-muted-foreground md:inline">
          {archivedBy ? t("byWho", { name: archivedBy }) : t("noWho")}
        </span>
      )}
      {chooseHref && (
        <Button asChild size="xs" className="ml-auto hidden md:inline-flex">
          <Link href={chooseHref}>{t("choose")}</Link>
        </Button>
      )}
    </div>
  )
}
