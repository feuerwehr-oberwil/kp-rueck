import { type Operation, type OperationStatus } from "./contexts/operations-context"
import { getIncidentTypeLabel } from "./incident-types"
import { PRIORITY_COLORS, isPriority } from "./priority"
import { GROUP_PALETTE, INCIDENT_TYPE_MARKER_COLORS, MAP_NONE, REKO_PALETTE, darkenForWhiteText } from "./map-colors"
import { formatDurationSince } from "./duration"
import { translateOutsideReact } from "./i18n-messages"

/**
 * The one status colour table.
 *
 * Two of these screens hang on the same wall in a command post, so a status
 * that is emerald on one and sky on the next is an operational defect, not a
 * cosmetic one. Everything that colours BY STATUS reads from here: the board's
 * column backgrounds, the wall display's status sections and dots, and the
 * route-stop rows (which collapse seven statuses onto five — see
 * `StopMirrorStatus` — but must use the colour of the column they mirror).
 *
 * Colour only where crews are out (owner, 2026-10-25, sweep VISUAL-03 E): Reko
 * is violet and Im Einsatz fuchsia, and the five other statuses share one
 * neutral grey. So no status speaks a signal colour – not red or amber
 * (priority), not green (frei / verfügbar), not the selection blue – and the two
 * columns where people are in the field are the ones the eye finds. The two
 * hues differ, so a lone dot on the wall or a route-stop row still says which
 * of the two it is; the grey statuses are told apart by position, word and the
 * stop row's icon.
 *
 * Full class strings on purpose — Tailwind scans source text, so a hue
 * assembled from a variable would not be generated.
 */
type StatusAccent = {
  /** Column header / section background tint. */
  surface: string
  /** Left bar, where an edge means status (route-stop rows): a `before:bg-*`
   *  class for `ACCENT_BAR`. Never on an incident CARD — there the left edge
   *  means priority. */
  border: string
  /** Text and icon tint. */
  text: string
  /** Filled dot beside a row; on the board and the wall, the column's top rule. */
  dot: string
}

/** The one grey every status without a crew out wears. */
const NEUTRAL_ACCENT: StatusAccent = {
  surface: "bg-zinc-200/80 dark:bg-zinc-800/70",
  border: "before:bg-zinc-500",
  text: "text-zinc-600 dark:text-zinc-400",
  dot: "bg-zinc-500",
}

export const STATUS_ACCENT: Record<OperationStatus, StatusAccent> = {
  incoming: NEUTRAL_ACCENT,
  reko: {
    surface: "bg-violet-100/80 dark:bg-violet-950/70",
    border: "before:bg-violet-500",
    text: "text-violet-700 dark:text-violet-400",
    dot: "bg-violet-500",
  },
  reko_done: NEUTRAL_ACCENT,
  enroute: NEUTRAL_ACCENT,
  active: {
    surface: "bg-fuchsia-100/80 dark:bg-fuchsia-950/70",
    border: "before:bg-fuchsia-500",
    text: "text-fuchsia-700 dark:text-fuchsia-400",
    dot: "bg-fuchsia-500",
  },
  returning: NEUTRAL_ACCENT,
  complete: NEUTRAL_ACCENT,
}


// Kanban column definitions: order, colour and the starting fold. The header words
// live in the messages (`kanban.columns.<id>`).
// Colors come from STATUS_ACCENT — see there for why they are what they are.
//
// `id` IS a status: since database, API and board share one vocabulary there is
// nothing left to translate, and typing it as `OperationStatus` is what keeps
// `t(`kanban.columns.${column.id}`)` provably inside the message block — that
// lookup resolves at runtime, so nothing else would notice a typo.
//
// `collapsible` does NOT mean "this one may be folded" — every column may be
// folded, on all three boards. It means "starts folded on a screen that has
// never been told otherwise": ABGESCHLOSSEN is finished work by definition and
// its width is better spent on the live columns. Nothing else starts hidden;
// at 3am a column may only disappear because someone folded it.
export interface BoardColumn {
  id: OperationStatus
  color: string
  collapsible?: boolean
}

