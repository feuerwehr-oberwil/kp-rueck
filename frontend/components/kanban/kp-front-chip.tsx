"use client"

import { useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { Check, Forward } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { FormMessage } from "@/components/ui/form-message"
import { CardPopoverContent } from "@/components/kanban/card-flag-popover"
import { useFieldSave } from "@/components/kanban/field-save-status"
import { apiClient } from "@/lib/api-client"
import { useOperations, type Operation } from "@/lib/contexts/operations-context"
import { useIntlLocale } from "@/lib/date-locale"
import { formatTime } from "@/lib/format-time"
import { queryKeys } from "@/lib/query/keys"
import { useReader } from "@/lib/query/reader"
import { cn } from "@/lib/utils"

/** The chip while KP Front may not have this version: what it says, and on hover what to do. */
const AMBER = {
  same: null,
  unknown: null,
  radio: null,
  changed: { label: "chipChanged", title: "chipChangedTitle" },
  unconfirmed: { label: "chipUnconfirmed", title: "chipUnconfirmedTitle" },
  correction_unconfirmed: { label: "chipCorrectionUnconfirmed", title: "chipCorrectionUnconfirmedTitle" },
} as const satisfies Record<NonNullable<Operation["kpFrontStatus"]>, { label: string; title: string } | null>

/** Whether the chip opens the popover: something to read out, or an «abgeglichen» to take back. */
function hasRadioAnswer(status: Operation["kpFrontStatus"]): boolean {
  return !!status && (status === "radio" || AMBER[status] !== null)
}

/**
 * «an KP Front 02:30» on a card KP Front has (kp-front-handoff-dialog.tsx). Grey like Nachbarhilfe:
 * a fact about where else the Einsatz lives. Amber like «Am Warten» while KP Front may not have
 * this version: somebody must say it by radio. Then – and once that is done, «✓ per Funk 02:41» –
 * it is a button for editors that opens `KpFrontRadioPopover` (`onOpen`; owner pick 6A,
 * 23.12.2026). Nothing on a card that was not handed over.
 */
export function KpFrontChip({ operation, onOpen, expanded }: {
  operation: Operation
  /** Omitted for viewers: the chip is a label then. */
  onOpen?: () => void
  expanded: boolean
}) {
  const t = useTranslations("kanban.kpFront")
  const locale = useIntlLocale()
  const status = operation.kpFrontStatus
  if (!operation.kpFrontHandoffAt) return null
  const amber = status ? AMBER[status] : null
  const time = formatTime(operation.kpFrontHandoffAt, locale)
  const radio = status === "radio" && operation.kpFrontRadioAt ? formatTime(operation.kpFrontRadioAt, locale) : null
  const button = !!onOpen && hasRadioAnswer(status)
  const content = (
    <>
      <Forward className="mt-0.5 h-3 w-3 flex-shrink-0" aria-hidden />
      <span className="min-w-0 line-clamp-2 break-words">
        {t(amber?.label ?? "chip", { time })}
        {radio && (
          <>
            {" · "}
            <Check className="-mt-0.5 inline h-3 w-3" aria-hidden /> {t("chipRadio", { time: radio })}
          </>
        )}
      </span>
    </>
  )
  return (
    <Badge
      asChild={button}
      variant="secondary"
      data-kp-front-status={status ?? undefined}
      title={amber ? t(amber.title) : button ? t("chipRadioTitle") : undefined}
      className={cn(
        "min-w-0 max-w-full shrink border text-xs px-1.5 py-0.5 font-normal leading-4 whitespace-normal flex items-start gap-1 text-left",
        amber ? "border-warning/60 bg-warning/15 text-warning-foreground" : "border-border bg-muted/60 text-muted-foreground",
        button && (amber ? "cursor-pointer hover:bg-warning/25" : "cursor-pointer hover:bg-muted"),
      )}
    >
      {button ? (
        <button
          type="button"
          aria-haspopup="dialog"
          aria-expanded={expanded}
          onClick={(e) => {
            e.stopPropagation()
            onOpen()
          }}
        >
          {content}
        </button>
      ) : (
        content
      )}
    </Badge>
  )
}

/**
 * The chip's popover beside the card: what to read out by radio, and «Per Funk abgeglichen» – or,
 * once that is said, «Zurücknehmen». Mounted inside the card's `<Popover>` while it is open.
 */
export function KpFrontRadioPopover({ operation, onDone }: { operation: Operation; onDone: () => void }) {
  if (!hasRadioAnswer(operation.kpFrontStatus)) return null
  return (
    <CardPopoverContent>
      {operation.kpFrontStatus === "radio" ? (
        <RadioDone operation={operation} onDone={onDone} />
      ) : (
        <RadioReadOut operation={operation} onDone={onDone} />
      )}
    </CardPopoverContent>
  )
}

/** Sends one of the two answers; the popover closes once the server has it. */
function useRadioAnswer(onDone: () => void) {
  const { refreshOperations } = useOperations()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const answer = async (send: () => Promise<unknown>, onRefused?: () => void) => {
    setBusy(true)
    setError(null)
    try {
      await send()
      // The broadcast tells every board; this one does not wait for it.
      void refreshOperations()
      onDone()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      onRefused?.()
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, answer }
}

function RadioReadOut({ operation, onDone }: { operation: Operation; onDone: () => void }) {
  const t = useTranslations("kanban.kpFront")
  const reader = useReader()
  const queryClient = useQueryClient()
  const { busy, error, answer } = useRadioAnswer(onDone)
  // A Meldung typed here and not stored yet is not in the list: it waits for the save, and a
  // Meldung that did not reach the server is not confirmed (as in the hand-over dialog).
  const meldung = useFieldSave(operation.id, "notes", operation.notes)
  const saving = meldung.entry?.status === "pending" || meldung.entry?.status === "saving"
  // The server's version, not the board's: the answer carries its fingerprint back, so nobody
  // confirms a card that changed while it was read out. No rows while it is read anew: the ones
  // from an earlier opening may be old, and somebody would start to read them out.
  const preview = useQuery({
    queryKey: queryKeys.kpFrontPreview.of(reader, operation.id),
    queryFn: () => apiClient.getKpFrontPreview(operation.id),
    enabled: !saving,
  })
  const shown = preview.isError || preview.isFetching || saving ? undefined : preview.data
  const rows: Array<[label: string, value: string, className?: string]> = []
  if (shown) {
    const { alarm, read_also: also } = shown
    rows.push([t("place"), alarm.address ?? "–", "font-medium"])
    rows.push(
      alarm.lat != null && alarm.lng != null
        ? [t("pin"), `${alarm.lat.toFixed(5)}, ${alarm.lng.toFixed(5)}`, "font-mono tabular-nums"]
        : // Said, not left out: KP Front may still show a pin that was taken off here.
          [t("pin"), t("pinNone")],
    )
    rows.push([t("meldung"), shown.meldung || "–", "max-h-40 overflow-y-auto whitespace-pre-line"])
    // The rest only where KP Front may have something else.
    if (also.includes("title")) rows.push([t("titleRow"), alarm.title])
    if (also.includes("type")) rows.push([t("type"), alarm.type])
    if (also.includes("priority")) rows.push([t("priority"), t(alarm.priority === "HIGH" ? "priorityHigh" : "priorityLow")])
  }
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">{t("radioTitle")}</p>
      {preview.isError && !preview.isFetching ? (
        <FormMessage>
          {preview.error.message}{" "}
          <button type="button" className="font-medium underline underline-offset-2" onClick={() => void preview.refetch()}>
            {t("reloadList")}
          </button>
        </FormMessage>
      ) : (
        <dl
          aria-busy={!shown}
          className="grid min-h-16 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-lg bg-muted/60 px-2.5 py-2 text-xs"
        >
          {rows.map(([label, value, className]) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className={cn("min-w-0 break-words", className)}>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      <p className="text-xs text-muted-foreground">{t("radioHint")}</p>
      <FormMessage tone="advice">{meldung.failed ? t("radioUnsaved") : null}</FormMessage>
      <FormMessage>{error}</FormMessage>
      <div className="flex items-center justify-end gap-2">
        <Button type="button" variant="ghost" size="xs" onClick={onDone}>
          {t("radioClose")}
        </Button>
        <Button
          type="button"
          size="xs"
          disabled={busy || !shown || meldung.failed}
          onClick={() =>
            shown &&
            void answer(
              () => apiClient.markKpFrontRadio(operation.id, shown.fingerprint),
              // The card changed while it was read out: the list shows the new version.
              () => void queryClient.resetQueries({ predicate: queryKeys.kpFrontPreview.byId(operation.id) }),
            )
          }
        >
          <Check aria-hidden />
          {t("radioConfirm")}
        </Button>
      </div>
    </div>
  )
}

function RadioDone({ operation, onDone }: { operation: Operation; onDone: () => void }) {
  const t = useTranslations("kanban.kpFront")
  const locale = useIntlLocale()
  const { busy, error, answer } = useRadioAnswer(onDone)
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">
        {t("radioDone", { time: operation.kpFrontRadioAt ? formatTime(operation.kpFrontRadioAt, locale) : "–" })}
      </p>
      <FormMessage>{error}</FormMessage>
      <div className="flex items-center justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={busy}
          onClick={() => void answer(() => apiClient.clearKpFrontRadio(operation.id))}
        >
          {t("radioUndo")}
        </Button>
        {/* The focus lands here, not on «Zurücknehmen»: an Enter right after the click undoes nothing. */}
        <Button type="button" size="xs" autoFocus onClick={onDone}>
          {t("radioClose")}
        </Button>
      </div>
    </div>
  )
}
