"use client"

import { useCallback, useRef, useState } from "react"
import { useTranslations } from "next-intl"
import { ChevronDown, MapPin, X } from "lucide-react"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"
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

interface AbschnittFilterMenuProps {
  /** Counted over every Einsatz of the Ereignis, so a search does not reshuffle the list. */
  counts: AbschnittCounts
  total: number
  filter: AbschnittFilter
  onFilter: (filter: AbschnittFilter) => void
}

// The menu's radio values: «Alle» and «ohne» cannot collide with a label of that name.
const ALL = "all"
const WITHOUT = "without"
const valueOf = (filter: AbschnittFilter) =>
  filter === null ? ALL : filter === WITHOUT_ABSCHNITT ? WITHOUT : `abschnitt:${filter}`
const filterOf = (value: string): AbschnittFilter =>
  value === ALL ? null : value === WITHOUT ? WITHOUT_ABSCHNITT : value.slice("abschnitt:".length)

/**
 * «Abschnitt Alle ▾» beside the board search (sweep 04.12.2026, block 34 A): a list with
 * counts – «Alle», each Abschnitt in use, «ohne Abschnitt» – that shows one Abschnitt only.
 * While it filters it stays blue with «×», so nobody forgets that cards are hidden. The
 * board header renders it while any Einsatz of the Ereignis carries an Abschnitt; the
 * order inside a column does not change.
 */
export function AbschnittFilterMenu({ counts, total, filter, onFilter }: AbschnittFilterMenuProps) {
  const t = useTranslations("kanban.abschnitt")
  // «×» goes away with the filter it clears: focus moves on to the trigger, not to the page.
  const trigger = useRef<HTMLButtonElement>(null)
  const shown = filter === null ? t("all") : filter === WITHOUT_ABSCHNITT ? t("without") : filter
  // A label filter also shows new Einsätze nobody has sorted yet (`matchesAbschnitt`): the pill
  // adds «+n» outside the truncated label, the trigger's name and tooltip spell it out.
  const incoming = filter !== null && filter !== WITHOUT_ABSCHNITT ? counts.incomingWithout : 0
  const current = incoming > 0 ? t("withIncoming", { label: shown, count: incoming }) : shown
  const item = (value: AbschnittFilter, text: string, count: number) => (
    <DropdownMenuRadioItem key={valueOf(value)} value={valueOf(value)} aria-label={t("option", { label: text, count })}>
      {/* Wraps rather than truncates: two long Abschnitte that differ only at the end stay apart. */}
      <span className="min-w-0 flex-1 break-words">{text}</span>
      <span className="font-mono text-xs tabular-nums text-muted-foreground">{count}</span>
    </DropdownMenuRadioItem>
  )
  return (
    // One pill, two buttons: the trigger, and while filtered a «×» that shows all again –
    // a button inside the trigger would be a button in a button.
    <div
      className={cn(
        "flex h-8 max-w-56 shrink-0 items-center rounded-md border text-sm",
        filter === null
          ? "border-border bg-background dark:border-input dark:bg-input/30"
          : "border-sel-edge bg-sel-wash text-sel-foreground",
      )}
    >
      <DropdownMenu>
        <DropdownMenuTrigger
          ref={trigger}
          aria-label={t("filterLabel", { current })}
          title={t("filterLabel", { current })}
          className={cn(
            "flex h-full min-w-0 items-center gap-1.5 rounded-md px-2 outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
            filter === null && "hover:bg-muted",
          )}
        >
          <MapPin className="size-4 shrink-0" />
          {/* The header is short of room below xl: the word «Abschnitt» shows from 1280px, the
              value from 1024px; below that the pin alone (blue with «×» while filtering) – the
              trigger's name and tooltip carry both. */}
          <span className="hidden xl:inline">{t("label")}</span>
          <span className={cn("hidden min-w-0 truncate lg:inline", filter === null ? "text-muted-foreground" : "font-semibold")}>{shown}</span>
          {incoming > 0 && <span className="hidden shrink-0 font-mono text-xs tabular-nums lg:inline">+{incoming}</span>}
          {filter === null && <ChevronDown className="hidden size-3.5 shrink-0 opacity-60 lg:block" />}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-56">
          <DropdownMenuLabel>{t("label")}</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={valueOf(filter)} onValueChange={(value) => onFilter(filterOf(value))}>
            {item(null, t("all"), total)}
            {counts.labels.map(({ label, count }) => item(label, label, count))}
            {counts.without > 0 && (
              <>
                <DropdownMenuSeparator />
                {item(WITHOUT_ABSCHNITT, t("withoutFull"), counts.without)}
              </>
            )}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {filter !== null && (
        <button
          type="button"
          aria-label={t("clear")}
          title={t("clear")}
          onClick={() => {
            onFilter(null)
            trigger.current?.focus()
          }}
          className="mr-1 flex size-6 shrink-0 items-center justify-center rounded-sm outline-none hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <X className="size-3.5" />
        </button>
      )}
    </div>
  )
}