export const columns: BoardColumn[] = [
  { id: "incoming", color: STATUS_ACCENT.incoming.surface },
  { id: "reko", color: STATUS_ACCENT.reko.surface },
  { id: "reko_done", color: STATUS_ACCENT.reko_done.surface },
  { id: "enroute", color: STATUS_ACCENT.enroute.surface },
  { id: "active", color: STATUS_ACCENT.active.surface },
  { id: "returning", color: STATUS_ACCENT.returning.surface },
  { id: "complete", color: STATUS_ACCENT.complete.surface, collapsible: true },
]

/**
 * A status chip that reads as the column it names.
 *
 * Dialogs talk about columns — «Im Einsatz» → «Disponiert / Anfahrt» in the
 * status-correction confirm — and a chip that picks its own colours makes the
 * same status two different things on two surfaces the operator sees seconds
 * apart. So the chip is painted from the SAME table the columns are: the
 * column's surface tint as its background, the column's text tint as its
 * label. Colour never carries it alone — the caller always puts the status
 * word inside the chip.
 *
 * Written as full class strings out of `STATUS_ACCENT` rather than a second
 * map, which is how the board and the wall display drifted apart the first
 * time. `border-transparent` because the tinted surface is the shape here;
 * a neutral outline around a coloured chip only muddies the hue.
 */
export function statusBadgeClass(status: OperationStatus): string {
  const accent = STATUS_ACCENT[status]
  return `border-transparent ${accent.surface} ${accent.text}`
}

/**
 * Per-device fold state for the OPERATOR's board (see `useCollapsedSections`).
 *
 * Its own key, deliberately not shared with the wall board's
 * `kp-display-board-collapsed`: the two screens sit at different distances and
 * carry different amounts of chrome, so how much is folded away is a property
 * of the screen and not of the Einsatz. A station that runs both on one PC must
 * not have a fold on the wall re-fold the desk.
 *
 * localStorage, not the synced settings: the fold answers «how wide is THIS
 * monitor», which is nothing the next operator on another machine wants
 * inherited. It sits with the other per-device board preferences
 * (COLOR_BY_STORAGE_KEY, the Ansicht preset).
 */
export const BOARD_COLUMN_COLLAPSE_KEY = "kp-board-columns-collapsed"

/** Which columns a screen that has never been folded starts with folded away —
 *  see the `collapsible` note above. */
export const DEFAULT_COLLAPSED_COLUMN_IDS: OperationStatus[] = columns
  .filter((column) => column.collapsible)
  .map((column) => column.id)

/**
 * How a kanban column header is set — the ONE definition, shared by all three
 * boards: the desk board (`droppable-column.tsx`), the wall board
 * (`app/display/board/page.tsx`) and the token board (`token-board.tsx`).
 *
 * They drifted: the desk board rendered small muted caps while both display
 * boards used `text-sm font-bold text-foreground`, so the same column looked
 * like two different things on two screens hanging next to each other — the
 * exact complaint that made the card's left edge one colour table.
 *
 * The treatment itself: caps, because a column header names a PLACE and
 * scanning for it should not mean reading it. But small, spaced and muted,
 * because at a card title's size, weight and colour the two read as the same
 * kind of thing and the eye stops finding the column boundaries. It is a label
 * above the cards, not a heading competing with them.
 *
 * Change it here and all three change together — that is the point. The two
 * wall boards wear it one size up (`WALL_COLUMN_HEADER_CLASS` below): same caps,
 * spacing and tier, only bigger.
 */
export const COLUMN_HEADER_CLASS = "type-label text-muted-foreground"

/**
 * The same header one step up, for the two WALL boards (`app/display/board/page.tsx`,
 * `token-board.tsx`) only: read from across the room, 12px caps under 20px card
 * addresses were the one line a wall could not find (hill climb r7). 14/18 600, still
 * caps, spaced and muted — the label/heading distinction above holds, it is only
 * legible from 4 m now. In rem, so the wall's root-font fit scales it with the cards.
 * The desk board keeps `COLUMN_HEADER_CLASS`.
 */
export const WALL_COLUMN_HEADER_CLASS =
  "text-sm leading-[1.125rem] font-semibold uppercase tracking-wider text-muted-foreground"

/** The neutral ink count chip beside a wall column header (and on the folded strip),
 *  at the header's 14/18 600. 24px tall, the header line's existing height. */
export const WALL_COLUMN_COUNT_CLASS =
  "relative inline-flex h-6 min-w-6 flex-shrink-0 items-center justify-center rounded-sm bg-foreground/10 px-1.5 text-sm leading-[1.125rem] font-semibold tabular-nums text-foreground"

