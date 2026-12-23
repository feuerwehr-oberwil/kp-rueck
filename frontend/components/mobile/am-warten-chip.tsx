import { Timer } from "lucide-react"
import { useTranslations } from "next-intl"

import { Badge } from "@/components/ui/badge"
import type { Operation } from "@/lib/contexts/operations-context"

/**
 * «Am Warten · Grund» on the phone card and in its sheet: the amber chip of the board card,
 * read-only – parking an Einsatz is the desk's job. Nothing for an Einsatz that is not parked.
 */
export function AmWartenChip({ operation }: { operation: Pick<Operation, "amWarten" | "amWartenNote"> }) {
  const t = useTranslations("kanban.common")
  if (!operation.amWarten) return null
  const note = operation.amWartenNote.trim()
  return (
    <Badge
      variant="secondary"
      className="min-w-0 max-w-full shrink items-start gap-1 whitespace-normal border border-warning/60 bg-warning/15 px-1.5 py-0.5 text-left text-xs font-normal leading-4 text-warning-foreground"
    >
      <Timer className="mt-0.5 size-3 shrink-0" aria-hidden />
      <span className="min-w-0 break-words">{note ? `${t("amWarten")} · ${note}` : t("amWarten")}</span>
    </Badge>
  )
}
