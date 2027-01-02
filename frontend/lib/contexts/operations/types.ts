/**
 * The board's types: `Operation` (one card), the context contract and the sync
 * status. Re-exported from `operations-context.tsx`, which is where callers import them.
 */

import type {
  ApiEventSpecialFunctionResponse,
  AssignmentPurpose,
  ApiFieldRequest,
  ApiIncident,
  ApiIncidentGroupCreate,
  ApiIncidentGroupUpdate,
  ApiVehicle,
  GroupResourceType,
  IncidentStatus,
} from "@/lib/api-client"
import type { GroupResources, IncidentGroup } from "@/lib/types/groups"
import type { IncidentCoordinates } from "@/lib/coordinate-parser"
import type { Person } from "../personnel-context"
import type { RosterRead } from "./use-resource-lists"
import type { Material, MaterialGroup } from "../materials-context"
import type { NoteEntry } from "@/lib/notes"
import type { Priority } from "@/lib/priority"

export type PersonRole = string

// Types
// The board's status vocabulary IS the API's — one set of seven identifiers,
// shared by database, API and board, so nothing translates between them. The
// German an operator reads comes from `de.json`, keyed on these same values.
export type OperationStatus = IncidentStatus

/** What a status write says about the state it was made from (`from_status` /
 *  `override_status` on the PATCH – see backend `_guard_seen_status`). */
export interface StatusWriteGuard {
  /** The status the board showed when the operator moved the card. */
  seen: OperationStatus
  /** Set by «Trotzdem …» only: the server's status the operator was shown and overrides. */
  override?: OperationStatus
}

export interface RekoSummary {
  /** «Einsatz relevant?» as filed – null when it was not answered (old or crew data): never
   *  read as «Nein», «Kein Einsatz nötig» comes only from an explicit false (pass 5, S5). */
  isRelevant: boolean | null
  hasDangers: boolean
  dangerTypes: string[]
  /** «Weitere Gefahren», the Reko's own words. No chip on a card: `rekoDangerWords` puts it
   *  where the dangers are printed or read aloud. Null on a share link, which drops it. */
  otherDangers: string | null
  personnelCount: number | null
  estimatedDuration: number | null
  /** What the Reko wrote — the sentence the form calls «Lagebeurteilung». */
  summaryText: string | null
  /** Photo filenames from the Reko form; resolve via `rekoPhotoUrl`. */
  photos: string[]
}

/** One person on an incident's crew. Identity is `personnelId` (and the
 *  assignment row); `name` is for display only – two people may share it. */
export interface CrewMember {
  personnelId: string
  /** The assignment row to release. Null on an optimistic member until the
   *  assign POST answered. */
  assignmentId: string | null
  name: string
}

/** One vehicle on an incident. Identity is `vehicleId` (and the assignment
 *  row); `name` and `callsign` are for display only. */
export interface OperationVehicle {
  vehicleId: string
  /** The assignment row to release. Null until the assign POST answered. */
  assignmentId: string | null
  name: string
  /** `radio_call_sign` from the fleet, or null when the vehicle has none. */
  callsign: string | null
  /** «Fahrer bleibt beim Fahrzeug» on this assignment. Absent until the assign
   *  POST answered — then nothing is said about it. */
  driverStay?: boolean
  /** It broke down on this assignment in the Übung («Fahrzeug fällt aus»): the chip says
   *  «ausgefallen (Übung)», and the server refuses it anywhere else in the Übung. */
  downInExercise?: boolean
}

/** One person on a card who is no longer checked in (`Operation.checkedOutCrew`). */
export interface CheckedOutMember {
  personnelId: string
  assignmentId: string
  isLeader: boolean
  name: string | null
  checkedOutAt: Date | null
  /** Checked out (a departure), not «never checked in»: the share link knows this, not the time. */
  wentHome: boolean
}

