/**
 * Putting resources on incidents and taking them off: crew, Reko, material and
 * vehicles, the Doppelbelegung prompt and the driver check after a vehicle lands.
 * Moved verbatim out of `OperationsProvider` (see `BoardMutationContext`).
 */

import { ApiError, apiClient } from "@/lib/api-client"
import { assignFailureDescription } from "@/lib/assignment-refusal"
import { getIncidentRefParts } from "@/lib/incident-types"
import { toast } from "sonner"
import { translateOutsideReact } from "@/lib/i18n-messages"
import { findRecentRemoval, recordRemoval } from "@/lib/recent-removals"
import { formatAgo } from "@/lib/duration"
import { drivenElsewhere, type DrivenElsewhere } from "@/lib/driver-conflict"
import { driverNotCheckedToast } from "@/lib/driver-check-toast"
import { planNext } from "@/lib/planned-actions"
import { isOpenReko, mergeOpenOrder, rekosOf } from "@/lib/reko-order"
import { checkedInNow } from "@/lib/not-checked-in"
import type { Operation, OperationsContextType } from "./types"
import type { BoardMutationContext } from "./board-context"

/** The transfer refusal that only means «not this way»: a closed Einsatz is no source, so its
 *  material left on site moves in two steps. */
const SOURCE_CLOSED_CODE = "transfer_source_closed"
/** The row the board named is gone from the source (somebody moved or released it, or it became
 *  a Reko): the board was stale, so nothing moves – the operator looks again. */
const ROW_CHANGED_CODE = "transfer_changed"

/** The assignment row through which `operation` holds the resource directly – a crew member, a
 *  vehicle or a unit of material. Undefined for anything else (a Reko, a Fahrer only through
 *  the vehicle, a row still being written): those move in two steps. */
function heldRow(operation: Operation, resourceType: "personnel" | "vehicle" | "material", resourceId: string): string | undefined {
  const row =
    resourceType === "personnel"
      ? operation.crew.find((member) => member.personnelId === resourceId)?.assignmentId
      : resourceType === "vehicle"
        ? operation.vehicles.find((vehicle) => vehicle.vehicleId === resourceId)?.assignmentId
        : operation.materialAssignments.get(resourceId)
  return row ?? undefined
}

