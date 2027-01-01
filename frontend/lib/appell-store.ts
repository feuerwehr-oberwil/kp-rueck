/**
 * The Appell's roll-call on this device: every tick and every time shows at once and is saved in
 * the background (KP Front's way – an edit is a local change, the server follows).
 *
 * - `confirmed` is each person as the server last answered; `shown` is that with the writes
 *   still on their way applied on top. A row never waits for a round trip.
 * - Writes go out one at a time per person, in the order they were made; different people save
 *   side by side. An answer replaces `confirmed`, and what is still queued is applied again.
 * - A write the server REFUSES (409 somebody else changed it, 400 an impossible time) is dropped
 *   with everything queued behind it for that person, and `onRefused` says so. A write that got
 *   NO answer (offline, 5xx) stays: the row is in `unsynced`, and `retry()` sends it again –
 *   «Synchronisiert» means the server confirmed it (`lib/field-save.ts`).
 * - Every step can be taken back (`undo`) and redone (`redo`). An undo is a new write of the
 *   stints before the step; the server takes it only while the record is still the one this
 *   device shows (`expected`), so it never restores a snapshot blindly.
 *
 * Framework-free; `useAppell` binds it to React (`lib/hooks/use-appell.ts`).
 */

import type {
  ApiAttendancePlan,
  ApiAttendanceTimes,
  ApiCheckInResponse,
  ApiPersonnelListItem,
} from '@/lib/api-client'
import { ApiError } from '@/lib/api/types'
import { attendanceTimes, sameStints, withStints } from '@/lib/attendance-times'
import { sortByName } from '@/lib/roster-order'

export type AppellRow = ApiPersonnelListItem

/** One change to one person. `at` is this device's clock, shown until the server's own time comes. */
export type AppellOp =
  | { kind: 'in'; at: string }
  | { kind: 'out'; at: string; onlyIfFree: boolean }
  | { kind: 'stints'; stints: ApiAttendanceTimes[] }
  | { kind: 'plan'; plan: ApiAttendancePlan }

/** The server calls the store makes – `apiClient` in the app, a fake in a test. */
export interface AppellApi {
  checkInPersonnelForEvent(personnelId: string, eventId: string, options: { fromStart: boolean; origin: string }): Promise<ApiCheckInResponse>
  checkOutPersonnelForEvent(personnelId: string, eventId: string, options: { onlyIfFree: boolean; origin: string }): Promise<ApiCheckInResponse>
  correctAttendanceTimes(
    personnelId: string,
    eventId: string,
    times: { expected: ApiAttendanceTimes[]; stints: ApiAttendanceTimes[] },
    options: { origin: string },
  ): Promise<ApiCheckInResponse>
  setAttendancePlan(personnelId: string, door: { eventId: string; origin: string }, plan: ApiAttendancePlan): Promise<ApiPersonnelListItem>
  checkOutAllPersonnel(eventId: string, options: { origin: string }): Promise<ApiCheckInResponse[]>
}

export interface AppellSnapshot {
  /** Everybody the roll-call lists, by name. A row's object changes only when that person does. */
  rows: readonly AppellRow[]
  /** People with a write that got no answer: it waits for `retry()`. */
  unsynced: ReadonlySet<string>
  /** People with a write on its way or waiting. */
  saving: number
  canUndo: boolean
  canRedo: boolean
}

/** What a step changed for one person: the record and the plan, before and after. */
interface Facts {
  stints: ApiAttendanceTimes[]
  planned_from: string | null
  planned_until: string | null
}
interface StepPart {
  personId: string
  before: Facts
  after: Facts
  /** The write whose answer is the true `after`, and the one whose answer is the true `before`. */
  token: number
  beforeToken: number
}
type Step = StepPart[]

interface Pending {
  token: number
  op: AppellOp
}

const EMPTY: AppellSnapshot = { rows: [], unsynced: new Set(), saving: 0, canUndo: false, canRedo: false }

const factsOf = (row: AppellRow): Facts => ({
  stints: attendanceTimes(row),
  planned_from: row.planned_from ?? null,
  planned_until: row.planned_until ?? null,
})

/** `row` after `op`, as the server will answer it – or `row` itself when the op changes nothing. */
export function applyOp(row: AppellRow, op: AppellOp, eventStart: string | null): AppellRow {
  switch (op.kind) {
    case 'in': {
      if (row.checked_in) return row
      const stints = attendanceTimes(row)
      // A first arrival starts at the Ereignisbeginn; somebody who comes back starts at the clock
      // and leaves the old plan behind (backend `check_in_personnel`).
      const first = stints.length === 0
      const at = first && eventStart && eventStart < op.at ? eventStart : op.at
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
      return (next.planned_from ?? null) === (row.planned_from ?? null) && (next.planned_until ?? null) === (row.planned_until ?? null) ? row : next
    }
  }
}