export interface Operation {
  id: string
  /** The incident's number within its Ereignis — «14» on the card and in ⌘K
   *  («14 tlf meier»). Server-assigned and never reused; absent on an optimistic
   *  card until the POST answers, and from a backend that predates it. */
  number?: number | null
  location: string
  /** Server-computed short location label (home city stripped). Absent on
   *  locally-created optimistic operations until the next server sync. */
  locationDisplay?: string
  /** In the fleet's display order. */
  vehicles: OperationVehicle[]
  incidentType: string
  dispatchTime: Date
  crew: CrewMember[]
  /** Rows of people who are assigned here but no longer checked in (Astra hunt 2026-12-12,
   *  kp-rueck-8): a check-out keeps the assignment on purpose and the desk must release it, but
   *  `crew` holds only people present. The card draws an amber line per person with
   *  «Freigeben» (mock pick 15B); a share link only counts them. `name` and `checkedOutAt`
   *  come with the assignment row (`not_present`) – `checkedOutAt` null: never checked in.
   *  Absent when there are none. */
  checkedOutCrew?: CheckedOutMember[]
  priority: Priority
  status: OperationStatus
  coordinates: IncidentCoordinates
  materials: string[]
  notes: string
  contact: string
  contactPhone: string
  /** «Notizen», newest first (`lib/notes.ts`). Empty on a share link: its payload has none. */
  noteEntries: NoteEntry[]
  nachbarhilfe: boolean
  nachbarhilfeNote: string
  amWarten: boolean
  amWartenNote: string
  zuFuss: boolean
  /** The Einsatzabschnitt («Nord») the Einsatzleiter put this Einsatz in, or null for none –
   *  shown on the card and filtered by in the board's Abschnitt row (`lib/abschnitt.ts`). */
  abschnitt: string | null
  /** Auftrag (incident group) this stop belongs to, or null when ungrouped. */
  groupId: string | null
  /** Order of this stop within its Auftrag (lower = earlier). 0 when ungrouped. */
  groupPosition: number
  /** The Auftrag's own crew, vehicles and material, named – null when the stop is on none.
   *  The route holds them, never the stop, so a surface that shows what stands at this
   *  address reads them here beside `crew` / `vehicles` / `materials`. Derived: the board
   *  store fills it on every change (`withAuftragResources`); a mapped or new card has null. */
  auftragResources: GroupResources | null
  source?: string // Origin: "operator" (dashboard), "intake" (phone/walk-in), "feld" (a Trupp), or a delivering system's slug. Absent for locally-created ops.
  /** Server-derived: this incident came from a GENUINE dispatch alarm rather
   *  than a simulated drill one. Meaningful only inside a training Ereignis,
   *  where the card says so — the only per-incident marker the training mode
   *  has, because such an incident deviates from the Ereignis around it. */
  fromRealAlarm?: boolean
  /** An automatic door created this card next to an open one (that card's id):
   *  the card shows «Mögliches Duplikat von …» with a one-click merge. */
  possibleDuplicateOf?: string | null
  /** The alarm came again with this address and nobody answered yet («Neue Adresse» on the card):
   *  as the sender wrote it – the answer names it – and its short label. */
  newAddress?: { address: string; label: string; pin?: boolean; rev?: string | null } | null
  statusChangedAt: Date | null
  hasCompletedReko: boolean
  rekoArrivedAt: Date | null
  /** True when an operator logged the arrival off a radio message rather than
   *  the crew tapping it on `/reko`. Read straight through to the Feldmeldungen
   *  row, which is the one place "vor Ort" is shown at all (plan 26 §5.2). */
  rekoArrivedByKp?: boolean
  /** Set when the field crew reported the incident finished. Drives the
   *  "Feld meldet: beendet" card badge; the operator still closes it manually. */
  fieldCompleteReportedAt?: Date | null
  /** Who reported it — null means the KP took it over the radio. Provenance is
   *  never faked, so the absence of an id IS the "im KP erfasst" case. */
  fieldCompleteReportedBy?: string | null
  /** "Angekommen" from /feld. */
  fieldArrivedAt?: Date | null
  /** Who reported it — null means the KP took it over the radio. */
  fieldArrivedBy?: string | null
  /** …or the GPS automation stamped it (§18.24): an assigned vehicle was
   *  confirmed at the address and the automation advanced the incident. Its own
   *  provenance — the thread must not word a machine's inference as a person's
   *  report, in either direction. */
  fieldArrivedByAutomation?: boolean
  /** "Abholung nötig": finished here, but the crew cannot get back on its own.
   *  Survives the card moving to `complete` — completing releases the personnel
   *  while they are still standing at the address, which is the whole point. */
  pickupNeeded?: boolean
  pickupNote?: string
  pickupRequestedAt?: Date | null
  pickupRequestedBy?: string | null
  /** When KP Front confirmed it has this Einsatz («an KP Front hh:mm»). */
  kpFrontHandoffAt?: Date | null
  /** How the card stands to KP Front: the chip is amber for all but `same`, `unknown` and `radio`. */
  kpFrontStatus?: ApiIncident["kp_front_status"]
  /** When the KP last read the card out to KP Front («per Funk hh:mm», on `radio`). */
  kpFrontRadioAt?: Date | null
  /** What the connected Einsatz of KP Front says, and the question whether another one is this
   *  card (`components/kanban/kp-front-link.tsx`). */
  kpFrontLink?: ApiIncident["kp_front_link"]
  kpFrontQuestion?: ApiIncident["kp_front_question"]
  /** The field's requests still to be worked (R13): open + «in Arbeit», oldest
   *  first. The card shows them, the sidebar lists them across the board. */
  fieldRequests?: ApiFieldRequest[]
  /** A Schadenplatz-Rapport has been FILED for this incident (not a draft).
   *  Drives the card chip, and the muted "kein Rapport" marker once a card
   *  reaches `complete` without one — a marker, never a block (decision 10). */
  hasSchadenplatzRapport?: boolean
  /** A rapport row exists but is still a DRAFT — somebody started and walked
   *  away. Mutually exclusive with the flag above; the detail's Rapport tab
   *  tells the two apart because at 02:00 they read very differently. */
  hasSchadenplatzRapportDraft?: boolean
  /** The incident has been disponiert at least once — ever, not right now
   *  (§18.27). It is what decides whether the Schadenplatz-Rapport exists for
   *  this card; read it through `rapportApplies` in `lib/rapport-visibility`,
   *  never on its own, so an already-filed rapport can never be hidden. */
  hasBeenDispatched?: boolean
  rekoSummary: RekoSummary | null
  /** `assignmentId` + `purpose`: the row behind it, from the board load (`reconcile.ts`).
   *  A Reko-function person's crew row is drawn here too; `purpose` says which it is, and a
   *  release names `assignmentId`. Absent on an optimistic assign until its POST answers – no
   *  release until then (`removeReko`). */
  assignedReko: { id: string; name: string; assignmentId?: string; purpose?: AssignmentPurpose } | null
  /** Where this Reko stands in its Reko person's order (0 = first; `lib/reko-order.ts`).
   *  null/absent for a Reko not numbered yet – it sorts last. */
  rekoPosition?: number | null
  /** Personnel id of the Einsatzleiter for THIS incident, or null. Seeded
   *  from the backend's `effective_leader_id` (the live `is_leader` assignment,
   *  or the leader of record), overwritten by the live assignment when one
   *  exists. Identity for every «is this the EL» question – the badge, the
   *  sort, «zum EL machen».
   *  A stop that belongs to an Auftrag takes its leader from the route instead
   *  (the route owns the resources). */
  leaderId: string | null
  /** The Einsatzleiter's name, for display only – never compare it with a crew
   *  member's name. Seeded from the backend's `leader_name` (the effective
   *  leader — active `is_leader` assignment, or the leader of record once the
   *  crew is released), then overwritten by the live `is_leader` assignment
   *  when one exists. That is what keeps it non-null on CLOSED incidents, where
   *  the assignments are gone but somebody still has to be phoned about the
   *  rapport. */
  leaderName: string | null
  /** material id -> assignment id */
  materialAssignments: Map<string, string>
}