/** How wall text that must not truncate breaks instead (the /display card titles, column
 *  heads, the status list's addresses). Hyphenate at a syllable in the page's
 *  `lang` — Sora is wider than Geist was, and «Mühlemattstrasse» alone (152px at
 *  16px bold) no longer fits a 1280 column — with at least four letters either
 *  side of the hyphen (`hyphenate-limit-chars`, so no «Al-terszentrum»), and
 *  `break-words` only as the last resort for a fragment no dictionary splits.
 *  `break-words` alone is what cut «Mühlemattstras|se» wherever the line ran out;
 *  never `break-all`. */
export const WALL_TEXT_WRAP = "break-words hyphens-auto [hyphenate-limit-chars:8_4_4]"


// ── Map marker coloring ("Färben nach") ──────────────────────────────────────
// Re-colors the map's incident markers by a chosen dimension so the operator can
// group visually (e.g. all incidents handled by one Reko person share a colour).
// 'priority' is the default and keeps the original semantic priority colours.
export type ColorByDimension = "priority" | "reko" | "vehicle" | "type" | "auftrag"

export interface ColorGroup {
  key: string
  label: string
  color: string
}

/** Minimal Auftrag (incident group) shape needed to colour by route — the
 *  incident carries only `groupId`, so name + colour are looked up from here. */
export interface ColorGroupSource {
  id: string
  name: string
  color?: string | null
}

// Labels for the "Färben nach" dimensions live in messages under `map.colorBy.*`.

// Neutral grey for incidents with no value in the active dimension (e.g. no
// Reko/vehicle assigned yet) — surfaced as an "Ohne Zuweisung" legend entry.
export const COLOR_NONE = MAP_NONE

// localStorage key for the persisted board/map coloring choice.
export const COLOR_BY_STORAGE_KEY = "kp-board-colorBy"

// Hashed hues for the categorical dimensions (reko/vehicle, an unknown Einsatzart, a route
// without a colour): the Auftrag family, never a hue a role already speaks (ENT-05 B).
const ACCENT_PALETTE = GROUP_PALETTE
// Priority keeps its semantic colours instead of a hashed hue — shared with
// the map markers and display board so the same priority never changes colour
// between views.
const PRIORITY_ACCENTS: Record<string, string> = PRIORITY_COLORS

function hashString(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0
  return Math.abs(h)
}

export function colorAccent(
  key: string,
  dimension: ColorByDimension,
  groups?: ColorGroupSource[],
): string {
  if (dimension === "priority") return PRIORITY_ACCENTS[key] ?? PRIORITY_COLORS.low
  // Einsatzart has a MEANING, so it gets a table rather than the hashed fallback below. An
  // unknown//custom type still hashes, so a station that adds one is not left colourless.
  if (dimension === "type") {
    const known = INCIDENT_TYPE_MARKER_COLORS[key]
    if (known) return known
  }
  // Aufträge use the route's own colour (matches the map polylines) so a route
  // reads the same across the board, list and markers; hashed hue is a fallback.
  // Either is darkened for the white stop numbers drawn on it (`darkenForWhiteText`).
  if (dimension === "auftrag") return auftragColor(key, groups?.find((gr) => gr.id === key)?.color)
  return ACCENT_PALETTE[hashString(key) % ACCENT_PALETTE.length]
}

/** An Auftrag's drawn colour: its stored colour, or the hashed family tone for one stored
 *  without, darkened for the white stop numbers. The map, the board, /feld and the wall all
 *  draw an Auftrag through here, so a crew on the teal route sees teal everywhere. */
export function auftragColor(groupId: string, stored?: string | null): string {
  return darkenForWhiteText(stored || ACCENT_PALETTE[hashString(groupId) % ACCENT_PALETTE.length])
}

/**
 * Each Reko person's turn in `REKO_PALETTE`: their place among the Ereignis's Reko
 * functions, in the order the server lists them (first assigned first). Pass the event's
 * special functions (board: `useOperations().specialFunctions`, wall: the share payload's).
 */
export function rekoColorOrder(
  functions: readonly { personnel_id: string; function_type: string }[],
): ReadonlyMap<string, number> {
  const order = new Map<string, number>()
  for (const fn of functions) {
    if (fn.function_type === "reko" && !order.has(fn.personnel_id)) order.set(fn.personnel_id, order.size)
  }
  return order
}

