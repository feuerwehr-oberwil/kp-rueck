import { describe, it, expect } from 'vitest'
import {
  openLongWaitsOf,
  planToastBurst,
  supersededNewIncidentNotifications,
  toastPolicyFor,
  TOAST_BURST_LIMIT,
  TOAST_STORM_THRESHOLD,
  type SupersedeOperation,
} from './notification-policy'
import type { Notification, NotificationSeverity, NotificationType } from './types/notification'
import { UNSET_NOTIFICATION_FIELDS } from '@/test-utils/notification-fixtures'

let clock = 0

function make(
  type: NotificationType,
  severity: NotificationSeverity,
  overrides: Partial<Notification> = {}
): Notification {
  clock += 1000
  return {
    ...UNSET_NOTIFICATION_FIELDS,
    id: overrides.id ?? `n-${clock}`,
    type,
    severity,
    message: `${type} ${clock}`,
    created_at: overrides.created_at ?? new Date(clock),
    dismissed: false,
    ...overrides,
  }
}

describe('toastPolicyFor', () => {
  it('treats the two field types a crew cannot resolve alone as urgent', () => {
    expect(toastPolicyFor(make('field_pickup', 'warning'))).toBe('urgent')
    expect(toastPolicyFor(make('field_message', 'info'))).toBe('urgent')
  })

  it('keeps the confirmations normal — they earn a toast while there is room', () => {
    // 'quiet' until sweep 27 §P3.3: a field «Angekommen» now MOVES the card to
    // EINSATZ, and the toast is the announcement of that move.
    expect(toastPolicyFor(make('field_arrived', 'info'))).toBe('normal')
    expect(toastPolicyFor(make('rapport_submitted', 'info'))).toBe('normal')
    expect(toastPolicyFor(make('field_complete', 'info'))).toBe('normal')
  })

  it('falls back to severity for everything else', () => {
    expect(toastPolicyFor(make('time_overdue', 'warning'))).toBe('urgent')
    expect(toastPolicyFor(make('no_materials', 'critical'))).toBe('urgent')
    expect(toastPolicyFor(make('vehicle_arrived', 'info'))).toBe('normal')
  })

  it('gives the reko pair a toast while there is room — «vor Ort» must not be invisible', () => {
    expect(toastPolicyFor(make('reko_arrived', 'info'))).toBe('normal')
    expect(toastPolicyFor(make('reko_submitted', 'info'))).toBe('normal')
  })
})