/** A card typed into «Neuer Einsatz»: the server gives the id and the time, the store the route. */
export type NewOperation = Omit<Operation, "id" | "dispatchTime" | "auftragResources">

/** A vehicle the driver prompt should ask about. `incidentId` / `groupId` name
 *  where it was just assigned, so dismissing can ask whether it comes back off. */
/** Where one unit left on site is standing (the Restliste, keyed by material id). */
export interface MaterialOnSiteLocation {
  incidentId: string
  /** The open assignment that keeps it there – what «Abgeholt» releases (`collectMaterial`). */
  assignmentId: string | null
  address: string | null
  since: string | null
}

export interface VehicleNeedingDriver {
  vehicleId: string
  vehicleName: string
  incidentId?: string
  groupId?: string
}

/**
 * The board: operations, and the roster and depot they are reconciled with
 * (`usePersonnel()` / `useMaterials()` select from here).
 */
export interface OperationsContextType {
  // Roster — the board load writes the event-scoped list; `isOnAuftrag` is folded in
  personnel: Person[]
  /** Everybody else a picker may take: roster people and this Ereignis's guests who are not
   *  checked in (nobody «nicht verfügbar»). Picking one checks them in with the assignment. */
  notCheckedIn: Person[]
  setPersonnel: React.Dispatch<React.SetStateAction<Person[]>>
  /** Fetch the roster; without `skipStateUpdate` the raw lists go into state
   *  until the next board load reconciles them. */
  refreshPersonnel: (options?: { skipStateUpdate?: boolean }) => Promise<RosterRead>
  // Depot — likewise
  materials: Material[]
  setMaterials: React.Dispatch<React.SetStateAction<Material[]>>
  materialGroups: MaterialGroup[]
  /** Set or clear «Nicht einsatzbereit» (optimistic, rolls back on failure). */
  setMaterialOutOfService: (materialId: string, outOfService: boolean) => Promise<void>
  // Operations state
  /** Written only by the board's own actions: each one bumps the mutation epoch, so a
   *  reload already in flight cannot paint the state from before it. */
  operations: Operation[]
  homeCity: string
  isLoading: boolean
  /** True once the first data load has resolved. Stays true afterwards.
   * Gate empty states on this so they only show when data is genuinely empty,
   * never during the initial blank-before-fetch window. */
  isLoaded: boolean
  /**
   * The board has never arrived: a load failed and no snapshot of this Ereignis
   * was ever on screen (a partial one counts: it painted the cards, though it does
   * not move `lastSyncAt`). `isLoaded` is true then too,
   * so without this an unreachable server painted empty columns, «0» counts and
   * «Niemand anwesend» — an empty Ereignis. Empty states must check this
   * before they say «nothing».
   *
   * Derived here rather than read off `useBoardSyncStatus()` on purpose: it
   * flips at most twice a session, while the sync status ticks every poll, and
   * the board page must not re-render on every tick to learn a boolean.
   */
  boardNeverLoaded: boolean
  /** The Ereignis whose board is on screen: set by the first load that got through (a partial
   *  one counts), null before it and after a switch. Right after a switch the previous
   *  Ereignis's board is still in state – compare with the selected one before deciding on it. */
  paintedEventId: string | null
  formatLocation: (fullAddress: string) => string
  /** Resolves true once the board is the server's, false when the load failed. */
  refreshOperations: () => Promise<boolean>
  /** The board page's open: joins the provider's first load while it is out, otherwise
   *  `refreshOperations`. */
  refreshOperationsOnOpen: () => Promise<void>
  /** Resolves true when the removal was persisted (or ran local-only), false
   * when it failed and was rolled back — callers that chain a follow-up
   * action (e.g. "remove from incident, then make driver") must check it. */
  removeCrew: (operationId: string, personnelId: string) => Promise<boolean>
  removeMaterial: (operationId: string, materialId: string) => Promise<boolean>
  /** Same result contract as removeCrew. */
  removeVehicle: (operationId: string, vehicleId: string) => Promise<boolean>
  /** `expectedAssignmentId`: release only while the card still shows that row. */
  removeReko: (operationId: string, expectedAssignmentId?: string) => Promise<boolean>
  /** The one funnel for incident edits. A status edit is sent with the status this board
   *  showed (`from_status`); `confirm` is only for «Trotzdem …» in «Gerade geändert»
   *  (lib/status-conflict.ts): the stale view it was made from and the server's status
   *  the operator chose to override. Resolves true once the server took the batch this
   *  edit went out in, false when it was refused or failed (after the toast said so), and
   *  false before the first load, when the edit stays local. */
  updateOperation: (operationId: string, updates: Partial<Operation>, confirm?: Required<StatusWriteGuard>) => Promise<boolean>
  /** Put the cards in `orderedIds` in that order (each keeps one of their slots, so other
   *  columns stay as they are) and persist it as the column's manual order. */
  reorderColumn: (orderedIds: string[]) => void
  /** «bleibt vor Ort» ↔ «kehrt zurück» for a vehicle on an incident (optimistic). */
  toggleDriverStay: (operationId: string, vehicleId: string) => void
  /** The Reko-Editor drag: one Reko person's open Rekos in `nextOpenIds` order (optimistic). */
  reorderRekos: (personId: string, nextOpenIds: string[]) => Promise<void>
  /** Board drag lifecycle. While a card is being dragged, remote updates are
   * queued instead of applied — a mid-drag reload remounts the columns and
   * aborts the native drag. Call with false when the drag ends (any outcome). */
  setBoardDragging: (dragging: boolean) => void
  /** Change an incident's status and move it to the TOP of the target column —
   *  the one-click equivalent of dragging it across (mirrors the reko auto-move).
   *  Resolves like `updateOperation`: true once the server took the status. */
  changeStatusToTop: (operationId: string, newStatus: OperationStatus, extraUpdates?: Partial<Operation>) => Promise<boolean>
  /** Resolves once the server answered: true when the board holds the new card, false when
   *  it was refused or the call failed (a toast already said so – the caller keeps its input). */
  createOperation: (operation: NewOperation) => Promise<boolean>
  /** «Zusammenführen» from «Neuer Einsatz»: the typed report becomes a Nachtrag
   *  on `targetId` (no new card) and an undo toast is offered. Resolves false
   *  when the server refused or the call failed (a toast already said so). */
  mergeOperationInto: (operation: NewOperation, targetId: string) => Promise<boolean>
  /** «Zusammenführen» on a flagged card: fold the card into `targetId`. */
  mergeExistingOperation: (operationId: string, targetId: string) => Promise<boolean>
  /** «Trennen» / the toast's «Rückgängig»: the merged report is its own card again. */
  undoMerge: (mergedIncidentId: string) => Promise<boolean>
  getNextOperationId: () => string
  /** The three resource assigns resolve true once the assignment landed (or ran
   *  local-only) and false when nothing was assigned — refused (already there,
   *  out of service), handed to the conflict prompt, or failed and rolled back
   *  (they toast that themselves). Fire-and-forget callers can ignore it. */
  assignPersonToOperation: (personId: string, personName: string, operationId: string, force?: boolean, checkIn?: boolean) => Promise<boolean>
  /** Never rejects: a failed assign rolls back and toasts. */
  assignRekoPersonToOperation: (personId: string, personName: string, operationId: string) => Promise<boolean>
  assignMaterialToOperation: (materialId: string, operationId: string, force?: boolean) => Promise<boolean>
  assignVehicleToOperation: (vehicleId: string, vehicleName: string, operationId: string, force?: boolean) => Promise<boolean>
  /** The vehicle the driver prompt is asking about: set when a vehicle is assigned
   * to an incident and nobody is driving it. Exactly one at a time — the setup
   * checklist used to queue a run through every driverless vehicle here, and that
   * went to the Fahrzeuge sheet instead, where the whole fleet is visible at once.
   * The user may dismiss the prompt to leave the vehicle without a driver. */
  vehicleNeedingDriver: VehicleNeedingDriver | null
  /** Close the prompt — both after assigning and on dismissal. */
  clearVehicleNeedingDriver: () => void
  /** Open the same driver prompt from elsewhere: an Auftrag that just got a
   *  driverless vehicle (`groupId`), or a «Fahrer wählen» action (no target —
   *  the operator asked, so dismissing asks nothing back). */
  requestVehicleDriver: (request: VehicleNeedingDriver) => void
  /** Set when a resource is being assigned to an incident while it is still
   * assigned to one or more other incidents. The UI prompts the operator to
   * either move it (remove from the others) or keep the double booking;
   * dismissing leaves everything where it is. Resolved via
   * resolveResourceConflict / cancelResourceConflict.
   *
   * It covers all three resource kinds, not just vehicles. It used to be
   * vehicle-only, and the other two silently no-oped instead: assigning a person
   * or a unit of material that was already on another incident simply returned,
   * which meant even the assignment dialog's own «Doppelbelegung? Trotzdem
   * zuweisen» did nothing at all. A person and a Tauchpumpe are as single and as
   * physical as a TLF — the operator has to be asked, not ignored. */
  resourceConflict:
    | {
        resourceType: "personnel" | "vehicle" | "material"
        resourceId: string
        /** Display name only – the resource is `resourceId`. */
        resourceName: string
        /** How many resources `resourceName` names – one drop of a Modul-Block asks once for
         *  all its devices («Motorsäge, Spreizer»). Default 1; the copy agrees with it. */
        resourceCount?: number
        targetOperationId: string
        /** Where it is going, by name («14 · Hauptstrasse 4», an Auftrag's name) — the
         *  target card of the prompt. The question «wovon wird abgezogen» has two halves
         *  and the prompt used to name only one of them, in running text. */
        targetOperationLabel: string
        /** Where it stands now, one card each («13 · Schulstrasse 9», an Auftrag's name).
         *  `held`: which of the asked-about resources stand on that holder, when one drop
         *  asks for several (a Modul-Block); absent = the one resource. */
        conflicts: { operationId: string; operationLabel: string; held?: { id: string; name: string }[] }[]
        customResolve?: (action: "move" | "plan") => Promise<void> | void
      }
    | null
  /** Material a crew left standing at a Schadenplatz, keyed on material id.
   *
   * "zugewiesen" and "steht noch im Keller" are not the same fact, and only the
   * second one sends somebody driving in the morning. The rapport has known this
   * since §18.35 (`left_on_site`) but only the Restliste and the printed
   * Abholliste ever read it, so the board itself — the surface an operator
   * actually watches — showed a pump in a stranger's cellar exactly like a pump
   * on a truck. Read from the same `/restliste` endpoint the Abholliste prints,
   * so there is one computation of "what is still out there", not two. */
  materialOnSite: Map<string, MaterialOnSiteLocation>
  /** Vehicle ids flagged «Nicht einsatzbereit» in the fleet list.
   *
   * Vehicles have no sidebar of their own, so their readiness has to travel with
   * the board state: the shortcut keys, the assignment dialog and the drop
   * targets all read this set. Until now nothing on the board consulted a
   * vehicle's state at all — a unit recorded as defective was assignable. */
  outOfServiceVehicleIds: Set<string>
  /** The raw lists behind the last good board load, as fetched — handed out so
   *  derived views (the Bereitschaft checklist) read the board's snapshot
   *  instead of polling the same endpoints again on their own timer. */
  specialFunctions: ApiEventSpecialFunctionResponse[]
  vehicles: ApiVehicle[]
  /** All settings as of the last load that got them (kept through a failed fetch). */
  settings: Record<string, string>
  /** The Aufträge of the selected Ereignis, in `position` order – loaded with the board
   *  snapshot, written by `groupActions`. */
  groups: IncidentGroup[]
  /** Auftrag id → its route-owned resources, named (`deriveAuftragState`). */
  auftragResources: ReadonlyMap<string, GroupResources>
  /** Every resource that stands on some Auftrag, by kind. */
  occupiedResourceIds: Record<GroupResourceType, ReadonlySet<string>>
  /** Stable across renders, like the board's own actions. */
  groupActions: GroupActions
  /** Never rejects on its own: each step toasts its failure (a `customResolve` must too). */
  resolveResourceConflict: (action: "move" | "plan") => Promise<void>
  cancelResourceConflict: () => void
  requestResourceConflict: (conflict: NonNullable<OperationsContextType["resourceConflict"]>) => void
  /**
   * Assignment work whose questions may still come: a vehicle assign until its
   * driver check answered (two round trips after the vehicle landed), a
   * resolved Doppelbelegung until its removals and the re-assign are done, a
   * Reko assign until its POST answered (its row id, which ⌘K's undo needs).
   * `begin` returns the matching `end` (idempotent). ⌘K's dispatch runner reads
   * `isAssignmentSettling` so the next resource is not handed over while a
   * question is still on its way.
   */
  beginAssignmentSettling: () => () => void
  isAssignmentSettling: () => boolean
  deleteOperation: (operationId: string) => Promise<void>
}