export function createResourceActions(board: BoardMutationContext) {
  const {
    operations,
    personnel,
    notCheckedIn,
    materials,
    isLoaded,
    selectedEvent,
    selectedEventIdRef,
    resourceConflict,
    outOfServiceVehicleIds,
    setOperations,
    setPersonnel,
    setMaterials,
    setResourceConflict,
    setVehicleNeedingDriver,
    operationsRef,
    recentRemovalsRef,
    rekoOrderQueueRef,
    reloadWhenSettled,
    armAssignmentCooldown,
    releaseAssignmentCooldown,
    beginAssignmentSettling,
    refreshOperations,
  } = board

  const removeCrew = (operationId: string, personnelId: string): Promise<boolean> => {
    const operation = operations.find(op => op.id === operationId)
    if (!operation) return Promise.resolve(false)

    // A person who went home while still assigned is released the same way («Freigeben» on
    // the card's amber line, mock pick 15B).
    const assignmentId =
      operation.crew.find((m) => m.personnelId === personnelId)?.assignmentId ??
      operation.checkedOutCrew?.find((m) => m.personnelId === personnelId)?.assignmentId
    if (!assignmentId) {
      console.warn(`No assignment ID found for crew member ${personnelId}`)
      return Promise.resolve(false)
    }

    armAssignmentCooldown()

    setOperations((ops) =>
      ops.map((op) =>
        op.id === operationId
          ? {
              ...op,
              crew: op.crew.filter((m) => m.personnelId !== personnelId),
              checkedOutCrew: op.checkedOutCrew?.filter((m) => m.personnelId !== personnelId),
            }
          : op
      )
    )

    const person = personnel.find((p) => p.id === personnelId)
    const personStatusSnapshot = person?.status ?? null
    const personnelShouldRevert =
      person !== undefined &&
      !operations.some(op => op.id !== operationId && op.crew.some((m) => m.personnelId === personnelId))
    if (personnelShouldRevert) {
      setPersonnel((people) =>
        people.map((p) => (p.id === person.id ? { ...p, status: "available" } : p))
      )
    }

    // B6: remember this removal so the next assignment can warn about rapid re-binding.
    if (person) {
      recordRemoval(recentRemovalsRef.current, person.id, operationId, operation.location)
    }

    if (isLoaded) {
      return apiClient.unassignResource(operationId, assignmentId)
        .then(() => true)
        .catch(err => {
          console.error("Failed to unassign crew:", err)
          toast.error(translateOutsideReact('notifications.operations.removeFailedTitle'), { description: translateOutsideReact('notifications.operations.removePersonFailedDescription') })
          // Only this person comes back: a release of somebody else on the card that went
          // through meanwhile stays released (the card's old snapshot would undo it).
          setOperations((ops) =>
            ops.map((op) =>
              op.id === operationId
                ? {
                    ...op,
                    crew: putBack(op.crew, operation.crew, personnelId, (m) => m.personnelId),
                    checkedOutCrew: operation.checkedOutCrew && putBack(op.checkedOutCrew ?? [], operation.checkedOutCrew, personnelId, (m) => m.personnelId),
                  }
                : op
            )
          )
          if (personnelShouldRevert && person && personStatusSnapshot) {
            setPersonnel((people) =>
              people.map((p) => (p.id === person.id ? { ...p, status: personStatusSnapshot } : p))
            )
          }
          // Removal failed → drop the memo so we don't warn about a phantom removal.
          if (person) recentRemovalsRef.current.delete(person.id)
          return false
        })
        .finally(() => {
          releaseAssignmentCooldown()
        })
    }
    releaseAssignmentCooldown(3000)
    return Promise.resolve(true)
  }

  /** Releases exactly the row the board shows. No release before its id is known (an
   *  optimistic assign whose POST has not answered): that POST may still be refused, and a
   *  release without an id would take whatever active row the person has there.
   *  `expectedAssignmentId` (⌘K's undo): only while the card still shows that row. Resolves
   *  whether the release landed. */
  const removeReko = (operationId: string, expectedAssignmentId?: string): Promise<boolean> => {
    const operation = operations.find(op => op.id === operationId)
    if (!operation || !operation.assignedReko) return Promise.resolve(false)

    const { id: rekoPersonId, assignmentId } = operation.assignedReko
    if (isLoaded && !assignmentId) return Promise.resolve(false)
    if (expectedAssignmentId !== undefined && assignmentId !== expectedAssignmentId) return Promise.resolve(false)

    armAssignmentCooldown()

    // Optimistically update UI
    setOperations((ops) =>
      ops.map((op) => (op.id === operationId ? { ...op, assignedReko: null } : op))
    )

    if (isLoaded && assignmentId) {
      return apiClient.unassignRekoPersonnel(operationId, rekoPersonId, assignmentId)
        .then(() => true)
        .catch(err => {
          console.error("Failed to unassign reko:", err)
          toast.error(translateOutsideReact('notifications.operations.removeFailedTitle'), { description: translateOutsideReact('notifications.operations.removeRekoFailedDescription') })
          // Revert on error
          setOperations((ops) =>
            ops.map((op) => (op.id === operationId ? { ...op, assignedReko: operation.assignedReko } : op))
          )
          return false
        })
        .finally(() => {
          releaseAssignmentCooldown()
        })
    }
    releaseAssignmentCooldown(3000)
    return Promise.resolve(true)
  }

  /** Returns whether the release actually landed — the "move" branch of a
   *  double-booking waits on it, like it already did for crew and vehicles. */
  const removeMaterial = (operationId: string, materialId: string): Promise<boolean> => {
    const operation = operations.find(op => op.id === operationId)
    if (!operation) return Promise.resolve(false)

    const assignmentId = operation.materialAssignments.get(materialId)
    if (!assignmentId) {
      console.warn(`No assignment ID found for material ${materialId}`)
      return Promise.resolve(false)
    }

    armAssignmentCooldown()

    setOperations((ops) =>
      ops.map((op) => {
        if (op.id === operationId) {
          const newMaterialAssignments = new Map(op.materialAssignments)
          newMaterialAssignments.delete(materialId)
          return { ...op, materials: op.materials.filter((id) => id !== materialId), materialAssignments: newMaterialAssignments }
        }
        return op
      })
    )

    const material = materials.find((m) => m.id === materialId)
    const materialStatusSnapshot = material?.status ?? null
    const materialShouldRevert =
      material !== undefined &&
      !operations.some(op => op.id !== operationId && op.materials.includes(materialId))
    if (materialShouldRevert) {
      setMaterials((mats) =>
        mats.map((m) => (m.id === material.id ? { ...m, status: "available" } : m))
      )
    }

    if (isLoaded) {
      return apiClient.unassignResource(operationId, assignmentId)
        .then(() => true)
        .catch(err => {
          console.error("Failed to unassign material:", err)
          toast.error(translateOutsideReact('notifications.operations.removeFailedTitle'), { description: translateOutsideReact('notifications.operations.removeMaterialFailedDescription') })
          setOperations((ops) =>
            ops.map((op) =>
              op.id === operationId
                ? {
                    ...op,
                    materials: putBack(op.materials, operation.materials, materialId, (id) => id),
                    materialAssignments: new Map(op.materialAssignments).set(materialId, assignmentId),
                  }
                : op
            )
          )
          if (materialShouldRevert && material && materialStatusSnapshot) {
            setMaterials((mats) =>
              mats.map((m) => (m.id === material.id ? { ...m, status: materialStatusSnapshot } : m))
            )
          }
          return false
        })
        .finally(() => {
          releaseAssignmentCooldown()
        })
    }
    releaseAssignmentCooldown(3000)
    return Promise.resolve(true)
  }


  /** The other incidents a resource is currently on, as prompt-ready cards («14 · Hauptstrasse 4»). */
  const collectConflicts = (holds: (op: Operation) => boolean, targetOperationId: string) =>
    operations
      .filter(op => op.id !== targetOperationId && holds(op))
      .map(op => ({ operationId: op.id, operationLabel: getIncidentRefParts(op).head }))

  const assignPersonToOperation = async (personId: string, personName: string, operationId: string, force = false, checkIn = false): Promise<boolean> => {
    const operation = operations.find(op => op.id === operationId)
    // `checkIn`, said by a picker only: the person was picked from «Nicht eingecheckt», and the
    // server checks them in with the assignment. An undo or a drop never checks anybody in.
    const absent = checkIn && !personnel.some(p => p.id === personId) ? notCheckedIn.find(p => p.id === personId) : undefined
    const person = absent ?? personnel.find(p => p.id === personId)

    if (!operation || !person || operation.crew.some((m) => m.personnelId === personId)) {
      return false
    }

    // Somebody already on another incident is a question for the operator, not a
    // silent no-op. It *was* a silent no-op — `person.status === "assigned"`
    // returned right here — which is why even the assignment dialog's own
    // «Doppelbelegung? Trotzdem zuweisen» did nothing: the confirm called
    // straight back into this function, which refused it again without a word.
    //
    // Special functions (Reko/Magazin) are deliberately not a conflict: they are
    // event-scoped, hold no incident, and are already surfaced with a badge where
    // they are picked. The Fahrer is the exception: they are wherever their
    // vehicle stands, so that Einsatz is a «Bisher» row too (lib/driver-conflict.ts).
    if (!force) {
      const driving = drivenElsewhere(person, operations, operationId)
      const conflicts = collectConflicts(
        op => op.crew.some((m) => m.personnelId === personId) || op.id === driving?.operationId,
        operationId,
      )
      if (conflicts.length > 0) {
        setResourceConflict({
          resourceType: "personnel",
          resourceId: personId,
          resourceName: personName,
          targetOperationId: operationId,
          targetOperationLabel: getIncidentRefParts(operation).head,
          conflicts,
        })
        return false
      }
    }

    // B6: warn (don't block) when re-assigning someone we just took off another incident.
    const recentRemoval = findRecentRemoval(recentRemovalsRef.current, personId, operationId)
    if (recentRemoval) {
      const ago = formatAgo(Date.now() - recentRemoval.removedAt, (key, values) => translateOutsideReact(`common.duration.${key}`, values))
      toast.warning(translateOutsideReact('notifications.operations.recentRemovalWarningTitle', { name: personName, ago, incident: recentRemoval.incidentLabel }), {
        description: translateOutsideReact('notifications.operations.recentRemovalWarningDescription'),
      })
      // Don't repeat the warning if the same operator re-confirms the assignment.
      recentRemovalsRef.current.delete(personId)
    }

    armAssignmentCooldown()

    setOperations((ops) =>
      ops.map((op) =>
        op.id === operationId
          ? { ...op, crew: [...op.crew, { personnelId: personId, assignmentId: null, name: personName }] }
          : op
      )
    )
    setPersonnel((people) =>
      absent
        ? [...people.filter((p) => p.id !== personId), checkedInNow(absent, "assigned")]
        : people.map((p) => (p.id === personId ? { ...p, status: "assigned" } : p))
    )

    if (isLoaded) {
      try {
        const assignment = await apiClient.assignResource(operationId, {
          resource_type: "personnel",
          resource_id: personId,
          ...(absent && { check_in: true }),
        })
        setOperations((ops) =>
          ops.map((op) =>
            op.id === operationId
              ? { ...op, crew: op.crew.map((m) => (m.personnelId === personId ? { ...m, assignmentId: assignment.id } : m)) }
              : op
          )
        )
        if (absent) toast.success(translateOutsideReact('common.personPick.checkedInAndAssigned', { name: personName }))
        return true
      } catch (err) {
        console.error("Failed to assign person:", err)
        toast.error(translateOutsideReact('notifications.operations.assignFailedTitle'), {
          description: assignFailureDescription(err, personName),
        })
        setOperations((ops) =>
          ops.map((op) => (op.id === operationId ? { ...op, crew: op.crew.filter((m) => m.personnelId !== personId) } : op))
        )
        // Not «available»: a double booking was refused, and the person is still at the other
        // Einsatz. The reload settles what two refusals at once would leave wrong – nothing
        // changed on the server, so no update brings it.
        // A refused pick from «Nicht eingecheckt» checked nobody in either.
        setPersonnel((people) =>
          absent
            ? people.filter((p) => p.id !== personId)
            : people.map((p) => (p.id === personId ? { ...p, status: person.status } : p))
        )
        reloadWhenSettled()
        return false
      } finally {
        releaseAssignmentCooldown()
      }
    } else {
      releaseAssignmentCooldown(3000)
      return true
    }
  }

  const assignRekoPersonToOperation = async (personId: string, personName: string, operationId: string): Promise<boolean> => {
    const operation = operations.find(op => op.id === operationId)
    const person = personnel.find(p => p.id === personId)

    // Only allow reko personnel to be assigned via this function
    if (!operation || !person || !person.isReko) {
      return false
    }

    // If same person already assigned, do nothing
    if (operation.assignedReko?.id === personId) {
      return false
    }

    armAssignmentCooldown()

    // Optimistically update UI - also move to "reko" status if currently "incoming"
    const currentOp = operations.find(op => op.id === operationId)
    const shouldAutoMoveToReko = currentOp?.status === "incoming"

    // This request's own entry, and its token: the answer lands only while the card still
    // holds exactly this object. Assign A, switch to B, back to A – a late answer to the
    // first A would otherwise install the id of a row the switch has already released.
    const optimistic: NonNullable<Operation["assignedReko"]> = { id: personId, name: personName }
    const isOurs = (op: Operation) => op.id === operationId && op.assignedReko === optimistic

    setOperations((ops) =>
      ops.map((op) => {
        if (op.id !== operationId) return op
        const updated = { ...op, assignedReko: optimistic }
        if (shouldAutoMoveToReko) {
          updated.status = "reko"
          updated.statusChangedAt = new Date()
        }
        return updated
      })
    )

    if (isLoaded) {
      // Settling until the POST answers: ⌘K's dispatch reports (and offers its undo) only
      // once the row's id is on the card – see `beginAssignmentSettling`.
      const settled = beginAssignmentSettling()
      let reloadAfter = false
      try {
        // Use the reko assignment API (backend auto-moves status to "reko" if eingegangen).
        // The row's id makes it releasable (`removeReko`).
        const assignment = await apiClient.assignRekoPersonnel(operationId, personId)
        setOperations((ops) =>
          ops.map((op) =>
            isOurs(op)
              ? { ...op, assignedReko: { ...optimistic, assignmentId: assignment.id, purpose: assignment.purpose ?? "reko" } }
              : op
          )
        )
        return true
      } catch (err) {
        console.error("Failed to assign reko person:", err)
        toast.error(translateOutsideReact('notifications.operations.assignFailedTitle'), {
          description: translateOutsideReact('notifications.operations.assignRekoFailedDescription', { name: personName }),
        })
        // Revert on error – only our own entry; a later assign on this card stays. Back to
        // the Reko the card had before (a refused replacement leaves the old one assigned on
        // the server), not to «none». A previous Reko without a row id was itself still
        // pending (assign Bea, switch to Sina, back to Bea): nobody knows what the server
        // holds, so the board reloads it instead of trusting the guess (a spare reload, when
        // a later assign already owns the card, costs nothing: it is single-flight).
        const previous = operation.assignedReko ?? null
        setOperations((ops) =>
          ops.map((op) => {
            if (!isOurs(op)) return op
            const back = { ...op, assignedReko: previous }
            if (shouldAutoMoveToReko) {
              back.status = "incoming"
              back.statusChangedAt = currentOp?.statusChangedAt ?? null
            }
            return back
          })
        )
        reloadAfter = previous !== null && !previous.assignmentId
        // The reko badge already snapped back — say why, or the operator assumes it stuck.
        toast.error(translateOutsideReact('notifications.operations.assignRekoFailedTitle'), {
          description: translateOutsideReact('notifications.operations.assignRekoFailedDescription', { name: personName }),
        })
        return false
      } finally {
        settled()
        releaseAssignmentCooldown()
        // The hold itself lifts 500 ms later; the explicit reload does not wait for it. It
        // reads after the refused POST, so its snapshot is newer than this rollback, and an
        // edit that lands meanwhile still discards it (mutation epoch) and replays it.
        if (reloadAfter) void refreshOperations()
      }
    } else {
      releaseAssignmentCooldown(3000)
      return true
    }
  }

  const assignMaterialToOperation = async (materialId: string, operationId: string, force = false): Promise<boolean> => {
    const operation = operations.find(op => op.id === operationId)
    const material = materials.find(m => m.id === materialId)

    const isConsumable = material?.consumable
    if (!operation || !material || operation.materials.includes(materialId)) {
      return false
    }

    // «Nicht einsatzbereit» is a lock, not a note. The sidebar row is already
    // undraggable and the picker greys it out, so this is the backstop for the
    // paths that don't go through either (command palette, Auftrag sheet).
    if (material.outOfService) {
      toast.error(translateOutsideReact('notifications.materials.outOfServiceBlockedTitle', { name: material.name }), {
        description: translateOutsideReact('notifications.materials.outOfServiceBlockedDescription'),
      })
      return false
    }

    // A consumable is not a single physical thing — several incidents can draw
    // from the same Bindemittel, so it never conflicts. Everything else does,
    // and used to be dropped in silence by a `status === "assigned"` guard right
    // here (see the same story in assignPersonToOperation).
    if (!isConsumable && !force) {
      const conflicts = collectConflicts(op => op.materials.includes(materialId), operationId)
      if (conflicts.length > 0) {
        setResourceConflict({
          resourceType: "material",
          resourceId: materialId,
          resourceName: material.name,
          targetOperationId: operationId,
          targetOperationLabel: getIncidentRefParts(operation).head,
          conflicts,
        })
        return false
      }
    }

    armAssignmentCooldown()

    setOperations((ops) =>
      ops.map((op) => (op.id === operationId ? { ...op, materials: [...op.materials, materialId] } : op))
    )
    // Consumables stay "available" — they can be assigned to multiple incidents
    if (!isConsumable) {
      setMaterials((mats) =>
        mats.map((m) => (m.id === materialId ? { ...m, status: "assigned" } : m))
      )
    }

    if (isLoaded) {
      try {
        const assignment = await apiClient.assignResource(operationId, {
          resource_type: "material",
          resource_id: materialId,
        })
        setOperations((ops) =>
          ops.map((op) => {
            if (op.id === operationId) {
              const newMaterialAssignments = new Map(op.materialAssignments)
              newMaterialAssignments.set(materialId, assignment.id)
              return { ...op, materialAssignments: newMaterialAssignments }
            }
            return op
          })
        )
        return true
      } catch (err) {
        console.error("Failed to assign material:", err)
        toast.error(translateOutsideReact('notifications.operations.assignFailedTitle'), {
          description: assignFailureDescription(err, material.name),
        })
        setOperations((ops) =>
          ops.map((op) => (op.id === operationId ? { ...op, materials: op.materials.filter(id => id !== materialId) } : op))
        )
        // As for a person: a refused double booking leaves it at the other Einsatz.
        setMaterials((mats) =>
          mats.map((m) => (m.id === materialId ? { ...m, status: material.status } : m))
        )
        reloadWhenSettled()
        return false
      } finally {
        releaseAssignmentCooldown()
      }
    } else {
      releaseAssignmentCooldown(3000)
      return true
    }
  }

  const assignVehicleToOperation = async (vehicleId: string, vehicleName: string, operationId: string, force = false): Promise<boolean> => {
    const operation = operations.find(op => op.id === operationId)

    if (!operation || operation.vehicles.some((v) => v.vehicleId === vehicleId)) {
      return false
    }

    if (!vehicleId || vehicleId.trim() === '') {
      console.error('[ERROR] Invalid vehicleId:', { vehicleId, vehicleName, operationId })
      toast.error(translateOutsideReact('notifications.operations.errorTitle'), { description: translateOutsideReact('notifications.operations.vehicleInvalidIdDescription', { name: vehicleName }) })
      return false
    }

    // «Nicht einsatzbereit» is a lock for vehicles too. The picker greys the row
    // out; this is the backstop for the shortcut keys and the command palette.
    if (outOfServiceVehicleIds.has(vehicleId)) {
      toast.error(translateOutsideReact('notifications.materials.outOfServiceBlockedTitle', { name: vehicleName }), {
        description: translateOutsideReact('notifications.materials.outOfServiceBlockedDescription'),
      })
      return false
    }

    // A vehicle is a single physical asset — if it's still assigned elsewhere,
    // ask the operator whether to move it here or keep the double booking,
    // rather than silently double-booking it. `force`: a question that named
    // those Einsätze already got «keep» (use-assignment-conflicts.ts).
    const conflicts = force ? [] : collectConflicts(op => op.vehicles.some((v) => v.vehicleId === vehicleId), operationId)
    if (conflicts.length > 0) {
      setResourceConflict({
        resourceType: "vehicle",
        resourceId: vehicleId,
        resourceName: vehicleName,
        targetOperationId: operationId,
        targetOperationLabel: getIncidentRefParts(operation).head,
        conflicts,
      })
      return false
    }

    return performVehicleAssign(vehicleId, vehicleName, operationId)
  }

  // Settling until the driver check below has answered — see `beginAssignmentSettling`.
  /** Prompt for a driver if the vehicle just put on `operationId` has none yet. Drivers are
   *  event-scoped (EventSpecialFunction), so a vehicle that already has a driver from elsewhere
   *  in the event isn't prompted again. Non-fatal: if the driver state does not arrive, a toast
   *  says so and offers the question («Fahrer prüfen», `retry`) – never a silent skip. Used after an
   *  assign and after a «Jetzt verschieben» transfer (`onTargetPerServer` when the board could
   *  not reload after it). */
  const askForDriverIfNone = async (
    vehicleId: string,
    vehicleName: string,
    operationId: string,
    onTargetPerServer = false,
    retry = false,
  ): Promise<void> => {
    const eventId = selectedEvent?.id
    if (!eventId) return
    // Guard against the assign→remove race: this runs two network round-trips after the
    // assignment, so the operator may have already unassigned the vehicle. Only prompt or warn
    // while it is still on this incident, otherwise the prompt appears to fire on *un*assignment.
    // `onTargetPerServer`: the transfer just committed it there, but the board could not reload.
    const stillAssigned = () =>
      onTargetPerServer ||
      (operationsRef.current.find((op) => op.id === operationId)?.vehicles.some((v) => v.vehicleId === vehicleId) ?? false)
    // «Fahrer prüfen» on a vehicle that has left the card since looks nothing up.
    if (retry && !stillAssigned()) return
    try {
      const functions = await apiClient.getEventSpecialFunctions(eventId)
      // The operator switched Ereignis meanwhile: the prompt would write to that one (Sol review).
      if (selectedEventIdRef.current !== eventId) return
      const hasDriver = functions.some((f) => f.function_type === "driver" && f.vehicle_id === vehicleId)
      if (!hasDriver && stillAssigned()) {
        // Carrying the incident is what lets the prompt offer to take the vehicle back off it
        // when nobody is found to drive it. A driver prompt already open (another vehicle's) is
        // not replaced under the operator.
        setVehicleNeedingDriver((open) => open ?? { vehicleId, vehicleName, incidentId: operationId })
      }
    } catch (err) {
      console.error("Failed to check vehicle driver state:", err)
      // «Fahrer prüfen» asks again – by then the board shows where the vehicle really is.
      if (selectedEventIdRef.current === eventId && stillAssigned()) {
        driverNotCheckedToast(vehicleName, () => askForDriverIfNone(vehicleId, vehicleName, operationId, false, true))
      }
    }
  }

  const performVehicleAssign = async (vehicleId: string, vehicleName: string, operationId: string): Promise<boolean> => {
    const end = beginAssignmentSettling()
    try {
      return await performVehicleAssignAndAskDriver(vehicleId, vehicleName, operationId)
    } finally {
      end()
    }
  }

  const performVehicleAssignAndAskDriver = async (vehicleId: string, vehicleName: string, operationId: string): Promise<boolean> => {
    const operation = operations.find(op => op.id === operationId)
    if (!operation || operation.vehicles.some((v) => v.vehicleId === vehicleId)) {
      return false
    }

    armAssignmentCooldown()

    // The call sign arrives with the next board load (as it always has), the
    // driver-stay flag with the assignment.
    const optimistic = { vehicleId, assignmentId: null, name: vehicleName, callsign: null }
    setOperations((ops) =>
      ops.map((op) => (op.id === operationId ? { ...op, vehicles: [...op.vehicles, optimistic] } : op))
    )

    if (isLoaded) {
      try {
        const assignment = await apiClient.assignResource(operationId, {
          resource_type: "vehicle",
          resource_id: vehicleId,
        })
        setOperations((ops) =>
          ops.map((op) =>
            op.id === operationId
              ? {
                  ...op,
                  vehicles: op.vehicles.map((v) =>
                    v.vehicleId === vehicleId
                      ? { ...v, assignmentId: assignment.id, driverStay: assignment.driver_stay || false }
                      : v
                  ),
                }
              : op
          )
        )

        await askForDriverIfNone(vehicleId, vehicleName, operationId)
        return true
      } catch (err) {
        console.error("Failed to assign vehicle:", err)
        toast.error(translateOutsideReact('notifications.operations.assignFailedTitle'), {
          description: assignFailureDescription(err, vehicleName),
        })
        setOperations((ops) =>
          ops.map((op) => (op.id === operationId ? { ...op, vehicles: op.vehicles.filter((v) => v.vehicleId !== vehicleId) } : op))
        )
        return false
      } finally {
        // Clear cooldown after API response, with a small grace period
        releaseAssignmentCooldown()
      }
    } else {
      releaseAssignmentCooldown(3000)
      return true
    }
  }

  const removeVehicle = (operationId: string, vehicleId: string): Promise<boolean> => {
    const operation = operations.find(op => op.id === operationId)
    if (!operation) return Promise.resolve(false)

    const assignmentId = operation.vehicles.find((v) => v.vehicleId === vehicleId)?.assignmentId
    if (!assignmentId) {
      console.warn(`No assignment ID found for vehicle ${vehicleId}`)
      return Promise.resolve(false)
    }

    armAssignmentCooldown()

    setOperations((ops) =>
      ops.map((op) =>
        op.id === operationId ? { ...op, vehicles: op.vehicles.filter((v) => v.vehicleId !== vehicleId) } : op
      )
    )

    if (isLoaded) {
      return apiClient.unassignResource(operationId, assignmentId)
        .then(() => true)
        .catch(err => {
          console.error("Failed to unassign vehicle:", err)
          toast.error(translateOutsideReact('notifications.operations.removeFailedTitle'), { description: translateOutsideReact('notifications.operations.removeVehicleFailedDescription') })
          setOperations((ops) =>
            ops.map((op) =>
              op.id === operationId
                ? { ...op, vehicles: putBack(op.vehicles, operation.vehicles, vehicleId, (v) => v.vehicleId) }
                : op
            )
          )
          return false
        })
        .finally(() => {
          releaseAssignmentCooldown()
        })
    }
    releaseAssignmentCooldown(3000)
    return Promise.resolve(true)
  }

  /** «Jetzt verschieben» for a Fahrer: the role goes too, the vehicle is left without one.
   *  `afterMove`: the person has moved already, so a failure says the role stayed, not
   *  that nothing moved. */
  const releaseDriverRole = async (
    personId: string,
    personName: string,
    driving: DrivenElsewhere,
    afterMove = false,
  ): Promise<boolean> => {
    if (!selectedEvent) return false
    try {
      await apiClient.unassignSpecialFunction(selectedEvent.id, {
        personnel_id: personId,
        function_type: "driver",
        vehicle_id: driving.vehicleId,
      })
    } catch (err) {
      console.error("Failed to release driver role:", err)
      if (afterMove) {
        toast.error(translateOutsideReact('notifications.operations.driverRoleKeptTitle', { name: personName }), {
          description: translateOutsideReact('notifications.operations.driverRoleKeptDescription', { name: personName, vehicle: driving.vehicleName }),
        })
      } else {
        toast.error(translateOutsideReact('notifications.operations.resourceNotMovedTitle', { name: personName }), {
          description: translateOutsideReact('notifications.operations.resourceNotMovedDescription'),
        })
      }
      return false
    }
    setPersonnel((people) =>
      people.map((p) =>
        p.id === personId ? { ...p, isDriver: false, driverVehicleId: undefined, driverVehicleName: undefined } : p,
      ),
    )
    void refreshOperations()
    return true
  }

  const resolveResourceConflict = async (action: "move" | "plan") => {
    const conflict = resourceConflict
    if (!conflict) return
    // The prompt closes now, but the move and the re-assign (and a vehicle's
    // driver question) are still to come.
    const end = beginAssignmentSettling()
    try {
      await resolveResourceConflictNow(conflict, action)
    } finally {
      end()
    }
  }

  const resolveResourceConflictNow = async (
    conflict: NonNullable<OperationsContextType["resourceConflict"]>,
    action: "move" | "plan",
  ) => {
    setResourceConflict(null)

    // A Fahrer whose vehicle stands on another Einsatz leaves that role behind on
    // a move, whichever entry point asked — or «verschieben» leaves them 2×.
    const driving =
      action === "move" && conflict.resourceType === "personnel"
        ? drivenElsewhere(personnel.find((p) => p.id === conflict.resourceId), operations, conflict.targetOperationId)
        : null
    // Released once the move went through: a refused move keeps the vehicle's Fahrer (Sol review).
    // Asked again on the board as it is now: another desk may have moved the vehicle to the
    // target meanwhile, and then the person drives it there.
    // Not once the operator is on another Ereignis: the board would answer for that one.
    const eventAtStart = selectedEventIdRef.current
    // And only on a board that reloaded after the move: a stale one may still show the vehicle
    // on its source when another desk has moved it to the target meanwhile.
    const releaseDriverAfterMove = async () => {
      if (!driving || selectedEventIdRef.current !== eventAtStart) return
      if (!(await refreshOperations()) || selectedEventIdRef.current !== eventAtStart) return
      const stillElsewhere = drivenElsewhere(
        personnel.find((p) => p.id === conflict.resourceId),
        operationsRef.current,
        conflict.targetOperationId,
      )
      if (stillElsewhere) await releaseDriverRole(conflict.resourceId, conflict.resourceName, stillElsewhere, true)
    }

    if (conflict.customResolve) {
      // A custom move cannot say whether it went through, so the role goes first, as before.
      if (driving && !(await releaseDriverRole(conflict.resourceId, conflict.resourceName, driving))) return
      await conflict.customResolve(action)
      return
    }

    const { resourceType, resourceId, resourceName, targetOperationId } = conflict

    // «Danach vormerken» (owner pick 2B, 24.11.2026): nothing leaves where it is now; the
    // board offers «Zuweisen» once it is free.
    if (action === "plan") {
      await planNext(resourceType, resourceId, resourceName, {
        kind: "incident",
        id: targetOperationId,
        label: conflict.targetOperationLabel,
      })
      return
    }

    if (action === "move") {
      // One Einsatz holds it on a row of its own: move that row in ONE transaction
      // (POST /transfer with its id). A target that was closed meanwhile refuses the whole
      // move, and the resource stays where it was (Astra hunt 2026-12-12, kp-rueck-6).
      const [only, ...more] = conflict.conflicts
      const source = more.length === 0 ? operations.find((op) => op.id === only?.operationId) : undefined
      const row = source && heldRow(source, resourceType, resourceId)
      const moved = source && row ? await transferRow(resourceType, resourceId, resourceName, source.id, row, targetOperationId) : "two-step"
      if (moved === "moved") {
        await releaseDriverAfterMove()
        toast.info(translateOutsideReact('notifications.operations.resourceMovedTitle', { name: resourceName }), {
          description: translateOutsideReact('notifications.operations.resourceMovedDescription', { labels: `"${only?.operationLabel}"` }),
        })
      }
      if (moved !== "two-step") return

      // Several holders, an Auftrag, a Fahrer without a crew row, a Reko or a closed source
      // (the transfer moves none of them): release, then assign – two steps. Remove it from every other incident before assigning it here, and WAIT
      // for the removals: toasting "verschoben" before they were confirmed left the resource
      // double-booked on failure despite the operator explicitly choosing "move".
      // A row that is only the driven vehicle's Einsatz has no crew row to remove.
      const onlyDriven = (operationId: string) =>
        resourceType === "personnel" &&
        operations.find((op) => op.id === operationId)?.crew.some((m) => m.personnelId === resourceId) === false
      const results = await Promise.all(
        conflict.conflicts.map((c) =>
          resourceType === "vehicle"
            ? removeVehicle(c.operationId, resourceId)
            : resourceType === "personnel"
              ? onlyDriven(c.operationId)
                ? Promise.resolve(true)
                : removeCrew(c.operationId, resourceId)
              : removeMaterial(c.operationId, resourceId)
        )
      )
      if (results.some((ok) => !ok)) {
        // The remove already rolled back and toasted the failed ones.
        toast.error(translateOutsideReact('notifications.operations.resourceNotMovedTitle', { name: resourceName }), {
          description: translateOutsideReact('notifications.operations.resourceNotMovedDescription'),
        })
        return
      }
      // «verschoben» only once the assign went through: a refused one (the target closed in
      // between) leaves the resource on no card, and the operator has to hear exactly that.
      if (await assignHere(resourceType, resourceId, resourceName, targetOperationId)) {
        await releaseDriverAfterMove()
        const labels = conflict.conflicts.map(c => `"${c.operationLabel}"`).join(", ")
        toast.info(translateOutsideReact('notifications.operations.resourceMovedTitle', { name: resourceName }), {
          description: translateOutsideReact('notifications.operations.resourceMovedDescription', { labels }),
        })
      } else if (conflict.conflicts.some((c) => !onlyDriven(c.operationId))) {
        toast.error(translateOutsideReact('notifications.operations.resourceReleasedNotAssignedTitle', { name: resourceName }), {
          description: translateOutsideReact('notifications.operations.resourceReleasedNotAssignedDescription', { name: resourceName }),
        })
      } else {
        // Nothing was released (a Fahrer without a crew row): it stays where it was.
        toast.error(translateOutsideReact('notifications.operations.resourceNotMovedTitle', { name: resourceName }), {
          description: translateOutsideReact('notifications.operations.resourceNotMovedDescription'),
        })
      }
      return
    }

    await assignHere(resourceType, resourceId, resourceName, targetOperationId)
  }

  /** One row from `sourceId` to the target through POST /transfer. "two-step" when the server
   *  will not transfer from a closed source and the caller releases and assigns instead;
   *  "refused" has already said why in a toast. */
  const transferRow = async (
    resourceType: "personnel" | "vehicle" | "material",
    resourceId: string,
    resourceName: string,
    sourceId: string,
    row: string,
    targetOperationId: string,
  ): Promise<"moved" | "refused" | "two-step"> => {
    // `resolveResourceConflict` holds the settling mark until the driver check has answered.
    armAssignmentCooldown()
    let newRow: string | undefined
    try {
      // `exclusive`: a holder that took it meanwhile refuses the move instead of keeping it too.
      newRow = (await apiClient.transferAssignments(sourceId, targetOperationId, [row], { exclusive: true })).assignment_ids[0]
    } catch (error) {
      const code = ApiError.isConflictError(error) ? error.code : undefined
      if (code === SOURCE_CLOSED_CODE) return "two-step"
      toast.error(translateOutsideReact('notifications.operations.resourceNotMovedTitle', { name: resourceName }), {
        // The server's own sentence for a gone row speaks of an undo.
        description:
          code === ROW_CHANGED_CODE
            ? translateOutsideReact('notifications.operations.assignConflictDescription', { name: resourceName })
            : assignFailureDescription(error, resourceName),
      })
      void refreshOperations()
      return "refused"
    } finally {
      releaseAssignmentCooldown()
    }
    const fresh = await refreshOperations()
    if (resourceType === "vehicle") {
      // The move is committed; a failed reload must not hide it from the driver check. Only while
      // the board still shows the row that moved: a reload that got through in part may show a
      // newer row of the vehicle already (another desk moved it back), and that one stays.
      const showsMovedRow = operationsRef.current
        .find((op) => op.id === sourceId)
        ?.vehicles.some((v) => v.vehicleId === resourceId && v.assignmentId === row)
      const moveHere = !fresh && showsMovedRow === true
      if (moveHere) moveVehicleLocally(resourceId, row, sourceId, targetOperationId, newRow ?? null)
      await askForDriverIfNone(resourceId, resourceName, targetOperationId, moveHere)
    }
    return "moved"
  }

  /** The board's copy of a committed vehicle transfer of row `movedRow`, for when the reload
   *  after it failed. */
  const moveVehicleLocally = (vehicleId: string, movedRow: string, sourceId: string, targetId: string, assignmentId: string | null) => {
    setOperations((ops) => {
      const entry = ops
        .find((op) => op.id === sourceId)
        ?.vehicles.find((v) => v.vehicleId === vehicleId && v.assignmentId === movedRow)
      if (!entry) return ops
      return ops.map((op) =>
        op.id === sourceId
          ? { ...op, vehicles: op.vehicles.filter((v) => v.vehicleId !== vehicleId) }
          : op.id === targetId && !op.vehicles.some((v) => v.vehicleId === vehicleId)
            // A new row: the server starts it without «bleibt vor Ort».
            ? { ...op, vehicles: [...op.vehicles, { ...entry, assignmentId, driverStay: false }] }
            : op,
      )
    })
  }

  const assignHere = (
    resourceType: "personnel" | "vehicle" | "material",
    resourceId: string,
    resourceName: string,
    targetOperationId: string,
  ): Promise<boolean> =>
    resourceType === "vehicle"
      ? performVehicleAssign(resourceId, resourceName, targetOperationId)
      : resourceType === "personnel"
        ? assignPersonToOperation(resourceId, resourceName, targetOperationId, true)
        : assignMaterialToOperation(resourceId, targetOperationId, true)

  /**
   * «bleibt vor Ort» ↔ «kehrt zurück» for a vehicle on an incident. The flag is read out in the
   * Funkdurchsage, printed on the slip and shown on the card, so every surface that assigns a
   * vehicle offers it. Optimistic: the chip flips at once and reverts with a toast when the
   * PATCH fails. No-op while the assign POST is still out (no row to patch yet).
   */
  const toggleDriverStay = (operationId: string, vehicleId: string) => {
    const vehicle = operations.find((op) => op.id === operationId)?.vehicles.find((v) => v.vehicleId === vehicleId)
    const assignmentId = vehicle?.assignmentId
    if (!assignmentId) return

    const previous = vehicle.driverStay ?? false
    const applyStay = (driverStay: boolean) =>
      setOperations((ops) =>
        ops.map((op) =>
          op.id === operationId
            ? { ...op, vehicles: op.vehicles.map((v) => (v.vehicleId === vehicleId ? { ...v, driverStay } : v)) }
            : op,
        ),
      )

    armAssignmentCooldown()
    applyStay(!previous)
    apiClient
      .updateAssignment(operationId, assignmentId, { driver_stay: !previous })
      .catch(() => {
        toast.error(translateOutsideReact("kanban.common.updateFailed"))
        applyStay(previous)
      })
      .finally(() => releaseAssignmentCooldown())
  }

  /**
   * The Reko-Editor drag: put one Reko person's open Rekos in a new order. Shows the new numbers
   * at once (`rekoPosition`), then sends the person's WHOLE list (`mergeOpenOrder`) with the set
   * it was made from as `expected_ids`. A 409 – somebody added, released or handed over one of
   * their Rekos meanwhile – says so and reloads the board; nothing is resent. Drags of one person
   * go out one at a time, so the server sees them in order.
   */
  const reorderRekos = async (personId: string, nextOpenIds: string[]): Promise<void> => {
    if (!selectedEvent) return
    const eventId = selectedEvent.id
    const all = rekosOf(operations, personId)
    const allIds = all.map((op) => op.id)
    const next = mergeOpenOrder(allIds, all.filter(isOpenReko).map((op) => op.id), nextOpenIds)
    if (!next) return

    const position = new Map(next.map((id, index) => [id, index]))
    armAssignmentCooldown()
    setOperations((ops) =>
      ops.map((op) =>
        op.assignedReko?.id === personId && position.has(op.id) ? { ...op, rekoPosition: position.get(op.id) } : op,
      ),
    )
    try {
      await rekoOrderQueueRef.current.run(personId, () =>
        apiClient.reorderRekoAssignments(personId, eventId, next, allIds),
      )
    } catch (error) {
      if (ApiError.isConflictError(error)) {
        toast.error(translateOutsideReact("map.rekoMode.orderChangedTitle"), {
          description: translateOutsideReact("map.rekoMode.orderChangedDescription"),
        })
      } else {
        console.error("Failed to reorder Rekos:", error)
        toast.error(translateOutsideReact("map.rekoMode.orderFailedTitle"), {
          description: translateOutsideReact("map.rekoMode.orderFailedDescription"),
        })
      }
      reloadWhenSettled()
    } finally {
      releaseAssignmentCooldown()
    }
  }

  return {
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
  }
}

/**
 * `now` with the row `id` from `before` back at its place – unless it is there already. The place
 * is before the next row that is still there: of several rows removed at once, each `before` has
 * lost the ones removed first, so what stood in front of a row is not always known.
 */
export function putBack<T>(now: readonly T[], before: readonly T[], id: string, idOf: (row: T) => string): T[] {
  const index = before.findIndex((row) => idOf(row) === id)
  if (index < 0 || now.some((row) => idOf(row) === id)) return [...now]
  const later = new Set(before.slice(index + 1).map(idOf))
  const next = now.findIndex((row) => later.has(idOf(row)))
  const at = next < 0 ? now.length : next
  return [...now.slice(0, at), before[index], ...now.slice(at)]
}
