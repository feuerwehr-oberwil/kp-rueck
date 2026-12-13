import { describe, expect, it } from 'vitest'
import { buildSituationData, viewerGroupsToIncidentGroups } from '@/lib/viewer-data'
import type { ApiViewerData } from '@/lib/api-client'

/**
 * The share link and the board have to read identically. The danger chips are
 * the case that proves it: this file used to carry its own copy of the
 * derivation, next to the two in operations-context that had already drifted
 * (the poll path had dropped `fire_danger`). It now calls the board's own
 * `rekoDangerTypes` — this asserts the chips arrive on the display's operation,
 * so a copy re-appearing here would have to break the test to get in.
 */

const NO_DANGERS = {
  fire: false,
  fire_danger: false,
  explosion: false,
  collapse: false,
  chemical: false,
  electrical: false,
}

function payload(dangers: typeof NO_DANGERS | null): ApiViewerData {
  return {
    event: {} as ApiViewerData['event'],
    incidents: [
      {
        id: 'inc-1',
        event_id: 'evt-1',
        number: 14,
        title: 'Keller',
        type: 'wasserwehr',
        priority: 'medium',
        status: 'active',
        location_address: 'Hauptstrasse 1',
        created_at: '2026-08-13T10:00:00Z',
        updated_at: '2026-08-13T10:00:00Z',
        has_completed_reko: true,
      },
    ] as unknown as ApiViewerData['incidents'],
    personnel: [],
    materials: [],
    vehicles: [],
    vehicle_positions: [],
    reko_summaries: {
      'inc-1': {
        is_relevant: true,
        dangers_json: dangers,
        personnel_count: 4,
        estimated_duration_hours: 2,
        summary_text: 'Wasser steht 20 cm',
        photos_json: ['a.jpg'],
      },
    },
  }
}

describe('buildSituationData — the Einsatz number on a shared board', () => {
  it('carries the number, so the share-link search finds «#14» (kp-rueck-15)', () => {
    expect(buildSituationData(payload(null)).operations[0].number).toBe(14)
  })
})

describe('buildSituationData — the Reko result on a shared board', () => {
  it('carries Brandgefahr, the flag a copied derivation lost twice', () => {
    const { operations } = buildSituationData(payload({ ...NO_DANGERS, fire_danger: true }))
    expect(operations[0].rekoSummary).toMatchObject({
      hasDangers: true,
      dangerTypes: ['Brandgefahr'],
      personnelCount: 4,
      estimatedDuration: 2,
      photos: ['a.jpg'],
    })
  })

  it('says nothing when the Reko ticked nothing', () => {
    const { operations } = buildSituationData(payload(NO_DANGERS))
    expect(operations[0].rekoSummary).toMatchObject({ hasDangers: false, dangerTypes: [] })
  })

  it('survives a Reko report with no assessment at all', () => {
    const { operations } = buildSituationData(payload(null))
    expect(operations[0].rekoSummary?.dangerTypes).toEqual([])
  })
})

/**
 * The two fields the share payload carries again: the pickup flag (a crew at
 * the kerb is the situation) and `is_leader` (which of the already-shared crew
 * names leads). Both feed display components that had live code and no data.
 */
describe('buildSituationData — pickup and the crew leader', () => {
  function crewPayload(): ApiViewerData {
    const base = payload(NO_DANGERS)
    return {
      ...base,
      incidents: [
        { ...base.incidents[0], pickup_needed: true, pickup_requested_at: '2026-08-13T21:30:00Z' },
      ],
      personnel: [
        { id: 'p-1', name: 'Suter Nina', role: 'Feuerwehrfrau', role_sort_order: 1, tags: null },
        { id: 'p-2', name: 'Frey Marc', role: 'Gruppenführer', role_sort_order: 0, tags: null },
      ] as unknown as ApiViewerData['personnel'],
      assignments: {
        'inc-1': [
          { id: 'a-1', resource_type: 'personnel', resource_id: 'p-1', driver_stay: false, is_leader: false },
          { id: 'a-2', resource_type: 'personnel', resource_id: 'p-2', driver_stay: false, is_leader: true },
        ],
      },
    }
  }

  it('marks the crew member the assignment names as leader', () => {
    const { operations } = buildSituationData(crewPayload())
    expect(operations[0].crew).toEqual([
      { personnelId: 'p-1', assignmentId: 'a-1', name: 'Suter Nina' },
      { personnelId: 'p-2', assignmentId: 'a-2', name: 'Frey Marc' },
    ])
    expect(operations[0].leaderId).toBe('p-2')
    expect(operations[0].leaderName).toBe('Frey Marc')
  })

  it('carries the pickup flag and its time, never the note', () => {
    const { operations } = buildSituationData(crewPayload())
    expect(operations[0].pickupNeeded).toBe(true)
    expect(operations[0].pickupRequestedAt).toEqual(new Date('2026-08-13T21:30:00Z'))
    expect(operations[0].pickupNote).toBe('')
  })
})