describe('planToastBurst', () => {
  it('shows a small batch in the order it happened, oldest first', () => {
    const first = make('vehicle_arrived', 'info', { created_at: new Date(1000) })
    const second = make('vehicle_arrived', 'info', { created_at: new Date(2000) })
    // The API hands them over newest-first.
    const plan = planToastBurst([second, first], 3)
    expect(plan.toast.map((n) => n.id)).toEqual([first.id, second.id])
    expect(plan.overflow).toHaveLength(0)
  })

  it('is deterministic when two notifications share a timestamp', () => {
    const a = make('vehicle_arrived', 'info', { id: 'aaa', created_at: new Date(5000) })
    const b = make('vehicle_arrived', 'info', { id: 'bbb', created_at: new Date(5000) })
    expect(planToastBurst([b, a], 3).toast.map((n) => n.id)).toEqual(['aaa', 'bbb'])
    expect(planToastBurst([a, b], 3).toast.map((n) => n.id)).toEqual(['aaa', 'bbb'])
  })

  it('collapses a burst into a capped stack plus an overflow rest', () => {
    const burst = Array.from({ length: 8 }, () => make('vehicle_arrived', 'info'))
    const plan = planToastBurst(burst, 3)
    // The summary occupies one of the three slots.
    expect(plan.toast).toHaveLength(2)
    expect(plan.overflow).toHaveLength(6)
    expect(plan.storm).toBe(false)
  })

  it('never drops an urgent notification of a burst into the overflow', () => {
    const noise = Array.from({ length: 6 }, () => make('vehicle_arrived', 'info'))
    const pickup = make('field_pickup', 'warning')
    const message = make('field_message', 'info')
    const plan = planToastBurst([...noise, pickup, message], 3)

    const toasted = plan.toast.map((n) => n.id)
    expect(toasted).toContain(pickup.id)
    expect(toasted).toContain(message.id)
    expect(plan.overflow.map((n) => n.id)).not.toContain(pickup.id)
    expect(plan.overflow.map((n) => n.id)).not.toContain(message.id)
  })

  it('shows every urgent one even when they alone exceed the cap', () => {
    const urgent = Array.from({ length: 6 }, () => make('time_overdue', 'warning'))
    const plan = planToastBurst(urgent, 3)
    expect(plan.toast).toHaveLength(6)
    expect(plan.overflow).toHaveLength(0)
  })

  it(`toasts nothing on its own from ${TOAST_STORM_THRESHOLD} on – not even the urgent ones`, () => {
    const pickup = make('field_pickup', 'warning')
    const overdue = Array.from({ length: TOAST_STORM_THRESHOLD - 1 }, () => make('time_overdue', 'warning'))
    const plan = planToastBurst([...overdue, pickup], 3)
    expect(plan.storm).toBe(true)
    expect(plan.toast).toEqual([])
    expect(plan.overflow).toHaveLength(TOAST_STORM_THRESHOLD)
    expect(plan.overflow.map((n) => n.id)).toContain(pickup.id)
  })

  it(`still toasts every urgent one just below ${TOAST_STORM_THRESHOLD}`, () => {
    const overdue = Array.from({ length: TOAST_STORM_THRESHOLD - 1 }, () => make('time_overdue', 'warning'))
    const plan = planToastBurst(overdue, 3)
    expect(plan.storm).toBe(false)
    expect(plan.toast).toHaveLength(TOAST_STORM_THRESHOLD - 1)
  })

  it('toasts an arrival — it announces the auto-move since sweep 27 §P3.3', () => {
    const arrived = make('field_arrived', 'info')
    const plan = planToastBurst([arrived], 3)
    expect(plan.toast.map((n) => n.id)).toEqual([arrived.id])
    expect(plan.overflow).toHaveLength(0)
    expect(plan.quiet).toHaveLength(0)
  })

  it('accounts for every notification exactly once', () => {
    const burst = [
      make('field_arrived', 'info'),
      make('field_pickup', 'warning'),
      make('rapport_submitted', 'info'),
      ...Array.from({ length: 9 }, () => make('vehicle_arrived', 'info')),
    ]
    const plan = planToastBurst(burst, TOAST_BURST_LIMIT)
    const seen = [...plan.toast, ...plan.overflow, ...plan.quiet].map((n) => n.id)
    expect(new Set(seen).size).toBe(burst.length)
  })

  it('says several long waits in one message, and leaves a single one its own text', () => {
    const wait = (incident_id: string, params: Notification['params'] = { variant: 'status' }) =>
      make('time_overdue', 'critical', { incident_id, params })
    const eight = Array.from({ length: 8 }, (_, i) => wait(`i-${i}`))
    const other = make('field_message', 'info')
    expect(planToastBurst([...eight, other])).toMatchObject({ toast: [other], longWaits: eight, overflow: [] })

    const one = wait('i-1')
    expect(planToastBurst([one])).toMatchObject({ toast: [one], longWaits: [] })
    // A second one that arrives later joins the one already on screen.
    expect(planToastBurst([one], TOAST_BURST_LIMIT, 2)).toMatchObject({ toast: [], longWaits: [one] })
    // «Not archived yet» is another warning and keeps its text.
    // a card that has moved on waits no more, its warning stays in the bell
    const [here, gone, unknown] = [wait('i-1', { variant: 'status', status: 'reko' }), wait('i-2', { variant: 'status', status: 'reko' }), wait('i-3', { variant: 'status', status: 'reko' })]
    expect(openLongWaitsOf([here, gone, unknown], [{ id: 'i-1', status: 'reko' }, { id: 'i-2', status: 'complete' }])).toEqual([here, unknown])
    // two warnings about the same Einsatz: the newest is said, both stay in the bell
    const [older, newer] = [wait('i-1'), wait('i-1')]
    expect(planToastBurst([older, newer])).toMatchObject({ toast: [newer], quiet: [older], longWaits: [] })
    const others = [wait('i-1', { variant: 'archive' }), wait('i-2', { variant: 'archive' })]
    expect(planToastBurst(others)).toMatchObject({ toast: others, longWaits: [] })
  })

  it('does not mutate the input array', () => {
    const burst = [
      make('vehicle_arrived', 'info', { created_at: new Date(9000) }),
      make('vehicle_arrived', 'info', { created_at: new Date(1000) }),
    ]
    const order = burst.map((n) => n.id)
    planToastBurst(burst, 3)
    expect(burst.map((n) => n.id)).toEqual(order)
  })
})

describe('supersededNewIncidentNotifications', () => {
  const op = (overrides: Partial<SupersedeOperation> = {}): SupersedeOperation => ({
    id: 'op-1',
    status: 'incoming',
    assignedReko: null,
    ...overrides,
  })

  const newEmergency = (overrides: Partial<Notification> = {}) =>
    make('field_report', 'info', { incident_id: 'op-1', ...overrides })

  it('silences a plain Meldung once its incident left EINGEGANGEN', () => {
    const n = newEmergency()
    expect(supersededNewIncidentNotifications([n], [op({ status: 'reko' })])).toEqual([n.id])
    expect(supersededNewIncidentNotifications([n], [op({ status: 'enroute' })])).toEqual([n.id])
    expect(supersededNewIncidentNotifications([n], [op({ status: 'complete' })])).toEqual([n.id])
  })

  it('silences a plain Meldung once a Reko is assigned, even in EINGEGANGEN', () => {
    const n = newEmergency()
    const acted = op({ status: 'incoming', assignedReko: { id: 'p1', name: 'Muster' } })
    expect(supersededNewIncidentNotifications([n], [acted])).toEqual([n.id])
  })

  it('leaves an unhandled Meldung alone', () => {
    const n = newEmergency()
    expect(supersededNewIncidentNotifications([n], [op()])).toEqual([])
  })

  it('keeps the taken-over warning through DISPONIERT — that is the column it is born in', () => {
    const n = newEmergency({ severity: 'warning' })
    expect(supersededNewIncidentNotifications([n], [op({ status: 'enroute' })])).toEqual([])
    expect(supersededNewIncidentNotifications([n], [op({ status: 'active' })])).toEqual([n.id])
  })

  it('never silences based on an incident the board has not loaded', () => {
    const n = newEmergency()
    expect(supersededNewIncidentNotifications([n], [])).toEqual([])
  })

  it('ignores dismissed notifications and other types', () => {
    const dismissed = newEmergency({ dismissed: true })
    const pickup = make('field_pickup', 'warning', { incident_id: 'op-1' })
    const advanced = op({ status: 'active' })
    expect(supersededNewIncidentNotifications([dismissed, pickup], [advanced])).toEqual([])
  })
})
