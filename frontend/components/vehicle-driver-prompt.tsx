"use client"

import { useEffect, useRef, useState, type ComponentProps } from "react"
import { useTranslations } from "next-intl"
import { apiClient, type ApiEventSpecialFunctionResponse } from "@/lib/api-client"
import { useOperations } from "@/lib/contexts/operations-context"
import { useGroups } from "@/lib/contexts/groups-context"
import { useEvent } from "@/lib/contexts/event-context"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { DriverAssignmentDialog } from "./driver-assignment-dialog"
import { driversFromSpecialFunctions } from "@/lib/hooks/use-vehicle-drivers"
import type { VehicleNeedingDriver } from "@/lib/contexts/operations/types"

/**
 * Listens for vehicles that need a driver (see operations-context
 * `vehicleNeedingDriver`) and opens the driver assignment dialog so the user can
 * pick someone. Dismissing the dialog ("Schliessen") leaves the vehicle without a
 * driver — same UX as opening it from the Fahrzeugstatus sheet.
 *
 * **Except right after an assignment.** A vehicle that was just put on an
 * incident and then left driverless is a vehicle the board says is rolling and
 * nobody is driving — the disponiert Funkdurchsage reads it out either way. So
 * when the prompt carries an `incidentId`, dismissing it asks once whether the
 * vehicle should come back off the incident instead. Still not a wall: "Ohne
 * Fahrer lassen" is one tap, because the driver is sometimes decided on the
 * forecourt a minute later.
 *
 * **One vehicle, always.** The setup checklist used to start a *run* through this
 * prompt — every driverless vehicle in turn, in whatever order the fleet query
 * returned, each step a modal naming one vehicle with nothing around it. That is
 * now the Fahrzeuge sheet, which shows the fleet and its drivers at once. What is
 * left here is the case the prompt was actually good at: this one vehicle, just
 * now, is rolling with nobody driving it.
 *
 * **Auftrag too.** A vehicle put on a route opens the same prompt (groups-context
 * `promptIfDriverless`, `groupId`), and dismissing asks the same question about
 * the Auftrag. Opened from a «Fahrer wählen» action instead (no target), closing
 * just closes — the operator asked for the picker and knows what they left.
 *
 * **«Fahrer ändern …» too.** The vehicle chip's menu (card, detail, Auftrag) opens this
 * same prompt for a vehicle that HAS a driver: the dialog starts on the current driver,
 * read from the special functions loaded for that request – and waits for them (load error:
 * «Erneut versuchen»), so a quick «Übernehmen» cannot add a second driver.
 *
 * Mounted once in the root layout so it covers every assignment entry point
 * (kanban drag-drop, map, command palette, context menu, Aufträge).
 */
