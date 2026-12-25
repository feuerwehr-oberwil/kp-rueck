"use client"

import { useCallback, useState } from "react"
import { toast } from "sonner"

import { apiClient, type ApiRekoReportResponse } from "@/lib/api-client"
import { useGroups } from "@/lib/contexts/groups-context"
import type { Material, Operation } from "@/lib/contexts/operations-context"
import { useVehicleDriverState } from "@/lib/hooks/use-vehicle-drivers"
import { translateOutsideReact } from "@/lib/i18n-messages"
import { findAuftragForStop } from "@/lib/kanban-utils"
import { copyToClipboardAsync } from "@/lib/utils"
import { formatWhatsAppMessage } from "@/lib/whatsapp-formatter"
import { getMessageTemplates } from "@/lib/message-template"
import { usePersonNaming } from "@/components/person-name"

interface UseWhatsAppCopyParams {
  operation: Operation | null
  materials: Material[]
}

export interface WhatsAppCopy {
  isCopying: boolean
  /**
   * Fire-and-track the clipboard copy. Must be called synchronously from a
   * user gesture so Safari's "permission reserved" model lets the Promise
   * resolve into clipboard.write — the underlying util takes care of that.
   * Answers true only when the whole text is on the clipboard.
   */
  copy: () => Promise<boolean>
}

/** The filed Reko of an Einsatz, or `"unreadable"` when the board knows one and none loads. */
async function readReko(operation: Operation): Promise<ApiRekoReportResponse | "unreadable" | null> {
  if (!operation.hasCompletedReko) return null
  try {
    const reports = await apiClient.getIncidentRekoReports(operation.id)
    return reports.findLast((report) => !report.is_draft) ?? "unreadable"
  } catch (error) {
    console.error("Failed to fetch Reko report:", error)
    return "unreadable"
  }
}

/**
 * The one way to make the WhatsApp text of an Einsatz: it reads the filed Reko, the Auftrag
 * and the drivers itself, so the Disponiert dialog and the detail cannot send two versions.
 * A Reko that does not load is named in the text and in the toast.
 */
export function useWhatsAppCopy({ operation, materials }: UseWhatsAppCopyParams): WhatsAppCopy {
  const [isCopying, setIsCopying] = useState(false)
  const { text: personText } = usePersonNaming()
  const { groups } = useGroups()
  const { drivers, loaded: driversLoaded } = useVehicleDriverState()

  const copy = useCallback(async () => {
    if (!operation) return false

    setIsCopying(true)

    const auftrag = findAuftragForStop(groups, operation)
    const stopIndex = auftrag?.stopIds.indexOf(operation.id) ?? -1
    const reko = readReko(operation)
    const message = Promise.all([reko, getMessageTemplates()]).then(([rekoReport, { whatsappIncident }]) =>
      formatWhatsAppMessage({
        operation,
        materials,
        rekoReport,
        // Only a loaded map may say «ohne Fahrer»; before that nothing is known.
        vehicleDrivers: driversLoaded ? drivers : undefined,
        auftrag: auftrag
          ? {
              name: auftrag.name,
              stopPos: stopIndex >= 0 ? stopIndex + 1 : operation.groupPosition + 1,
              stopTotal: auftrag.stopIds.length,
            }
          : null,
        template: whatsappIncident,
        personText,
      }),
    )

    try {
      await copyToClipboardAsync(message)
      const complete = (await reko) !== "unreadable"
      if (complete) {
        toast.success(translateOutsideReact('notifications.whatsapp.copiedTitle'), {
          description: translateOutsideReact('notifications.whatsapp.copiedDescription'),
        })
      } else {
        toast.error(translateOutsideReact('notifications.whatsapp.copiedWithoutRekoTitle'), {
          description: translateOutsideReact('notifications.whatsapp.copiedWithoutRekoDescription'),
        })
      }
      return complete
    } catch (error) {
      console.error("Failed to copy WhatsApp message:", error)
      toast.error(translateOutsideReact('notifications.whatsapp.copyFailedTitle'), {
        description: translateOutsideReact('notifications.whatsapp.copyFailedDescription'),
      })
      return false
    } finally {
      setIsCopying(false)
    }
  }, [operation, materials, groups, drivers, driversLoaded, personText])

  return { isCopying, copy }
}
