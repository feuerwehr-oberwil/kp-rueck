/**
 * The Appell's roll-call on this device, for ONE visit of the page by ONE signed-in user.
 *
 * - One action is one write, sent at once. The row shows the change at the tap; the request
 *   carries the record the operator saw (`expected`), and the server takes it only while the
 *   record is still that one. Nothing is queued, replayed or sent again by the store.
 * - While a person's write is on its way, another action on that person is not taken
 *   (`act` answers false).
 * - A «no» from the server puts the row back to the server's record and `hooks.onRefused` says
 *   why: `'changed'` when somebody else changed the record meanwhile (the list is read again).
 * - NO answer means not saved: the row goes back, is in `unsaved`, and `retry` – the operator's
 *   tap – makes the action again as a new guarded write. A list that shows the action landed
 *   after all clears the mark.
 * - `undo` is one new guarded write that puts back what the step changed: the stints, or the plan
 *   – never the other. A step is recorded only from an answer that changed something, with the
 *   server's own times. An undo the server refuses leaves the history. `redo` exists only
 *   directly after an undo. Both wait while any write is on its way.
 * - «Alle auschecken» is one request; its step is built from the rows the server answers, and
 *   its undo writes those rows back in one request, each guarded. A person who changed since is
 *   left alone and named (`onRefused`).
 *
 * Framework-free; `useAppell` binds it to React (`lib/hooks/use-appell.ts`).
 */

import type { ApiAttendancePlan, ApiAttendanceTimes, ApiCheckInResponse, ApiPersonnelListItem, apiClient } from '@/lib/api-client'
import { ApiError } from '@/lib/api/types'
import { attendanceTimes, sameStints, withStints } from '@/lib/attendance-times'
import { sortByName } from '@/lib/roster-order'

export type AppellRow = ApiPersonnelListItem

/** One change to one person. `at` is this device's clock, shown until the server's own time comes.
 *  `in` with `fromStart: false` is an arrival at the clock (a guest added now). */
export type AppellOp =
  | { kind: 'in'; at: string; fromStart: boolean }
  | { kind: 'out'; at: string; onlyIfFree: boolean }
  | { kind: 'stints'; stints: ApiAttendanceTimes[] }
  | { kind: 'plan'; plan: ApiAttendancePlan }

type Plan = Required<ApiAttendancePlan>

/** The server calls the store makes – `apiClient` in the app, a fake in a test. */
export type AppellApi = Pick<
  typeof apiClient,
  | 'checkInPersonnelForEvent'
  | 'checkOutPersonnelForEvent'
  | 'correctAttendanceTimes'
  | 'correctAttendanceTimesOfMany'
  | 'setAttendancePlan'
  | 'checkOutAllPersonnel'
>

export interface AppellHooks {
  /** The server said no and the rows show its record again. `people` is empty when the refusal
   *  is about the whole step. `'changed'`: somebody else changed the record meanwhile. */
  onRefused(people: AppellRow[], why: 'changed' | ApiError): void
  /** No answer: nothing is saved. `people` is empty for «Alle auschecken», an undo or a redo –
   *  the operator does the step again; a single row waits in `unsaved`. */
  onUnsaved(people: AppellRow[]): void
  /** Read the list again: a row showed something the server may not have. */
  reload(): void
}

export interface AppellSnapshot {
  /** Everybody the roll-call lists, by name. A row's object changes only when that person does. */
  rows: readonly AppellRow[]
  /** People whose last action got no answer: `retry` does it again. */
  unsaved: ReadonlySet<string>
  /** People with a write on its way. */
  saving: number
  canUndo: boolean
  canRedo: boolean
}

/** What a step changed: the stints of one or several people, or the plan of one. */
type Step =
  | { field: 'stints'; parts: { personId: string; before: ApiAttendanceTimes[]; after: ApiAttendanceTimes[] }[] }
  | { field: 'plan'; personId: string; before: Plan; after: Plan }