/** Fields the UI supplies when creating an Auftrag (event scope is injected). */
export type CreateGroupInput = Omit<ApiIncidentGroupCreate, "event_id">
/** Partial PATCH payload for an Auftrag (name / color / notes). */
export type UpdateGroupInput = ApiIncidentGroupUpdate

/** What the client just read out over the radio for a route. */
export interface AnnouncementInput {
  /** Digest of the route's resources at that moment (see `radioFingerprint`). */
  fingerprint: string
  /** The stop the announcement was about. */
  stopId: string | null
  /** True for the full announcement, false for the short continuation. */
  full: boolean
}

export type StopRestoreResult = "restored" | "conflict" | "failed"
/** `changed`: the guarded add found the Einsatz or the vehicle's Auftrag changed (409) or
 *  the Auftrag gone (404, or no longer on this board). */
export type VehicleStopAddResult = "added" | "changed" | "failed"

/** The Auftrag actions (`./group-actions`), handed out by `useGroups()`. Each resolves its
 *  outcome and toasts a failure itself (`restoreGroupStops` leaves the words to the caller);
 *  none rejects, so a caller that does not need the outcome drops it with `void`. */
export interface GroupActions {
  createGroup: (input: CreateGroupInput) => Promise<IncidentGroup | null>
  updateGroup: (id: string, input: UpdateGroupInput) => Promise<boolean>
  /** Note the Funkdurchsage just made for a route (drives full vs. short next time). */
  recordAnnouncement: (id: string, announcement: AnnouncementInput) => Promise<boolean>
  deleteGroup: (id: string) => Promise<boolean>
  reorderGroups: (orderedIds: string[]) => Promise<boolean>
  reorderGroupStops: (groupId: string, orderedIds: string[]) => Promise<boolean>
  /**
   * Conditional stop reorder for undo: applied only if the route's order on the SERVER is
   * still `expectedIds` (checked under the Auftrag lock). "conflict" = somebody changed the
   * route meanwhile; the board is reloaded. Not optimistic and never toasts – the caller
   * words the outcome.
   */
  restoreGroupStops: (groupId: string, orderedIds: string[], expectedIds: string[]) => Promise<StopRestoreResult>
  addStops: (groupId: string, incidentIds: string[]) => Promise<boolean>
  /**
   * #23 «In Auftrag aufnehmen»: the lone Einsatz becomes the Auftrag's last stop – only if it
   * is still live and in no Auftrag and the vehicle still drives this one, checked under the
   * server's locks. "changed" is not toasted here: the caller says it.
   */
  addStopForVehicle: (groupId: string, incidentId: string, vehicleId: string) => Promise<VehicleStopAddResult>
  /**
   * «Rückgängig» of a released stop: back onto `groupId` only if it is still in no Auftrag –
   * another board may have put it on its own meanwhile. "changed" is not toasted here.
   */
  restoreStop: (groupId: string, incidentId: string) => Promise<VehicleStopAddResult>
  removeStop: (groupId: string, incidentId: string) => Promise<boolean>
  /** Attach a vehicle / personnel / material to the ROUTE (not a single stop). `checkIn`: a
   *  picker's word that the person comes from «Nicht eingecheckt» and is checked in with it. */
  assignResource: (groupId: string, resourceType: GroupResourceType, resourceId: string, checkIn?: boolean) => Promise<boolean>
  /** Release a route-owned resource by its group-assignment id. True also when the server
   *  answers 404: the assignment or the Auftrag is gone, so the resource is free already. */
  unassignResource: (groupId: string, assignmentId: string) => Promise<boolean>
  /** «bleibt vor Ort» / «kehrt zurück» for a route vehicle – optimistic, reverts with a toast. */
  setRouteDriverStay: (groupId: string, assignmentId: string, driverStay: boolean) => Promise<boolean>
}

