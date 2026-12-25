"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { useTranslations } from "next-intl"
import { AlertTriangle, Copy, Check, Printer, X, Radio, Siren, Waypoints } from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { SubjectLine } from "@/components/ui/subject-line"
import { incidentSubject } from "@/lib/incident-types"
import { useOperations, type Operation, type Material } from "@/lib/contexts/operations-context"
import { rekoDangerWords } from "@/lib/contexts/operations/mapping"
import { formatWhatsAppMessage } from "@/lib/whatsapp-formatter"
import { getMessageTemplates } from "@/lib/message-template"
import { copyToClipboard } from "@/lib/utils"
import { toast } from "sonner"
import { apiClient } from "@/lib/api-client"
import { usePrintJobToast } from "@/lib/hooks/use-print-job-toast"
import { useGroups } from "@/lib/contexts/groups-context"
import { useVehicleDriverState, type VehicleDrivers } from "@/lib/hooks/use-vehicle-drivers"
import { auftragRadio, routeDeployment, stopAddress } from "@/lib/auftrag-radio"
import { deploymentSegments, incidentAnnouncement, stopSpecial } from "@/lib/radio-announcement"
import { findAuftragForStop } from "@/lib/kanban-utils"
import { RadioQuote } from "@/components/kanban/radio-quote"
import type { GroupResources } from "@/lib/types/groups"
import { usePersonNaming } from "@/components/person-name"

const NO_ROUTE_RESOURCES: GroupResources = { vehicles: [], personnel: [], materials: [] }

/** Statuses that mean "nobody has been sent here yet". Anything else says the
 *  Auftrag is already under way, which is what closes the batch offer. */
const PRE_DISPATCH_STATUSES = new Set(["incoming", "reko", "reko_done"])

interface DisponiertTransitionDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  operation: Operation | null
  /** «Funkdurchsage wiederholen»: the Einsatz is already out. Same text, own title, and
   *  nothing that dispatches (the batch offer for the other stops stays away). */
  repeat?: boolean
  materials: Material[]
  printerEnabled?: boolean
  vehicleDrivers?: VehicleDrivers
  funkrufname?: string
  diveraEnabled?: boolean
  onSendDivera?: (operation: Operation) => void
}