const EMPTY: AppellSnapshot = { rows: [], unsaved: new Set(), saving: 0, canUndo: false, canRedo: false }

const planOf = (row: Pick<AppellRow, 'planned_from' | 'planned_until'>): Plan => ({
  planned_from: row.planned_from ?? null,
  planned_until: row.planned_until ?? null,
})
const samePlan = (a: Plan, b: Plan) => a.planned_from === b.planned_from && a.planned_until === b.planned_until

/** `row` after `op`, as the server will answer it – or `row` itself when the op changes nothing. */
export function applyOp(row: AppellRow, op: AppellOp, eventStart: string | null): AppellRow {
  switch (op.kind) {
    case 'in': {
      if (row.checked_in) return row
      const stints = attendanceTimes(row)
      // The operator's FIRST tick of a person starts at the Ereignisbeginn. A RETURN (the person
      // has a stint here already) starts at the clock and leaves the old plan behind (backend
      // `check_in_personnel`).
      const first = stints.length === 0
      const at = op.fromStart && first && eventStart && eventStart < op.at ? eventStart : op.at
      const plan = first ? {} : { planned_from: null, planned_until: null }
      return withStints({ ...row, ...plan }, [...stints, { checked_in_at: at, checked_out_at: null }])
    }
    case 'out': {
      const stints = attendanceTimes(row)
      const open = stints.at(-1)
      if (!row.checked_in || !open) return row
      const at = op.at < open.checked_in_at ? open.checked_in_at : op.at
      return withStints(row, [...stints.slice(0, -1), { ...open, checked_out_at: at }])
    }
    case 'stints':
      return sameStints(attendanceTimes(row), op.stints) ? row : withStints(row, op.stints)
    case 'plan': {
      const next = { ...row, ...op.plan }
      return samePlan(planOf(next), planOf(row)) ? row : next
    }
  }
}

/** The answer of a guarded write whose record was not the one it expected. */
const isChanged = (error: unknown) => error instanceof ApiError && error.code === 'attendance_changed'
/** The server answered, and the answer is no. */
const isRefusal = (error: unknown): error is ApiError => error instanceof ApiError && [400, 403, 404, 409, 422].includes(error.status)

export class AppellStore {
  /** Each person as the server last answered. */
  private confirmed = new Map<string, AppellRow>()
  /** The rows of the people with a write on its way, as they will be when it lands. */
  private pending = new Map<string, AppellRow>()
  private unsaved = new Map<string, AppellOp>()
  private order: string[] = []
  private undoStack: Step[] = []
  private redoStack: Step[] = []
  private listeners = new Set<() => void>()
  private snapshot = EMPTY
  /** Moves on with every answered write: a list that was asked for before it is out of date. */
  writes = 0
  /** What the page does with a «no», a missing answer and a stale list. The page sets it. */
  hooks: AppellHooks = { onRefused: () => {}, onUnsaved: () => {}, reload: () => {} }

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

  row(personId: string): AppellRow | undefined {
    return this.pending.get(personId) ?? this.confirmed.get(personId)
  }

  /** The list as the server answered it. */
  setList(rows: AppellRow[]): void {
    this.confirmed = new Map(rows.map((row) => [row.id, row]))
    this.order = sortByName(rows).map((row) => row.id)
    // An action without an answer that the list shows as done is saved after all.
    for (const [personId, op] of this.unsaved) {
      const row = this.confirmed.get(personId)
      if (!row || applyOp(row, op, this.eventStart) === row) this.unsaved.delete(personId)
    }
    this.emit()
  }

