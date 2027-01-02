"use client"

/**
 * What `useIncidentDialogs` (use-incident-dialogs.ts) opens: the shared Einsatz dialogs of the board
 * and the Lagekarte. A lazy chunk – the pages import it from `components/lazy-surfaces.ts`.
 */

import { useEffect, useState } from "react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { TransferIncidentDialog } from "@/components/incidents/transfer-incident-dialog"
import { DiveraSendDialog } from "@/components/divera/divera-send-dialog"
import { AuftragPickerDialog } from "@/components/kanban/auftrag-picker-dialog"
import { ClosedStopDialog } from "@/components/kanban/closed-stop-dialog"
import { IncidentStatusWorkflowDialogs } from "@/components/kanban/incident-status/incident-status-dialogs"
import { ResourceAssignmentDialog } from "@/components/kanban/resource-assignment-dialog"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { apiClient } from "@/lib/api-client"
import { useEvent } from "@/lib/contexts/event-context"
import { useGroups } from "@/lib/contexts/groups-context"
import { useOperations } from "@/lib/contexts/operations-context"
import { useAssignmentConflicts } from "@/lib/hooks/use-assignment-conflicts"
import { useClosedStopGuard } from "@/lib/hooks/use-closed-stop-guard"
import { usePromoteRouteLeader, usePromoteToLeader } from "@/lib/hooks/use-promote-to-leader"
import { useVehicleDrivers } from "@/lib/hooks/use-vehicle-drivers"
import type { IncidentDialogsController } from "@/components/kanban/use-incident-dialogs"
import type { OperationDetailSection, OperationDetailTab } from "@/lib/hooks/use-operation-detail-shortcuts"
import { useReleaseUndo } from "@/lib/hooks/use-release-undo"
import { getIncidentRefLabel, getIncidentTypeLabel, incidentSubject } from "@/lib/incident-types"
import { auftragTakesAssignments } from "@/lib/assignable"

interface IncidentDialogsProps {
  dialogs: IncidentDialogsController
  /** The fleet the assignment dialog offers (and the conflict check reads). */
  vehicles: Array<{ key: string; name: string; id: string; type: string }>
  printerEnabled: boolean
  funkrufname: string
  diveraEnabled: boolean
  /** A gate's «… öffnen»: show this incident's detail, on that tab/section. */
  onOpenDetail: (operationId: string, tab?: OperationDetailTab, section?: OperationDetailSection) => void
  /** Nobody checked in: the empty crew list offers the check-in link. Omitted
   *  where the page has no Links sheet. */
  onShowCheckIn?: () => void
}

