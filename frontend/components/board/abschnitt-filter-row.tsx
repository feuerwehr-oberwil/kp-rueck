"use client"

import { useCallback, useState } from "react"
import { useTranslations } from "next-intl"
import { Button } from "@/components/ui/button"
import { COLUMN_HEADER_CLASS } from "@/lib/kanban-utils"
import { WITHOUT_ABSCHNITT, type AbschnittCounts, type AbschnittFilter } from "@/lib/abschnitt"

/**
 * The board's Abschnitt filter for the open Ereignis: switching Ereignis shows all again,
 * and a choice no Einsatz matches any more (a label renamed or cleared) falls back to all.
 * `counts` are the Abschnitte the filter offers (`abschnittCounts`). Used by the board page.
 */
export function useAbschnittFilter(eventId: string | null, counts: AbschnittCounts) {
  const [pick, setPick] = useState<{ eventId: string | null; filter: AbschnittFilter }>({ eventId, filter: null })
  const picked = pick.eventId === eventId ? pick.filter : null
  const stillThere = picked === WITHOUT_ABSCHNITT
    ? counts.without > 0
    : counts.labels.some((l) => l.label === picked)
  const filter = counts.labels.length > 0 && stillThere ? picked : null
  // Forget a choice that no longer applies, so a label that comes back does not bring it back.
  if (pick.eventId !== eventId || pick.filter !== filter) setPick({ eventId, filter })
  const setFilter = useCallback((next: AbschnittFilter) => setPick({ eventId, filter: next }), [eventId])
  return { filter, setFilter }
}

interface AbschnittFilterRowProps {
  /** Counted over every Einsatz of the Ereignis, so a search does not reshuffle the row. */
  counts: AbschnittCounts
  total: number
  filter: AbschnittFilter
  onFilter: (filter: AbschnittFilter) => void
}

/**
 * The row «Abschnitt · Alle 21 · Nord 6 · Dorf 7 · ohne 2» above the board's columns
 * (sweep 04.12.2026, block 34 A). The board page renders it while any Einsatz of the
 * Ereignis carries an Abschnitt; a click shows that Abschnitt only, «Alle» shows every card.
 * The board's order inside a column does not change.
 */
export function AbschnittFilterRow({ counts, total, filter, onFilter }: AbschnittFilterRowProps) {
  const t = useTranslations("kanban.abschnitt")
  const option = (value: AbschnittFilter, text: string, count: number, label: string) => {
    const on = filter === value
    return (
      <Button
        key={value === null ? "all" : `abschnitt:${value}`}
        type="button"
        size="xs"
        variant={on ? "selected" : "outline"}
        aria-pressed={on}
        aria-label={t("option", { label, count })}
        onClick={() => onFilter(value)}
        className="font-normal"
      >
        <span className="max-w-40 truncate">{text}</span>
        <span className="tabular-nums text-muted-foreground">{count}</span>
      </Button>
    )
  }
  return (
    // One row whatever the number of Abschnitte – it scrolls sideways rather than taking
    // the columns' height. `p-0.5` keeps the focus ring inside the scroller.
    <div role="group" aria-label={t("filterLabel")} className="flex items-center gap-1.5 overflow-x-auto p-0.5">
      <span aria-hidden className={`${COLUMN_HEADER_CLASS} mr-1.5 shrink-0`}>{t("label")}</span>
      {option(null, t("all"), total, t("all"))}
      {counts.labels.map(({ label, count }) => option(label, label, count, label))}
      {counts.without > 0 && option(WITHOUT_ABSCHNITT, t("without"), counts.without, t("withoutFull"))}
    </div>
  )
}