/** A refusal: the server answered, and the answer is no. Sending it again changes nothing. */
function isRefusal(error: unknown): error is ApiError {
  return error instanceof ApiError && [400, 403, 404, 409, 422].includes(error.status)
}

export class AppellStore {
  private confirmed = new Map<string, AppellRow>()
  private shown = new Map<string, AppellRow>()
  private order: string[] = []
  private queues = new Map<string, Pending[]>()
  private sending = new Set<string>()
  private failed = new Set<string>()
  private sweeping = false
  private undoStack: Step[] = []
  private redoStack: Step[] = []
  private listeners = new Set<() => void>()
  private snapshot = EMPTY
  private tokens = 0
  /** Moves on with every answered write: a list that was asked for before it is out of date. */
  writes = 0

  /** What the surface does with a «no». The Appell page sets it; the last one stays while the
   *  page is closed, so a write that is refused late still says so. */
  hooks: {
    /** The server said no: the write is gone, the row shows the record again. */
    onRefused: (row: AppellRow, op: AppellOp, error: ApiError) => void
    /** «Alle auschecken» did not go through; nothing changed. */
    onSweepFailed: (error: unknown) => void
  } = { onRefused: () => {}, onSweepFailed: () => {} }

  constructor(
    readonly eventId: string,
    /** The Ereignisbeginn (ISO): where a first arrival starts. */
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
    return this.shown.get(personId)
  }

  /** The list as the server answered it. Writes still on their way stay on top. */
  setList(rows: AppellRow[]): void {
    this.confirmed = new Map(rows.map((row) => [row.id, row]))
    this.order = sortByName(rows).map((row) => row.id)
    for (const personId of [...this.queues.keys()]) {
      if (!this.confirmed.has(personId)) this.drop(personId)
    }
    this.shown = new Map()
    for (const personId of this.order) this.rebase(personId)
    this.emit()
  }

  /** One change, shown at once and saved in the background. `record: false` is an undo or redo. */
  act(personId: string, op: AppellOp, record = true): void {
    const before = this.shown.get(personId)
    if (!before) return
    const after = applyOp(before, op, this.eventStart)
    if (after === before) return
    const queue = this.queues.get(personId) ?? []
    const beforeToken = queue.at(-1)?.token ?? 0
    const token = ++this.tokens
    this.queues.set(personId, [...queue, { token, op }])
    this.shown.set(personId, after)
    if (record) {
      this.undoStack.push([{ personId, before: factsOf(before), after: factsOf(after), token, beforeToken }])
      this.redoStack = []
    }
    this.emit()
    void this.pump(personId)
  }

  /** Everybody present goes home, in one request. The writes on their way land first, and no
   *  other write goes out beside it. */
  async checkOutAll(now: string): Promise<void> {
    if (this.sweeping) return
    this.sweeping = true
    this.emit()
    await this.when(() => this.sending.size === 0)
    const present = this.order.flatMap((id) => this.shown.get(id) ?? []).filter((row) => row.checked_in)
    const step: Step = present.map((row) => {
      const after = applyOp(row, { kind: 'out', at: now, onlyIfFree: false }, this.eventStart)
      this.shown.set(row.id, after)
      return { personId: row.id, before: factsOf(row), after: factsOf(after), token: 0, beforeToken: 0 }
    })
    this.emit()
    try {
      if (present.length > 0) {
        const answers = await this.api.checkOutAllPersonnel(this.eventId, { origin: this.origin })
        this.writes++
        for (const answer of answers) this.confirm(answer.id, answer)
        // The server's clock, not this device's: what an undo and a redo write.
        for (const part of step) {
          const row = this.confirmed.get(part.personId)
          if (row) part.after = factsOf(row)
        }
        this.undoStack.push(step)
        this.redoStack = []
      }
    } catch (error) {
      this.hooks.onSweepFailed(error)
    } finally {
      this.sweeping = false
      for (const personId of this.order) this.rebase(personId)
      this.emit()
      for (const personId of this.queues.keys()) void this.pump(personId)
    }
  }

  undo(): void {
    const step = this.undoStack.pop()
    if (!step) return
    this.redoStack.push(step)
    for (const part of step) this.restore(part.personId, part.before)
    this.emit()
  }

  redo(): void {
    const step = this.redoStack.pop()
    if (!step) return
    this.undoStack.push(step)
    for (const part of step) this.restore(part.personId, part.after)
    this.emit()
  }

  /** Sends every write again that got no answer. */
  retry(): void {
    const waiting = [...this.failed]
    this.failed.clear()
    this.emit()
    for (const personId of waiting) void this.pump(personId)
  }

