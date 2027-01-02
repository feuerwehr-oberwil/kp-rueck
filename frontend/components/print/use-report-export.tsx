"use client"

import { useCallback, useState, type ReactNode } from "react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"

import { useAuth } from "@/lib/contexts/auth-context"
import { useStandby } from "@/lib/contexts/standby-context"
import { lazySurface } from "@/lib/lazy-surface"

import { downloadEventExport } from "./event-export"
import type { ReportEvent } from "./report-form"

/** The form, in a chunk of its own: it is mounted only while it is open. Declared here and not
 *  in `components/lazy-surfaces.ts`: that list is part of the phone pages (`/feld`, `/alarm`),
 *  which never open this form, and an entry there costs them first-screen bytes. */
const ReportForm = lazySurface(() => import("./report-form").then((m) => m.ReportForm), {
  close: (props) => props.onClose(),
})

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