/** The actions the provider hands out through stable wrappers — see the value memo. */
export type BoardActions = Pick<
  OperationsContextType,
  | "removeCrew"
  | "removeMaterial"
  | "removeVehicle"
  | "removeReko"
  | "updateOperation"
  | "reorderColumn"
  | "toggleDriverStay"
  | "reorderRekos"
  | "changeStatusToTop"
  | "createOperation"
  | "mergeOperationInto"
  | "mergeExistingOperation"
  | "undoMerge"
  | "getNextOperationId"
  | "assignPersonToOperation"
  | "assignRekoPersonToOperation"
  | "assignMaterialToOperation"
  | "assignVehicleToOperation"
  | "resolveResourceConflict"
  | "deleteOperation"
>

/**
 * How fresh the board is — split off the main context on purpose.
 *
 * `lastSyncAt` moves on every confirmed-fresh poll tick (every ~5 s while the
 * socket is down) without a single card changing. In the main value that
 * re-rendered all ~40 `useOperations()` consumers each time, for the benefit
 * of the one component that reads it (the stale-data banner).
 */
export interface BoardSyncStatus {
  /** Wall-clock time of the last successful sync — a completed board load or a
   *  poll that confirmed nothing changed. null until the first load completes.
   *  A failed load leaves it where it was: that is what ages the board. */
  lastSyncAt: Date | null
  /** Why the most recent board load failed; null once a sync gets through.
   *  While set, the board on screen is the last good state (or, after a failed
   *  FIRST load, nothing at all — which `isLoaded` alone can't tell apart
   *  from an empty Ereignis). */
  loadError: Error | null
  /** When the WebSocket last came up (null while it is not connected). A
   *  socket only carries freshness once a board load has got through AFTER
   *  this moment — events broadcast while it was down are gone, and the
   *  resync it triggers can fail. The stale banner compares the two. */
  liveSince: Date | null
}
