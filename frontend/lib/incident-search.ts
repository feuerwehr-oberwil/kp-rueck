import type { Material, Operation } from "@/lib/contexts/operations-context"
import { pageMessages, type Messages } from "@/lib/i18n-messages"
import { getIncidentTypeLabel } from "@/lib/incident-types"
import type { GroupResources } from "@/lib/types/groups"

/** What finds the stops of one Auftrag: its name and the names of the resources it owns. */
export interface RouteSearch {
  name: string
  resources: readonly string[]
}

/**
 * Auftrag id → `RouteSearch`, for `filterIncidents`. `resourcesOf` names a route's resources
 * (`useGroups().getGroupResources`); without it (a share link's routes) a stop is found by the
 * route's name only.
 */
export function routeSearchIndex(
  groups: readonly { id: string; name: string; stopIds?: readonly string[] }[],
  resourcesOf?: (groupId: string) => GroupResources,
): ReadonlyMap<string, RouteSearch> {
  const index = new Map<string, RouteSearch>()
  for (const group of groups) {
    const owned = resourcesOf?.(group.id)
    const resources = owned ? [...owned.vehicles, ...owned.personnel, ...owned.materials].map((r) => r.name) : []
    const route: RouteSearch = { name: group.name, resources }
    index.set(group.id, route)
    // Under each stop's id too: a stop just added is in `stopIds` before its card has the
    // `groupId` – the card shows the route's vehicles already. The first route that lists it
    // wins, as on the card (`findAuftragForStop`).
    for (const stopId of group.stopIds ?? []) if (!index.has(stopId)) index.set(stopId, route)
  }
  return index
}

/** The Auftrag a card is searched with: its `groupId`'s, else a route that lists it as a stop. */
export function routeOf(
  operation: Pick<Operation, 'id' | 'groupId'>,
  routes: ReadonlyMap<string, RouteSearch> | undefined,
): RouteSearch | undefined {
  return (operation.groupId ? routes?.get(operation.groupId) : undefined) ?? routes?.get(operation.id)
}

/**
 * The words a card shows for its priority and status, lower-cased, in the
 * page's language — «hoch», «im einsatz», «haute», «en intervention». The
 * operator searches for what they read; the API codes (`high`, `active`) never
 * appear on a card, so a substring match on them only made «hoch» find nothing
 * and «in» find every incoming card.
 *
 * `rekoKeywords` is the whole word that finds a card with a finished Reko: the
 * Reko column's own label («reko» / «reconnaissance») plus «reko» in every
 * language, because that is what everyone says on the radio.
 *
 * `noVehicleKeywords` («ohne fahrzeug», «sans véhicule» – German in every
 * language, like «reko») finds what the cards cannot show: an Einsatz that is
 * dispatched or running with no vehicle on it, unless it is «Zu Fuss» or a stop
 * of an Auftrag (the route carries the vehicles). An empty
 * Fahrzeuge row is simply hidden on a card, so «which have no vehicle?» had no
 * answer on the board at all.
 */
interface SearchLabels {
  priority: Readonly<Record<string, string>>
  status: Readonly<Record<string, string>>
  rekoKeywords: ReadonlySet<string>
  noVehicleKeywords: ReadonlySet<string>
}

/** Where a vehicle is expected: dispatched (Anfahrt) or on site. */
const NEEDS_VEHICLE: ReadonlySet<string> = new Set(["enroute", "active"])

/** Before the page has its messages: the codes and the two German keywords still find their cards. */
const NO_LABELS: SearchLabels = {
  priority: {},
  status: {},
  rekoKeywords: new Set(["reko"]),
  noVehicleKeywords: new Set(["ohne fahrzeug"]),
}

const labelCache = new WeakMap<Messages, SearchLabels>()

function searchLabels(): SearchLabels {
  const messages = pageMessages()
  if (!messages) return NO_LABELS
  const cached = labelCache.get(messages)
  if (cached) return cached
  const lower = (table: Record<string, string>) =>
    Object.fromEntries(Object.entries(table).map(([code, label]) => [code, label.toLowerCase()]))
  const labels: SearchLabels = {
    priority: lower(messages.incidents.priority),
    status: lower(messages.kanban.columns),
    rekoKeywords: new Set(["reko", messages.kanban.columns.reko.toLowerCase()]),
    noVehicleKeywords: new Set(["ohne fahrzeug", messages.kanban.search.noVehicleKeyword.toLowerCase()]),
  }
  labelCache.set(messages, labels)
  return labels
}