/** A Reko person's map colour: their turn in `rekoColorOrder` (without it: a hashed tone).
 *  The pins, the Reko-Editor dropdown and the dotted order line all take it from here. */
export function rekoPersonColor(personId: string, rekoOrder?: ReadonlyMap<string, number>): string {
  const turn = rekoOrder?.get(personId) ?? hashString(personId)
  return REKO_PALETTE[turn % REKO_PALETTE.length]
}

/** The colour group an operation belongs to for the chosen dimension, or null
 *  when it has no value there (e.g. no Reko / no Auftrag assigned). For the
 *  "auftrag" dimension pass the event's groups so the label/colour resolve to
 *  the route's name + colour; for "reko" the `rekoColorOrder`, so no two Reko
 *  people share a colour while the palette lasts (without it: a hashed tone). */
export function colorGroupFor(
  operation: Operation,
  dimension: ColorByDimension,
  groups?: ColorGroupSource[],
  rekoOrder?: ReadonlyMap<string, number>,
): ColorGroup | null {
  let key: string | undefined
  let label: string | undefined
  let hueKey: string | undefined
  switch (dimension) {
    case "reko":
      key = operation.assignedReko?.id
      label = operation.assignedReko?.name
      break
    case "vehicle":
      // Grouped by id (two vehicles may share a name); the hue still comes from
      // the name, so a station's TLF keeps the colour it always had.
      key = operation.vehicles[0]?.vehicleId
      label = operation.vehicles[0]?.name
      hueKey = label
      break
    case "type":
      key = operation.incidentType
      label = operation.incidentType ? getIncidentTypeLabel(operation.incidentType) : undefined
      break
    case "priority":
      key = operation.priority || "low"
      label = isPriority(key) ? translateOutsideReact(`incidents.priority.${key}`) : key
      break
    case "auftrag":
      key = operation.groupId ?? undefined
      label = key ? groups?.find((gr) => gr.id === key)?.name : undefined
      break
    default:
      return null
  }
  if (!key) return null
  if (dimension === "reko") return { key, label: label ?? key, color: rekoPersonColor(key, rekoOrder) }
  return { key, label: label ?? key, color: colorAccent(hueKey ?? key, dimension, groups) }
}

// Stop-row status accent — the four "mirror" columns a route stop can be in
// (Offen / Disponiert / Einsatz / Beendet). The left-border colour matches the
// StopStatusControl icon colours so a Reihenfolge row carries the same status
// meaning as the board column it mirrors.
export type StopMirrorStatus = "incoming" | "enroute" | "active" | "returning" | "complete"

/**
 * The Auftrag a stop belongs to — by the incident's own `groupId` when it has
 * one, otherwise by the routes' `stopIds`.
 *
 * The fallback is the load-bearing half. `groupId` is server state on the
 * INCIDENT, while adding a stop writes the ROUTE: `addStopsToGroup` updates the
 * groups context and the incident's `group_id` only arrives with the next
 * operations refresh. In that window a freshly added stop looked ungrouped, and
 * three things went wrong at once — it was announced as a lone «neuer Einsatz»
 * instead of the Auftragsdurchsage, «es fehlt noch etwas» offered to assign to
 * the incident rather than to the route, and the route's own crew and vehicles
 * were not counted when deciding what was missing. A route's stopIds are
 * authoritative for membership, so ask them.
 */
export function findAuftragForStop<G extends { id: string; stopIds: string[] }>(
  groups: readonly G[],
  operation: { id: string; groupId: string | null } | null | undefined,
): G | undefined {
  if (!operation) return undefined
  if (operation.groupId) {
    const byId = groups.find((group) => group.id === operation.groupId)
    if (byId) return byId
  }
  return groups.find((group) => group.stopIds.includes(operation.id))
}

/** A stop with no work left in it. `returning` counts: the squad has left the
 *  scene, so nothing about that stop is still ahead of them. */
export const FINISHED_STOP_STATUSES: readonly OperationStatus[] = ["returning", "complete"]

/**
 * The stops of an Auftrag that still have work ahead of them, in route order,
 * ignoring `exceptId` — the stop being closed right now.
 *
 * This is how the board tells «letzter Stopp» from «mitten in der Route»:
 * empty means the squad is done with the whole Auftrag, and the first entry is
 * the stop it drives to next. Order comes from `stopIds`, which IS the route
 * order (`group_position` on the server), so «der nächste» is a position and
 * not a guess.
 */
