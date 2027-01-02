/**
 * The Appell's roll-call on this device, for ONE visit of the page by ONE signed-in user.
 *
 * - One action is one write, sent at once; the row shows the change at the tap.
 * - ONE guard: every write carries the whole record – stints and plan – that the operator saw
 *   when the edit was OPENED (`seen`, handed in by the surface, never read from the latest row).
 *   The server takes the write only while the record is still that one.
 * - One write per person at a time: while it is on its way the person is in `busy` and `act`
 *   answers false. Nothing is queued, stored or sent again.
 * - A «no» puts the row back and `hooks.onRefused` says why (`'changed'`: somebody else changed
 *   the record). No answer is not saved: `hooks.onUnsaved`, and the row is in `unsaved` until the
 *   operator makes the edit again or the list shows another record.
 * - On doubt, read: an answer is applied – and becomes a step to take back – only when no list
 *   arrived for that person while the write was on its way. Otherwise, and without an answer, the
 *   list is read and no step is kept.
 * - `setMany` is one change to several people in ONE request and ONE step. Each person's write
 *   is guarded by their own seen record; who changed since is left alone and named.
 * - `undo` writes back the whole record from before the step, guarded by the whole record the
 *   step made, in one request for all its people. Who changed since is left alone and named.
 *   `redo` exists only directly after an undo. Both wait while any write is on its way.
 * - A store that is `closed` (page left, signed out, other Ereignis) sends nothing.
 *
 * Framework-free; `useAppell` binds it to React (`lib/hooks/use-appell.ts`).
 */

import type { ApiAttendanceRecord, ApiAttendanceTimes, ApiAttendanceWrite, ApiCheckInResponse, ApiPersonnelListItem, apiClient } from '@/lib/api-client'
import { ApiError } from '@/lib/api/types'
import { recordOf, sameRecord, withRecord } from '@/lib/attendance-times'
import { sortByName } from '@/lib/roster-order'

export type AppellRow = ApiPersonnelListItem

/** One change to one person. `at` is this device's clock, shown until the server's own time comes.
 *  `set` writes the fields it names over the seen record: a corrected time, a plan. */
export type AppellOp =
  | { kind: 'in'; at: string; fromStart: boolean }
  | { kind: 'out'; at: string; onlyIfFree: boolean }
  | ({ kind: 'set' } & Partial<ApiAttendanceRecord>)

/** The server calls the store makes – `apiClient` in the app, a fake in a test. */
export type AppellApi = Pick<
  typeof apiClient,
  'checkInPersonnelForEvent' | 'checkOutPersonnelForEvent' | 'correctAttendanceTimes' | 'correctAttendanceTimesOfMany' | 'checkOutAllPersonnel' | 'createPersonnel'
>

export interface AppellHooks {
  /** The server said no; the rows show its record again. `people` is empty for a guest.
   *  `'changed'`: somebody else changed the record meanwhile. */
  onRefused(people: AppellRow[], why: 'changed' | ApiError): void
  /** No answer: nothing is known to be saved. */
  onUnsaved(people: AppellRow[]): void
  /** A step for several people took `done` and left `skipped` alone: they changed meanwhile. */
  onPartial(done: AppellRow[], skipped: AppellRow[]): void
  /** Read the list again: a row may show something the server does not have. */
  reload(): void
}

export interface AppellSnapshot {
  /** Everybody the roll-call lists, by name. A row's object changes only when that person does. */
  rows: readonly AppellRow[]
  /** People with a write on its way: their controls wait. */
  busy: ReadonlySet<string>
  /** People whose last write got no answer. */
  unsaved: ReadonlySet<string>
  canUndo: boolean
  canRedo: boolean
}

/** What one request changed, per person: the whole record before and after. */
type Step = { personId: string; before: ApiAttendanceRecord; after: ApiAttendanceRecord }[]

const EMPTY: AppellSnapshot = { rows: [], busy: new Set(), unsaved: new Set(), canUndo: false, canRedo: false }

/** Somebody the list does not show (a name from Divera while the list is missing): never here. */
export const neverHere = (id: string): AppellRow => ({
  ...{ id, name: '', role: null, kennung: null, tags: null, status: 'available', is_assigned: false },
  ...{ checked_in: false, checked_in_at: null, checked_out_at: null, earlier_stints: [], planned_from: null, planned_until: null },
})