  /** Resolves once no write is on its way (failed ones keep waiting for `retry`). */
  settled(): Promise<void> {
    return this.when(() => this.sending.size === 0 && !this.sweeping)
  }

  private when(holds: () => boolean): Promise<void> {
    if (holds()) return Promise.resolve()
    return new Promise((resolve) => {
      const off = this.subscribe(() => {
        if (!holds()) return
        off()
        resolve()
      })
    })
  }

  private restore(personId: string, facts: Facts): void {
    const row = this.shown.get(personId)
    if (!row) return
    this.act(personId, { kind: 'stints', stints: facts.stints }, false)
    this.act(personId, { kind: 'plan', plan: { planned_from: facts.planned_from, planned_until: facts.planned_until } }, false)
  }

  private async pump(personId: string): Promise<void> {
    if (this.sending.has(personId) || this.failed.has(personId) || this.sweeping) return
    const head = this.queues.get(personId)?.[0]
    const confirmed = this.confirmed.get(personId)
    if (!head || !confirmed) return
    this.sending.add(personId)
    try {
      const answer = await this.send(confirmed, head.op)
      this.writes++
      this.confirm(personId, answer)
      this.queues.set(personId, (this.queues.get(personId) ?? []).filter((pending) => pending !== head))
      this.answered(personId, head.token)
    } catch (error) {
      if (isRefusal(error)) {
        this.drop(personId)
        this.hooks.onRefused(confirmed, head.op, error)
      } else {
        this.failed.add(personId)
      }
    } finally {
      this.sending.delete(personId)
    }
    this.rebase(personId)
    this.emit()
    void this.pump(personId)
  }

  private send(confirmed: AppellRow, op: AppellOp): Promise<ApiCheckInResponse | ApiPersonnelListItem> {
    const { api, eventId, origin } = this
    switch (op.kind) {
      case 'in':
        return api.checkInPersonnelForEvent(confirmed.id, eventId, { fromStart: true, origin })
      case 'out':
        return api.checkOutPersonnelForEvent(confirmed.id, eventId, { onlyIfFree: op.onlyIfFree, origin })
      case 'stints':
        return api.correctAttendanceTimes(confirmed.id, eventId, { expected: attendanceTimes(confirmed), stints: op.stints }, { origin })
      case 'plan':
        return api.setAttendancePlan(confirmed.id, { eventId, origin }, op.plan)
    }
  }

  /** The person as the server answered a write. */
  private confirm(personId: string, answer: ApiCheckInResponse | ApiPersonnelListItem): void {
    const row = this.confirmed.get(personId)
    if (!row) return
    this.confirmed.set(personId, {
      ...row,
      checked_in: answer.checked_in,
      checked_in_at: answer.checked_in_at ?? null,
      checked_out_at: answer.checked_out_at ?? null,
      earlier_stints: answer.earlier_stints,
      planned_from: answer.planned_from ?? null,
      planned_until: answer.planned_until ?? null,
      is_assigned: answer.is_assigned,
    })
  }

  /** The answer to write `token` is the record after it: the steps that guessed it take the truth. */
  private answered(personId: string, token: number): void {
    const row = this.confirmed.get(personId)
    if (!row) return
    const facts = factsOf(row)
    for (const step of [...this.undoStack, ...this.redoStack]) {
      for (const part of step) {
        if (part.personId !== personId) continue
        if (part.token === token) part.after = facts
        if (part.beforeToken === token) part.before = facts
      }
    }
  }

  /** Forgets what is queued for a person, and the steps that were built on it. */
  private drop(personId: string): void {
    this.queues.delete(personId)
    this.failed.delete(personId)
    const without = (steps: Step[]) => steps.map((step) => step.filter((part) => part.personId !== personId)).filter((step) => step.length > 0)
    this.undoStack = without(this.undoStack)
    this.redoStack = without(this.redoStack)
  }

  /** `shown` = the server's row with the queued writes applied again. */
  private rebase(personId: string): void {
    const confirmed = this.confirmed.get(personId)
    if (!confirmed) return
    const queue = this.queues.get(personId) ?? []
    const next = queue.reduce((row, pending) => applyOp(row, pending.op, this.eventStart), confirmed)
    this.shown.set(personId, next)
  }

  private emit(): void {
    const rows = this.order.map((id) => this.shown.get(id)).filter((row) => row !== undefined)
    let saving = 0
    for (const queue of this.queues.values()) if (queue.length > 0) saving++
    this.snapshot = {
      rows,
      unsynced: new Set(this.failed),
      saving: saving + (this.sweeping ? 1 : 0),
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
    }
    for (const listener of [...this.listeners]) listener()
  }
}