describe('buildSituationData — reads like the board', () => {
  it('lists vehicles in display order and marks Telefondienst and Kommandoposten', () => {
    const base = payload(NO_DANGERS)
    const { operations, personnel } = buildSituationData({
      ...base,
      personnel: [
        { id: 'p-tel', name: 'Gut Lea', role: 'AdF', role_sort_order: 0, tags: null },
        { id: 'p-kp', name: 'Moser Urs', role: 'Of', role_sort_order: 0, tags: null },
      ] as unknown as ApiViewerData['personnel'],
      vehicles: [
        { id: 'v-mtw', name: 'MTW', display_order: 2, radio_call_sign: null },
        { id: 'v-tlf', name: 'TLF', display_order: 1, radio_call_sign: 'Omega 1' },
      ] as unknown as ApiViewerData['vehicles'],
      assignments: {
        'inc-1': [
          { id: 'a-mtw', resource_type: 'vehicle', resource_id: 'v-mtw', driver_stay: false, is_leader: false },
          { id: 'a-tlf', resource_type: 'vehicle', resource_id: 'v-tlf', driver_stay: true, is_leader: false },
        ],
      },
      special_functions: [
        { personnel_id: 'p-tel', function_type: 'telefondienst', vehicle_id: null, vehicle_name: null },
        { personnel_id: 'p-kp', function_type: 'kommandoposten', vehicle_id: null, vehicle_name: null },
      ],
    })
    expect(operations[0].vehicles.map((v) => [v.name, v.callsign])).toEqual([['TLF', 'Omega 1'], ['MTW', null]])
    expect(personnel.find((p) => p.id === 'p-tel')).toMatchObject({ isTelefondienst: true, status: 'assigned' })
    expect(personnel.find((p) => p.id === 'p-kp')).toMatchObject({ isKommandoposten: true, status: 'assigned' })
  })
})

describe('the resources of a route on a shared display', () => {
  const withRoute: ApiViewerData = {
    ...payload(null),
    personnel: [
      { id: 'p-route', name: 'Weber Martin' },
      { id: 'p-released', name: 'Moser Lea' },
    ] as unknown as ApiViewerData['personnel'],
    groups: [
      {
        id: 'grp-1',
        event_id: 'evt-1',
        name: 'Sturmholz',
        position: 0,
        created_at: '2026-08-13T10:00:00Z',
        updated_at: '2026-08-13T10:00:00Z',
        stop_ids: ['inc-1'],
        assignments: [
          { id: 'a-1', resource_type: 'vehicle', resource_id: 'veh-1', driver_stay: false, is_leader: false },
          { id: 'a-2', resource_type: 'personnel', resource_id: 'p-route', driver_stay: false, is_leader: true },
          { id: 'a-3', resource_type: 'personnel', resource_id: 'p-released', unassigned_at: '2026-08-13T11:00:00Z', driver_stay: false, is_leader: false },
        ],
      },
    ] as unknown as ApiViewerData['groups'],
  }

  it('keeps what the route owns and drops the released rows', () => {
    const [group] = viewerGroupsToIncidentGroups(withRoute)
    expect(group.assignments.map((a) => [a.resourceType, a.resourceId, a.isLeader])).toEqual([
      ['vehicle', 'veh-1', false],
      ['personnel', 'p-route', true],
    ])
  })

  it('counts material held only on an Auftrag as assigned', () => {
    const group = withRoute.groups![0]
    const assignment = { ...group.assignments[0], resource_type: 'material' as const, resource_id: 'pump' }
    const { materials } = buildSituationData({
      ...withRoute,
      materials: [{ id: 'pump', name: 'Pumpe' }] as ApiViewerData['materials'],
      groups: [{ ...group, assignments: [assignment] }],
    })
    expect(materials[0].status).toBe('assigned')
  })

  it('puts the route on its stop card by name, without the released or an unknown id', () => {
    // veh-1 is not in the payload's fleet: a UUID on a wall is worse than nothing.
    const [stop] = buildSituationData(withRoute).operations
    expect(stop.auftragResources).toEqual({
      vehicles: [],
      personnel: [{ assignmentId: 'a-2', resourceId: 'p-route', name: 'Weber Martin', isLeader: true }],
      materials: [],
    })
  })

  it('marks the crew of the route as on an Auftrag, not as free', () => {
    const { personnel } = buildSituationData(withRoute)
    expect(personnel.map((p) => [p.id, Boolean(p.isOnAuftrag)])).toEqual([
      ['p-route', true],
      ['p-released', false],
    ])
  })
})