/** `row` after `op`, as the server will answer it – or `row` itself when the op changes nothing. */
export function applyOp(row: AppellRow, op: AppellOp, eventStart: string | null): AppellRow {
  const { stints, ...plan } = recordOf(row)
  const open = stints.at(-1)
  switch (op.kind) {
    case 'in': {
      if (row.checked_in) return row
      // The operator's FIRST tick of a person starts at the Ereignisbeginn. A RETURN (the person
      // has a stint here already) starts at the clock and leaves the old plan behind (backend
      // `check_in_personnel`).
      const first = stints.length === 0
      const at = op.fromStart && first && eventStart && eventStart < op.at ? eventStart : op.at
      const kept = first ? plan : { planned_from: null, planned_until: null }
      return withRecord(row, { ...kept, stints: [...stints, { checked_in_at: at, checked_out_at: null }] })
    }
    case 'out': {
      if (!row.checked_in || !open) return row
      const at = op.at < open.checked_in_at ? open.checked_in_at : op.at
      return withRecord(row, { ...plan, stints: [...stints.slice(0, -1), { ...open, checked_out_at: at }] })
    }
    case 'set': {
      const { kind: _, ...fields } = op
      const next = { stints, ...plan, ...fields }
      return sameRecord(next, { stints, ...plan }) ? row : withRecord(row, next)
    }
  }
}

/** The answer of a guarded write whose record was not the one it expected. */
const isChanged = (error: unknown) => error instanceof ApiError && error.code === 'attendance_changed'
/** The server answered, and the answer is no. */
const isRefusal = (error: unknown): error is ApiError => error instanceof ApiError && [400, 403, 404, 409, 422].includes(error.status)

/** Moves on when an Appell write of this tab is sent and when it settles. A list that was asked
 *  for at another generation is out of date, whichever page asked; a visit during which it
 *  moved owes the board a read. */
let generation = 0
export const writeGeneration = (): number => generation

export class AppellStore {
  /** Each person as the server last answered. */
  private confirmed = new Map<string, AppellRow>()
  /** The rows of the people with a write on its way, as they will be when it lands. */
  private pending = new Map<string, AppellRow>()
  /** People whom a list showed changed by somebody else while their write was on its way. */
  private doubt = new Set<string>()
  /** People whom a list showed unchanged while their write was on its way: read once after it. */
  private reread = new Set<string>()
  /** People whose last write got no answer, with the row it was made on. */
  private unsaved = new Map<string, AppellRow>()
  private undoStack: Step[] = []
  private redoStack: Step[] = []
  private listeners = new Set<() => void>()
  private snapshot = EMPTY
  /** Requests on their way, a guest's included. */
  inFlight = 0
  /** The page was left: nothing is sent any more. */
  closed = false
  /** What the page does with a «no», a missing answer and a stale list. The page sets it. */
  hooks: AppellHooks = { onRefused: () => {}, onUnsaved: () => {}, onPartial: () => {}, reload: () => {} }

  constructor(
    readonly eventId: string,
    /** The Ereignisbeginn (ISO): where the first tick of a person starts. */
    private readonly eventStart: string | null,
    private readonly api: AppellApi,
    private readonly origin: string,
  ) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getSnapshot = (): AppellSnapshot => this.snapshot

  /** The person as the page shows them now: what an edit that opens captures as `seen`. */
  row(personId: string): AppellRow | undefined {
    return this.pending.get(personId) ?? this.confirmed.get(personId)
  }

  /** The list as the server answered it. */
  setList(rows: AppellRow[]): void {
    const arrived = new Map(rows.map((row) => [row.id, row]))
    // A list during a write: the record the edit makes is certain. The record the edit saw is an
    // old list, or a change and a change back: read once after the write. Anything else is
    // somebody else's change: doubt.
    const same = (a?: AppellRow, b?: AppellRow) => (a && b ? sameRecord(recordOf(a), recordOf(b)) : a === b)
    for (const [personId, shown] of this.pending) {
      const now = arrived.get(personId)
      if (same(now, shown)) continue
      if (same(now, this.confirmed.get(personId))) this.reread.add(personId)
      else this.doubt.add(personId)
    }
    this.confirmed = arrived
    for (const [personId, seen] of this.unsaved) {
      const row = this.confirmed.get(personId)
      if (!row || !sameRecord(recordOf(row), recordOf(seen))) this.unsaved.delete(personId)
    }
    this.emit()
  }

