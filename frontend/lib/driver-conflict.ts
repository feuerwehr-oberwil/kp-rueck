/**
 * Where a person's Fahrer role puts them, for the Doppelbelegung prompt.
 *
 * The driver role is Ereignis-wide (one vehicle per person), not an incident
 * assignment, but the person is wherever that vehicle stands – the 2× marker
 * (`computeDoubleBookedPersons`) has counted it that way for a while. The prompt
 * did not: «Jetzt verschieben» took the person off the crew and left them
 * driving the Mowa on the old Einsatz, still 2×. The prompt names that row
 * («fährt Mowa») and the move releases the role too.
 *
 * Read by `ResourceConflictPrompt` (the row) and the conflict resolution in
 * `resource-actions.ts` (the release), so both answer from the same state.
 *
 * The other way round, `fahrerMovingAlong`: a moved vehicle takes its Fahrer with it.
 */

interface DrivingPerson {
  id: string
  isDriver?: boolean
  driverVehicleId?: string
  driverVehicleName?: string
}

interface PlacedOperation {
  id: string
  vehicles: readonly { vehicleId: string }[]
}

interface CrewedOperation {
  id: string
  status: string
  vehicles: readonly { vehicleId: string; assignmentId?: string | null }[]
  crew: readonly { personnelId?: string }[]
}

export interface DrivenElsewhere {
  vehicleId: string
  vehicleName: string
  /** The Einsatz the driven vehicle stands on. */
  operationId: string
}

/** The Einsatz – other than `targetOperationId` – where the vehicle this person drives stands, or null. */
export function drivenElsewhere(
  person: DrivingPerson | undefined,
  operations: readonly PlacedOperation[],
  targetOperationId: string,
): DrivenElsewhere | null {
  if (!person?.isDriver || !person.driverVehicleId || !person.driverVehicleName) return null
  const { driverVehicleId: vehicleId, driverVehicleName: vehicleName } = person
  const op = operations.find((o) => o.vehicles.some((v) => v.vehicleId === vehicleId))
  if (!op || op.id === targetOperationId) return null
  return { vehicleId, vehicleName, operationId: op.id }
}

/**
 * The Fahrer who leaves the old crew together with the vehicle on «Jetzt verschieben», or null.
 *
 * Mirrors the server (`_fahrer_rows` in backend/app/crud/assignments.py) and the board's choice of
 * path (`resource-actions.ts`): only a vehicle held by exactly one open Einsatz moves in one
 * transaction; from an Auftrag, several holders or a closed Einsatz it moves alone.
 */
export function fahrerMovingAlong<P extends DrivingPerson & { isReko?: boolean }>(
  vehicleId: string,
  holderIds: readonly string[],
  targetOperationId: string,
  operations: readonly CrewedOperation[],
  personnel: readonly P[],
): P | null {
  const source = holderIds.length === 1 ? operations.find((o) => o.id === holderIds[0]) : undefined
  if (!source || source.status === 'complete') return null
  if (!source.vehicles.some((v) => v.vehicleId === vehicleId && v.assignmentId)) return null
  const fahrer = personnel.find((p) => p.isDriver && p.driverVehicleId === vehicleId && !p.isReko)
  const onCrew = (operation: CrewedOperation | undefined) => operation?.crew.some((m) => m.personnelId === fahrer?.id) ?? false
  if (!fahrer || !onCrew(source) || onCrew(operations.find((o) => o.id === targetOperationId))) return null
  return fahrer
}