export function VehicleDriverPrompt() {
  const {
    vehicleNeedingDriver,
    clearVehicleNeedingDriver,
    personnel,
    operations,
    removeCrew,
    removeVehicle,
    formatLocation,
    refreshOperations,
  } = useOperations()
  const { selectedEvent } = useEvent()
  const { groups, unassignResource } = useGroups()
  const t = useTranslations('kanban.driverPrompt')
  const eventId = selectedEvent?.id ?? null

  // Tagged with the request they were loaded for: a row list from an earlier request
  // must not name the previous driver of another vehicle. Until this request's rows are
  // in, the picker waits (`driversPending`) – it cannot know who drives yet.
  const [loaded, setLoaded] = useState<
    | { request: VehicleNeedingDriver; attempt: number; rows: ApiEventSpecialFunctionResponse[] }
    | { request: VehicleNeedingDriver; attempt: number; failed: true }
    | null
  >(null)
  // «Erneut versuchen» and a failed assignment bump it, which runs the load again.
  const [attempt, setAttempt] = useState(0)
  const held = loaded && loaded.request === vehicleNeedingDriver ? loaded : null
  const current = held?.attempt === attempt ? held : null
  const specialFunctions = current && "rows" in current ? current.rows : []
  const driversPending: ComponentProps<typeof DriverAssignmentDialog>["driversPending"] =
    // A failed load stays on screen while the next one runs.
    held && "failed" in held
      ? { status: "failed", busy: !current, retry: () => setAttempt((n) => n + 1) }
      : current
        ? undefined
        : { status: "loading" }
  const currentDriver = vehicleNeedingDriver
    ? driversFromSpecialFunctions(specialFunctions).get(vehicleNeedingDriver.vehicleId) ?? null
    : null
  /** The dismissed-without-a-driver question, held after the picker closed. */
  const [driverless, setDriverless] = useState<
    | { vehicleName: string; vehicleId: string; incidentId: string; groupId?: undefined }
    | { vehicleName: string; vehicleId: string; groupId: string; incidentId?: undefined }
    | null
  >(null)

  // The dialog closes itself right after a successful assignment, so "closed" alone
  // cannot tell an assignment from a dismissal — and only a dismissal should ask
  // whether the vehicle comes back off the incident. onDriverAssigned always fires
  // first, which is what this records.
  const assignedRef = useRef(false)

  /** The «nobody drives it – release?» question, after a fresh look: the rows the picker opened
   *  with can be minutes old, and a driver set on another desk meanwhile leaves nothing to release.
   *  A failed look asks anyway – one question too many beats a vehicle left driverless unasked. */
  const askIfNobodyDrives = async (question: NonNullable<typeof driverless>) => {
    if (eventId) {
      try {
        const rows = await apiClient.getEventSpecialFunctions(eventId)
        if (driversFromSpecialFunctions(rows).has(question.vehicleId)) return
      } catch (err) {
        console.error("Failed to look up the driver before asking to release:", err)
      }
    }
    setDriverless(question)
  }

  // Load the event's special functions so the dialog can exclude personnel who
  // are already driving another vehicle.
  useEffect(() => {
    if (!vehicleNeedingDriver || !eventId) return
    const request = vehicleNeedingDriver
    let cancelled = false
    apiClient
      .getEventSpecialFunctions(eventId)
      .then((functions) => {
        if (!cancelled) setLoaded({ request, attempt, rows: functions })
      })
      .catch((err) => {
        console.error("Failed to load special functions for driver prompt:", err)
        if (!cancelled) setLoaded({ request, attempt, failed: true })
      })
    return () => {
      cancelled = true
    }
  }, [vehicleNeedingDriver, eventId, attempt])

  const incident = driverless?.incidentId ? operations.find((op) => op.id === driverless.incidentId) : undefined
  const incidentLabel = incident
    ? formatLocation(incident.location ?? '') || incident.location || ''
    : ''
  const route = driverless?.groupId ? groups.find((g) => g.id === driverless.groupId) : undefined

  const confirmDialog = driverless ? (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && setDriverless(null)}
      title={t('driverlessTitle', { vehicle: driverless.vehicleName })}
      description={
        driverless.groupId
          ? t('driverlessRouteDescription', { vehicle: driverless.vehicleName, auftrag: route?.name ?? '' })
          : t('driverlessDescription', { vehicle: driverless.vehicleName, incident: incidentLabel })
      }
      confirmText={t('driverlessRemove')}
      cancelText={t('driverlessKeep')}
      onConfirm={async () => {
        if (driverless.groupId) {
          const assignment = route?.assignments.find(
            (a) => a.resourceType === 'vehicle' && a.resourceId === driverless.vehicleId,
          )
          if (assignment) await unassignResource(driverless.groupId, assignment.id)
        } else if (driverless.incidentId) {
          await removeVehicle(driverless.incidentId, driverless.vehicleId)
        }
        setDriverless(null)
      }}
    />
  ) : null

  if (!vehicleNeedingDriver || !eventId) return confirmDialog

  return (
    <>
    {confirmDialog}
    <DriverAssignmentDialog
      // Keyed by vehicle so the dialog remounts on each step of a run instead of
      // carrying the previous vehicle's search text and selection over.
      key={vehicleNeedingDriver.vehicleId}
      open={true}
      onOpenChange={(open) => {
        if (open) return
        if (assignedRef.current) {
          assignedRef.current = false
        } else if (currentDriver) {
          // Somebody drives it after all (set on another desk while this was open): nothing to
          // release, so no «nobody drives it» question.
        } else if (vehicleNeedingDriver.incidentId) {
          void askIfNobodyDrives({
            vehicleName: vehicleNeedingDriver.vehicleName,
            vehicleId: vehicleNeedingDriver.vehicleId,
            incidentId: vehicleNeedingDriver.incidentId,
          })
        } else if (vehicleNeedingDriver.groupId) {
          void askIfNobodyDrives({
            vehicleName: vehicleNeedingDriver.vehicleName,
            vehicleId: vehicleNeedingDriver.vehicleId,
            groupId: vehicleNeedingDriver.groupId,
          })
        }
        clearVehicleNeedingDriver()
      }}
      vehicleId={vehicleNeedingDriver.vehicleId}
      vehicleName={vehicleNeedingDriver.vehicleName}
      eventId={eventId}
      currentDriverId={currentDriver?.personnelId ?? null}
      currentDriverName={currentDriver?.name ?? null}
      personnel={personnel}
      operations={operations}
      specialFunctions={specialFunctions}
      driversPending={driversPending}
      onDriverAssigned={() => {
        // The board's drivers (every «Fahrer» on this tab) come with its snapshot.
        void refreshOperations()
        assignedRef.current = true
      }}
      onAssignFailed={() => {
        void refreshOperations()
        setAttempt((n) => n + 1)
      }}
      removeCrew={removeCrew}
    />
    </>
  )
}