  /** One change: shown at once, sent at once. False when it is not taken – the person has a
   *  write on its way, or the change is none. */
  act(personId: string, op: AppellOp): boolean {
    const before = this.confirmed.get(personId)
    if (!before || this.pending.has(personId)) return false
    const shown = applyOp(before, op, this.eventStart)
    if (shown === before) return false
    this.unsaved.delete(personId)
    this.pending.set(personId, shown)
    this.emit()
    void this.settle([personId], async () => {
      try {
        const answer = await this.send(before, op)
        const after = this.confirm(answer)
        // No step for an answer that found its state already there: it is not this operator's.
        if (after && !('changed' in answer && answer.changed === false)) this.record(before, after, op.kind === 'plan')
      } catch (error) {
        if (!isRefusal(error)) this.unsaved.set(personId, op)
        this.failed([before], error)
      }
    })
    return true
  }

  /** The operator does an action again that got no answer: a new write, guarded by the record as
   *  it is shown now. */
  retry(personId: string): void {
    const op = this.unsaved.get(personId)
    if (op && !this.act(personId, op) && !this.pending.has(personId)) {
      this.unsaved.delete(personId)
      this.emit()
    }
  }

  /** Everybody present goes home, in one request. Not while another write is on its way. */
  checkOutAll(now: string): void {
    if (this.pending.size > 0) return
    const present = [...this.confirmed.values()].filter((row) => row.checked_in)
    if (present.length === 0) return
    for (const row of present) this.pending.set(row.id, applyOp(row, { kind: 'out', at: now, onlyIfFree: false }, this.eventStart))
    this.emit()
    void this.settle(present.map((row) => row.id), async () => {
      try {
        const answers = await this.api.checkOutAllPersonnel(this.eventId, { origin: this.origin })
        // The step is what the server did: its rows now, and before it the same with the last
        // stint still open.
        const parts = answers.flatMap((answer) => {
          const after = this.confirm(answer)
          if (!after) return []
          const stints = attendanceTimes(after)
          const last = stints.at(-1)
          return last ? [{ personId: after.id, before: [...stints.slice(0, -1), { ...last, checked_out_at: null }], after: stints }] : []
        })
        if (parts.length > 0) this.push({ field: 'stints', parts })
        // Somebody the list showed present and the server did not check out: the list is old.
        if (answers.length !== present.length) this.hooks.reload()
      } catch (error) {
        this.failed([], error)
      }
    })
  }

  undo(): void {
    const step = this.snapshot.canUndo ? this.undoStack.pop() : undefined
    if (step) this.restore(step, 'before', this.redoStack)
  }

  redo(): void {
    const step = this.snapshot.canRedo ? this.redoStack.pop() : undefined
    if (step) this.restore(step, 'after', this.undoStack)
  }

  /** Resolves once no write is on its way. */
  settled(): Promise<void> {
    if (this.pending.size === 0) return Promise.resolve()
    return new Promise((resolve) => {
      const off = this.subscribe(() => {
        if (this.pending.size > 0) return
        off()
        resolve()
      })
    })
  }

  /** Writes one side of `step` back, guarded by its other side. What was written goes onto
   *  `onto`; what the server refused leaves the history. */
  private restore(step: Step, side: 'before' | 'after', onto: Step[]): void {
    const from = side === 'before' ? 'after' : 'before'
    const ids = step.field === 'plan' ? [step.personId] : step.parts.map((part) => part.personId)
    for (const personId of ids) {
      const row = this.confirmed.get(personId)
      if (!row) continue
      const part = step.field === 'stints' ? step.parts.find((one) => one.personId === personId) : undefined
      this.pending.set(personId, part ? withStints(row, part[side]) : { ...row, ...(step.field === 'plan' ? step[side] : {}) })
    }
    this.emit()
    void this.settle(ids, async () => {
      try {
        if (step.field === 'plan') {
          this.confirm(await this.api.setAttendancePlan(step.personId, { eventId: this.eventId, origin: this.origin }, { ...step[side], expected: step[from] }))
          onto.push(step)
          return
        }
        const people = step.parts.map((part) => ({ personnel_id: part.personId, expected: part[from], stints: part[side] }))
        const { written, skipped } = await this.api.correctAttendanceTimesOfMany(this.eventId, people, { origin: this.origin })
        const done = new Set(written.map((answer) => this.confirm(answer)?.id))
        const parts = step.parts.filter((part) => done.has(part.personId))
        if (parts.length > 0) onto.push({ field: 'stints', parts })
        if (skipped.length > 0) {
          this.hooks.onRefused(skipped.flatMap((id) => this.confirmed.get(id) ?? []), 'changed')
          this.hooks.reload()
        }
      } catch (error) {
        // Without an answer the step stays where it was: the operator takes it again.
        if (!isRefusal(error)) (side === 'before' ? this.undoStack : this.redoStack).push(step)
        this.failed(step.field === 'plan' ? ids.flatMap((id) => this.confirmed.get(id) ?? []) : [], error)
      }
    })
  }