  /** One change to the person as the operator saw them (`seen`): shown at once, sent at once.
   *  False when it is not taken: the person has a write on its way, or the page was left. */
  act(seen: AppellRow, op: AppellOp): boolean {
    if (this.closed || this.pending.has(seen.id)) return false
    const shown = applyOp(seen, op, this.eventStart)
    if (shown === seen) return true
    const { api, eventId, origin } = this
    const expected = recordOf(seen)
    void this.send([seen], [shown], async () => [
      op.kind === 'in'
        ? await api.checkInPersonnelForEvent(seen.id, eventId, { fromStart: op.fromStart, expected, origin })
        : op.kind === 'out'
          ? await api.checkOutPersonnelForEvent(seen.id, eventId, { onlyIfFree: op.onlyIfFree, expected, origin })
          : await api.correctAttendanceTimes(seen.id, eventId, { ...recordOf(shown), expected }, { origin }),
    ]).then(([answer]) => {
      // No step for an answer that found its state already there: it is not this operator's.
      if (answer && answer.changed !== false) this.push([{ personId: seen.id, before: expected, after: recordOf(answer) }])
    })
    return true
  }

  /** A guest who stands at the desk: created and checked in, at the clock, by ONE request. */
  async addGuest(name: string): Promise<boolean> {
    const { api, eventId, origin } = this
    const [guest] = await this.send([], [], async () => {
      const made = await api.createPersonnel({ name, status: 'available', guest_event_id: eventId }, { checkIn: true, origin })
      return [{ ...neverHere(made.id), ...made, changed: true }]
    })
    if (guest) this.push([{ personId: guest.id, before: recordOf(neverHere(guest.id)), after: recordOf(guest) }])
    return !!guest
  }

  /** Everybody present goes home, in one request. Not while another write is on its way. */
  checkOutAll(now: string): void {
    const present = [...this.confirmed.values()].filter((row) => row.checked_in)
    if (this.pending.size > 0 || present.length === 0) return
    const home = present.map((row) => applyOp(row, { kind: 'out', at: now, onlyIfFree: false }, this.eventStart))
    void this.send(present, home, () => this.api.checkOutAllPersonnel(this.eventId, { origin: this.origin })).then((answers) => {
      // The step is what the server did, row by row: its record now, and before it the same
      // with the last stint still open. Never what this list showed.
      this.push(
        answers.map((answer) => {
          const after = recordOf(answer)
          return { personId: answer.id, before: { ...after, stints: after.stints.map((stint, i, all) => (i === all.length - 1 ? { ...stint, checked_out_at: null } : stint)) }, after }
        }),
      )
      // Other people than the list showed present: the list is old.
      const swept = new Set(answers.map((answer) => answer.id))
      if (swept.size !== present.length || present.some((row) => !swept.has(row.id))) this.hooks.reload()
    })
  }

  /** New stints for several people, each as the operator saw them, in ONE request and ONE step.
   *  Who changed since is left alone and named. False when it is not taken: a write is on its
   *  way, or the page was left. */
  setMany(changes: { seen: AppellRow; stints: ApiAttendanceTimes[] }[]): boolean {
    if (this.closed || this.inFlight > 0) return false
    const parts = changes
      .map(({ seen, stints }) => ({ seen, shown: applyOp(seen, { kind: 'set', stints }, this.eventStart) }))
      .filter(({ seen, shown }) => shown !== seen)
    if (parts.length === 0) return true
    const people = parts.map(({ seen, shown }) => ({ personnel_id: seen.id, ...recordOf(shown), expected: recordOf(seen) }))
    void this.sendMany(
      parts.map((part) => part.seen),
      parts.map((part) => part.shown),
      people,
    ).then((answers) => {
      const before = new Map(people.map((one) => [one.personnel_id, one.expected]))
      this.push(answers.map((answer) => ({ personId: answer.id, before: before.get(answer.id) ?? recordOf(answer), after: recordOf(answer) })))
    })
    return true
  }

  undo(): void {
    void this.restore(this.undoStack, 'before', this.redoStack)
  }

  redo(): void {
    void this.restore(this.redoStack, 'after', this.undoStack)
  }

