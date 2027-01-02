import { describe, expect, it, vi } from 'vitest'
import type { ApiAttendanceRecord, ApiAttendanceTimes, ApiCheckInResponse, ApiPersonnelListItem } from '@/lib/api-client'
import { ApiError } from '@/lib/api/types'
import { AppellStore, neverHere, type AppellApi } from './appell-store'
import { recordOf, withRecord, withStints } from './attendance-times'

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
 * A server the test answers by hand: every call waits until `answer()`, `lose()` or `fail()` lets
 * it go. It keeps its own record with its own clock (`setNow`) and guards every write like the
 * real one: a write whose `expected` is not the WHOLE record – stints and plan – is refused.
 * `lose()` writes and then loses the answer. Two stores on one server are two operators.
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
  const same = (expected: ApiAttendanceRecord | undefined, id: string) => !expected || JSON.stringify(expected) === JSON.stringify(recordOf(rowOf(id)))
  const guard = (id: string, expected: ApiAttendanceRecord | undefined) => {
    if (!same(expected, id)) throw new ApiError('changed', 409, true, 'attendance_changed')
  }
  const write = (id: string, next: Partial<ApiAttendanceRecord>): ApiCheckInResponse => {
    const row = withRecord(rowOf(id), { ...recordOf(rowOf(id)), ...next })
    record.set(id, row)
    return { ...row, changed: true }
  }
  const close = (stints: ApiAttendanceTimes[]) => stints.map((stint) => ({ ...stint, checked_out_at: stint.checked_out_at ?? serverNow }))
  const stintsOf = (id: string) => recordOf(rowOf(id)).stints

  const api: AppellApi = {
    checkInPersonnelForEvent: (id, _event, options) =>
      call(`in ${id}`, () => {
        guard(id, options?.expected)
        const stints = stintsOf(id)
        const first = stints.length === 0
        // A return leaves the old plan behind.
        const plan = first ? {} : { planned_from: null, planned_until: null }
        return write(id, { ...plan, stints: [...stints, { checked_in_at: options?.fromStart && first ? START : serverNow, checked_out_at: null }] })
      }),
    checkOutPersonnelForEvent: (id, _event, options) =>
      call(`out ${id}`, () => {
        guard(id, options?.expected)
        if (options?.onlyIfFree && rowOf(id).is_assigned) throw new ApiError('bound', 409, true, 'person_still_assigned')
        return write(id, { stints: close(stintsOf(id)) })
      }),
    correctAttendanceTimes: (id, _event, { expected, ...next }) =>
      call(`record ${id}`, () => {
        guard(id, expected)
        return write(id, next)
      }),
    correctAttendanceTimesOfMany: (_event, many) =>
      call(`records ${many.map((one) => one.personnel_id).join('+')}`, () => {
        const written: ApiCheckInResponse[] = []
        const skipped: string[] = []
        for (const { personnel_id, expected, ...next } of many) {
          if (same(expected, personnel_id)) written.push(write(personnel_id, next))
          else skipped.push(personnel_id)
        }
        return { written, skipped }
      }),
    checkOutAllPersonnel: () =>
      call('out-all', () => [...record.values()].filter((row) => row.checked_in).map((row) => write(row.id, { stints: close(stintsOf(row.id)) }))),
    createPersonnel: (data) =>
      call(`guest ${data.name}`, () => {
        record.set(data.name, person(data.name, [{ checked_in_at: serverNow, checked_out_at: null }]))
        return { ...rowOf(data.name), role_sort_order: 0, divera_linked: false, created_at: serverNow, updated_at: serverNow }
      }),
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
  const onPartial = vi.fn()
  const reload = vi.fn(() => store.setList(server.list()))
  const store = new AppellStore('ev-1', START, server.api, 'tab-test')
  store.hooks = { onRefused, onUnsaved, onPartial, reload }
  store.setList(server.list())
  const row = (id: string) => {
    const found = store.row(id)
    if (!found) throw new Error(`no row ${id}`)
    return found
  }
  /** An edit that opens now: on the row as this page shows it. */
  const act = (id: string, op: Parameters<AppellStore['act']>[1]) => store.act(row(id), op)
  return { store, row, act, onRefused, onUnsaved, onPartial, reload }
}

