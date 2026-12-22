"use client"

/**
 * The dialogs an Einsatz opens over the board AND over the Lagekarte – one state,
 * one mount, both pages.
 *
 *   const dialogs = useIncidentDialogs()
 *   …dialogs.openAssignment('crew', id) / openAuftragPicker(id) / openTransfer(id) / openDivera(op)
 *   <OperationDetailModal {...dialogs.detailActions} … />
 *   <IncidentDialogs dialogs={dialogs} onOpenDetail={…} … />
 *
 * Owned here: the assignment dialog (incident- or Auftrag-scoped – a stop's
 * resources belong to its Auftrag, so asking for a stop opens the route), «An
 * Auftrag verteilen» with its ask-first and closed-stop confirms, «Ressourcen
 * übertragen», the Divera send dialog, and the status workflow with its gates
 * (`dialogs.statusWorkflow` – the page's drag and shortcut paths call its
 * triggers).
 *
 * Not owned: WHERE the Einsatz detail opens. The board picks side panel, modal or
 * phone sheet, the map only ever a modal, so that stays with the page; the
 * detail reaches this layer through `detailActions`.
 */

import { useCallback, useMemo, useState } from "react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { unmutedToast } from "@/lib/toast-lifetime"
import { undoToast } from "@/lib/toast-undo"
import type { TransferTarget } from "@/components/incidents/transfer-incident-dialog"
import { useIncidentStatusWorkflow } from "@/components/kanban/incident-status/use-incident-status-workflow"
import { apiClient } from "@/lib/api-client"
import { useAuth } from "@/lib/contexts/auth-context"
import { useEvent } from "@/lib/contexts/event-context"
import { useGroups } from "@/lib/contexts/groups-context"
import { useOperations, type Operation } from "@/lib/contexts/operations-context"
import { getIncidentLocationLabel, getIncidentTypeLabel } from "@/lib/incident-types"
import { takesAssignments } from "@/lib/assignable"
import { useCompletionBoard } from "@/lib/hooks/use-completion-request"
import { findAuftragForStop } from "@/lib/kanban-utils"
import type { AskedDialog } from "@/lib/lazy-surface"
import type { Incident } from "@/lib/types/incidents"

/** What the assignment dialog assigns. */
export type ResourceKind = "crew" | "vehicles" | "materials"

/** The assignment dialog's subject: an incident, or (`routeGroupId`) an Auftrag. */
interface AssignmentRequest {
  resourceType: ResourceKind
  operationId: string | null
  routeGroupId: string | null
  /** Pre-filled search when a field request opened the dialog («Tauchpumpe Gr.»). */
  search?: string
}

/** The ask-first for the two distribute moves without an undo. */
interface DistributeConfirm {
  groupId: string
  incidentId: string
  incidentLabel: string
  fromName: string | null
  /** The Auftrag it goes into – named in the question next to the one it leaves. */
  toName: string
}

/** «Ressourcen übertragen»: the source, and the event's incidents it may go to. */
interface TransferRequest {
  sourceId: string
  targets: Incident[]
}

/** The ApiIncident → Incident conversion the transfer dialog's list needs. */
async function loadTransferTargets(eventId: string): Promise<Incident[]> {
  const apiIncidents = await apiClient.getBoardIncidents(eventId)
  return apiIncidents.map((inc) => {
    const { location_lat, location_lng, created_at, updated_at, status_changed_at, completed_at, reko_arrived_at, assigned_vehicles, ...rest } = inc
    return {
      ...rest,
      location_lat: location_lat !== null ? parseFloat(location_lat) : null,
      location_lng: location_lng !== null ? parseFloat(location_lng) : null,
      created_at: new Date(created_at),
      updated_at: new Date(updated_at),
      status_changed_at: status_changed_at ? new Date(status_changed_at) : null,
      completed_at: completed_at ? new Date(completed_at) : null,
      reko_arrived_at: reko_arrived_at ? new Date(reko_arrived_at) : null,
      assigned_vehicles: assigned_vehicles.map((v) => ({ ...v, assigned_at: new Date(v.assigned_at) })),
    }
  })
}

/**
 * Which incident dialog is open, for what – plus the status workflow. Call once
 * per page and hand the result to `<IncidentDialogs>`; see the file comment.
 */