/** The displayed label contains the query, or the query IS the API code (exact, never a substring). */
function matchesCodedField(code: string, labels: Readonly<Record<string, string>>, needle: string): boolean {
  const label = labels[code]
  return (!!label && label.includes(needle)) || code.toLowerCase() === needle
}

/**
 * The board's one incident search.
 *
 * The Einsatz number («14», «#14» – the whole number, so «1» does not find 14),
 * address, type, priority, vehicles, crew, material NAMES (not ids), Meldung,
 * contact, status, Reko person, Auftrag name and the Auftrag's own resources — one
 * query field across all of them, because an operator searching "Müller" does not know or care whether
 * Müller is crew on one incident and the Reko on another.
 *
 * It lives here rather than inside the board page because the /display board and
 * the /display status page ask the identical question, and a second copy is how
 * the wall screen quietly stops finding what the board finds.
 *
 * `route` is the Auftrag this stop belongs to (`routeSearchIndex`). The operation
 * itself only carries a `groupId`, so the caller resolves it — pass nothing and
 * the incident is simply not searchable by its route. A stop rides on the route's
 * vehicles and crew, so «TLF» finds it too.
 *
 * Priority and status match their displayed label (see `SearchLabels`); the
 * English code still matches, but only as the whole word.
 */
export function matchesIncidentQuery(
  operation: Operation,
  query: string,
  materials: Material[],
  route?: RouteSearch,
): boolean {
  const needle = query.trim().toLowerCase()
  if (!needle) return true
  const labels = searchLabels()

  // A keyword is the whole query, and it answers only its own question.
  if (labels.noVehicleKeywords.has(needle.replace(/\s+/g, " "))) {
    // A stop of an Auftrag rides on the route's vehicles, not its own.
    return (
      NEEDS_VEHICLE.has(operation.status) &&
      operation.vehicles.length === 0 &&
      !operation.zuFuss &&
      !operation.groupId
    )
  }

  return (
    (operation.number != null && needle.replace(/^#/, "") === String(operation.number)) ||
    operation.location.toLowerCase().includes(needle) ||
    operation.incidentType.toLowerCase().includes(needle) ||
    getIncidentTypeLabel(operation.incidentType).toLowerCase().includes(needle) ||
    matchesCodedField(operation.priority, labels.priority, needle) ||
    operation.vehicles.some(({ name }) => name.toLowerCase().includes(needle)) ||
    operation.crew.some(({ name }) => name.toLowerCase().includes(needle)) ||
    operation.materials.some((materialId) => {
      const material = materials.find((m) => m.id === materialId)
      return !!material && material.name.toLowerCase().includes(needle)
    }) ||
    operation.notes.toLowerCase().includes(needle) ||
    operation.noteEntries.some(({ text }) => text.toLowerCase().includes(needle)) ||
    operation.contact.toLowerCase().includes(needle) ||
    matchesCodedField(operation.status, labels.status, needle) ||
    (!!operation.assignedReko && operation.assignedReko.name.toLowerCase().includes(needle)) ||
    // A finished Reko is found by the keyword as a whole word — «reko» — not by
    // every query that happens to be a piece of it («r», «e», «ko»).
    (operation.hasCompletedReko && labels.rekoKeywords.has(needle)) ||
    (!!route &&
      (route.name.toLowerCase().includes(needle) ||
        route.resources.some((name) => name.toLowerCase().includes(needle))))
  )
}

/**
 * `matchesIncidentQuery` over a list; returns the input untouched for an empty query.
 *
 * `routes` comes from `routeSearchIndex` (the routes context, or the viewer
 * payload's routes on a share link). Omit it and the stops of an Auftrag stay
 * findable by everything else, just not by their route.
 */
export function filterIncidents(
  operations: Operation[],
  query: string,
  materials: Material[],
  routes?: ReadonlyMap<string, RouteSearch>,
): Operation[] {
  if (!query.trim()) return operations
  return operations.filter((operation) =>
    matchesIncidentQuery(
      operation,
      query,
      materials,
      routeOf(operation, routes),
    ),
  )
}
