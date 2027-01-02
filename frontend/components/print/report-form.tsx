"use client"

import { useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useLocale, useTranslations } from "next-intl"
import { toast } from "sonner"

import { DetailField } from "@/components/kanban/detail-field"
import { Button } from "@/components/ui/button"
import { FormMessage } from "@/components/ui/form-message"
import { Input } from "@/components/ui/input"
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogFooter,
} from "@/components/ui/responsive-dialog"
import { RetryNotice } from "@/components/ui/retry-notice"
import { LoadingStatus, ShellLoader } from "@/components/ui/shell-loader"
import { Textarea } from "@/components/ui/textarea"
import { UnsavedChangesDialog } from "@/components/ui/unsaved-changes-dialog"
import { apiClient } from "@/lib/api-client"
import { fromLocalInput, toLocalInput } from "@/lib/attendance-times"
import type { ApiEvent } from "@/lib/api/types/events"
import { useUnsavedChangesWarning } from "@/lib/hooks/use-unsaved-changes-warning"
import { queryKeys } from "@/lib/query/keys"
import { useReader } from "@/lib/query/reader"
import { storable } from "@/lib/utils/storable-text"

import { downloadEventExport } from "./event-export"

/** The values of an Ereignis that print in its Einsatztagebuch, with the length the server
 *  takes (`REPORT_FIELDS`, backend `schemas/events.py`). An empty one prints as a line for the pen. */
const FIELDS = [
  { key: "einsatzleiter", maxLength: 100, lines: 1 },
  { key: "rueckmeldung_elz", maxLength: 255, lines: 1 },
  { key: "partner", maxLength: 255, lines: 1 },
  { key: "kurzbericht", maxLength: 2000, lines: 5 },
] as const

type FieldKey = (typeof FIELDS)[number]["key"]
type Values = Record<FieldKey, string>
export type ReportEvent = { id: string; name: string }

const valuesOf = (event: Pick<ApiEvent, FieldKey>): Values => ({
  einsatzleiter: event.einsatzleiter ?? "",
  rueckmeldung_elz: event.rueckmeldung_elz ?? "",
  partner: event.partner ?? "",
  kurzbericht: event.kurzbericht ?? "",
})

/** What differs from `saved`, as the server stores it – trimmed, without the characters it
 *  drops (`storable`), a one-line value with one space for every run of white space; null
 *  when nothing does. */
export function changedValues(saved: Values, typed: Values): Partial<Values> | null {
  const stored = ({ key, lines }: (typeof FIELDS)[number]) => {
    const text = storable(typed[key]).trim()
    return lines === 1 ? text.replace(/\s+/g, " ") : text
  }
  const changed = FIELDS.filter((field) => stored(field) !== saved[field.key]).map(
    (field) => [field.key, stored(field)] as const,
  )
  return changed.length > 0 ? Object.fromEntries(changed) : null
}

/** The Einsatzende to save – an instant, or null to take it away – when `typed` (ISO, "" for an
 *  emptied field, undefined while untouched) is another moment than `shown`, the one the field
 *  started with: the stored Einsatzende, else the archive time, which the paper prints anyway. */
export function changedEnd(shown: string, typed: string | undefined): { einsatzende: string | null } | null {
  if (typed === undefined) return null
  const same = typed === "" || shown === "" ? typed === shown : new Date(typed).getTime() === new Date(shown).getTime()
  return same ? null : { einsatzende: typed || null }
}

/** The form: loads the saved values, saves what was changed, then makes the PDF and closes.
 *  A save that fails keeps the form open with everything typed, and makes no PDF. */