export function remainingRouteStops<T extends { id: string; status: OperationStatus }>(
  auftrag: { stopIds: string[] },
  operations: readonly T[],
  exceptId: string,
): T[] {
  const stops: T[] = []
  for (const stopId of auftrag.stopIds) {
    if (stopId === exceptId) continue
    const stop = operations.find((candidate) => candidate.id === stopId)
    if (stop && !FINISHED_STOP_STATUSES.includes(stop.status)) stops.push(stop)
  }
  return stops
}

/**
 * Closing `stopId` closes its Auftrag: every other stop is `complete` – the server's rule for
 * handing the route's resources back (`auto_release_group_resources_if_last_stop`). Stricter
 * than `remainingRouteStops`, which counts `returning` as done for the «nächsten Stopp» offer: a
 * stop in Rückfahrt is still open, and the route's Geräte stay with the route until it closes.
 * A stop the board does not hold counts as closed, as it did not stop the server either.
 */
export function routeClosesWith(
  auftrag: { stopIds: string[] },
  operations: readonly { id: string; status: OperationStatus }[],
  stopId: string,
): boolean {
  return auftrag.stopIds.every(
    (id) => id === stopId || (operations.find((operation) => operation.id === id)?.status ?? "complete") === "complete",
  )
}

/** A stop the squad has already driven to. `active` joins the finished two: a
 *  stop that is running is not one the board can offer to START. */
const STARTED_STOP_STATUSES: readonly OperationStatus[] = ["active", ...FINISHED_STOP_STATUSES]

/**
 * The stop the board may OFFER to start once `exceptId` is off the route, or
 * null when there is nothing to offer.
 *
 * Sharper than `remainingRouteStops`, and deliberately so — that one answers
 * «läuft der Auftrag weiter?», this one answers «darf ich jetzt einen Stopp auf
 * Einsatz setzen?». Two extra reasons to say no:
 *
 *  * another stop of the Auftrag is already in Einsatz — the squad is busy, and
 *    the question would be about work they are already doing;
 *  * the next stop is itself running, so «starten» would start nothing.
 *
 * Both offers on the board go through this: the «Nächsten Stopp starten?»
 * prompt after «Beendet / Rückfahrt», and the same offer in the «Stopp
 * abschliessen?» gate. One rule, so the two can never name different stops —
 * and the same rule decides whether that gate opens at all when the stop hands
 * nothing back, which on a standard Auftrag (crew and vehicles belong to the
 * route) is every stop of it.
 */
export function startableNextStop<T extends { id: string; status: OperationStatus }>(
  auftrag: { stopIds: string[] },
  operations: readonly T[],
  exceptId: string,
): T | null {
  const stops = auftrag.stopIds
    .map((stopId) => operations.find((candidate) => candidate.id === stopId))
    .filter((candidate): candidate is T => Boolean(candidate))
  if (stops.some((stop) => stop.id !== exceptId && stop.status === "active")) return null
  // "Not started yet": everything before Einsatz on the board's own order. Reko
  // and Reko-abgeschlossen count — they are stops nobody has driven to.
  return stops.find((stop) => stop.id !== exceptId && !STARTED_STOP_STATUSES.includes(stop.status)) ?? null
}

/**
 * Label key under `kanban.stopStatus` for each mirror column.
 *
 * The German key names stay German on purpose. They are NOT status values — the
 * route stops collapse seven statuses onto five coarser mirror columns whose
 * wording (Offen / Beendet / Abgeschlossen) has no 1:1 counterpart in the status
 * vocabulary. This map is that deliberate collapse, not a translation table.
 */
export const STOP_STATUS_LABEL_KEY: Record<StopMirrorStatus, string> = {
  incoming: "offen",
  enroute: "disponiert",
  active: "einsatz",
  returning: "beendet",
  complete: "abgeschlossen",
}

/** Text tint for a stop status — the colour of the board column this mirror
 *  status stands for (STATUS_ACCENT), so a Reihenfolge row, the wall display and
 *  the board never disagree about what «Einsatz» or «Beendet» looks like. Kept
 *  here so a consumer that only needs the colour does not pull in the
 *  drag-heavy route-stop-list module. */
