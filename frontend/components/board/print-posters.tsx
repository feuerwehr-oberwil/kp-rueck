"use client"

import { useState } from "react"
import { QRCodeSVG } from "qrcode.react"
import { useTranslations } from "next-intl"
import { Printer } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { ShellLoader } from "@/components/ui/shell-loader"
import { apiClient, type ApiPrinterStatus } from "@/lib/api-client"
import { checklistOverridesKey } from "@/lib/checklist-tasks"
import { usePrintJobToast } from "@/lib/hooks/use-print-job-toast"
import { queueLinkQrPrint } from "@/lib/link-qr-print"
import { isBooleanRecord, readJson, writeJson } from "@/lib/utils/safe-storage"

/** A second tap this soon after the last print asks first. */
const ASK_AGAIN_MS = 60_000
/** When this page last printed them, per Ereignis: it outlives the panel. */
const lastPrinted = new Map<string, number>()

const POSTERS = ["checkIn", "alarm", "feld"] as const
type Poster = (typeof POSTERS)[number]
const LINK_KIND = { checkIn: "checkin", alarm: "alarm", feld: "feld" } as const
/** The checklist steps these posters do and that only a tick can close. */
const DONE_STEPS = { "share-alarm-link": true, "share-feld-link": true }

type Links = Record<Poster, { url: string; validUntil: string | null }>

export const printerReady = (status: Pick<ApiPrinterStatus, "enabled" | "agent_online"> | null): boolean =>
  !!status?.enabled && !!status.agent_online

async function posterLinks(eventId: string): Promise<Links> {
  const [checkIn, alarm, feld] = await Promise.all([
    apiClient.generateCheckInLink(eventId),
    apiClient.generateAlarmLink(eventId),
    apiClient.generateFeldLink(eventId),
  ])
  const full = ({ link, valid_until }: typeof feld) => ({
    url: `${window.location.origin}${link}`,
    validUntil: valid_until ?? null,
  })
  return { checkIn: full(checkIn), alarm: full(alarm), feld: full(feld) }
}

/**
 * «Alle QR drucken»: the check-in and the alarm poster once, the Feld poster once per vehicle. The
 * printer is asked at the tap: when it does not answer, or a job is refused, the codes come up on the screen instead.
 * The posters it printed tick their steps in the checklist (`onPrinted`: read them again).
 */
export function PrintPosters({
  eventId,
  vehicleCount,
  onPrinted,
}: {
  eventId: string
  vehicleCount: number
  onPrinted: () => void
}) {
  const t = useTranslations("kanban.startPanel.posters")
  const tSlip = useTranslations("checklist.setup")
  const trackPrint = usePrintJobToast()
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState(false)
  const [codes, setCodes] = useState<{ links: Links; feldCode: string | null; failed: boolean } | null>(null)

  const showCodes = async (links: Links, failed: boolean) => {
    const feldCode = await apiClient.getFeldAccess(eventId).then((access) => access.code, () => null)
    setCodes({ links, feldCode, failed })
  }

  const print = async () => {
    setBusy(true)
    const copies: Poster[] = ["checkIn", "alarm", ...Array.from({ length: Math.max(1, vehicleCount) }, () => "feld" as const)]
    let sent = 0
    let links: Links | null = null
    try {
      const [status, minted] = await Promise.all([apiClient.getPrinterStatus().catch(() => null), posterLinks(eventId)])
      links = minted
      if (!printerReady(status)) {
        await showCodes(minted, false)
        return
      }
      let last = ""
      for (const poster of copies) {
        const job = await queueLinkQrPrint(LINK_KIND[poster], eventId, {
          ...minted[poster],
          title: tSlip(`${poster}Title`),
          subtitle: tSlip(`${poster}Subtitle`),
        })
        last = job.id
        sent++
        lastPrinted.set(eventId, Date.now())
      }
      trackPrint(last, { sentTitle: t("sent", { count: copies.length }), subject: t("subject") })
      const stepsKey = checklistOverridesKey(eventId)
      writeJson(stepsKey, { ...readJson(stepsKey, isBooleanRecord, {}), ...DONE_STEPS })
      onPrinted()
    } catch (error) {
      console.error("Printing the posters failed:", error)
      toast.error(t("failed", { sent, total: copies.length }), {
        description: error instanceof Error ? error.message : undefined,
      })
      if (links) await showCodes(links, true)
    } finally {
      setBusy(false)
    }
  }

  const tap = () => {
    if (Date.now() - (lastPrinted.get(eventId) ?? 0) < ASK_AGAIN_MS) setAsking(true)
    else void print()
  }

  return (
    <>
      <Button variant="outline" onClick={tap} disabled={busy}>
        {busy ? <ShellLoader className="size-4" /> : <Printer className="size-4" />}
        {t("printAll")}
      </Button>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t("againTitle")}
        description={t("againDescription", { count: Math.max(1, vehicleCount) + 2 })}
        confirmText={t("againConfirm")}
        initialFocus="cancel"
        onConfirm={() => void print()}
      />
      <Dialog open={codes !== null} onOpenChange={(open) => !open && setCodes(null)}>
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>{t(codes?.failed ? "failedTitle" : "offTitle")}</DialogTitle>
            <DialogDescription>{t(codes?.failed ? "failedDescription" : "offDescription")}</DialogDescription>
          </DialogHeader>
          {codes && (
            <ul className="grid gap-4 py-2 sm:grid-cols-3">
              {POSTERS.map((poster) => (
                <li key={poster} className="flex flex-col items-center gap-2 text-center text-sm">
                  <div className="rounded-md bg-white p-3">
                    <QRCodeSVG value={codes.links[poster].url} size={150} level="M" title={tSlip(`${poster}Title`)} />
                  </div>
                  <span className="font-medium">{tSlip(`${poster}Title`)}</span>
                  {poster === "feld" && codes.feldCode && (
                    <span className="text-muted-foreground">
                      {t("feldCode")} <span className="font-mono text-base text-foreground">{codes.feldCode}</span>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}