  /** Resolves once no write is on its way. */
  settled(): Promise<void> {
    if (this.inFlight === 0) return Promise.resolve()
    return new Promise((resolve) => {
      const off = this.subscribe(() => {
        if (this.inFlight > 0) return
        off()
        resolve()
      })
    })
  }

  /** Takes the last step of `from` and writes its `side` back, guarded by its other side. Who
   *  was written goes onto `onto` as a step; who changed meanwhile is left alone and named. */
  private async restore(from: Step[], side: 'before' | 'after', onto: Step[]): Promise<void> {
    const step = this.pending.size === 0 && !this.closed ? from.pop() : undefined
    if (!step) return
    const guard = side === 'before' ? 'after' : 'before'
    const known = step.flatMap((part) => this.confirmed.get(part.personId) ?? [])
    const shown = known.map((row) => withRecord(row, step.find((part) => part.personId === row.id)?.[side] ?? recordOf(row)))
    const people = step.map((part) => ({ personnel_id: part.personId, ...part[side], expected: part[guard] }))
    const done = new Set((await this.sendMany(known, shown, people)).map((answer) => answer.id))
    const parts = step.filter((part) => done.has(part.personId))
    if (parts.length > 0) onto.push(parts)
    this.emit()
  }

  /** ONE request that writes each of `people` while their record is still their `expected`.
   *  Who changed meanwhile is left alone: said through `onPartial`, and the list is read. */
  private async sendMany(seen: AppellRow[], shown: AppellRow[], people: (ApiAttendanceWrite & { personnel_id: string })[]): Promise<ApiCheckInResponse[]> {
    let left: string[] = []
    const answers = await this.send(seen, shown, async () => {
      const { written, skipped } = await this.api.correctAttendanceTimesOfMany(this.eventId, people, { origin: this.origin })
      left = skipped
      return written
    })
    if (left.length > 0) {
      // Somebody the list does not show any more is still named: as the step saw them.
      const sent = new Map(seen.map((row) => [row.id, row]))
      const rows = (ids: Iterable<string>) => [...ids].flatMap((id) => this.confirmed.get(id) ?? sent.get(id) ?? [])
      this.hooks.onPartial(rows(answers.map((answer) => answer.id)), rows(left))
      this.hooks.reload()
    }
    return answers
  }

  /** Sends ONE request about `seen`; their rows show `shown` until it settles. Returns the
   *  answers it applied: those of people nobody else changed meanwhile. */
  private async send(seen: AppellRow[], shown: AppellRow[], request: () => Promise<ApiCheckInResponse[]>): Promise<ApiCheckInResponse[]> {
    if (this.closed) return []
    for (const row of shown) this.pending.set(row.id, row)
    for (const row of seen) this.unsaved.delete(row.id)
    generation++
    this.inFlight++
    this.emit()
    let answers: ApiCheckInResponse[] = []
    let read = false
    try {
      answers = await request()
    } catch (error) {
      read = !isRefusal(error) || isChanged(error)
      if (isRefusal(error)) this.hooks.onRefused(seen, isChanged(error) ? 'changed' : error)
      else {
        for (const row of seen) this.unsaved.set(row.id, row)
        this.hooks.onUnsaved(seen)
      }
    }
    const sure = answers.filter((answer) => !this.doubt.has(answer.id))
    for (const { changed: _, ...row } of sure) this.confirmed.set(row.id, { ...this.confirmed.get(row.id), ...row })
    for (const row of shown) {
      this.pending.delete(row.id)
      this.doubt.delete(row.id)
      if (this.reread.delete(row.id)) read = true
    }
    generation++
    this.inFlight--
    this.emit()
    if (read || sure.length < answers.length) this.hooks.reload()
    return sure
  }

  private push(step: Step): void {
    const changed = step.filter((part) => !sameRecord(part.before, part.after))
    if (changed.length === 0) return
    this.undoStack.push(changed)
    this.redoStack = []
    this.emit()
  }

  private emit(): void {
    const idle = this.pending.size === 0
    this.snapshot = {
      rows: sortByName([...this.confirmed.values()]).map((row) => this.pending.get(row.id) ?? row),
      busy: new Set(this.pending.keys()),
      unsaved: new Set(this.unsaved.keys()),
      canUndo: idle && this.undoStack.length > 0,
      canRedo: idle && this.redoStack.length > 0,
    }
    for (const listener of [...this.listeners]) listener()
  }
}
