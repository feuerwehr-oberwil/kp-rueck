"use client"

import { useContext, useState, useEffect, useMemo, ReactNode, useRef, useCallback, type SetStateAction } from "react"
import { formatLocationForDisplay } from "@/lib/utils"
import { translateOutsideReact } from "@/lib/i18n-messages"
import type { IncidentGroup } from "@/lib/types/groups"
import { useAuth } from "./auth-context"
import { useEvent } from "./event-context"
import type { RecentRemovals } from "@/lib/recent-removals"
import { KeyedSerialQueue, UpdateBatcher } from "@/lib/update-batcher"
import { fieldSaveScope, fieldTextsAtRiskOnUnload, setFieldSaveScope } from "@/lib/field-save"
import { OperationsContext, BoardSyncStatusContext } from "./operations/contexts"
import { useAlertAudio } from "./operations/use-alert-audio"
import { useBoardSync } from "./operations/use-board-sync"
import { useMaterialList, usePersonnelList, useRosterNames } from "./operations/use-resource-lists"
import { MUTATION_COOLDOWN_GRACE_MS, type BoardMutationContext } from "./operations/board-context"
import { createResourceActions } from "./operations/resource-actions"
import { PersonNamingProvider } from "@/components/person-name"
import { createIncidentActions } from "./operations/incident-actions"
import { createGroupActions } from "./operations/group-actions"
import { deriveAuftragState, withAuftragCrew, withAuftragResources } from "./operations/reconcile"
import type {
  BoardActions,
  BoardSyncStatus,
  GroupActions,
  Operation,
  OperationsContextType,
  StatusWriteGuard,
  VehicleNeedingDriver,
} from "./operations/types"

// The board's state lives here; its parts live in ./operations/: types, the
// loader + live sync (use-board-sync), the mutations (resource-actions,
// incident-actions), the alert sound and the useIncidents adapter.

// Re-export types for backward compatibility
export type { Person } from "./personnel-context"
export type { Material } from "./materials-context"
export type {
  OperationStatus,
  RekoSummary,
  Operation,
  NewOperation,
  CrewMember,
  OperationVehicle,
  VehicleNeedingDriver,
  BoardSyncStatus,
} from "./operations/types"
// The danger chips of a Reko — derived in ./operations/mapping, still importable from here.
export { rekoDangerTypes } from "./operations/mapping"
export { useIncidents } from "./operations/use-incidents"

