"use client"

import { useState } from "react"
import { useTranslations } from "next-intl"
import { CheckCircle2, ChevronDown, FileText } from "lucide-react"

import { DetailGroupHeading } from "@/components/kanban/detail-field"
import { useFieldThread } from "@/components/kanban/field-reports-row"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import type { Operation } from "@/lib/contexts/operations-context"
import type { IncidentTimelineState } from "@/lib/hooks/use-incident-timeline"
import { formatTime } from "@/lib/format-time"
import { cn } from "@/lib/utils"

/**
 * «Feld» in the phone Einsatz sheet: the state of the Schadenplatz-Rapport, and what the field
 * said, newest first, behind one tap. Read-only: writing stays on the desk's Feld tab. The words
 * come from the same thread as there; the KP's own messages to the squad and arrivals the GPS
 * stamped are left out, because nobody in the field said them. Nothing at all while nothing came
 * from the field – a read that failed says so instead, because it does not know. `defaultOpen`: a pointer to the Feld tab opened the sheet.
 */
export function PhoneFieldBlock({
  operation,
  timeline,
  defaultOpen,
}: {
  operation: Operation
  timeline: IncidentTimelineState
  defaultOpen: boolean
}) {
  const t = useTranslations("incidents.mobileDetail")
  const tState = useTranslations("feld.rapportState")
  const tThread = useTranslations("feld.kp")
  const tTabs = useTranslations("kanban.detail.tabs")
  const [open, setOpen] = useState(defaultOpen)
  const said = useFieldThread(operation, timeline.events)
    .filter((entry) => !entry.toField && !entry.byAutomation)
    .reverse()

  const filed = Boolean(operation.hasSchadenplatzRapport)
  const draft = !filed && Boolean(operation.hasSchadenplatzRapportDraft)
  const unread = timeline.failed && !timeline.events
  if (!filed && !draft && said.length === 0 && !unread) return null

  const state = (
    <span className="flex min-w-0 items-center gap-2 text-sm font-medium">
      {filed ? (
        <CheckCircle2 className="size-4 shrink-0 text-success" />
      ) : (
        <FileText className="size-4 shrink-0 text-muted-foreground" />
      )}
      {filed ? tState("submitted") : draft ? t("rapportDraft") : t("rapportNone")}
    </span>
  )

  return (
    <div>
      <DetailGroupHeading icon={<FileText className="h-3.5 w-3.5 shrink-0" />}>{tTabs("rapport")}</DetailGroupHeading>
      <Collapsible open={open} onOpenChange={setOpen} className="rounded-lg border border-border bg-card">
        {said.length === 0 ? (
          <div className="flex min-h-11 items-center px-3 py-2">{state}</div>
        ) : (
          <>
            <CollapsibleTrigger className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              {state}
              <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                {t("fieldMessages", { count: said.length })}
              </span>
              <ChevronDown
                aria-hidden
                className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")}
              />
            </CollapsibleTrigger>
            <CollapsibleContent>
              <ol className="space-y-2 border-t border-border px-3 py-2.5">
                {said.map((entry, index) => (
                  <li key={`${entry.at.toISOString()}:${index}`} className="flex gap-3 text-sm">
                    <time dateTime={entry.at.toISOString()} className="shrink-0 font-mono text-xs leading-5 text-muted-foreground">
                      {formatTime(entry.at)}
                    </time>
                    <span className="min-w-0 whitespace-pre-wrap break-words">{entry.label ?? entry.message}</span>
                  </li>
                ))}
              </ol>
            </CollapsibleContent>
          </>
        )}
      </Collapsible>
      {unread && (
        <p className="mt-1 text-xs text-destructive">
          {tThread("messagesLoadFailed")}{" "}
          <button type="button" onClick={timeline.reload} className="relative hit-area underline">
            {tThread("messagesRetry")}
          </button>
        </p>
      )}
    </div>
  )
}
