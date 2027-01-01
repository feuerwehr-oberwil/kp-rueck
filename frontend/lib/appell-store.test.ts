import { describe, expect, it, vi } from 'vitest'
import type { ApiAttendanceTimes, ApiCheckInResponse, ApiPersonnelListItem } from '@/lib/api-client'
import { ApiError } from '@/lib/api/types'
import { AppellStore, type AppellApi } from './appell-store'
import { attendanceTimes, withStints } from './attendance-times'

const START = '2027-01-01T17:26:00.000Z'
const at = (clock: string) => `2027-01-01T${clock}:00.000Z`

function person(name: string, stints: ApiAttendanceTimes[] = []): ApiPersonnelListItem {
  const row: ApiPersonnelListItem = {
    id: name,
    name,
    role: 'AdF',
    status: 'available',
    checked_in: false,
    checked_in_at: null,
    checked_out_at: null,
    is_assigned: false,
    kennung: null,
    tags: null,
    planned_from: null,
    planned_until: null,
    earlier_stints: [],
  }
  return withStints(row, stints)
}

/**
 * A server the test answers by hand: every call waits until `answer()` or `fail()` lets it go.
 * It keeps its own record, with its own clock (`serverNow`), like the real one.
 */
function fakeServer(people: ApiPersonnelListItem[]) {
  const record = new Map(people.map((row) => [row.id, row]))
  const waiting: { name: string; settle: (error?: unknown) => void }[] = []
  const calls: string[] = []
  let serverNow = at('19:00')

  const answerOf = (row: ApiPersonnelListItem): ApiCheckInResponse => ({ ...row, changed: true })
  const call = <T>(name: string, apply: () => T): Promise<T> => {
    calls.push(name)
    return new Promise<T>((resolve, reject) => {
      waiting.push({ name, settle: (error) => (error ? reject(error) : resolve(apply())) })
    })
  }
  const write = (id: string, stints: ApiAttendanceTimes[]) => {
    const row = withStints(record.get(id) ?? person(id), stints)
    record.set(id, row)
    return answerOf(row)
  }
  const stintsOf = (id: string) => attendanceTimes(record.get(id) ?? person(id))

  const api: AppellApi = {
    checkInPersonnelForEvent: (id, _event, { fromStart }) =>
      call(`in ${id}`, () => {
        const stints = stintsOf(id)
        const from = fromStart && stints.length === 0 ? START : serverNow
        return write(id, [...stints, { checked_in_at: from, checked_out_at: null }])
      }),
    checkOutPersonnelForEvent: (id) =>
      call(`out ${id}`, () => write(id, stintsOf(id).map((stint, i, all) => (i === all.length - 1 ? { ...stint, checked_out_at: serverNow } : stint)))),
    correctAttendanceTimes: (id, _event, { expected, stints }) =>
      call(`times ${id}`, () => {
        if (JSON.stringify(expected) !== JSON.stringify(stintsOf(id))) throw new ApiError('changed', 409)
        return write(id, stints)
      }),
    setAttendancePlan: (id, _door, plan) =>
      call(`plan ${id}`, () => {
        const row = { ...(record.get(id) ?? person(id)), ...plan }
        record.set(id, row)
        return row
      }),
    checkOutAllPersonnel: () =>
      call('out-all', () =>
        [...record.values()].filter((row) => row.checked_in).map((row) => write(row.id, stintsOf(row.id).map((stint) => ({ ...stint, checked_out_at: stint.checked_out_at ?? serverNow })))),
      ),
  }

  const settle = async (error?: unknown) => {
    const next = waiting.shift()
    if (!next) throw new Error('no call is waiting')
    next.settle(error)
    // The store's continuation after the answer.
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  return {
    api,
    calls,
    stintsOf,
    answer: () => settle(),
    fail: (error: unknown) => settle(error),
    waiting: () => waiting.map((entry) => entry.name),
    setNow: (clock: string) => {
      serverNow = at(clock)
    },
  }
}

function appell(people: ApiPersonnelListItem[]) {
  const server = fakeServer(people)
  const store = new AppellStore('ev-1', START, server.api, 'tab-test')
  const onRefused = vi.fn()
  const onSweepFailed = vi.fn()
  store.hooks = { onRefused, onSweepFailed }
  store.setList(people)
  const row = (id: string) => {
    const found = store.row(id)
    if (!found) throw new Error(`no row ${id}`)
    return found
  }
  return { server, store, row, onRefused, onSweepFailed }
}

describe('the Appell on this device', () => {
  it('a tick shows at once, from the Ereignisbeginn, and is saved behind it', async () => {
    const { server, store, row } = appell([person('Aebi'), person('Frey')])
    store.act('Aebi', { kind: 'in', at: at('19:00') })

    // Nothing has answered yet: the row is ticked, from the Ereignisbeginn.
    expect(server.waiting()).toEqual(['in Aebi'])
    expect(row('Aebi').checked_in).toBe(true)
    expect(row('Aebi').checked_in_at).toBe(START)
    expect(store.getSnapshot().saving).toBe(1)

    await server.answer()
    expect(store.getSnapshot().saving).toBe(0)
    expect(server.stintsOf('Aebi')).toEqual([{ checked_in_at: START, checked_out_at: null }])
  })

  it('somebody who comes back starts at the clock, not at the Ereignisbeginn', async () => {
    const { server, store, row } = appell([person('Aebi', [{ checked_in_at: START, checked_out_at: at('18:10') }])])
    store.act('Aebi', { kind: 'in', at: at('19:00') })
    expect(row('Aebi').checked_in_at).toBe(at('19:00'))
    await server.answer()
    expect(row('Aebi').earlier_stints).toEqual([{ checked_in_at: START, checked_out_at: at('18:10') }])
  })

  it('only the tapped person gets a new row: everybody else keeps theirs', async () => {
    const { server, store, row } = appell([person('Aebi'), person('Frey'), person('Keller')])
    const before = [row('Frey'), row('Keller')]
    store.act('Aebi', { kind: 'in', at: at('19:00') })
    await server.answer()
    expect([row('Frey'), row('Keller')]).toEqual(before)
    expect(row('Frey')).toBe(before[0])
    expect(row('Keller')).toBe(before[1])
  })

  it('writes for one person go out in their order; other people save beside them', async () => {
    const { server, store, row } = appell([person('Aebi'), person('Frey')])
    store.act('Aebi', { kind: 'in', at: at('19:00') })
    store.act('Aebi', { kind: 'out', at: at('19:01'), onlyIfFree: true })
    store.act('Frey', { kind: 'in', at: at('19:01') })
    expect(server.waiting()).toEqual(['in Aebi', 'in Frey'])
    expect(row('Aebi').checked_in).toBe(false)

    await server.answer()
    expect(server.waiting()).toEqual(['in Frey', 'out Aebi'])
    // The answer to the first write does not put back what the second one shows.
    expect(row('Aebi').checked_in).toBe(false)
  })

  it('«Bis» while the person is here: the running stretch ends at that time, and ↶ opens it again', async () => {
    const open = [{ checked_in_at: START, checked_out_at: null }]
    const { server, store, row } = appell([person('Aebi', open)])
    const closed = [{ checked_in_at: START, checked_out_at: at('18:40') }]
    store.act('Aebi', { kind: 'stints', stints: closed })
    expect(row('Aebi').checked_in).toBe(false)
    expect(row('Aebi').checked_out_at).toBe(at('18:40'))
    await server.answer()
    expect(server.stintsOf('Aebi')).toEqual(closed)

    store.undo()
    expect(row('Aebi').checked_in).toBe(true)
    await server.answer()
    expect(server.stintsOf('Aebi')).toEqual(open)
    expect(store.getSnapshot()).toMatchObject({ canUndo: false, canRedo: true })

    store.redo()
    await server.answer()
    expect(server.stintsOf('Aebi')).toEqual(closed)
  })

  it('↶ after a tick writes the server’s times back, not this device’s guess', async () => {
    const { server, store } = appell([person('Aebi', [{ checked_in_at: START, checked_out_at: null }])])
    server.setNow('19:07')
    // The device says 19:00; the server stamps 19:07.
    store.act('Aebi', { kind: 'out', at: at('19:00'), onlyIfFree: true })
    await server.answer()
    store.undo()
    await server.answer()
    store.redo()
    await server.answer()
    expect(server.stintsOf('Aebi')).toEqual([{ checked_in_at: START, checked_out_at: at('19:07') }])
  })

  it('a refused write is put back and said; what was queued behind it goes too', async () => {
    const { server, store, row, onRefused } = appell([person('Aebi', [{ checked_in_at: START, checked_out_at: null }])])
    store.act('Aebi', { kind: 'out', at: at('19:00'), onlyIfFree: true })
    store.act('Aebi', { kind: 'plan', plan: { planned_from: at('21:00') } })
    const refusal = new ApiError('still assigned', 409)
    await server.fail(refusal)

    expect(row('Aebi').checked_in).toBe(true)
    expect(row('Aebi').planned_from).toBeNull()
    expect(onRefused).toHaveBeenCalledWith(expect.objectContaining({ id: 'Aebi' }), expect.objectContaining({ kind: 'out' }), refusal)
    expect(server.waiting()).toEqual([])
    expect(store.getSnapshot()).toMatchObject({ saving: 0, canUndo: false })
  })

  it('a write without an answer stays on the row and goes out again on retry', async () => {
    const { server, store, row, onRefused } = appell([person('Aebi')])
    store.act('Aebi', { kind: 'in', at: at('19:00') })
    await server.fail(new TypeError('Failed to fetch'))

    expect(row('Aebi').checked_in).toBe(true)
    expect([...store.getSnapshot().unsynced]).toEqual(['Aebi'])
    expect(onRefused).not.toHaveBeenCalled()
    expect(server.waiting()).toEqual([])

    store.retry()
    expect(server.waiting()).toEqual(['in Aebi'])
    await server.answer()
    expect(store.getSnapshot().unsynced.size).toBe(0)
    expect(server.stintsOf('Aebi')).toHaveLength(1)
  })

  it('«Alle auschecken» is one request, and one step back', async () => {
    const open = [{ checked_in_at: START, checked_out_at: null }]
    const { server, store, row } = appell([person('Aebi', open), person('Frey', open), person('Keller')])
    void store.checkOutAll(at('19:00'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(server.calls).toEqual(['out-all'])
    expect(row('Aebi').checked_in).toBe(false)
    await server.answer()

    store.undo()
    expect(row('Aebi').checked_in).toBe(true)
    expect(row('Frey').checked_in).toBe(true)
    expect(server.waiting()).toEqual(['times Aebi', 'times Frey'])
  })

  it('reads alphabetically, and a tick moves nobody', async () => {
    const { store } = appell([person('Frey'), person('Aebi'), person('Keller')])
    const names = () => store.getSnapshot().rows.map((row) => row.name)
    expect(names()).toEqual(['Aebi', 'Frey', 'Keller'])
    store.act('Keller', { kind: 'in', at: at('19:00') })
    expect(names()).toEqual(['Aebi', 'Frey', 'Keller'])
  })

  it('a list from the server keeps the writes that are still on their way', async () => {
    const { server, store, row } = appell([person('Aebi'), person('Frey')])
    store.act('Aebi', { kind: 'in', at: at('19:00') })
    // Another device checked Frey in; the list was read before our write landed.
    store.setList([person('Aebi'), person('Frey', [{ checked_in_at: at('18:55'), checked_out_at: null }])])
    expect(row('Aebi').checked_in).toBe(true)
    expect(row('Frey').checked_in).toBe(true)
    await server.answer()
    expect(row('Aebi').checked_in_at).toBe(START)
  })
})