export function useIncidentDialogs() {
  const t = useTranslations("kanban")
  const { operations, isLoaded: operationsLoaded, boardNeverLoaded, materials, formatLocation, changeStatusToTop, removeMaterial, refreshOperations } = useOperations()
  const { groups, isLoaded: groupsLoaded, loadFailed: groupsLoadFailed, unassignResource } = useGroups()
  const { selectedEvent } = useEvent()
  const { isEditor } = useAuth()

  const statusWorkflow = useIncidentStatusWorkflow({
    operations,
    materials,
    groups,
    changeStatusToTop,
    removeMaterial,
    unassignGroupResource: unassignResource,
  })

  // `assignment` outlives `assignmentOpen` so the dialog keeps its content while
  // it animates out.
  const [assignmentOpen, setAssignmentOpen] = useState(false)
  const [assignment, setAssignment] = useState<AssignmentRequest | null>(null)
  const [auftragPickerIncidentId, setAuftragPickerIncidentId] = useState<string | null>(null)
  const [distributeConfirm, setDistributeConfirm] = useState<DistributeConfirm | null>(null)
  const [diveraOperation, setDiveraOperation] = useState<Operation | null>(null)
  const [transfer, setTransfer] = useState<TransferRequest | null>(null)
  const [isTransferring, setIsTransferring] = useState(false)

  /** Route-level assign: the dialog scoped to an Auftrag. Assign/remove hit the
   *  group directly, so it works even with zero stops. */
  const openRouteAssignment = useCallback((resourceType: ResourceKind, groupId: string) => {
    setAssignment({ resourceType, operationId: null, routeGroupId: groupId })
    setAssignmentOpen(true)
  }, [])

  /** The assignment dialog for an incident. A stop's resources belong to its
   *  Auftrag, never to the stop – including when a gate sent us here – so a stop
   *  opens the route; resolved via the routes, because a just-added stop has no
   *  groupId of its own yet. */
  const openAssignment = useCallback((resourceType: ResourceKind, operationId: string, search?: string) => {
    const operation = operations.find((o) => o.id === operationId)
    // A closed Einsatz takes no new assignment (lib/assignable.ts) – not through its Auftrag either.
    if (operation && !takesAssignments(operation)) {
      toast.info(t("common.closedTakesNoAssignment", { name: getIncidentLocationLabel(operation) }))
      return
    }
    const auftrag = findAuftragForStop(groups, operation)
    if (auftrag) {
      openRouteAssignment(resourceType, auftrag.id)
      return
    }
    setAssignment({ resourceType, operationId, routeGroupId: null, search })
    setAssignmentOpen(true)
  }, [groups, openRouteAssignment, operations, t])

  const closeAssignment = useCallback(() => {
    setAssignmentOpen(false)
    // Route-scoped assign is over – drop back to per-incident mode.
    setAssignment((current) => (current?.routeGroupId ? { ...current, routeGroupId: null } : current))
    statusWorkflow.resumeGateAfterAssignment()
  }, [statusWorkflow])

  /** «Ressourcen übertragen»: load the event's incidents as targets, then open.
   *  A closed Einsatz is no source (the server refuses it): said, not opened. */
  const openTransfer = useCallback(async (operationId: string) => {
    const operation = operations.find((o) => o.id === operationId)
    if (!operation || !selectedEvent) {
      toast.error(t("common.error"), { description: t("common.noEventSelected") })
      return
    }
    if (!takesAssignments(operation)) {
      toast.info(t("common.closedTransfersNothing", { name: getIncidentLocationLabel(operation) }))
      return
    }
    try {
      setTransfer({ sourceId: operationId, targets: await loadTransferTargets(selectedEvent.id) })
    } catch (error) {
      console.error("Failed to load incidents:", error)
      toast.error(t("common.loadFailed"), { description: t("detail.incidentsLoadFailedDescription") })
    }
  }, [operations, selectedEvent, t])

  /**
   * Run the transfer. No question first: the toast names where the resources went and
   * offers «Rückgängig», which moves back exactly the rows this transfer made – the
   * server refuses once one of them was released or moved on (409, its sentence is shown).
   * The backend returns a specific German reason on failure.
   *
   * Onto an Auftrag (#9) the source becomes its last stop and the resources go to the
   * Auftrag; «Rückgängig» detaches it again and puts them back, under the same guard.
   */
  const runTransfer = useCallback(async (picked: TransferTarget) => {
    if (!transfer) return
    const sourceId = transfer.sourceId
    const source = operations.find((o) => o.id === sourceId)
    const label = (address: string | null | undefined, title: string | null | undefined) =>
      formatLocation(address ?? "") || title || ""
    const sourceLabel = label(source?.location, source ? getIncidentTypeLabel(source.incidentType) : "")
    const undoFailed = (error: unknown) =>
      toast.error(t("common.transferUndoFailed"), {
        description: (error instanceof Error && error.message) || t("common.transferUndoFailedDescription"),
      })
    try {
      setIsTransferring(true)
      if (picked.kind === "auftrag") {
        const groupId = picked.id
        const moved = await apiClient.transferToAuftrag(groupId, sourceId)
        await refreshOperations()
        setTransfer(null)
        undoToast(
          t("common.transferredToAuftragToast", { source: sourceLabel, target: groups.find((g) => g.id === groupId)?.name ?? "" }),
          {
            description: t("common.transferredToastCount", { count: moved.released_assignment_ids.length, source: sourceLabel }),
            onUndo: () =>
              apiClient
                .undoTransferToAuftrag(groupId, sourceId, moved)
                .then(() => unmutedToast(t("common.transferUndone")))
                .catch(undoFailed)
                .finally(() => void refreshOperations()),
          },
        )
        return
      }
      const targetIncidentId = picked.id
      const target = transfer.targets.find((incident) => incident.id === targetIncidentId)
      const moved = await apiClient.transferAssignments(sourceId, targetIncidentId)
      await refreshOperations()
      setTransfer(null)
      undoToast(
        t("common.transferredToast", { target: target?.location_display ?? label(target?.location_address, target?.title) }),
        {
          description: t("common.transferredToastCount", { count: moved.transferred_count, source: sourceLabel }),
          onUndo: () =>
            apiClient
              .transferAssignments(targetIncidentId, sourceId, moved.assignment_ids)
              .then(() => unmutedToast(t("common.transferUndone")))
              .catch(undoFailed)
              .finally(() => void refreshOperations()),
        },
      )
    } catch (error) {
      toast.error(t("common.transferFailed"), {
        description: (error instanceof Error && error.message) || t("common.transferFailedDescription"),
      })
    } finally {
      setIsTransferring(false)
    }
  }, [refreshOperations, groups, t, transfer, operations, formatLocation])

  // «Einsatz abschliessen» from the GPS release prompt (root layout): the usual close flow,
  // offered once this board has the Einsatz – and for a stop, its Auftrag with the
  // assignments, which the material question reads. `groupsLoaded` is per Ereignis. Both
  // «loaded» flags turn true after a failed load too: `failed` tells the prompt so.
  const completionBoard = useMemo(() => {
    if (!isEditor) return null
    return {
      eventId: selectedEvent?.id ?? null,
      loaded: operationsLoaded && groupsLoaded,
      failed: boardNeverLoaded || groupsLoadFailed,
      retry: async () => void (await refreshOperations()),
      has: (incidentId: string) => {
        const operation = operations.find((candidate) => candidate.id === incidentId)
        return Boolean(operation && groupsLoaded && (!operation.groupId || groups.some((group) => group.id === operation.groupId)))
      },
      run: statusWorkflow.requestCompletion,
    }
  }, [boardNeverLoaded, groups, groupsLoadFailed, groupsLoaded, isEditor, operations, operationsLoaded, refreshOperations, selectedEvent?.id, statusWorkflow.requestCompletion])
  useCompletionBoard(completionBoard)

  /** What the Einsatz detail (modal or side panel) needs from this layer –
   *  spread onto it. Editor-only, like everything the layer opens. */
  const detailActions = useMemo(() => (isEditor
    ? {
        onAssignResource: openAssignment,
        onSendDivera: setDiveraOperation,
        onChangeStatus: statusWorkflow.requestStatusChange,
        onRequestComplete: statusWorkflow.requestCompletion,
        onDistributeToAuftrag: setAuftragPickerIncidentId,
        onTransferResources: (operationId: string) => void openTransfer(operationId),
      }
    : {}), [isEditor, openAssignment, openTransfer, statusWorkflow.requestCompletion, statusWorkflow.requestStatusChange])

  return {
    statusWorkflow,
    openAssignment,
    openRouteAssignment,
    /** «An Auftrag verteilen» for one incident. */
    openAuftragPicker: setAuftragPickerIncidentId,
    /** The Divera send dialog for one incident. */
    openDivera: setDiveraOperation,
    openTransfer,
    detailActions,
    /** The board's shortcuts stand down while the assignment dialog is open. */
    assignmentOpen,
    /** Every dialog of this layer with its «Abbrechen», for the time until the lazy
     *  <IncidentDialogs> can show it itself (`components/lazy-surfaces.ts`). */
    asked: [
      [assignmentOpen, closeAssignment],
      [distributeConfirm, () => setDistributeConfirm(null)],
      [auftragPickerIncidentId, () => setAuftragPickerIncidentId(null)],
      [diveraOperation, () => setDiveraOperation(null)],
      [transfer, () => setTransfer(null)],
      ...statusWorkflow.asked,
    ] satisfies AskedDialog[],
    // Read by <IncidentDialogs> only.
    view: {
      assignment,
      closeAssignment,
      auftragPickerIncidentId,
      closeAuftragPicker: () => setAuftragPickerIncidentId(null),
      distributeConfirm,
      setDistributeConfirm,
      diveraOperation,
      closeDivera: () => setDiveraOperation(null),
      transfer,
      closeTransfer: () => setTransfer(null),
      runTransfer,
      isTransferring,
    },
  }
}

export type IncidentDialogsController = ReturnType<typeof useIncidentDialogs>