  /** Runs one request for `ids`; after it their rows show the server's record again. */
  private async settle(ids: string[], request: () => Promise<void>): Promise<void> {
    await request()
    for (const personId of ids) this.pending.delete(personId)
    this.emit()
  }

  private failed(people: AppellRow[], error: unknown): void {
    if (!isRefusal(error)) this.hooks.onUnsaved(people)
    else this.hooks.onRefused(people, isChanged(error) ? 'changed' : error)
    // Also without an answer: the write may have landed.
    if (!isRefusal(error) || isChanged(error)) this.hooks.reload()
  }

  private send(row: AppellRow, op: AppellOp): Promise<ApiCheckInResponse | ApiPersonnelListItem> {
    const { api, eventId, origin } = this
    const expected = attendanceTimes(row)
    switch (op.kind) {
      case 'in':
        return api.checkInPersonnelForEvent(row.id, eventId, { fromStart: op.fromStart, expected, origin })
      case 'out':
        return api.checkOutPersonnelForEvent(row.id, eventId, { onlyIfFree: op.onlyIfFree, expected, origin })
      case 'stints':
        return api.correctAttendanceTimes(row.id, eventId, { expected, stints: op.stints }, { origin })
      case 'plan':
        return api.setAttendancePlan(row.id, { eventId, origin }, { ...op.plan, expected: planOf(row) })
    }
  }

  /** The person as the server answered a write. */
  private confirm(answer: ApiCheckInResponse | ApiPersonnelListItem): AppellRow | undefined {
    const row = this.confirmed.get(answer.id)
    if (!row) return undefined
    this.writes++
    const next: AppellRow = {
      ...row,
      checked_in: answer.checked_in,
      checked_in_at: answer.checked_in_at ?? null,
      checked_out_at: answer.checked_out_at ?? null,
      earlier_stints: answer.earlier_stints,
      planned_from: answer.planned_from ?? null,
      planned_until: answer.planned_until ?? null,
      is_assigned: answer.is_assigned,
    }
    this.confirmed.set(answer.id, next)
    return next
  }

  /** The step an answered action made: its plan, or its stints – a return's cleared plan is not
   *  part of it, because that plan was about the stint that had ended. */
  private record(before: AppellRow, after: AppellRow, plan: boolean): void {
    if (plan) {
      if (!samePlan(planOf(before), planOf(after))) this.push({ field: 'plan', personId: after.id, before: planOf(before), after: planOf(after) })
      return
    }
    const was = attendanceTimes(before)
    const now = attendanceTimes(after)
    if (!sameStints(was, now)) this.push({ field: 'stints', parts: [{ personId: after.id, before: was, after: now }] })
  }

  private push(step: Step): void {
    this.undoStack.push(step)
    this.redoStack = []
  }

  private emit(): void {
    const idle = this.pending.size === 0
    this.snapshot = {
      rows: this.order.flatMap((id) => this.row(id) ?? []),
      unsaved: new Set(this.unsaved.keys()),
      saving: this.pending.size,
      canUndo: idle && this.undoStack.length > 0,
      canRedo: idle && this.redoStack.length > 0,
    }
    for (const listener of [...this.listeners]) listener()
  }
}
