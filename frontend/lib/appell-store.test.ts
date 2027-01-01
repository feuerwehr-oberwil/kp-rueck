import { describe, expect, it, vi } from 'vitest'
import type { ApiAttendancePlan, ApiAttendanceTimes, ApiCheckInResponse, ApiPersonnelListItem } from '@/lib/api-client'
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
 * It keeps its own record with its own clock (`setNow`) and guards every write like the real
 * one: a write whose `expected` is not the record is refused. `lose()` writes and then loses the
 * answer. Two stores on one server are two operators.
 */
function fakeServer(people: ApiPersonnelListItem[]) {
  const record = new Map(people.map((row) => [row.id, row]))
  const waiting: { name: string; settle: (how: 'answer' | 'lose' | { error: unknown }) => void }[] = []
  const calls: string[] = []
  let serverNow = at('19:00')

  const call = <T>(name: string, apply: () => T): Promise<T> => {
    calls.push(name)
    return new Promise<T>((resolve, reject) => {
      waiting.push({
        name,
        settle: (how) => {
          try {
            if (how !== 'answer' && how !== 'lose') throw how.error
            const answer = apply()
            if (how === 'lose') throw new TypeError('Failed to fetch')
            resolve(answer)
          } catch (error) {
            reject(error)
          }
        },
      })
    })
  }
  const rowOf = (id: string) => record.get(id) ?? person(id)
  const stintsOf = (id: string) => attendanceTimes(rowOf(id))
  const changed = () => new ApiError('changed', 409, true, 'attendance_changed')
  const guard = (id: string, expected: ApiAttendanceTimes[] | undefined) => {
    if (expected && JSON.stringify(expected) !== JSON.stringify(stintsOf(id))) throw changed()
  }
  const write = (id: string, stints: ApiAttendanceTimes[]): ApiCheckInResponse => {
    const row = withStints(rowOf(id), stints)
    record.set(id, row)
    return { ...row, changed: true }
  }
  const close = (stints: ApiAttendanceTimes[]) => stints.map((stint) => ({ ...stint, checked_out_at: stint.checked_out_at ?? serverNow }))

  const api: AppellApi = {
    checkInPersonnelForEvent: (id, _event, options) =>
      call(`in ${id}`, () => {
        guard(id, options?.expected)
        const stints = stintsOf(id)
        return write(id, [...stints, { checked_in_at: options?.fromStart && stints.length === 0 ? START : serverNow, checked_out_at: null }])
      }),
    checkOutPersonnelForEvent: (id, _event, options) =>
      call(`out ${id}`, () => {
        guard(id, options?.expected)
        if (options?.onlyIfFree && rowOf(id).is_assigned) throw new ApiError('bound', 409, true, 'person_still_assigned')
        return write(id, close(stintsOf(id)))
      }),
    correctAttendanceTimes: (id, _event, { expected, stints }) =>
      call(`times ${id}`, () => {
        guard(id, expected)
        return write(id, stints)
      }),
    correctAttendanceTimesOfMany: (_event, many) =>
      call(`times-of ${many.map((one) => one.personnel_id).join('+')}`, () => {
        const written: ApiCheckInResponse[] = []
        const skipped: string[] = []
        for (const one of many) {
          if (JSON.stringify(one.expected) === JSON.stringify(stintsOf(one.personnel_id))) written.push(write(one.personnel_id, one.stints))
          else skipped.push(one.personnel_id)
        }
        return { written, skipped }
      }),
    setAttendancePlan: (id, _door, { expected, ...plan }: ApiAttendancePlan & { expected?: Required<ApiAttendancePlan> }) =>
      call(`plan ${id}`, () => {
        const row = rowOf(id)
        if (expected && (expected.planned_from !== (row.planned_from ?? null) || expected.planned_until !== (row.planned_until ?? null))) throw changed()
        const next = { ...row, ...plan }
        record.set(id, next)
        return next
      }),
    checkOutAllPersonnel: () =>
      call('out-all', () => [...record.values()].filter((row) => row.checked_in).map((row) => write(row.id, close(stintsOf(row.id))))),
  }

  const settle = async (how: 'answer' | 'lose' | { error: unknown }) => {
    const next = waiting.shift()
    if (!next) throw new Error('no call is waiting')
    next.settle(how)
    // The store's continuation after the answer.
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  return {
    api,
    calls,
    stintsOf,
    rowOf,
    list: () => [...record.values()],
    answer: () => settle('answer'),
    lose: () => settle('lose'),
    fail: (error: unknown) => settle({ error }),
    waiting: () => waiting.map((entry) => entry.name),
    setNow: (clock: string) => {
      serverNow = at(clock)
    },
  }
}

/** One operator's page on `server`. Its `reload` reads the server's list, as the page does. */
function operator(server: ReturnType<typeof fakeServer>) {
  const onRefused = vi.fn()
  const onUnsaved = vi.fn()
  const store = new AppellStore('ev-1', START, server.api, 'tab-test')
  store.hooks = { onRefused, onUnsaved, reload: () => store.setList(server.list()) }
  store.setList(server.list())
  const row = (id: string) => {
    const found = store.row(id)
    if (!found) throw new Error(`no row ${id}`)
    return found
  }
  return { store, row, onRefused, onUnsaved }
}

function appell(people: ApiPersonnelListItem[]) {
  const server = fakeServer(people)
  return { server, ...operator(server) }
}

const OPEN = [{ checked_in_at: START, checked_out_at: null }]
const tick = (clock: string) => ({ kind: 'in', at: at(clock), fromStart: true }) as const
const leave = (clock: string) => ({ kind: 'out', at: at(clock), onlyIfFree: true }) as const

describe('the Appell on this device', () => {
  it('the first tick of a person shows at once, from the Ereignisbeginn, and is one guarded request', async () => {
    const { server, store, row } = appell([person('Aebi'), person('Frey')])
    expect(store.act('Aebi', tick('19:00'))).toBe(true)

    // Nothing has answered yet: the row is ticked, from the Ereignisbeginn.
    expect(server.waiting()).toEqual(['in Aebi'])
    expect(row('Aebi').checked_in).toBe(true)
    expect(row('Aebi').checked_in_at).toBe(START)
    expect(store.getSnapshot().saving).toBe(1)

    await server.answer()
    expect(store.getSnapshot().saving).toBe(0)
    expect(server.calls).toEqual(['in Aebi'])
    expect(server.stintsOf('Aebi')).toEqual(OPEN)
  })

  it('a return starts at the clock, not at the Ereignisbeginn – on the row and on the server', async () => {
    const { server, store, row } = appell([person('Aebi', [{ checked_in_at: START, checked_out_at: at('18:10') }])])
    store.act('Aebi', tick('19:00'))
    expect(row('Aebi').checked_in_at).toBe(at('19:00'))
    await server.answer()
    expect(server.stintsOf('Aebi')).toEqual([
      { checked_in_at: START, checked_out_at: at('18:10') },
      { checked_in_at: at('19:00'), checked_out_at: null },
    ])
  })

  it('a guest who is added now arrives at the clock', () => {
    const { store, row } = appell([person('Gast')])
    store.act('Gast', { kind: 'in', at: at('19:00'), fromStart: false })
    expect(row('Gast').checked_in_at).toBe(at('19:00'))
  })

  it('only the tapped person gets a new row: everybody else keeps theirs', async () => {
    const { server, store, row } = appell([person('Aebi'), person('Frey'), person('Keller')])
    const before = [row('Frey'), row('Keller')]
    store.act('Aebi', tick('19:00'))
    await server.answer()
    expect(row('Frey')).toBe(before[0])
    expect(row('Keller')).toBe(before[1])
  })

  it('while a person’s write is on its way, another action on that person is not taken', async () => {
    const { server, store, row } = appell([person('Aebi'), person('Frey')])
    store.act('Aebi', tick('19:00'))
    expect(store.act('Aebi', leave('19:01'))).toBe(false)
    expect(store.act('Frey', tick('19:01'))).toBe(true)
    expect(server.waiting()).toEqual(['in Aebi', 'in Frey'])
    expect(row('Aebi').checked_in).toBe(true)
    // Nothing is taken back while something is on its way.
    expect(store.getSnapshot().canUndo).toBe(false)

    await server.answer()
    await server.answer()
    expect(server.calls).toEqual(['in Aebi', 'in Frey'])
    expect(store.act('Aebi', leave('19:02'))).toBe(true)
  })

  it('two operators on one person: the second writes nothing and sees the first one’s record', async () => {
    const server = fakeServer([person('Aebi', OPEN)])
    const first = operator(server)
    const second = operator(server)

    // The first corrects the arrival; the second still shows the old one and sends Aebi home.
    const corrected = [{ checked_in_at: at('18:00'), checked_out_at: null }]
    first.store.act('Aebi', { kind: 'stints', stints: corrected })
    await server.answer()
    second.store.act('Aebi', leave('19:00'))
    expect(second.row('Aebi').checked_in).toBe(false)
    await server.answer()

    expect(server.stintsOf('Aebi')).toEqual(corrected)
    expect(second.onRefused).toHaveBeenCalledWith([expect.objectContaining({ id: 'Aebi' })], 'changed')
    expect(second.row('Aebi')).toMatchObject({ checked_in: true, checked_in_at: at('18:00') })
    expect(second.store.getSnapshot()).toMatchObject({ canUndo: false, saving: 0 })

    // The first takes its step back after the second changed the person: refused, and the step is gone.
    second.store.act('Aebi', leave('19:05'))
    await server.answer()
    first.store.undo()
    await server.answer()
    expect(server.rowOf('Aebi').checked_in).toBe(false)
    expect(first.onRefused).toHaveBeenCalledWith([expect.objectContaining({ id: 'Aebi' })], 'changed')
    expect(first.store.getSnapshot()).toMatchObject({ canUndo: false, canRedo: false })
    expect(first.row('Aebi').checked_in).toBe(false)
  })

  it('somebody the link checked in first: the tick is refused and leaves no step to take back', async () => {
    const { server, store, row, onRefused } = appell([person('Aebi')])
    const other = operator(server)
    other.store.act('Aebi', { kind: 'in', at: at('18:50'), fromStart: false })
    await server.answer()

    store.act('Aebi', tick('19:00'))
    await server.answer()
    expect(onRefused).toHaveBeenCalledWith([expect.objectContaining({ id: 'Aebi' })], 'changed')
    expect(row('Aebi').checked_in_at).toBe(at('19:00'))
    expect(store.getSnapshot().canUndo).toBe(false)
  })

  it('an answer that changed nothing leaves no step', async () => {
    const { server, store } = appell([person('Aebi', OPEN)])
    vi.spyOn(server.api, 'checkOutPersonnelForEvent').mockResolvedValueOnce({ ...server.rowOf('Aebi'), changed: false })
    store.act('Aebi', leave('19:00'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(store.getSnapshot()).toMatchObject({ saving: 0, canUndo: false })
  })

  it('«Bis» while the person is here: the running stretch ends at that time, and ↶ opens it again', async () => {
    const { server, store, row } = appell([person('Aebi', OPEN)])
    const closed = [{ checked_in_at: START, checked_out_at: at('18:40') }]
    store.act('Aebi', { kind: 'stints', stints: closed })
    expect(row('Aebi')).toMatchObject({ checked_in: false, checked_out_at: at('18:40') })
    await server.answer()
    expect(server.stintsOf('Aebi')).toEqual(closed)

    store.undo()
    expect(row('Aebi').checked_in).toBe(true)
    await server.answer()
    expect(server.stintsOf('Aebi')).toEqual(OPEN)
    expect(store.getSnapshot()).toMatchObject({ canUndo: false, canRedo: true })

    store.redo()
    await server.answer()
    expect(server.stintsOf('Aebi')).toEqual(closed)
    expect(store.getSnapshot()).toMatchObject({ canUndo: true, canRedo: false })
  })

  it('↶ writes the server’s times back, not this device’s guess, and a new step ends ↷', async () => {
    const { server, store } = appell([person('Aebi', OPEN), person('Frey')])
    server.setNow('19:07')
    // The device says 19:00; the server stamps 19:07.
    store.act('Aebi', leave('19:00'))
    await server.answer()
    store.undo()
    await server.answer()
    store.redo()
    await server.answer()
    expect(server.stintsOf('Aebi')).toEqual([{ checked_in_at: START, checked_out_at: at('19:07') }])

    store.undo()
    await server.answer()
    store.act('Frey', tick('19:08'))
    await server.answer()
    expect(store.getSnapshot()).toMatchObject({ canUndo: true, canRedo: false })
  })

  it('↶ of a «geht um» puts back the plan only, and of a time the stints only', async () => {
    const { server, store } = appell([person('Aebi', OPEN)])
    store.act('Aebi', { kind: 'stints', stints: [{ checked_in_at: at('18:00'), checked_out_at: null }] })
    await server.answer()
    store.act('Aebi', { kind: 'plan', plan: { planned_until: at('22:00') } })
    await server.answer()

    store.undo()
    expect(server.waiting()).toEqual(['plan Aebi'])
    await server.answer()
    expect(server.rowOf('Aebi')).toMatchObject({ planned_until: null, checked_in_at: at('18:00') })

    // Another device sets a «geht um» now: the undo of the time does not touch it.
    const other = operator(server)
    other.store.act('Aebi', { kind: 'plan', plan: { planned_until: at('23:00') } })
    await server.answer()
    store.undo()
    await server.answer()
    expect(server.rowOf('Aebi')).toMatchObject({ planned_until: at('23:00'), checked_in_at: START })
  })

  it('a refused write is put back and said, and the earlier steps stay', async () => {
    const { server, store, row, onRefused } = appell([person('Aebi'), { ...person('Frey', OPEN), is_assigned: true }])
    store.act('Aebi', tick('19:00'))
    await server.answer()
    store.act('Frey', leave('19:00'))
    await server.answer()

    expect(row('Frey').checked_in).toBe(true)
    expect(onRefused).toHaveBeenCalledWith([expect.objectContaining({ id: 'Frey' })], expect.objectContaining({ code: 'person_still_assigned' }))
    expect(store.getSnapshot()).toMatchObject({ saving: 0, canUndo: true, unsaved: new Set() })
  })

  it('no answer is not saved: the row goes back, says so, and the operator does it again', async () => {
    const { server, store, row, onRefused, onUnsaved } = appell([person('Aebi')])
    store.act('Aebi', tick('19:00'))
    await server.fail(new TypeError('Failed to fetch'))

    expect(row('Aebi').checked_in).toBe(false)
    expect([...store.getSnapshot().unsaved]).toEqual(['Aebi'])
    expect(onUnsaved).toHaveBeenCalledWith([expect.objectContaining({ id: 'Aebi' })])
    expect(onRefused).not.toHaveBeenCalled()
    // Nothing goes out by itself.
    expect(server.waiting()).toEqual([])
    expect(store.getSnapshot().canUndo).toBe(false)

    store.retry('Aebi')
    expect(server.waiting()).toEqual(['in Aebi'])
    await server.answer()
    expect(store.getSnapshot().unsaved.size).toBe(0)
    expect(server.stintsOf('Aebi')).toEqual(OPEN)
  })

  it('a write that landed without its answer: the list shows it, and nothing is sent twice', async () => {
    const { server, store, row } = appell([person('Aebi', OPEN)])
    server.setNow('19:07')
    store.act('Aebi', leave('19:00'))
    await server.lose()

    // `reload` read the list: the check-out is there, with the server's time.
    expect(row('Aebi')).toMatchObject({ checked_in: false, checked_out_at: at('19:07') })
    expect(store.getSnapshot().unsaved.size).toBe(0)
    store.retry('Aebi')
    expect(server.calls).toEqual(['out Aebi'])
  })

  it('«Alle auschecken» is one request; its undo is one request for the rows the server changed', async () => {
    const { server, store, row, onRefused } = appell([person('Aebi', OPEN), person('Frey', OPEN), person('Keller')])
    server.setNow('19:07')
    store.checkOutAll(at('19:00'))
    expect(server.calls).toEqual(['out-all'])
    expect(row('Aebi').checked_in).toBe(false)
    await server.answer()
    expect(row('Aebi').checked_out_at).toBe(at('19:07'))

    // Somebody corrects Frey's departure after the sweep.
    const other = operator(server)
    other.store.act('Frey', { kind: 'stints', stints: [{ checked_in_at: START, checked_out_at: at('18:30') }] })
    await server.answer()

    store.undo()
    expect(server.waiting()).toEqual(['times-of Aebi+Frey'])
    await server.answer()
    expect(server.rowOf('Aebi').checked_in).toBe(true)
    // Frey changed since: left alone, and named.
    expect(server.stintsOf('Frey')).toEqual([{ checked_in_at: START, checked_out_at: at('18:30') }])
    expect(onRefused).toHaveBeenCalledWith([expect.objectContaining({ id: 'Frey' })], 'changed')
    expect(row('Frey').checked_out_at).toBe(at('18:30'))

    // The redo sends home again only who the undo brought back.
    store.redo()
    expect(server.waiting()).toEqual(['times-of Aebi'])
  })

  it('«Alle auschecken» without an answer changes nothing here and leaves no step', async () => {
    const { server, store, row, onUnsaved } = appell([person('Aebi', OPEN)])
    store.checkOutAll(at('19:00'))
    await server.fail(new TypeError('Failed to fetch'))
    expect(row('Aebi').checked_in).toBe(true)
    expect(onUnsaved).toHaveBeenCalledWith([])
    expect(store.getSnapshot()).toMatchObject({ canUndo: false, saving: 0 })
  })

  it('an undo without an answer stays a step to take back', async () => {
    const { server, store, onUnsaved } = appell([person('Aebi')])
    store.act('Aebi', tick('19:00'))
    await server.answer()
    store.undo()
    await server.fail(new TypeError('Failed to fetch'))
    expect(onUnsaved).toHaveBeenCalled()
    expect(store.getSnapshot()).toMatchObject({ canUndo: true, canRedo: false })
  })

  it('reads alphabetically, and a tick moves nobody', () => {
    const { store } = appell([person('Frey'), person('Aebi'), person('Keller')])
    const names = () => store.getSnapshot().rows.map((row) => row.name)
    expect(names()).toEqual(['Aebi', 'Frey', 'Keller'])
    store.act('Keller', tick('19:00'))
    expect(names()).toEqual(['Aebi', 'Frey', 'Keller'])
  })

  it('a list that comes while a write is on its way keeps the tick on the row', async () => {
    const { server, store, row } = appell([person('Aebi'), person('Frey')])
    store.act('Aebi', tick('19:00'))
    // Another device checked Frey in; the list was read before our write landed.
    store.setList([person('Aebi'), person('Frey', [{ checked_in_at: at('18:55'), checked_out_at: null }])])
    expect(row('Aebi').checked_in).toBe(true)
    expect(row('Frey').checked_in).toBe(true)
    await server.answer()
    expect(row('Aebi').checked_in_at).toBe(START)
  })
})
