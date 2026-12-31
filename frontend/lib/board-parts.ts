/**
 * Which part of the board a socket push touches, so the board reads that part again and not
 * the whole snapshot.
 *
 * A part is a group of lists that must agree on screen. «cards» is one group on purpose:
 * Einsätze, assignments, roster, fleet, special functions, Aufträge and the Restliste come from
 * one load, because a card without its crew – or a person who reads as free while a card holds
 * them – invites a double dispatch.
 */
export type BoardPart = "cards" | "reko" | "material"

/** What a load reads: some parts, or the whole snapshot with the settings and the Ereignis. */
export type BoardScope = "all" | ReadonlySet<BoardPart>

const CARDS: BoardScope = new Set<BoardPart>(["cards"])

/** The pushes that ask the board for a load. «assignments_transferred» is flat: it moves crew only. */
export type BoardPush =
  | "incident_update"
  | "assignment_update"
  | "assignments_transferred"
  | "personnel_update"
  | "vehicle_update"
  | "special_function_update"
  | "group_update"
  | "material_update"
  | "reko_update"
  | "settings_update"

/** What the push says: `data` is unread by the socket's types, so it is checked here. */
interface PushPayload {
  action?: string
  data?: unknown
}

/**
 * The parts `push` touches. A push that names no row («refresh» of a standby box: its mirror
 * moved, and any list may differ) means everything. `knownIncidentIds` are the cards on the
 * board: an Einsatz that is not among them (new, restored, unmerged) may bring a Reko along.
 */
export function partsOfPush(push: BoardPush, payload: PushPayload | undefined, knownIncidentIds: ReadonlySet<string> | null): BoardScope {
  if (push === "assignments_transferred") return CARDS
  const row = payload?.data
  // The home city is part of every address the server words, so a setting reads the cards too.
  if (push === "settings_update" || typeof row !== "object" || row === null || Object.keys(row).length === 0) return "all"
  if (push === "reko_update") return new Set(["reko"])
  // A deleted unit's assignments go with it.
  if (push === "material_update") return new Set(payload?.action === "delete" ? ["material", "cards"] : ["material"])
  if (push === "incident_update" && "id" in row && typeof row.id === "string" && !knownIncidentIds?.has(row.id)) {
    return new Set(["cards", "reko"])
  }
  return CARDS
}

/** Both scopes in one: what a load must read to answer the two. */
export function mergeScopes(a: BoardScope, b: BoardScope): BoardScope {
  return a === "all" || b === "all" ? "all" : new Set([...a, ...b])
}