export function stopStatusTextClass(status: StopMirrorStatus): string {
  return STATUS_ACCENT[status].text
}

/** Left bar of a route-stop ROW (with `ACCENT_BAR`), which — unlike an incident
 *  card — means status: a stop row lives in a route, not in a status column, so
 *  nothing else on it says which column it mirrors. */
export function stopStatusBorderClass(status: StopMirrorStatus): string {
  return STATUS_ACCENT[status].border
}

/** A status accent as a straight bar at the left of a ROUNDED row or card. A
 *  `border-l-*` on a rounded box follows the corner radius and draws a «(» that
 *  thins out top and bottom (sweep VIS.2); this draws the bar as the row's
 *  `::before`, inset from the corners. Colour it with a `before:bg-*` class
 *  (`stopStatusBorderClass` for a stop row), widen it with `before:w-1`. */
export const ACCENT_BAR =
  "relative before:pointer-events-none before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:rounded-full"

/** Collapse an incident's full status onto one of the four route-stop mirror
 *  columns (Offen / Disponiert / Einsatz / Beendet). Pure counterpart to the
 *  `toMirrorStatus` used by the stop-list UI, kept here so the map overlays can
 *  colour markers without importing the drag-heavy route-stop-list module. */
export function toStopMirrorStatus(op: Operation | undefined): StopMirrorStatus {
  if (!op) return "incoming"
  if (op.status === "complete") return "complete"
  if (op.status === "returning") return "returning"
  if (op.status === "active") return "active"
  if (op.status === "enroute") return "enroute"
  return "incoming"
}

/**
 * Colour class for the age chip: quiet under 60', amber at 60'+, red at
 * 120'+. Colour beats bolding 11px muted text — an incident sitting in a
 * status for two hours must be visible from across the room.
 */
/** How long something has sat, as the three levels the board colours by.
 *  One definition of the thresholds — the age chip and the collapsed-section
 *  alarm dot must never disagree about when an incident is overdue. */
export type AgeLevel = "normal" | "warn" | "alarm"

export function ageLevel(date: Date): AgeLevel {
  const minutes = Math.max(0, Math.floor((Date.now() - date.getTime()) / 60000))
  if (minutes >= 120) return "alarm"
  if (minutes >= 60) return "warn"
  return "normal"
}

/**
 * Whether an incident's age still says something somebody can act on.
 *
 * `complete` and `returning` are finished work: an alarm colour that also
 * lights up for them trains the eye to ignore the one in «Im Einsatz», which is
 * the only column where an overdue incident is a problem. The thresholds
 * themselves are untouched — this only decides whose age is worth alarming
 * about, and the age chip on the card keeps colouring every status.
 */
export function isOverdue(
  operation: Pick<Operation, "status" | "statusChangedAt" | "dispatchTime">,
): boolean {
  if (operation.status === "complete" || operation.status === "returning") return false
  return ageLevel(operation.statusChangedAt || operation.dispatchTime) !== "normal"
}

/** Where a status sits in the board's column order — the one place that knows
 *  «später» means «weiter rechts». -1 for a status no column carries. */
function statusColumnIndex(status: OperationStatus): number {
  return columns.findIndex((column) => column.id === status)
}

/**
 * True when `from → to` walks the board BACKWARDS, i.e. the operator is
 * correcting a status rather than advancing the incident.
 *
 * A status neither column order knows counts as forward: the dispatch path
 * (Funkdurchsage, Aufgebot) is the one with consequences, and it stays the
 * default whenever the direction cannot be established.
 */
export function isBackwardTransition(from: OperationStatus, to: OperationStatus): boolean {
  const fromIndex = statusColumnIndex(from)
  const toIndex = statusColumnIndex(to)
  if (fromIndex < 0 || toIndex < 0) return false
  return toIndex < fromIndex
}

export function ageChipClass(date: Date): string {
  switch (ageLevel(date)) {
    case "alarm":
      return "text-destructive font-medium"
    case "warn":
      return "text-warning-foreground font-medium"
    case "normal":
      return "text-muted-foreground"
  }
}

/** Time since `date` in the board's notation: `12'`, `1h 23'`, `1d 10h`
 *  (see `lib/duration.ts`; clamps clock skew at 0). */
export function getTimeSince(date: Date): string {
  return formatDurationSince(date)
}
