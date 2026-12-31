import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SetStateAction } from 'react'
import type { IncidentGroup } from '@/lib/types/groups'
import type { Material } from '../materials-context'
import type { Person } from '../personnel-context'
import type { BoardMutationContext } from './board-context'
import type { Operation } from './types'

const api = vi.hoisted(() => ({
  assignResource: vi.fn(),
  unassignResource: vi.fn(),
  deleteIncidentGroup: vi.fn(),
  reorderIncidentGroups: vi.fn(),
  addStopsToGroup: vi.fn(),
  removeStopFromGroup: vi.fn(),
}))
vi.mock('@/lib/api-client', () => ({ apiClient: api, ApiError: class extends Error { static isConflictError = () => false } }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), warning: vi.fn() } }))

import { toast } from 'sonner'
import { createGroupActions } from './group-actions'
import { createResourceActions } from './resource-actions'
import { makeOperation } from '@/test-utils/operation-fixtures'

const EVENT = '11111111-1111-4111-8111-111111111111'
const group = (id: string, stopIds: string[] = []) =>
  ({ id, name: id, position: 0, stopIds, assignments: [], progress: { total: stopIds.length, done: 0 } }) as unknown as IncidentGroup

/** The board's state and the actions over it; `fresh()` rebuilds them, as each render does. */
function board(init: { operations?: Operation[]; personnel?: Person[]; materials?: Material[]; groups?: IncidentGroup[] }) {
  const state = { operations: [], personnel: [], materials: [], groups: [], ...init } as Required<typeof init>
  const setter = <K extends keyof typeof state>(key: K) => (next: SetStateAction<(typeof state)[K]>) => {
    state[key] = typeof next === 'function' ? (next)(state[key]) : next
  }
  const reloadWhenSettled = vi.fn()
  const context = {
    isLoaded: true,
    selectedEvent: { id: EVENT },
    selectedEventIdRef: { current: EVENT },
    recentRemovalsRef: { current: new Map() },
    groupsRef: { get current() { return state.groups } },
    setOperations: setter('operations'),
    setPersonnel: setter('personnel'),
    setMaterials: setter('materials'),
    setGroups: setter('groups'),
    armAssignmentCooldown: vi.fn(),
    releaseAssignmentCooldown: vi.fn(),
    reloadWhenSettled,
  }
  const fresh = () => {
    const now = { ...context, ...state } as unknown as BoardMutationContext
    return { ...createResourceActions(now), ...createGroupActions(now) }
  }
  return { state, fresh, reloadWhenSettled }
}

/** A request the test refuses when it chooses. */
function refusable() {
  let refuse: () => void = () => {}
  const promise = new Promise<never>((_, reject) => { refuse = () => reject(new Error('502')) })
  return { promise, refuse }
}

beforeEach(() => vi.resetAllMocks())

describe('a refused double booking', () => {
  it('leaves the person deployed where they still are, and says it once', async () => {
    api.assignResource.mockRejectedValue(new Error('502'))
    const { state, fresh, reloadWhenSettled } = board({
      personnel: [{ id: 'p-sina', name: 'Sina', status: 'assigned' } as Person],
      operations: [
        makeOperation({ id: 'first', crew: [{ personnelId: 'p-sina', assignmentId: 'a-1', name: 'Sina' }] }),
        makeOperation({ id: 'second', crew: [] }),
      ],
    })

    expect(await fresh().assignPersonToOperation('p-sina', 'Sina', 'second', true)).toBe(false)

    expect(state.personnel[0].status).toBe('assigned')
    expect(state.operations[1].crew).toEqual([])
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(reloadWhenSettled).toHaveBeenCalled()
  })

  it('leaves the material deployed where it still is', async () => {
    api.assignResource.mockRejectedValue(new Error('502'))
    const { state, fresh, reloadWhenSettled } = board({
      materials: [{ id: 'm-pump', name: 'Pumpe', status: 'assigned' } as Material],
      operations: [makeOperation({ id: 'first', materials: ['m-pump'] }), makeOperation({ id: 'second', materials: [] })],
    })

    expect(await fresh().assignMaterialToOperation('m-pump', 'second', true)).toBe(false)

    expect(state.materials[0].status).toBe('assigned')
    expect(reloadWhenSettled).toHaveBeenCalled()
  })
})