export function OperationsProvider({ children }: { children: ReactNode }) {
  const { isAuthenticated, loading: authLoading, user } = useAuth()
  const { selectedEvent, isEventLoaded, rereadSelectedEvent } = useEvent()

  // Text drafts belong to one operator in one Ereignis (lib/field-save). A
  // different user — or a signed-out session — drops the previous one's.
  const authUserId = isAuthenticated ? (user?.id ?? null) : null
  useEffect(() => {
    setFieldSaveScope(fieldSaveScope(authUserId, selectedEvent?.id))
  }, [authUserId, selectedEvent?.id])

  // A text that did not reach the server is only in this window: closing or
  // reloading it loses the text, so the browser asks first – a failed one, and one
  // still queued behind a PATCH in flight (`fieldTextsAtRiskOnUnload`).
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!fieldTextsAtRiskOnUnload((incidentId) => patchQueueRef.current.isBusy(incidentId))) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [])

  // The roster and the depot: state of this provider, filled by the board load.
  const eventId = selectedEvent?.id ?? null
  const selectedEventIdRef = useRef(eventId)
  selectedEventIdRef.current = eventId
  const { personnel, setPersonnel, notCheckedIn: rosterNotCheckedIn, setNotCheckedIn, refreshPersonnel } = usePersonnelList(eventId)
  const { materials, setMaterials, materialGroups, setMaterialGroups, refreshMaterials, loadMaterialGroups, setMaterialOutOfService } =
    useMaterialList(eventId)

  // Operations state (only operations-specific state here)
  const [operations, setOperations] = useState<Operation[]>([])
  // Always-current mirror of `operations` for reads inside async callbacks that
  // would otherwise close over a stale snapshot (e.g. the post-assign driver prompt).
  const operationsRef = useRef<Operation[]>([])
  operationsRef.current = operations
  // The Aufträge, in the board's snapshot and under its epoch like the cards. The ref is
  // written with the state, ahead of the render: an action that awaits a reload reads it at once.
  const [groups, setGroupsState] = useState<IncidentGroup[]>([])
  const groupsRef = useRef<IncidentGroup[]>([])
  const setGroups = useCallback((update: SetStateAction<IncidentGroup[]>) => {
    const next = typeof update === "function" ? update(groupsRef.current) : update
    groupsRef.current = next
    setGroupsState(next)
  }, [])
  const rosterNames = useRosterNames(eventId, !authLoading && isAuthenticated)
  const [isLoaded, setIsLoaded] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
  // Mirror for reads inside the long-lived sync effect: having isLoading in
  // its dependency array tore down and rebuilt the whole WebSocket+polling
  // setup on every loading flip (multiple reconnects during startup).
  const isLoadingRef = useRef(false)
  isLoadingRef.current = isLoading
  // The one vehicle that was just put on an incident with nobody driving it, or
  // null. It was a queue while the setup checklist walked every driverless vehicle
  // through the same prompt; that run is gone, and a queue that can only ever hold
  // one entry is a queue pretending.
  const [vehicleNeedingDriver, setVehicleNeedingDriver] = useState<VehicleNeedingDriver | null>(null)
  const clearVehicleNeedingDriver = useCallback(() => setVehicleNeedingDriver(null), [])
  const requestVehicleDriver = useCallback((request: VehicleNeedingDriver) => setVehicleNeedingDriver(request), [])
  const [resourceConflict, setResourceConflict] = useState<OperationsContextType["resourceConflict"]>(null)

  // Refs for debouncing and cooldowns. One debounce timer + pending-merge
  // buffer PER incident (a single shared timer made rapid edits to two
  // different incidents silently drop the first one's PATCH).
  const updateBatcherRef = useRef<UpdateBatcher<Operation, Partial<Operation> | null>>(new UpdateBatcher())
  // …and one PATCH in flight per incident, in order — see KeyedSerialQueue.
  const patchQueueRef = useRef<KeyedSerialQueue>(new KeyedSerialQueue())
  const rekoOrderQueueRef = useRef<KeyedSerialQueue>(new KeyedSerialQueue())
  const stopOrderQueueRef = useRef<KeyedSerialQueue>(new KeyedSerialQueue())
  const statusGuardRef = useRef<Map<string, StatusWriteGuard>>(new Map())
  const criticalUpdateInProgress = useRef<boolean>(false)
  // Refcounted cooldown: every optimistic mutation takes a hold when it
  // starts and releases it (plus a grace period) when its request settles.
  // A single boolean + shared timer let a FAST mutation clear the cooldown
  // while a SLOWER one was still in flight — a poll could then load
  // pre-mutation state and visibly snap the slow mutation back. This also
  // replaces the old fixed 2s status cooldown, which could expire while a
  // slow status PATCH was still in flight.
  const assignmentHoldsRef = useRef<number>(0)
  // True while an operation card is physically being dragged. Remote updates
  // queue for the duration: a mid-drag reload remounts the columns, which
  // aborts the native drag and silently drops the card back.
  const boardDraggingRef = useRef<boolean>(false)
  // Serialize reorder POSTs: two rapid drags could land out of order
  // server-side, silently persisting the FIRST drag's order. Only the latest
  // queued order survives; intermediates are skipped.
  const reorderInFlightRef = useRef<boolean>(false)
  const queuedReorderRef = useRef<string[] | null>(null)
  const replayPendingUpdatesRef = useRef<(() => void) | null>(null)
  // B6: client-only memory of recent crew removals so we can warn on
  // rapid re-assignment ("you took Müller off A 30s ago, now putting
  // them on B"). Lives in a ref because it's purely informational
  // and shouldn't trigger re-renders.
  const recentRemovalsRef = useRef<RecentRemovals>(new Map())

  // Every optimistic local mutation bumps this epoch. Reloads capture it when
  // they START fetching and discard their result if it moved while they were
  // in flight — otherwise a reload that began just before a drag/assign lands
  // would overwrite the optimistic state with a pre-mutation snapshot
  // (visible as the card "snapping back" for a second or two).
  const mutationEpochRef = useRef<number>(0)

  // Shared preamble of every optimistic mutation: invalidate in-flight
  // reloads and take one cooldown hold. Must be paired with exactly one
  // releaseAssignmentCooldown call once the mutation's request settles.
  const armAssignmentCooldown = () => {
    mutationEpochRef.current++
    assignmentHoldsRef.current++
  }

  // Release the hold taken by armAssignmentCooldown after a short grace
  // period; when the last hold drops, replay any queued remote update.
  const releaseAssignmentCooldown = (graceMs = MUTATION_COOLDOWN_GRACE_MS) => {
    setTimeout(() => {
      assignmentHoldsRef.current = Math.max(0, assignmentHoldsRef.current - 1)
      if (assignmentHoldsRef.current === 0) replayPendingUpdatesRef.current?.()
    }, graceMs)
  }

  // Card drag lifecycle, wired from the board via context. Ending a drag
  // replays queued remote updates — an aborted drag would otherwise leave
  // them waiting for an unrelated mutation to flush the queue.
  const setBoardDragging = useCallback((dragging: boolean) => {
    if (boardDraggingRef.current === dragging) return
    boardDraggingRef.current = dragging
    if (!dragging) replayPendingUpdatesRef.current?.()
  }, [])

  const { alertAudioRef, alertAudioPreload, ringAlert } = useAlertAudio()

  // Flush debounced board edits when the page is hidden or closed — the
  // debounce window must not silently swallow the last edit (classic case:
  // drag the last card to ABGESCHLOSSEN, close the laptop). updateIncident
  // sends keepalive requests, so the flushed PATCH outlives the document.
  useEffect(() => {
    if (typeof window === 'undefined') return
    const batcher = updateBatcherRef.current
    const flushPending = () => batcher.flushAll()
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushPending()
    }
    window.addEventListener('pagehide', flushPending)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      window.removeEventListener('pagehide', flushPending)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      // Provider unmount: fire whatever is still pending.
      flushPending()
    }
  }, [])

  // Load, live updates, polling fallback and sync freshness — ./operations/use-board-sync.
  const {
    homeCity,
    boardNeverLoaded,
    paintedEventId,
    lastSyncAt,
    loadError,
    liveSince,
    materialOnSite,
    outOfServiceVehicleIds,
    specialFunctions,
    vehicles,
    settings,
    refreshOperations,
    refreshOperationsOnOpen,
    reloadWhenSettled,
  } = useBoardSync({
    authLoading,
    isAuthenticated,
    selectedEvent,
    isEventLoaded,
    rereadSelectedEvent,
    refreshPersonnel,
    refreshMaterials,
    loadMaterialGroups,
    setPersonnel,
    setNotCheckedIn,
    setMaterialGroups,
    setMaterials,
    setOperations,
    setGroups,
    setIsLoaded,
    setIsLoading,
    isLoadingRef,
    operationsRef,
    replayPendingUpdatesRef,
    criticalUpdateInProgress,
    boardDraggingRef,
    assignmentHoldsRef,
    mutationEpochRef,
    ringAlert,
  })

  // A person picked a moment ago is on the roster already (`checkedInNow`), ahead of the next read.
  // Somebody who holds the Reko function keeps it while they are not checked in.
  const notCheckedIn = useMemo(() => {
    const here = new Set(personnel.map((person) => person.id))
    const reko = new Set(specialFunctions.filter((held) => held.function_type === "reko").map((held) => held.personnel_id))
    return rosterNotCheckedIn
      .filter((person) => !here.has(person.id))
      .map((person) => (reko.has(person.id) ? { ...person, isReko: true } : person))
  }, [rosterNotCheckedIn, personnel, specialFunctions])
  const namingRoster = useMemo(() => [...personnel, ...notCheckedIn], [personnel, notCheckedIn])

  const cancelResourceConflict = useCallback(() => setResourceConflict(null), [])
  const settlingRef = useRef(0)
  const beginAssignmentSettling = useCallback(() => {
    settlingRef.current++
    let ended = false
    return () => {
      if (ended) return
      ended = true
      settlingRef.current--
    }
  }, [])
  const isAssignmentSettling = useCallback(() => settlingRef.current > 0, [])
  const requestResourceConflict = useCallback((conflict: NonNullable<OperationsContextType["resourceConflict"]>) => {
    setResourceConflict(conflict)
  }, [])

  // The board's mutations, rebuilt every render over this render's state — exactly
  // what they were while declared inline here (./operations/board-context).
  const board: BoardMutationContext = {
    operations,
    personnel,
    notCheckedIn,
    materials,
    isLoaded,
    selectedEvent,
    resourceConflict,
    outOfServiceVehicleIds,
    vehicles,
    groupsRef,
    setGroups,
    setOperations,
    setPersonnel,
    setMaterials,
    setResourceConflict,
    setVehicleNeedingDriver,
    operationsRef,
    selectedEventIdRef,
    recentRemovalsRef,
    criticalUpdateInProgress,
    mutationEpochRef,
    patchQueueRef,
    rekoOrderQueueRef,
    stopOrderQueueRef,
    updateBatcherRef,
    statusGuardRef,
    reorderInFlightRef,
    queuedReorderRef,
    armAssignmentCooldown,
    releaseAssignmentCooldown,
    beginAssignmentSettling,
    refreshOperations,
    reloadWhenSettled,
  }
  const {
    removeCrew,
    removeReko,
    removeMaterial,
    removeVehicle,
    assignPersonToOperation,
    assignRekoPersonToOperation,
    assignMaterialToOperation,
    assignVehicleToOperation,
    resolveResourceConflict,
    toggleDriverStay,
    reorderRekos,
  } = createResourceActions(board)
  const {
    updateOperation,
    reorderColumn,
    changeStatusToTop,
    getNextOperationId,
    createOperation,
    undoMerge,
    mergeOperationInto,
    mergeExistingOperation,
    deleteOperation,
  } = createIncidentActions(board)

  // The Auftrag actions, behind stable wrappers like the board's own (see below).
  const groupActionsNow = createGroupActions(board)
  const latestGroupActionsRef = useRef(groupActionsNow)
  latestGroupActionsRef.current = groupActionsNow
  const groupActions = useMemo<GroupActions>(() => {
    const stable = <K extends keyof GroupActions>(key: K): GroupActions[K] =>
      ((...args: unknown[]) =>
        (latestGroupActionsRef.current[key] as (...a: unknown[]) => unknown)(...args)) as GroupActions[K]
    return {
      createGroup: stable("createGroup"),
      updateGroup: stable("updateGroup"),
      recordAnnouncement: stable("recordAnnouncement"),
      deleteGroup: stable("deleteGroup"),
      reorderGroups: stable("reorderGroups"),
      reorderGroupStops: stable("reorderGroupStops"),
      restoreGroupStops: stable("restoreGroupStops"),
      addStops: stable("addStops"),
      addStopForVehicle: stable("addStopForVehicle"),
      restoreStop: stable("restoreStop"),
      removeStop: stable("removeStop"),
      assignResource: stable("assignResource"),
      unassignResource: stable("unassignResource"),
      setRouteDriverStay: stable("setRouteDriverStay"),
    }
  }, [])

  // What the Aufträge mean for the rest of the board, derived once per change: each route's
  // resources by name, who and what stands on a route, and the roster with `isOnAuftrag`.
  // The live roster names win over the full one (a rename lands there first).
  const auftragState = useMemo(() => {
    const personnelNames = new Map(rosterNames)
    for (const person of personnel) personnelNames.set(person.id, person.name)
    return deriveAuftragState(groups, {
      vehicles,
      personnelNames,
      materials,
      unknown: translateOutsideReact("kanban.common.unknownResource"),
    })
  }, [groups, vehicles, rosterNames, personnel, materials])
  const personnelOnBoard = useMemo(
    () => withAuftragCrew(personnel, auftragState.occupiedResourceIds.personnel),
    [personnel, auftragState],
  )
  // Every surface reads a stop's route resources off the card (`Operation.auftragResources`),
  // filled here and only here – the actions write the stored cards, this pass adds the routes.
  // A route or roster change that leaves every card as it was keeps the list too, so the
  // consumers keyed on `operations` do not rerun for nothing.
  const projectedCards = useRef(new WeakMap<Operation, Operation>())
  const lastOperationsOnBoard = useRef<Operation[]>([])
  const operationsOnBoard = useMemo(() => {
    const next = withAuftragResources(operations, groups, auftragState.resourcesByGroup, projectedCards.current)
    const last = lastOperationsOnBoard.current
    if (next.length !== last.length || next.some((card, i) => card !== last[i])) lastOperationsOnBoard.current = next
    return lastOperationsOnBoard.current
  }, [operations, groups, auftragState])

  // Prefer the server-computed labels (location_display) so first paint shows
  // the final string; the client formatter only covers addresses the server
  // hasn't labelled (optimistic local ops, free-form strings).
  const serverLocationLabels = useMemo(() => {
    const labels = new Map<string, string>()
    for (const op of operations) {
      if (op.locationDisplay !== undefined) labels.set(op.location, op.locationDisplay)
    }
    return labels
  }, [operations])

  const formatLocation = useCallback((fullAddress: string): string => {
    const serverLabel = serverLocationLabels.get(fullAddress)
    if (serverLabel !== undefined) return serverLabel
    return formatLocationForDisplay(fullAddress, homeCity)
  }, [serverLocationLabels, homeCity])

  // ⚠️ The value below is memoised: ~40 components read this context, and an
  // unmemoised object re-rendered every one of them whenever this provider
  // rendered for ANY reason. The actions close over this render's
  // state and are rebuilt each render, so consumers get stable wrappers that
  // always call the LATEST render's version (never a stale closure either).
  const latestActions: BoardActions = {
    removeCrew,
    removeMaterial,
    removeVehicle,
    removeReko,
    updateOperation,
    reorderColumn,
    toggleDriverStay,
    reorderRekos,
    changeStatusToTop,
    createOperation,
    mergeOperationInto,
    mergeExistingOperation,
    undoMerge,
    getNextOperationId,
    assignPersonToOperation,
    assignRekoPersonToOperation,
    assignMaterialToOperation,
    assignVehicleToOperation,
    resolveResourceConflict,
    deleteOperation,
  }
  const latestActionsRef = useRef(latestActions)
  latestActionsRef.current = latestActions
  const stableActions = useMemo<BoardActions>(() => {
    const stable = <K extends keyof BoardActions>(key: K): BoardActions[K] =>
      ((...args: unknown[]) =>
        (latestActionsRef.current[key] as (...a: unknown[]) => unknown)(...args)) as BoardActions[K]
    return {
      removeCrew: stable("removeCrew"),
      removeMaterial: stable("removeMaterial"),
      removeVehicle: stable("removeVehicle"),
      removeReko: stable("removeReko"),
      updateOperation: stable("updateOperation"),
      reorderColumn: stable("reorderColumn"),
      toggleDriverStay: stable("toggleDriverStay"),
      reorderRekos: stable("reorderRekos"),
      changeStatusToTop: stable("changeStatusToTop"),
      createOperation: stable("createOperation"),
      mergeOperationInto: stable("mergeOperationInto"),
      mergeExistingOperation: stable("mergeExistingOperation"),
      undoMerge: stable("undoMerge"),
      getNextOperationId: stable("getNextOperationId"),
      assignPersonToOperation: stable("assignPersonToOperation"),
      assignRekoPersonToOperation: stable("assignRekoPersonToOperation"),
      assignMaterialToOperation: stable("assignMaterialToOperation"),
      assignVehicleToOperation: stable("assignVehicleToOperation"),
      resolveResourceConflict: stable("resolveResourceConflict"),
      deleteOperation: stable("deleteOperation"),
    }
  }, [])

  const value = useMemo<OperationsContextType>(
    () => ({
      personnel: personnelOnBoard,
      notCheckedIn,
      setPersonnel,
      refreshPersonnel,
      materials,
      setMaterials,
      materialGroups,
      setMaterialOutOfService,
      operations: operationsOnBoard,
      homeCity,
      isLoading,
      isLoaded,
      boardNeverLoaded,
      paintedEventId,
      formatLocation,
      refreshOperations,
      refreshOperationsOnOpen,
      setBoardDragging,
      vehicleNeedingDriver,
      clearVehicleNeedingDriver,
      requestVehicleDriver,
      resourceConflict,
      outOfServiceVehicleIds,
      materialOnSite,
      specialFunctions,
      vehicles,
      settings,
      groups,
      auftragResources: auftragState.resourcesByGroup,
      occupiedResourceIds: auftragState.occupiedResourceIds,
      groupActions,
      cancelResourceConflict,
      requestResourceConflict,
      beginAssignmentSettling,
      isAssignmentSettling,
      ...stableActions,
    }),
    [
      personnelOnBoard,
      notCheckedIn,
      setPersonnel,
      refreshPersonnel,
      materials,
      setMaterials,
      materialGroups,
      setMaterialOutOfService,
      operationsOnBoard,
      homeCity,
      isLoading,
      isLoaded,
      boardNeverLoaded,
      paintedEventId,
      formatLocation,
      refreshOperations,
      refreshOperationsOnOpen,
      setBoardDragging,
      vehicleNeedingDriver,
      clearVehicleNeedingDriver,
      requestVehicleDriver,
      resourceConflict,
      outOfServiceVehicleIds,
      materialOnSite,
      specialFunctions,
      vehicles,
      settings,
      groups,
      auftragState,
      groupActions,
      cancelResourceConflict,
      requestResourceConflict,
      beginAssignmentSettling,
      isAssignmentSettling,
      stableActions,
    ],
  )

  const syncStatus = useMemo<BoardSyncStatus>(
    () => ({ lastSyncAt, loadError, liveSince }),
    [lastSyncAt, loadError, liveSince],
  )

  return (
    <OperationsContext.Provider value={value}>
      <BoardSyncStatusContext.Provider value={syncStatus}>
        {/* Namesakes on the roster show their Kennung (components/person-name.tsx) – the pickers
            list the people who are not checked in too. */}
        <PersonNamingProvider roster={namingRoster}>{children}</PersonNamingProvider>
      </BoardSyncStatusContext.Provider>
      <audio ref={alertAudioRef} src="/alerts/mixkit-digital-quick-tone-2866.wav" preload={alertAudioPreload} />
    </OperationsContext.Provider>
  )
}

export function useOperations() {
  const context = useContext(OperationsContext)
  if (context === undefined) {
    throw new Error("useOperations must be used within an OperationsProvider")
  }
  return context
}

/** The board's sync freshness, on its own context — see `BoardSyncStatus`. */
export function useBoardSyncStatus(): BoardSyncStatus {
  const context = useContext(BoardSyncStatusContext)
  if (context === undefined) {
    throw new Error("useBoardSyncStatus must be used within an OperationsProvider")
  }
  return context
}