function appell(people: ApiPersonnelListItem[]) {
  const server = fakeServer(people)
  return { server, ...operator(server) }
}

const OPEN = [{ checked_in_at: START, checked_out_at: null }]
const GONE = [{ checked_in_at: START, checked_out_at: at('18:10') }]
const tick = (clock: string) => ({ kind: 'in', at: at(clock), fromStart: true }) as const
const leave = (clock: string) => ({ kind: 'out', at: at(clock), onlyIfFree: true }) as const
const named = (...ids: string[]) => ids.map((id) => expect.objectContaining({ id }))

describe('the Appell on this device', () => {
  it('the first tick of a person shows at once, from the Ereignisbeginn, and is one guarded request', async () => {
    const { server, store, row, act } = appell([person('Aebi'), person('Frey')])
    expect(act('Aebi', tick('19:00'))).toBe(true)

    // Nothing has answered yet: the row is ticked, from the Ereignisbeginn, and says it saves.
    expect(server.waiting()).toEqual(['in Aebi'])
    expect(row('Aebi')).toMatchObject({ checked_in: true, checked_in_at: START })
    expect([...store.getSnapshot().busy]).toEqual(['Aebi'])

    await server.answer()
    expect(store.getSnapshot().busy.size).toBe(0)
    expect(server.calls).toEqual(['in Aebi'])
    expect(server.stintsOf('Aebi')).toEqual(OPEN)
  })

  it('a return starts at the clock, not at the Ereignisbeginn – on the row and on the server', async () => {
    const { server, row, act } = appell([person('Aebi', GONE)])
    act('Aebi', tick('19:00'))
    expect(row('Aebi').checked_in_at).toBe(at('19:00'))
    await server.answer()
    expect(server.stintsOf('Aebi')).toEqual([...GONE, { checked_in_at: at('19:00'), checked_out_at: null }])
  })

  it('only the tapped person gets a new row: everybody else keeps theirs', async () => {
    const { server, row, act } = appell([person('Aebi'), person('Frey'), person('Keller')])
    const before = [row('Frey'), row('Keller')]
    act('Aebi', tick('19:00'))
    await server.answer()
    expect(row('Frey')).toBe(before[0])
    expect(row('Keller')).toBe(before[1])
  })

  it('an edit during a pending tick is not taken and not sent – the surface keeps it open', async () => {
    const { server, store, row, act } = appell([person('Aebi'), person('Frey')])
    act('Aebi', tick('19:00'))
    expect(act('Aebi', { kind: 'set', stints: [{ checked_in_at: at('18:00'), checked_out_at: null }] })).toBe(false)
    expect(act('Frey', tick('19:01'))).toBe(true)
    expect(server.waiting()).toEqual(['in Aebi', 'in Frey'])
    expect(row('Aebi').checked_in_at).toBe(START)
    // Nothing is taken back while something is on its way.
    expect(store.getSnapshot().canUndo).toBe(false)

    await server.answer()
    await server.answer()
    expect(server.calls).toEqual(['in Aebi', 'in Frey'])
    expect(act('Aebi', leave('19:02'))).toBe(true)
  })

  it('two operators, a time against a tick: the second writes nothing and sees the first one’s record', async () => {
    const server = fakeServer([person('Aebi', OPEN)])
    const first = operator(server)
    const second = operator(server)

    const corrected = [{ checked_in_at: at('18:00'), checked_out_at: null }]
    first.act('Aebi', { kind: 'set', stints: corrected })
    await server.answer()
    second.act('Aebi', leave('19:00'))
    await server.answer()

    expect(server.stintsOf('Aebi')).toEqual(corrected)
    expect(second.onRefused).toHaveBeenCalledWith(named('Aebi'), 'changed')
    expect(second.row('Aebi')).toMatchObject({ checked_in: true, checked_in_at: at('18:00') })
    expect(second.store.getSnapshot()).toMatchObject({ canUndo: false })

    // The first takes its step back after the second changed the person: refused, the step is gone.
    second.act('Aebi', leave('19:05'))
    await server.answer()
    first.store.undo()
    await server.answer()
    expect(server.rowOf('Aebi').checked_in).toBe(false)
    expect(first.onPartial).toHaveBeenCalledWith([], named('Aebi'))
    expect(first.store.getSnapshot()).toMatchObject({ canUndo: false, canRedo: false })
    expect(first.row('Aebi').checked_in).toBe(false)
  })

  it('two operators, a plan change against a tick: the tick on the record without the plan is refused', async () => {
    const server = fakeServer([person('Aebi', OPEN)])
    const first = operator(server)
    const second = operator(server)

    first.act('Aebi', { kind: 'set', planned_until: at('22:00') })
    await server.answer()
    second.act('Aebi', leave('19:00'))
    await server.answer()

    expect(server.rowOf('Aebi')).toMatchObject({ checked_in: true, planned_until: at('22:00') })
    expect(second.onRefused).toHaveBeenCalledWith(named('Aebi'), 'changed')
    expect(second.row('Aebi').planned_until).toBe(at('22:00'))
  })

  it('two operators, a plan change against a return: the return does not clear a plan its operator never saw', async () => {
    const server = fakeServer([person('Aebi', GONE)])
    const first = operator(server)
    const second = operator(server)

    first.act('Aebi', { kind: 'set', planned_from: at('21:00') })
    await server.answer()
    second.act('Aebi', tick('19:00'))
    await server.answer()
    expect(server.rowOf('Aebi')).toMatchObject({ checked_in: false, planned_from: at('21:00') })
    expect(second.onRefused).toHaveBeenCalledWith(named('Aebi'), 'changed')

    // Seen with the plan, the return lands and clears it – and its undo brings the plan back.
    second.act('Aebi', tick('19:01'))
    await server.answer()
    expect(server.rowOf('Aebi')).toMatchObject({ checked_in: true, planned_from: null })
    second.store.undo()
    await server.answer()
    expect(server.rowOf('Aebi')).toMatchObject({ checked_in: false, planned_from: at('21:00') })
    expect(server.stintsOf('Aebi')).toEqual(GONE)
  })

  it('a draft made on an older record writes nothing over a newer arrival', async () => {
    // The question «noch zugewiesen – trotzdem auschecken?» opened on Aebi as gone since 18:10.
    const server = fakeServer([person('Aebi', GONE)])
    const page = operator(server)
    const seen = page.row('Aebi')
    const other = operator(server)
    other.act('Aebi', tick('19:00'))
    await server.answer()
    page.store.setList(server.list())

    // Confirmed now: the draft goes out with the record the question showed, not the latest row.
    expect(page.store.act(seen, { kind: 'set', stints: [{ checked_in_at: START, checked_out_at: at('18:30') }] })).toBe(true)
    await server.answer()
    expect(server.stintsOf('Aebi')).toEqual([...GONE, { checked_in_at: at('19:00'), checked_out_at: null }])
    expect(page.onRefused).toHaveBeenCalledWith(named('Aebi'), 'changed')
    expect(page.row('Aebi').checked_in).toBe(true)
  })

  it('a delayed answer does not replace a newer list: the list is read again and no step is kept', async () => {
    const { server, store, row, act, reload } = appell([person('Aebi', OPEN)])
    let land: (answer: ApiCheckInResponse) => void = () => {}
    vi.spyOn(server.api, 'correctAttendanceTimes').mockReturnValueOnce(new Promise((resolve) => (land = resolve)))
    act('Aebi', { kind: 'set', planned_until: at('22:00') })

    // The write landed on the server. Then another device sent Aebi home, and the push for it
    // brought the newer list – before the answer to our own write came back.
    const ours = { ...server.rowOf('Aebi'), planned_until: at('22:00') }
    const newer = withStints(ours, [{ checked_in_at: START, checked_out_at: at('19:05') }])
    store.setList([newer])
    reload.mockImplementation(() => store.setList([newer]))
    land({ ...ours, changed: true })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(row('Aebi')).toMatchObject({ checked_in: false, checked_out_at: at('19:05'), planned_until: at('22:00') })
    expect(reload).toHaveBeenCalledTimes(1)
    expect(store.getSnapshot()).toMatchObject({ canUndo: false, busy: new Set() })
  })

  it('a list about somebody else leaves a write on its way alone: its answer and its step stay, with one read after it', async () => {
    const { server, store, row, act, reload } = appell([person('Anna', OPEN), person('Bruno', OPEN)])
    reload.mockImplementation(() => {})
    act('Anna', { kind: 'set', planned_until: at('22:00') })
    // Another desk sent Bruno home; the list for it shows Anna as this edit saw her.
    store.setList([person('Anna', OPEN), person('Bruno', GONE)])
    await server.answer()

    expect(row('Anna').planned_until).toBe(at('22:00'))
    expect(row('Bruno').checked_in).toBe(false)
    // Anna as the edit saw her may be an old list: one read after the write, and the step stays.
    expect(reload).toHaveBeenCalledTimes(1)
    expect(store.getSnapshot().canUndo).toBe(true)
  })

  it('a list that shows the person as the edit saw them is no proof: the read after the write shows a change back', async () => {
    const { server, store, row, act, reload } = appell([person('Anna', OPEN)])
    act('Anna', { kind: 'set', planned_until: at('22:00') })
    // The write landed; another desk cleared the plan; the list for that comes before the answer.
    reload.mockImplementation(() => store.setList([person('Anna', OPEN)]))
    store.setList([person('Anna', OPEN)])
    await server.answer()

    expect(reload).toHaveBeenCalledTimes(1)
    expect(row('Anna').planned_until).toBeNull()
  })

  it('a list that shows the record the write makes leaves it alone too', async () => {
    const { server, store, act, reload } = appell([person('Anna', OPEN)])
    act('Anna', { kind: 'set', planned_until: at('22:00') })
    store.setList([{ ...person('Anna', OPEN), planned_until: at('22:00') }])
    await server.answer()
    expect(reload).not.toHaveBeenCalled()
    expect(store.getSnapshot().canUndo).toBe(true)
  })

  it('a guest on its way counts as a write on its way: the store has not settled before the answer', async () => {
    const { server, store } = appell([person('Anna', OPEN)])
    void store.addGuest('Gast Muster')
    expect(store.inFlight).toBe(1)
    const settled = vi.fn()
    void store.settled().then(settled)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(settled).not.toHaveBeenCalled()

    await server.answer()
    expect(settled).toHaveBeenCalled()
    expect(store.inFlight).toBe(0)
  })

  it('an answer that changed nothing leaves no step', async () => {
    const { server, store, act } = appell([person('Aebi', OPEN)])
    vi.spyOn(server.api, 'checkOutPersonnelForEvent').mockResolvedValueOnce({ ...server.rowOf('Aebi'), changed: false })
    act('Aebi', leave('19:00'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(store.getSnapshot()).toMatchObject({ canUndo: false })
    expect(store.getSnapshot().busy.size).toBe(0)
  })

  it('«Bis» while the person is here: the running stretch ends at that time, and ↶ opens it again', async () => {
    const { server, store, row, act } = appell([person('Aebi', OPEN)])
    const closed = [{ checked_in_at: START, checked_out_at: at('18:40') }]
    act('Aebi', { kind: 'set', stints: closed })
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
    const { server, store, act } = appell([person('Aebi', OPEN), person('Frey')])
    server.setNow('19:07')
    // The device says 19:00; the server stamps 19:07.
    act('Aebi', leave('19:00'))
    await server.answer()
    store.undo()
    await server.answer()
    store.redo()
    await server.answer()
    expect(server.stintsOf('Aebi')).toEqual([{ checked_in_at: START, checked_out_at: at('19:07') }])

    store.undo()
    await server.answer()
    act('Frey', tick('19:08'))
    await server.answer()
    expect(store.getSnapshot()).toMatchObject({ canUndo: true, canRedo: false })
  })

  it('a refused write is put back and said, and the earlier steps stay', async () => {
    const { server, store, row, act, onRefused } = appell([person('Aebi'), { ...person('Frey', OPEN), is_assigned: true }])
    act('Aebi', tick('19:00'))
    await server.answer()
    act('Frey', leave('19:00'))
    await server.answer()

    expect(row('Frey').checked_in).toBe(true)
    expect(onRefused).toHaveBeenCalledWith(named('Frey'), expect.objectContaining({ code: 'person_still_assigned' }))
    expect(store.getSnapshot()).toMatchObject({ canUndo: true, unsaved: new Set() })
  })

  it('no answer is not saved: the row goes back and says so, nothing is sent again, the list is read', async () => {
    const { server, store, row, act, onUnsaved, reload } = appell([person('Aebi')])
    act('Aebi', tick('19:00'))
    await server.fail(new TypeError('Failed to fetch'))

    expect(row('Aebi').checked_in).toBe(false)
    expect([...store.getSnapshot().unsaved]).toEqual(['Aebi'])
    expect(onUnsaved).toHaveBeenCalledWith(named('Aebi'))
    expect(reload).toHaveBeenCalledTimes(1)
    expect(server.waiting()).toEqual([])
    expect(store.getSnapshot().canUndo).toBe(false)

    // The operator makes the edit again: a new write on the row as it is shown now.
    act('Aebi', tick('19:01'))
    expect(store.getSnapshot().unsaved.size).toBe(0)
    await server.answer()
    expect(server.stintsOf('Aebi')).toEqual(OPEN)
  })

  it('a write that landed without its answer: the read shows it, it is not «nicht gespeichert», and there is no step', async () => {
    const { server, store, row, act } = appell([person('Aebi', OPEN)])
    server.setNow('19:07')
    act('Aebi', leave('19:00'))
    await server.lose()

    expect(row('Aebi')).toMatchObject({ checked_in: false, checked_out_at: at('19:07') })
    expect(store.getSnapshot()).toMatchObject({ unsaved: new Set(), canUndo: false })
    expect(server.calls).toEqual(['out Aebi'])
  })

  it('an undo without an answer leaves the history: the read decides what is shown', async () => {
    const { server, store, row, act, onUnsaved } = appell([person('Aebi')])
    act('Aebi', tick('19:00'))
    await server.answer()
    store.undo()
    await server.lose()
    expect(onUnsaved).toHaveBeenCalled()
    expect(row('Aebi').checked_in).toBe(false)
    expect(store.getSnapshot()).toMatchObject({ canUndo: false, canRedo: false })
  })

  it('«Alle auschecken» is one request; its undo is one request and says who was left alone', async () => {
    const { server, store, row, onPartial } = appell([person('Aebi', OPEN), person('Frey', OPEN), person('Keller')])
    server.setNow('19:07')
    store.checkOutAll(at('19:00'))
    expect(server.calls).toEqual(['out-all'])
    expect(row('Aebi').checked_in).toBe(false)
    await server.answer()
    expect(row('Aebi').checked_out_at).toBe(at('19:07'))

    // Somebody corrects Frey's departure after the sweep.
    const other = operator(server)
    other.act('Frey', { kind: 'set', stints: [{ checked_in_at: START, checked_out_at: at('18:30') }] })
    await server.answer()

    store.undo()
    expect(server.waiting()).toEqual(['records Aebi+Frey'])
    await server.answer()
    expect(server.rowOf('Aebi').checked_in).toBe(true)
    expect(server.stintsOf('Frey')).toEqual([{ checked_in_at: START, checked_out_at: at('18:30') }])
    expect(onPartial).toHaveBeenCalledWith(named('Aebi'), named('Frey'))
    expect(row('Frey').checked_out_at).toBe(at('18:30'))

    // The redo sends home again only who the undo brought back.
    store.redo()
    expect(server.waiting()).toEqual(['records Aebi'])
  })

  it('one «Von» for several people is one request and one step; who changed meanwhile is left alone and named', async () => {
    const { server, store, row, onPartial, reload } = appell([person('Aebi', OPEN), person('Frey', OPEN), person('Keller', OPEN)])
    const seen = ['Aebi', 'Frey', 'Keller'].map(row)
    // Somebody sends Frey home after this operator's field opened.
    const other = operator(server)
    other.act('Frey', leave('18:40'))
    await server.answer()

    const early = [{ checked_in_at: at('16:00'), checked_out_at: null }]
    expect(store.setMany(seen.map((person) => ({ seen: person, stints: early })))).toBe(true)
    expect(server.waiting()).toEqual(['records Aebi+Frey+Keller'])
    expect(row('Keller').checked_in_at).toBe(at('16:00'))
    // One write at a time: a second step is not taken.
    expect(store.setMany([{ seen: row('Aebi'), stints: OPEN }])).toBe(false)
    await server.answer()
    expect(server.stintsOf('Aebi')).toEqual(early)
    expect(server.rowOf('Frey').checked_in).toBe(false)
    expect(onPartial).toHaveBeenCalledWith(named('Aebi', 'Keller'), named('Frey'))
    expect(reload).toHaveBeenCalled()
    expect(row('Frey').checked_in_at).toBe(START)

    // ↶ takes the two back in one request, ↷ sets them again.
    store.undo()
    expect(server.waiting()).toEqual(['records Aebi+Keller'])
    await server.answer()
    expect(server.stintsOf('Keller')).toEqual(OPEN)
    expect(store.getSnapshot().canUndo).toBe(false)
    store.redo()
    expect(server.waiting()).toEqual(['records Aebi+Keller'])
    await server.answer()
    expect(server.stintsOf('Aebi')).toEqual(early)
  })

  it('a step for several names who was left alone also when the list does not show them any more', async () => {
    const { server, store, row, onPartial } = appell([person('Aebi', OPEN), person('Frey', OPEN)])
    const seen = ['Aebi', 'Frey'].map(row)
    const other = operator(server)
    other.act('Frey', leave('18:40'))
    await server.answer()
    // Frey left the roster of this page meanwhile.
    store.setList(server.list().filter((one) => one.id !== 'Frey'))

    store.setMany(seen.map((person) => ({ seen: person, stints: [{ checked_in_at: at('16:00'), checked_out_at: null }] })))
    await server.answer()
    expect(onPartial).toHaveBeenCalledWith(named('Aebi'), named('Frey'))
  })

  it('a step for several waits for a guest who is on the way', async () => {
    const { server, store, row } = appell([person('Aebi', OPEN)])
    void store.addGuest('Gast')
    expect(store.setMany([{ seen: row('Aebi'), stints: [{ checked_in_at: at('16:00'), checked_out_at: null }] }])).toBe(false)
    expect(server.waiting()).toEqual(['guest Gast'])
  })

  it('«Alle auschecken» takes its step from the server’s rows: somebody this list did not have is in it', async () => {
    const server = fakeServer([person('Aebi', OPEN), person('Neu', OPEN)])
    const page = operator(server)
    // This page's list is older: it does not know Neu.
    page.store.setList([server.rowOf('Aebi')])
    page.store.checkOutAll(at('19:00'))
    await server.answer()
    expect(page.row('Neu').checked_in).toBe(false)
    expect(page.reload).toHaveBeenCalled()

    page.store.undo()
    expect(server.waiting()).toEqual(['records Aebi+Neu'])
    await server.answer()
    expect(server.rowOf('Neu').checked_in).toBe(true)
  })

  it('«Alle auschecken» with as many rows back, but of other people: the list is read again', async () => {
    const server = fakeServer([person('Aebi', GONE), person('Neu', OPEN)])
    const page = operator(server)
    // The list still shows Aebi present and does not know Neu: one present here, one swept there.
    page.store.setList([person('Aebi', OPEN)])
    page.reload.mockClear()
    page.store.checkOutAll(at('19:00'))
    await server.answer()
    expect(page.reload).toHaveBeenCalledTimes(1)
    expect(page.row('Aebi').checked_out_at).toBe(at('18:10'))
  })

  it('«Alle auschecken» without an answer changes nothing here and leaves no step', async () => {
    const { server, store, row, onUnsaved } = appell([person('Aebi', OPEN)])
    store.checkOutAll(at('19:00'))
    await server.fail(new TypeError('Failed to fetch'))
    expect(row('Aebi').checked_in).toBe(true)
    expect(onUnsaved).toHaveBeenCalledWith(named('Aebi'))
    expect(store.getSnapshot().canUndo).toBe(false)
  })

  it('a guest is one request: created, checked in at the clock, in the list, and one step', async () => {
    const { server, store, row, onRefused } = appell([person('Aebi')])
    const added = store.addGuest('Gast')
    expect(server.waiting()).toEqual(['guest Gast'])
    await server.answer()
    expect(await added).toBe(true)
    expect(row('Gast')).toMatchObject({ checked_in: true, checked_in_at: at('19:00') })
    expect(store.getSnapshot().rows.map((one) => one.name)).toEqual(['Aebi', 'Gast'])
    expect(store.getSnapshot().canUndo).toBe(true)

    // A refused guest is said, and the form hears «not done».
    const again = store.addGuest('Doppelt')
    await server.fail(new ApiError('Name vergeben', 409, true))
    expect(await again).toBe(false)
    expect(onRefused).toHaveBeenCalledWith([], expect.objectContaining({ status: 409 }))
  })

  it('a name from Divera the list does not show is one check-in, and its answer is the row', async () => {
    const server = fakeServer([person('Aebi'), person('Fern')])
    const page = operator(server)
    page.store.setList([server.rowOf('Aebi')])
    page.store.act(neverHere('Fern'), tick('19:00'))
    await server.answer()
    expect(server.calls).toEqual(['in Fern'])
    expect(page.row('Fern')).toMatchObject({ name: 'Fern', checked_in: true })
  })

  it('a closed store sends nothing: no tick, no guest, no Divera check-in, no undo', async () => {
    const { server, store, act } = appell([person('Aebi')])
    act('Aebi', tick('19:00'))
    await server.answer()
    store.closed = true

    expect(act('Aebi', leave('19:01'))).toBe(false)
    expect(await store.addGuest('Gast')).toBe(false)
    expect(store.act(neverHere('Fern'), tick('19:02'))).toBe(false)
    store.undo()
    store.checkOutAll(at('19:03'))
    expect(server.calls).toEqual(['in Aebi'])
  })

  it('reads alphabetically, and a tick moves nobody', () => {
    const { store, act } = appell([person('Frey'), person('Aebi'), person('Keller')])
    const names = () => store.getSnapshot().rows.map((row) => row.name)
    expect(names()).toEqual(['Aebi', 'Frey', 'Keller'])
    act('Keller', tick('19:00'))
    expect(names()).toEqual(['Aebi', 'Frey', 'Keller'])
  })
})