describe('a refused release puts back only its own row', () => {
  const card = () =>
    makeOperation({
      id: 'op',
      materials: ['m-1', 'm-2'],
      materialAssignments: new Map([['m-1', 'a-1'], ['m-2', 'a-2']]),
      vehicles: [
        { vehicleId: 'v-1', assignmentId: 'b-1', name: 'TLF', callsign: null },
        { vehicleId: 'v-2', assignmentId: 'b-2', name: 'MTW', callsign: null },
      ],
    })

  it('material: a vehicle released meanwhile stays released', async () => {
    const late = refusable()
    api.unassignResource.mockReturnValueOnce(late.promise).mockResolvedValue(undefined)
    const { state, fresh } = board({ operations: [card()] })

    const first = fresh().removeMaterial('op', 'm-1')
    await fresh().removeVehicle('op', 'v-1')
    late.refuse()
    await first

    expect(state.operations[0].vehicles.map((v) => v.vehicleId)).toEqual(['v-2'])
    expect(state.operations[0].materials).toEqual(['m-1', 'm-2'])
    expect(state.operations[0].materialAssignments.get('m-1')).toBe('a-1')
  })

  it('vehicle: a material released meanwhile stays released', async () => {
    const late = refusable()
    api.unassignResource.mockReturnValueOnce(late.promise).mockResolvedValue(undefined)
    const { state, fresh } = board({ operations: [card()] })

    const first = fresh().removeVehicle('op', 'v-1')
    await fresh().removeMaterial('op', 'm-1')
    late.refuse()
    await first

    expect(state.operations[0].materials).toEqual(['m-2'])
    expect(state.operations[0].vehicles.map((v) => v.vehicleId)).toEqual(['v-1', 'v-2'])
  })
})

describe('a refused Auftrag write undoes only itself', () => {
  it('delete: another Auftrag deleted meanwhile stays deleted', async () => {
    const late = refusable()
    api.deleteIncidentGroup.mockReturnValueOnce(late.promise).mockResolvedValue(undefined)
    const { state, fresh } = board({ groups: [group('g1'), group('g2'), group('g3')] })

    const first = fresh().deleteGroup('g1')
    await fresh().deleteGroup('g3')
    late.refuse()
    await first

    expect(state.groups.map((g) => g.id)).toEqual(['g1', 'g2'])
  })

  it('reorder: goes back in order, and keeps a stop removed meanwhile removed', async () => {
    const late = refusable()
    api.reorderIncidentGroups.mockReturnValueOnce(late.promise)
    api.removeStopFromGroup.mockResolvedValue(undefined)
    const { state, fresh } = board({ groups: [group('g1', ['s1', 's2']), group('g2')] })

    const first = fresh().reorderGroups(['g2', 'g1'])
    await fresh().removeStop('g1', 's1')
    late.refuse()
    await first

    expect(state.groups.map((g) => g.id)).toEqual(['g1', 'g2'])
    expect(state.groups[0].stopIds).toEqual(['s2'])
  })

  it('stops: a refused add and a refused removal each touch their own stop only', async () => {
    const [add, remove] = [refusable(), refusable()]
    api.addStopsToGroup.mockReturnValueOnce(add.promise)
    api.removeStopFromGroup.mockReturnValueOnce(remove.promise)
    const { state, fresh } = board({ groups: [group('g1', ['s1', 's2'])] })

    const adding = fresh().addStops('g1', ['s3'])
    const removing = fresh().removeStop('g1', 's1')
    add.refuse()
    await adding
    expect(state.groups[0].stopIds).toEqual(['s2'])
    remove.refuse()
    await removing

    expect(state.groups[0].stopIds).toEqual(['s1', 's2'])
    expect(state.groups[0].progress.total).toBe(2)
  })

  it('stops: two removals at once, one refused – only that stop comes back, at its place', async () => {
    const refused = refusable()
    api.removeStopFromGroup.mockResolvedValueOnce({}).mockReturnValueOnce(refused.promise)
    const { state, fresh } = board({ groups: [group('g1', ['s1', 's2', 's3'])] })

    const { removeStop } = fresh()
    const both = Promise.all([removeStop('g1', 's1'), removeStop('g1', 's2')])
    expect(state.groups[0].stopIds).toEqual(['s3'])
    refused.refuse()

    expect(await both).toEqual([true, false])
    expect(state.groups[0].stopIds).toEqual(['s2', 's3'])
  })

  it('stops: two removals at once, both refused – the order is the old one', async () => {
    const [first, second] = [refusable(), refusable()]
    api.removeStopFromGroup.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const { state, fresh } = board({ groups: [group('g1', ['s1', 's2', 's3'])] })

    const both = [fresh().removeStop('g1', 's1'), fresh().removeStop('g1', 's2')]
    first.refuse()
    await both[0]
    second.refuse()
    await both[1]

    expect(state.groups[0].stopIds).toEqual(['s1', 's2', 's3'])
  })
})
