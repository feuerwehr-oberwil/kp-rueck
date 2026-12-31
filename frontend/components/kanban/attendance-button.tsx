"use client"

import { useTranslations } from "next-intl"

import { SURFACE_ICONS } from "@/components/ui/surface-icons"
import { cn } from "@/lib/utils"

/** «Appell»: the same quiet button as `CrewDutyButton` beside it (the Personen-Leiste's foot,
 *  the phone's Personal sheet). Opens the existing Appell; who may check in there is the
 *  modal's business (`canCheckIn`). */
export function AttendanceButton({ onClick, className }: { onClick: () => void; className?: string }) {
  const t = useTranslations("kanban.attendance")
  return (
    <button
      type="button"
      onClick={onClick}
      title={t("open")}
      aria-label={t("open")}
      className={cn(
        "relative hit-area inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-xs text-muted-foreground transition-colors",
        "hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
    >
      <SURFACE_ICONS.appell className="size-3.5" />
      {t("openButton")}
    </button>
  )
}