export function ReportForm({ event, onClose }: { event: ReportEvent; onClose: () => void }) {
  const t = useTranslations("print.reportForm")
  const queryClient = useQueryClient()
  const key = queryKeys.eventReportValues.of(useReader(), event.id)
  // No cache between two openings: the form starts from what the server holds now.
  const read = useQuery({
    queryKey: key,
    queryFn: () => apiClient.getEvent(event.id, { skipToast: true }),
    gcTime: 0,
  })
  const saved = read.data ? valuesOf(read.data) : null
  // The Einsatzende starts with the archive time: the last Einsatz is closed before the cleaning
  // up is done, so the operator moves it later. Untouched, nothing is saved for it.
  const shownEnd = read.data?.einsatzende ?? read.data?.archived_at ?? ""
  const [typedEnd, setTypedEnd] = useState<string>()
  const end = typedEnd ?? shownEnd
  const begin = read.data?.created_at
  const endBeforeBegin = end !== "" && begin !== undefined && new Date(end) < new Date(begin)
  const locale = useLocale()
  // What the operator typed; null until the first key, so the fields show `saved`.
  const [typed, setTyped] = useState<Values | null>(null)
  const values = typed ?? saved
  const [busy, setBusy] = useState(false)
  const [saveFailed, setSaveFailed] = useState<string | null>(null)

  const labels: Values = {
    einsatzleiter: t("fields.einsatzleiter"),
    rueckmeldung_elz: t("fields.rueckmeldungElz"),
    partner: t("fields.partner"),
    kurzbericht: t("fields.kurzbericht"),
  }
  const textChanges = saved && typed ? changedValues(saved, typed) : null
  const endChange = read.data ? changedEnd(shownEnd, typedEnd) : null
  const changes = textChanges || endChange ? { ...textChanges, ...endChange } : null
  // Dirty until the save succeeded: a reload during a save that then fails would lose the text.
  const guard = useUnsavedChangesWarning({ isDirty: changes !== null, isOpen: true, onClose })

  const submit = async () => {
    if (busy || endBeforeBegin) return
    setBusy(true)
    setSaveFailed(null)
    try {
      if (changes) {
        try {
          queryClient.setQueryData(key, await apiClient.updateEvent(event.id, changes))
          // The field follows what is stored now (an emptied one shows the archive time again).
          setTypedEnd(undefined)
        } catch (error) {
          setSaveFailed(error instanceof Error ? error.message : "")
          return
        }
      }
      try {
        await downloadEventExport(event.id, event.name, "report")
        onClose()
      } catch (error) {
        toast.error(t("pdfFailed"), { description: error instanceof Error ? error.message : undefined })
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <ResponsiveDialog
        open
        // While it saves, nothing closes the form: a save that then fails still has the text.
        onOpenChange={(open) => !busy && guard.handleOpenChange(open)}
        title={t("title")}
        description={t("description", { name: event.name })}
        size="md"
      >
        <ResponsiveDialogBody className="space-y-1" sheetClassName="space-y-1">
          {!values && !read.isError && (
            <LoadingStatus size="surface" className="py-8">
              {t("loading")}
            </LoadingStatus>
          )}
          {!values && read.isError && (
            <RetryNotice title={t("notLoaded")} detail={t("notLoadedDetail")} onRetry={() => void read.refetch()} />
          )}
          {values && (
            <DetailField label={t("fields.einsatzende")} htmlFor="report-einsatzende">
              <Input
                id="report-einsatzende"
                type="datetime-local"
                value={toLocalInput(end)}
                disabled={busy}
                aria-invalid={endBeforeBegin || undefined}
                aria-describedby={endBeforeBegin ? "report-einsatzende-problem" : undefined}
                onChange={(change) => setTypedEnd(fromLocalInput(change.target.value, shownEnd))}
              />
              <FormMessage id="report-einsatzende-problem" className="mt-1.5">
                {endBeforeBegin &&
                  t("endBeforeBegin", {
                    begin: new Date(begin).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" }),
                  })}
              </FormMessage>
            </DetailField>
          )}
          {values &&
            FIELDS.map(({ key, maxLength, lines }) => {
              const id = `report-${key}`
              const control = {
                id,
                value: values[key],
                maxLength,
                disabled: busy,
                onChange: (change: { target: { value: string } }) =>
                  setTyped({ ...values, [key]: change.target.value }),
              }
              return (
                <DetailField key={key} label={labels[key]} htmlFor={id} alignStart={lines > 1}>
                  {lines > 1 ? <Textarea rows={lines} {...control} /> : <Input {...control} />}
                </DetailField>
              )
            })}
          {saveFailed !== null && (
            <RetryNotice title={t("notSaved")} detail={saveFailed || undefined} className="mt-2" />
          )}
        </ResponsiveDialogBody>
        <ResponsiveDialogFooter>
          <Button variant="outline" onClick={guard.requestClose} disabled={busy}>
            {t("cancel")}
          </Button>
          <Button onClick={() => void submit()} disabled={busy || endBeforeBegin || (!values && !read.isError)}>
            {busy && <ShellLoader className="size-4" />}
            {t(busy ? "working" : changes ? "saveAndCreate" : "create")}
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialog>
      <UnsavedChangesDialog {...guard.dialogProps} />
    </>
  )
}