export function DisponierTransitionDialog({
  open,
  onOpenChange,
  operation,
  repeat = false,
  materials,
  printerEnabled,
  vehicleDrivers,
  funkrufname = "Omega",
  diveraEnabled,
  onSendDivera,
}: DisponiertTransitionDialogProps) {
  const t = useTranslations('kanban')
  const tPrint = useTranslations('print.toasts')
  const tWhatsapp = useTranslations('notifications.whatsapp')
  const trackPrint = usePrintJobToast()
  const { groups, recordAnnouncement } = useGroups()
  const { operations, changeStatusToTop, requestVehicleDriver } = useOperations()
  const { text: personText } = usePersonNaming()
  // Driver names weren't reaching the message before (the prop was never passed),
  // so the WhatsApp "Fahrer:" line was always blank — load them here.
  const { drivers: liveVehicleDrivers, loaded: liveDriversLoaded } = useVehicleDriverState()
  const [whatsappCopied, setWhatsappCopied] = useState(false)
  const [isPrinting, setIsPrinting] = useState(false)
  // The full-vs-short decision is frozen when the dialog opens: a re-render (a group
  // refresh) must not turn a full Auftragsdurchsage into the short form while the
  // Einsatzleiter is still reading it out. Opening records NOTHING (hunt 2026-11-24):
  // only «Durchgegeben» does – see `markSpoken`.
  const [frozenFull, setFrozenFull] = useState<boolean | null>(null)
  const announcedKeyRef = useRef<string | null>(null)
  // The (Auftrag, stop) whose Funkdurchsage was confirmed as spoken in this dialog.
  const [spokenKey, setSpokenKey] = useState<string | null>(null)

  // A grouped incident carries no resources itself — the Auftrag (route) owns
  // them. Resolve the route's resources + stop position so both the Funkdurchsage
  // and the WhatsApp message reflect what's actually assigned.
  const auftrag = findAuftragForStop(groups, operation)
  const groupRes = operation?.auftragResources ?? null
  const addressPlaceholder = t('disponiert.addressPlaceholder')

  const radio = useMemo(() => {
    if (!operation || !auftrag || !groupRes) return null
    return auftragRadio(t, {
      group: auftrag,
      operation,
      resources: groupRes,
      operations,
      materials,
      funkrufname,
      fallbackAddress: addressPlaceholder,
      forceFull: frozenFull ?? undefined,
      personText,
    })
  }, [operation, auftrag, groupRes, operations, materials, funkrufname, addressPlaceholder, frozenFull, t, personText])

  // Freeze full-vs-short once per (Auftrag, stop) the dialog opens for. The ref keeps
  // it to once even though `radio` gets a fresh identity on every group refresh.
  useEffect(() => {
    if (!open) {
      announcedKeyRef.current = null
      setFrozenFull(null)
      setSpokenKey(null)
      return
    }
    if (!radio || !auftrag || !operation) return
    const key = `${auftrag.id}:${operation.id}`
    if (announcedKeyRef.current === key) return
    announcedKeyRef.current = key
    setFrozenFull(radio.full)
  }, [open, radio, auftrag, operation])

  // «Durchgegeben»: the text on screen was read out. Only this records it – the next stop
  // of the route then gets the short continuation, and «Funkdurchsage wiederholen» shows
  // the time. Closing, a copy or a print says nothing about the radio. The dialog stays
  // open (the batch offer and the Aufgebot are still to come); the button turns into a tick.
  const markSpoken = () => {
    if (!radio || !auftrag || !operation) return
    void recordAnnouncement(auftrag.id, { fingerprint: radio.fingerprint, stopId: operation.id, full: radio.full })
    setSpokenKey(`${auftrag.id}:${operation.id}`)
  }

  if (!operation) return null

  const effectiveVehicleDrivers = vehicleDrivers ?? liveVehicleDrivers

  /**
   * The rest of the Auftrag, when this is the first stop to go out.
   *
   * A route is driven by one squad in one go — the KP disponiert the Auftrag,
   * not a stop — but the board only knows how to move one card, so the other
   * stops sat in «Eingegangen» looking unhandled while the crew was already
   * working them. This offers the whole batch **once**: the moment any later
   * stop is dispatched, the Auftrag is under way and each further one is the
   * ordinary "next stop" move the Funkdurchsage above already describes.
   */
  const pendingStops = auftrag
    ? operations.filter(
        (op) =>
          op.id !== operation.id &&
          auftrag.stopIds.includes(op.id) &&
          PRE_DISPATCH_STATUSES.has(op.status),
      )
    : []
  const siblingsAlreadyOut = auftrag
    ? operations.some(
        (op) =>
          op.id !== operation.id && auftrag.stopIds.includes(op.id) && !PRE_DISPATCH_STATUSES.has(op.status),
      )
    : false
  const offerBatch = !repeat && pendingStops.length > 0 && !siblingsAlreadyOut

  // «disponiert» counts what the server saved; a refused stop has said so itself.
  const dispatchWholeAuftrag = async () => {
    onOpenChange(false)
    const written = await Promise.all(pendingStops.map((stop) => changeStatusToTop(stop.id, "enroute")))
    const count = written.filter(Boolean).length
    if (count > 0) toast.success(t("disponiert.auftragBatchDone", { count }))
  }

  const stopIndex = auftrag ? auftrag.stopIds.indexOf(operation.id) : -1
  const auftragCtx = auftrag
    ? {
        name: auftrag.name,
        stopPos: stopIndex >= 0 ? stopIndex + 1 : operation.groupPosition + 1,
        stopTotal: auftrag.stopIds.length,
      }
    : null

  const handleCopyWhatsApp = async () => {
    try {
      const { whatsappIncident } = await getMessageTemplates()
      const message = formatWhatsAppMessage({
        operation,
        materials,
        // Only a loaded map may say «ohne Fahrer»; before that nothing is known.
        vehicleDrivers: driversKnown ? effectiveVehicleDrivers : undefined,
        auftrag: auftragCtx,
        template: whatsappIncident,
        personText,
      })
      await copyToClipboard(message)
    } catch (error) {
      console.error('Failed to copy WhatsApp message:', error)
      toast.error(tWhatsapp('copyFailedTitle'), { description: tWhatsapp('copyFailedDescription') })
      return
    }
    setWhatsappCopied(true)
    toast.success(t('disponiert.whatsappCopied'))
    setTimeout(() => setWhatsappCopied(false), 2000)
  }

  const handlePrint = async () => {
    setIsPrinting(true)
    try {
      const job = await apiClient.queueAssignmentPrint(operation.id)
      trackPrint(job.id, { sentTitle: t('common.printJobSent'), subject: tPrint('subjectSlip') })
    } catch {
      toast.error(t('common.printFailed'))
    } finally {
      setIsPrinting(false)
    }
  }

  // Effective resources = the incident's own UNION the Auftrag's (empty on a
  // grouped stop, so the union is what's really assigned).
  const deployment = routeDeployment(operation, groupRes ?? NO_ROUTE_RESOURCES, materials, personText)
  const hasResources = deploymentSegments(t, deployment).length > 0

  // Vehicles going out with nobody driving them — the Einsatz's own and the
  // Auftrag's alike. Said here, where the dispatch is passed on (radio,
  // WhatsApp, slip), with the fix one tap away; never a block.
  const driversKnown = vehicleDrivers !== undefined || liveDriversLoaded
  const driverlessVehicles = driversKnown && !deployment.zuFuss
    ? deployment.vehicles
        .filter((vehicle) => !effectiveVehicleDrivers.get(vehicle.vehicleId))
        .map((vehicle) => ({ name: vehicle.name, id: vehicle.vehicleId }))
    : []

  // Home-town-free address for the dialog text and Funkdurchsage quote.
  const location = stopAddress(operation, addressPlaceholder)

  // A stop in an Auftrag announces the whole route the first time and only
  // itself afterwards; a lone incident always announces itself.
  const segments = radio
    ? radio.segments
    : incidentAnnouncement(t, {
        funkrufname,
        address: location,
        deployment,
        special: stopSpecial(t, {
          dangerTypes: rekoDangerWords(operation.rekoSummary),
          nachbarhilfe: operation.nachbarhilfe,
          nachbarhilfeNote: operation.nachbarhilfeNote,
        }),
      })

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t(repeat ? 'disponiert.repeatTitle' : 'disponiert.title')}</DialogTitle>
          {/* The Einsatz is the window's subject line (#14): the number is what goes over the radio. */}
          <DialogDescription asChild>
            <div>
              <SubjectLine subject={incidentSubject(operation)} />
            </div>
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          {/* Radio announcement help */}
          <div className="rounded-lg border border-border bg-muted/30 p-3 space-y-1.5">
            <div className="flex items-center gap-2 text-sm font-medium">
              <Radio className="h-4 w-4 text-muted-foreground" />
              {t('disponiert.funkdurchsage')}
            </div>
            <RadioQuote segments={segments} />
            {!hasResources && (
              <p className="text-xs text-muted-foreground">
                {t('disponiert.noResourcesHint')}
              </p>
            )}
            {auftragCtx && (
              <p className="text-xs text-muted-foreground">
                {t('disponiert.auftragContext', { name: auftragCtx.name, pos: auftragCtx.stopPos, total: auftragCtx.stopTotal })}
              </p>
            )}
          </div>

          {driverlessVehicles.length > 0 && (
            <div className="space-y-1.5 rounded-lg border border-warning/40 bg-warning/10 p-3">
              {driverlessVehicles.map((vehicle) => (
                <div key={vehicle.id} className="flex items-center justify-between gap-2">
                  <p className="flex min-w-0 items-center gap-1.5 text-sm text-warning-foreground">
                    <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
                    <span className="truncate">{t("driverNote.missingNamed", { vehicle: vehicle.name })}</span>
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    className="shrink-0"
                    onClick={() => requestVehicleDriver({ vehicleId: vehicle.id, vehicleName: vehicle.name })}
                  >
                    {t("driverNote.pick")}
                  </Button>
                </div>
              ))}
            </div>
          )}

          {/* The rest of the route, offered once — see `offerBatch`. Above the
              copy/print row because it is a decision about the Einsatz, not a
              way of passing the message on. */}
          {offerBatch && (
            <div className="rounded-lg border border-border bg-muted/40 p-3 space-y-2">
              <p className="text-sm">
                {t("disponiert.auftragBatchQuestion", {
                  name: auftrag?.name ?? "",
                  count: pendingStops.length,
                })}
              </p>
              <Button className="w-full justify-start gap-2" onClick={() => void dispatchWholeAuftrag()}>
                <Waypoints className="h-4 w-4" />
                {t("disponiert.auftragBatchAction", { count: pendingStops.length })}
              </Button>
            </div>
          )}

          {/* Action buttons */}
          <div className="flex flex-col gap-2">
            {/* Only on an Auftrag stop: the record decides full vs. short for the next stop. */}
            {radio && (
              <Button
                className="justify-start gap-2"
                onClick={markSpoken}
                disabled={spokenKey === `${auftrag?.id}:${operation.id}`}
              >
                {spokenKey === `${auftrag?.id}:${operation.id}` ? <Check className="h-4 w-4" /> : <Radio className="h-4 w-4" />}
                {t('disponiert.markSpoken')}
              </Button>
            )}
            <Button
              variant="outline"
              className="justify-start gap-2"
              onClick={() => void handleCopyWhatsApp()}
            >
              {whatsappCopied ? (
                <Check className="h-4 w-4 text-success" />
              ) : (
                <Copy className="h-4 w-4" />
              )}
              {t('disponiert.copyWhatsapp')}
            </Button>

            {printerEnabled && (
              <Button
                variant="outline"
                className="justify-start gap-2"
                onClick={() => void handlePrint()}
                disabled={isPrinting}
              >
                <Printer className="h-4 w-4" />
                {t('common.printSlip')}
              </Button>
            )}

            {diveraEnabled && onSendDivera && (
              <Button
                variant="outline"
                className="justify-start gap-2"
                onClick={() => onSendDivera(operation)}
              >
                <Siren className="h-4 w-4" />
                {t('disponiert.sendDivera')}
              </Button>
            )}

            <Button
              variant="ghost"
              className="justify-start gap-2 text-muted-foreground"
              onClick={() => onOpenChange(false)}
            >
              <X className="h-4 w-4" />
              {t('common.close')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
