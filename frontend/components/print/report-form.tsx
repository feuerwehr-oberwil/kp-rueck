"use client"

import { useCallback, useState, type ReactNode } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { toast } from "sonner"

import { DetailField } from "@/components/kanban/detail-field"
import { Button } from "@/components/ui/button"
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
import type { ApiEvent } from "@/lib/api/types/events"
import { useAuth } from "@/lib/contexts/auth-context"
import { useStandby } from "@/lib/contexts/standby-context"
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
type ReportEvent = { id: string; name: string }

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

/**
 * «Einsatztagebuch (PDF)», the one way every menu makes it.
 *
 * `requestReport(event)` opens the form for somebody who may edit THAT Ereignis – an editor or
 * admin, on the system that leads it (the page «Ereignisse» makes the paper of an Ereignis
 * that is not the open one): the four values, saved on the Ereignis, then the PDF. Everybody
 * else gets the PDF at once. Render `reportForm`
 * once beside the menu. `pendingId` is the Ereignis whose PDF is being made without the form.
 */
export function useReportExport(): {
  requestReport: (event: ReportEvent) => void
  reportForm: ReactNode
  pendingId: string | null
} {
  const t = useTranslations("print.reportForm")
  // `user.role`, not `isEditor`: that one is switched off while the OPEN Ereignis is led elsewhere.
  const { user } = useAuth()
  const standby = useStandby()
  const mayEdit = useCallback(
    (eventId: string) =>
      (user?.role === "editor" || user?.role === "admin") &&
      (standby.leads.get(eventId)?.holder ?? "hosted") === (standby.mirror ? "standby" : "hosted"),
    [user?.role, standby.leads, standby.mirror],
  )
  const [event, setEvent] = useState<ReportEvent | null>(null)
  const [pendingId, setPendingId] = useState<string | null>(null)

  const requestReport = useCallback(
    (target: ReportEvent) => {
      if (mayEdit(target.id)) {
        setEvent(target)
        return
      }
      setPendingId(target.id)
      downloadEventExport(target.id, target.name, "report")
        .catch((error: unknown) =>
          toast.error(t("pdfFailed"), { description: error instanceof Error ? error.message : undefined }),
        )
        .finally(() => setPendingId(null))
    },
    [mayEdit, t],
  )

  return {
    requestReport,
    reportForm: event ? <ReportForm key={event.id} event={event} onClose={() => setEvent(null)} /> : null,
    pendingId,
  }
}

/** The form: loads the saved values, saves what was changed, then makes the PDF and closes.
 *  A save that fails keeps the form open with everything typed, and makes no PDF. */
function ReportForm({ event, onClose }: { event: ReportEvent; onClose: () => void }) {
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
  const changes = saved && typed ? changedValues(saved, typed) : null
  // Dirty until the save succeeded: a reload during a save that then fails would lose the text.
  const guard = useUnsavedChangesWarning({ isDirty: changes !== null, isOpen: true, onClose })

  const submit = async () => {
    if (busy) return
    setBusy(true)
    setSaveFailed(null)
    try {
      if (changes) {
        try {
          queryClient.setQueryData(key, await apiClient.updateEvent(event.id, changes))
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
          <Button onClick={() => void submit()} disabled={busy || (!values && !read.isError)}>
            {busy && <ShellLoader className="size-4" />}
            {t(busy ? "working" : changes ? "saveAndCreate" : "create")}
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialog>
      <UnsavedChangesDialog {...guard.dialogProps} />
    </>
  )
}