/** Mounts every dialog `useIncidentDialogs` can open. Once per page. */
export function IncidentDialogs({
  dialogs,
  vehicles,
  printerEnabled,
  funkrufname,
  diveraEnabled,
  onOpenDetail,
  onShowCheckIn,
}: IncidentDialogsProps) {
  const tDash = useTranslations("kanban.dashboard")
  const {
    operations,
    personnel,
    materials,
    formatLocation,
    refreshOperations,
    updateOperation,
    assignPersonToOperation,
    assignMaterialToOperation,
    assignVehicleToOperation,
    removeCrew,
    removeMaterial,
    removeVehicle,
    requestResourceConflict,
    toggleDriverStay,
  } = useOperations()
  const {
    groups,
    createGroup,
    addStops,
    assignResource: assignGroupResource,
    unassignResource: unassignGroupResource,
    setRouteDriverStay,
    getGroupResources,
    occupiedResourceIds,
  } = useGroups()
  const { selectedEvent } = useEvent()
  const release = useReleaseUndo()
  // The dispatch gate's «EL» stub: the same promotion as the board detail's.
  const promoteToLeader = usePromoteToLeader()
  const promoteRouteLeader = usePromoteRouteLeader()
  // Attaching an already-closed incident as a stop is allowed, but never silent.
  const closedStopGuard = useClosedStopGuard(operations)
  // Doppelbelegung across Aufträge and Einsätze – see use-assignment-conflicts.
  const { assignVehicleToGroupWithConflict, assignVehicleToIncidentWithConflict } = useAssignmentConflicts({
    vehicleTypes: vehicles,
    groups,
    operations,
    requestResourceConflict,
    assignGroupResource,
    unassignGroupResource,
    removeVehicle,
    assignVehicleToOperation,
  })
  const { view, statusWorkflow } = dialogs
  // Who drives what, for the dispatch gate's vehicle chips – loaded while that gate is open.
  const gateDrivers = useVehicleDrivers()

  // ── Assignment dialog ────────────────────────────────────────────────────
  const assignment = view.assignment
  const routeGroupId = assignment?.routeGroupId ?? null
  const assignmentOperation = !routeGroupId && assignment?.operationId
    ? operations.find((op) => op.id === assignment.operationId) ?? null
    : null
  // When the dialog is scoped to a ROUTE, its assigned lists + assign/remove
  // callbacks target the Auftrag's resources instead of a stop.
  const routeResources = routeGroupId ? getGroupResources(routeGroupId) : null
  const routeOwnIds = routeGroupId
    ? new Set(groups.find((group) => group.id === routeGroupId)?.assignments.map((a) => `${a.resourceType}:${a.resourceId}`) ?? [])
    : new Set<string>()
  const occupiedPersonnelIds = new Set([...occupiedResourceIds.personnel].filter((id) => !routeOwnIds.has(`personnel:${id}`)))
  const occupiedVehicleIds = new Set([...occupiedResourceIds.vehicle].filter((id) => !routeOwnIds.has(`vehicle:${id}`)))
  const occupiedMaterialIds = new Set([...occupiedResourceIds.material].filter((id) => !routeOwnIds.has(`material:${id}`)))

  // Reko personnel for this Ereignis, fetched when the crew dialog opens: they
  // are excluded from regular crew assignment (they're Reko only).
  const [rekoPersonnelIds, setRekoPersonnelIds] = useState<string[]>([])
  const crewDialogOpen = dialogs.assignmentOpen && assignment?.resourceType === "crew"
  useEffect(() => {
    if (!crewDialogOpen || !selectedEvent) {
      setRekoPersonnelIds([])
      return
    }
    let cancelled = false
    apiClient.getEventSpecialFunctions(selectedEvent.id)
      .then((functions) => {
        if (cancelled) return
        setRekoPersonnelIds(functions
          .filter((item) => item.function_type === "reko")
          .map((item) => item.personnel_id))
      })
      .catch((error) => {
        console.error("Failed to fetch Reko personnel:", error)
        if (!cancelled) setRekoPersonnelIds([])
      })
    return () => {
      cancelled = true
    }
  }, [crewDialogOpen, selectedEvent])

  const removeFromRoute = (kind: "personnel" | "vehicles" | "materials", resourceId: string) => {
    const item = routeResources?.[kind].find((entry) => entry.resourceId === resourceId)
    if (routeGroupId && item) void unassignGroupResource(routeGroupId, item.assignmentId)
  }

  // ── «An Auftrag verteilen» ───────────────────────────────────────────────
  const pickerIncidentId = view.auftragPickerIncidentId
  const pickerIncident = pickerIncidentId ? operations.find((op) => op.id === pickerIncidentId) : undefined
  const performDistribute = (groupId: string, incidentId: string, groupName: string) => {
    closedStopGuard.guard([incidentId], () => {
      void addStops(groupId, [incidentId]).then((ok) => {
        if (ok) toast.success(tDash("distributedToast", { name: groupName }))
      })
    })
  }
  const chooseAuftrag = (groupId: string, createdName?: string) => {
    const groupName = createdName ?? groups.find((g) => g.id === groupId)?.name ?? ""
    if (!pickerIncidentId) return
    // Two moves that cannot be taken back ask first (there is no undo yet):
    // pulling a stop OUT of another Auftrag, and folding an already
    // disponierter Einsatz into a route.
    const op = operations.find((candidate) => candidate.id === pickerIncidentId)
    const otherGroup = op?.groupId && op.groupId !== groupId ? groups.find((g) => g.id === op.groupId) : undefined
    const dispatched = !!op && ["enroute", "active", "returning"].includes(op.status)
    if (otherGroup || dispatched) {
      view.setDistributeConfirm({
        groupId,
        incidentId: pickerIncidentId,
        incidentLabel: op ? getIncidentRefLabel(op, 40) : "",
        fromName: otherGroup?.name ?? null,
        toName: groupName,
      })
      return
    }
    performDistribute(groupId, pickerIncidentId, groupName)
  }
  // «Aus Auftrag entfernen» – detach the incident from its route (it stays on
  // the board, ungrouped). The release toast («… freigegeben · Rückgängig») says it.
  const removeFromAuftrag = async () => {
    const op = operations.find((o) => o.id === pickerIncidentId)
    if (!op?.groupId) return
    await release.releaseStop(op.groupId, op.id)
  }
  const distributeConfirm = view.distributeConfirm

  // ── Divera, transfer ─────────────────────────────────────────────────────
  // The Divera dialog was handed a snapshot; derive the LIVE operation so a
  // resource assigned while it is open (e.g. via the missing-resources
  // «Zuweisen» flow) shows up in the radio text and the Divera recipients
  // instead of a stale «keine Person zugewiesen».
  const diveraOperationLive = view.diveraOperation
    ? operations.find((op) => op.id === view.diveraOperation?.id) ?? view.diveraOperation
    : null
  const transferSource = view.transfer ? operations.find((op) => op.id === view.transfer?.sourceId) ?? null : null

  return (
    <>
      <ResourceAssignmentDialog
        open={dialogs.assignmentOpen}
        onOpenChange={(open) => !open && view.closeAssignment()}
        resourceType={assignment?.resourceType ?? null}
        initialSearch={routeGroupId ? undefined : assignment?.search}
        operationId={routeGroupId ?? assignment?.operationId ?? null}
        assignTarget={routeGroupId ? "route" : "incident"}
        routeName={routeGroupId ? groups.find((g) => g.id === routeGroupId)?.name : undefined}
        personnel={personnel}
        // «Nicht einsatzbereit» no longer rides along here – the dialog reads
        // it from the operations context itself, for every caller.
        vehicles={vehicles}
        materials={materials}
        assignedPersonnelIds={routeResources
          ? routeResources.personnel.map((p) => p.resourceId)
          : assignmentOperation?.crew.map((m) => m.personnelId) ?? []}
        assignedVehicleIds={routeResources
          ? routeResources.vehicles.map((v) => v.resourceId)
          : assignmentOperation?.vehicles.map((v) => v.vehicleId) ?? []}
        assignedMaterials={routeResources ? routeResources.materials.map((m) => m.resourceId) : assignmentOperation?.materials ?? []}
        rekoPersonnelIds={routeGroupId ? [] : rekoPersonnelIds}
        onAssignPerson={routeGroupId
          ? (personId, _name, _operationId, checkIn) => void assignGroupResource(routeGroupId, "personnel", personId, checkIn)
          : ((personId, personName, operationId, checkIn) =>
              // force: the dialog has its own «Doppelbelegung? Trotzdem zuweisen»
              // confirm with the label of where the person already is. Asking
              // again through the shared prompt would be the same question twice.
              void assignPersonToOperation(personId, personName, operationId, true, checkIn))}
        onAssignVehicle={routeGroupId
          ? (vehicleId) => void assignVehicleToGroupWithConflict(routeGroupId, vehicleId)
          : assignVehicleToIncidentWithConflict}
        onAssignMaterial={routeGroupId
          ? (materialId) => void assignGroupResource(routeGroupId, "material", materialId)
          : ((materialId: string, operationId: string) => void assignMaterialToOperation(materialId, operationId, true))}
        onRemovePerson={routeGroupId
          ? (_op, personnelId) => removeFromRoute("personnel", personnelId)
          : removeCrew}
        onRemoveVehicle={routeGroupId
          ? (_op, vehicleId) => removeFromRoute("vehicles", vehicleId)
          : removeVehicle}
        onRemoveMaterial={routeGroupId
          ? (_op, materialId) => removeFromRoute("materials", materialId)
          : removeMaterial}
        zuFuss={assignmentOperation?.zuFuss ?? false}
        onToggleZuFuss={assignmentOperation
          ? () => { void updateOperation(assignmentOperation.id, { zuFuss: !assignmentOperation.zuFuss }) }
          : undefined}
        occupiedPersonnelIds={occupiedPersonnelIds}
        occupiedVehicleIds={occupiedVehicleIds}
        occupiedMaterialIds={occupiedMaterialIds}
        // Incident-scoped only: the flag lives on the incident's assignment, and
        // a route assignment has no endpoint to patch it through (see the Auftrag
        // case in RouteResourceSections, which has no toggle either).
        vehicleDriverStay={assignmentOperation
          ? new Map(assignmentOperation.vehicles.map((v) => [v.vehicleId, v.driverStay ?? false]))
          : undefined}
        onToggleDriverStay={assignmentOperation
          ? (vehicleId) => toggleDriverStay(assignmentOperation.id, vehicleId)
          : undefined}
        onShowCheckIn={onShowCheckIn}
      />

      <AuftragPickerDialog
        open={pickerIncidentId !== null}
        onOpenChange={(open) => !open && view.closeAuftragPicker()}
        groups={groups}
        subject={pickerIncident ? incidentSubject(pickerIncident) : undefined}
        currentGroupId={pickerIncident?.groupId ?? null}
        onChoose={chooseAuftrag}
        onCreate={(name) => createGroup({ name })}
        onRemoveFromCurrent={() => void removeFromAuftrag()}
      />

      {/* Ask-first for the two distribute moves without an undo – pulling a
          stop out of another Auftrag, folding a disponierter Einsatz into one. */}
      <ConfirmDialog
        open={distributeConfirm !== null}
        onOpenChange={(open) => !open && view.setDistributeConfirm(null)}
        title={tDash("distributeConfirmTitle", { auftrag: distributeConfirm?.toName ?? "" })}
        description={
          distributeConfirm?.fromName
            ? tDash("distributeConfirmTransfer", { incident: distributeConfirm.incidentLabel, from: distributeConfirm.fromName, to: distributeConfirm.toName })
            : tDash("distributeConfirmDispatched", { incident: distributeConfirm?.incidentLabel ?? "" })
        }
        confirmText={tDash("distributeConfirmAction")}
        // No undo after it: Enter keeps to Abbrechen.
        initialFocus="cancel"
        onConfirm={() => {
          if (distributeConfirm) performDistribute(distributeConfirm.groupId, distributeConfirm.incidentId, distributeConfirm.toName)
          view.setDistributeConfirm(null)
        }}
      />

      {/* «Dieser Einsatz ist abgeschlossen. Trotzdem als Stop hinzufügen?» */}
      <ClosedStopDialog
        prompt={closedStopGuard.prompt}
        onProceed={closedStopGuard.proceed}
        onCancel={closedStopGuard.dismiss}
      />

      <IncidentStatusWorkflowDialogs
        controller={statusWorkflow}
        printerEnabled={printerEnabled}
        funkrufname={funkrufname}
        diveraEnabled={diveraEnabled}
        onOpenAssignment={dialogs.openAssignment}
        onToggleZuFuss={(operation) => { void updateOperation(operation.id, { zuFuss: !operation.zuFuss }) }}
        onOpenDetail={onOpenDetail}
        vehicleDrivers={gateDrivers}
        onSetDriverStay={(target, driverStay) => {
          // The gate only writes the half that is not set yet, so on an Einsatz the toggle is that write.
          if (target.kind === "incident") toggleDriverStay(target.operationId, target.vehicleId)
          else void setRouteDriverStay(target.groupId, target.assignmentId, driverStay)
        }}
        onPromoteLeader={(target) => {
          if (target.kind === "route") {
            void promoteRouteLeader(target.groupId, target.assignmentId)
            return
          }
          const operation = operations.find(({ id }) => id === target.operationId)
          if (operation) void promoteToLeader(operation, target.personnelId)
        }}
        onSendDivera={dialogs.openDivera}
        onRefresh={refreshOperations}
      />

      <DiveraSendDialog
        open={!!view.diveraOperation}
        onOpenChange={(open) => !open && view.closeDivera()}
        operation={diveraOperationLive}
        materials={materials}
      />

      {transferSource && (
        <TransferIncidentDialog
          open
          onOpenChange={(open) => !open && view.closeTransfer()}
          sourceIncident={transferSource}
          sourceName={formatLocation(transferSource.location ?? "") || getIncidentTypeLabel(transferSource.incidentType)}
          availableIncidents={view.transfer?.targets ?? []}
          // An Auftrag whose stops are all closed takes nothing new (lib/assignable.ts).
          availableAuftraege={groups.filter((group) =>
            auftragTakesAssignments(group.stopIds.map((id) => operations.find((o) => o.id === id))),
          )}
          onTransfer={(picked) => void view.runTransfer(picked)}
          isTransferring={view.isTransferring}
          resourceSummary={{
            crew: transferSource.crew.length,
            vehicles: transferSource.vehicles.length,
            materials: transferSource.materials.length,
          }}
        />
      )}
    </>
  )
}
