import { describe, expect, it } from 'vitest'

import type {
  ApiRapportMaterialRow,
  ApiRapportVehicleRow,
  ApiSchadenplatzRapport,
} from '@/lib/api/types'
import {
  EMPTY_RAPPORT_FORM,
  hasContent,
  isCorrected,
  mergeDraft,
  mergeMaterialTicks,
  mergeVehicleTicks,
  addExtraMaterial,
  removeExtraMaterial,
  setExtraMaterialLeftOnSite,
  toFormData,
  toUpdate,
  type RapportFormData,
} from './rapport-draft'

function material(overrides: Partial<ApiRapportMaterialRow> = {}): ApiRapportMaterialRow {
  return {
    assignment_id: 'a1',
    material_id: 'm1',
    name: 'Tauchpumpe TP-4',
    location: 'Magazin A',
    consumable: false,
    used: true,
    left_on_site: false,
    on_board: true,
    ...overrides,
  }
}

function vehicle(overrides: Partial<ApiRapportVehicleRow> = {}): ApiRapportVehicleRow {
  return {
    vehicle_id: 'f1',
    name: 'TLF Oberwil',
    present: true,
    on_board: true,
    ...overrides,
  }
}

function rapport(overrides: Partial<ApiSchadenplatzRapport> = {}): ApiSchadenplatzRapport {
  return {
    incident_id: 'i1',
    exists: true,
    is_draft: true,
    submitted_at: null,
    materials: [],
    vehicles: [],
    personnel: [],
    extra_personnel: [],
    photos: [],
    extra_materials: [],
    kurzbericht: null,
    handed_over_to: null,
    owner_name: null,
    owner_phone: null,
    personnel_count: 6,
    personnel_count_corrected: false,
    cost_snapshot_json: null,
    arrived_at: null,
    created_by_name: null,
    created_in_kp: false,
    updated_by_name: null,
    updated_in_kp: false,
    updated_at: '2026-08-08T22:00:00Z',
    concurrent_editor: null,
    prefill: {
      location_address: 'Hauptstrasse 4, Oberwil',
      incident_ref: 'Keller Wasser',
      leader_personnel_id: null,
      leader_name: 'Frey Marc',
      melder_name: 'A. Bürgin',
      melder_phone: '079 111 22 33',
      board_personnel_count: 6,
      material_name_suggestions: ['Nassauger', 'Tauchpumpe TP-4'],
      personnel_candidates: [],
      vehicle_candidates: [],
      vehicle_drivers: {},
    },
    ...overrides,
  }
}

function form(overrides: Partial<RapportFormData> = {}): RapportFormData {
  return { ...EMPTY_RAPPORT_FORM, ...overrides }
}

describe('hasContent', () => {
  it('is false for a form nobody has typed in', () => {
    // Both lists arrive prefilled from the board, so neither an all-ticked
    // material row nor a dispatched vehicle is content on its own.
    expect(hasContent(form({ personnel_count: 6, vehicles: [vehicle()] }))).toBe(false)
    expect(hasContent(form({ materials: [material()] }))).toBe(false)
  })

  it('counts a tick that CONTRADICTS the prefill, in either list', () => {
    // §18.32/§18.33: an unticked dispatched vehicle, a ticked one nobody sent,
    // and an unticked "gebraucht" are the three shapes of an actual answer.
    expect(hasContent(form({ vehicles: [vehicle({ present: false })] }))).toBe(true)
    expect(hasContent(form({ vehicles: [vehicle({ present: true, on_board: false })] }))).toBe(true)
    expect(hasContent(form({ materials: [material({ used: false })] }))).toBe(true)
    expect(hasContent(form({ materials: [material({ left_on_site: true })] }))).toBe(true)
  })

  it('counts every text field', () => {
    expect(hasContent(form({ kurzbericht: '   ' }))).toBe(false)
    expect(hasContent(form({ kurzbericht: 'Keller ausgepumpt' }))).toBe(true)
    expect(hasContent(form({ owner_name: 'A. Bürgin' }))).toBe(true)
    expect(hasContent(form({ owner_phone: '079 111 22 33' }))).toBe(true)
  })
})

describe('mergeDraft', () => {
  /** A draft as the form stores it: what is typed now, and what the server had by then. */
  const draft = (data: Partial<RapportFormData>, base: Partial<RapportFormData> = {}) => ({ data: form(data), base: form(base) })

  it('uses the server when there is no local draft', () => {
    const result = mergeDraft(rapport({ kurzbericht: 'Vom Server' }), null)
    expect(result.usedLocal).toBe(false)
    expect(result.form.kurzbericht).toBe('Vom Server')
  })

  it('uses a local draft when the server has nothing yet', () => {
    // The crew typed three sentences in a dead spot. Losing them is the one
    // failure the whole localStorage dance exists to prevent.
    const result = mergeDraft(rapport(), draft({ kurzbericht: 'Im Funkloch getippt' }))
    expect(result.usedLocal).toBe(true)
    expect(result.form.kurzbericht).toBe('Im Funkloch getippt')
  })

  it('takes what was typed here since the server last had it, a deletion too', () => {
    const server = rapport({ kurzbericht: 'Keller leer. Strom aus.', handed_over_to: 'Meier' })
    const result = mergeDraft(
      server,
      draft({ kurzbericht: 'Keller leer.', handed_over_to: '' }, { kurzbericht: 'Keller leer. Strom aus.', handed_over_to: 'Meier' }),
    )
    expect(result).toMatchObject({ usedLocal: true, leftOut: [], form: { kurzbericht: 'Keller leer.', handed_over_to: '' } })
  })

  it('never puts an old copy over what somebody else wrote, and shows each text it keeps out', () => {
    // The clock of the phone says nothing: it was typed AFTER the save, on a copy from before it.
    const server = rapport({ kurzbericht: 'Vom KP', handed_over_to: 'Frau Huber', owner_name: 'A. Bürgin' })
    const result = mergeDraft(server, draft({ kurzbericht: 'Vom Trupp', handed_over_to: 'Herr Meier' }))
    expect(result.form).toMatchObject({ kurzbericht: 'Vom KP', handed_over_to: 'Frau Huber', owner_name: 'A. Bürgin' })
    expect(result).toMatchObject({ usedLocal: false, leftOut: ['Vom Trupp', 'Herr Meier'] })
  })

  it('knows its own words again when the server dropped a broken character from them', () => {
    const sent = form({ kurzbericht: 'Rauch\ud83d', owner_name: 'A.\0 Bürgin', extra_materials: [{ name: 'Pumpe\ud83d', left_on_site: false }] })
    const server = rapport({ kurzbericht: 'Rauch', owner_name: 'A. Bürgin', extra_materials: [{ name: 'Pumpe', left_on_site: false }] })
    const result = mergeDraft(server, { data: { ...sent, kurzbericht: 'Rauch\ud83d im Keller 🔥' }, base: form(), sent: [sent] })
    expect(result.leftOut).toEqual([])
    expect(result.form).toMatchObject({
      kurzbericht: 'Rauch im Keller 🔥', owner_name: 'A. Bürgin', extra_materials: [{ name: 'Pumpe', left_on_site: false }],
    })
  })

  it('shows the text it keeps out even when both begin with the same words', () => {
    for (const [here, there] of [['Gas ausgetreten', 'Gas aus'], ['Gas aus', 'Gas ausgetreten']]) {
      const result = mergeDraft(rapport({ kurzbericht: there }), draft({ kurzbericht: here }))
      expect(result).toMatchObject({ usedLocal: false, leftOut: [here], form: { kurzbericht: there } })
    }
    // Both wrote the same: nothing is left out.
    expect(mergeDraft(rapport({ kurzbericht: 'Gas aus' }), draft({ kurzbericht: 'Gas aus' })).leftOut).toEqual([])
  })

  it('goes on with a text of its own that the server got while the answer was lost', () => {
    const sent = [form({ kurzbericht: 'Baum weg.' }), form({ kurzbericht: 'Baum weg. Strasse' })]
    const mine = { ...draft({ kurzbericht: 'Baum weg. Strasse frei.' }), sent }
    expect(mergeDraft(rapport({ kurzbericht: 'Baum weg.' }), mine)).toMatchObject({
      usedLocal: true, leftOut: [], form: { kurzbericht: 'Baum weg. Strasse frei.' },
    })
    // Somebody went on writing in it since: that is their text now.
    expect(mergeDraft(rapport({ kurzbericht: 'Baum weg. Ast liegt noch.' }), mine)).toMatchObject({
      usedLocal: false, leftOut: ['Baum weg. Strasse frei.'], form: { kurzbericht: 'Baum weg. Ast liegt noch.' },
    })
  })

  it('takes back what was sent without an answer and changed again: text, tick and name', () => {
    const pump = { name: 'Pumpe', left_on_site: false }
    const once = { kurzbericht: 'Falscher Keller.', vehicles: [vehicle({ present: false })], extra_materials: [pump] }
    const before = { vehicles: [vehicle()] }
    const result = mergeDraft(rapport(once), { ...draft(before, before), sent: [form(once)] })
    expect(result).toMatchObject({ usedLocal: true, leftOut: [], form: { kurzbericht: '', extra_materials: [] } })
    expect(result.form.vehicles[0].present).toBe(true)
  })

  it('brings words back over a SUBMITTED rapport too', () => {
    // A filed rapport is amendable; whether it is filed comes from the server.
    const filed = rapport({ is_draft: false, kurzbericht: 'Abgeschlossen' })
    const result = mergeDraft(filed, draft({ kurzbericht: 'Ergänzt' }, { kurzbericht: 'Abgeschlossen' }))
    expect(result).toMatchObject({ usedLocal: true, form: { kurzbericht: 'Ergänzt' } })
  })

  it('is no local draft when it says the same as the server', () => {
    const server = rapport({ kurzbericht: 'Gleich' })
    expect(mergeDraft(server, { data: toFormData(server) }).usedLocal).toBe(false)
  })

  it('folds only the ticks that were changed here', () => {
    const server = rapport({
      materials: [material({ assignment_id: 'a1', left_on_site: true }), material({ assignment_id: 'a2', name: 'Nassauger' })],
      vehicles: [vehicle({ vehicle_id: 'f1', present: false }), vehicle({ vehicle_id: 'f2', name: 'MTW' })],
    })
    // Before the KP answered for a1 and f1, the phone had both lists untouched.
    const before = {
      materials: [material({ assignment_id: 'a1' })],
      vehicles: [vehicle({ vehicle_id: 'f1' }), vehicle({ vehicle_id: 'f2', name: 'MTW' })],
    }
    const result = mergeDraft(server, draft(
      { ...before, vehicles: [before.vehicles[0], vehicle({ vehicle_id: 'f2', name: 'MTW', present: false })] },
      before,
    ))
    // The rows are the server's: the board can add material while the phone is offline.
    expect(result.form.materials.map(row => [row.assignment_id, row.left_on_site])).toEqual([['a1', true], ['a2', false]])
    expect(result.form.vehicles.map(row => [row.vehicle_id, row.present])).toEqual([['f1', false], ['f2', false]])
    expect(result.usedLocal).toBe(true)
  })

  it('leaves the «vor Ort» of the KP alone when only «gebraucht» was changed here', () => {
    const server = rapport({ materials: [material({ left_on_site: true })] })
    const before = { materials: [material()] }
    // Taken out here…
    const out = mergeDraft(server, draft({ materials: [material({ used: false })] }, before))
    expect(out.form.materials[0]).toMatchObject({ used: false, left_on_site: true })
    // …and put back after a save without an answer.
    const back = mergeDraft(server, { ...draft(before, before), sent: [form({ materials: [material({ used: false })] })] })
    expect(back.form.materials[0]).toMatchObject({ used: true, left_on_site: true })
  })

  it('keeps a person and a vehicle that the crew added and the server does not know', () => {
    const result = mergeDraft(rapport(), draft({
      personnel: [
        { personnel_id: 'p1', name: 'Meier Andrea', present: true, on_board: false },
        // Not on the board any more: the server's list decides.
        { personnel_id: 'p2', name: 'Huber Ivo', present: true, on_board: true },
      ],
      vehicles: [vehicle({ vehicle_id: 'f9', name: 'PIF', present: true, on_board: false })],
    }))
    expect(result.form.personnel.map(row => row.name)).toEqual(['Meier Andrea'])
    expect(result.form.vehicles.map(row => row.name)).toEqual(['PIF'])
  })

  it('adds and takes out the names typed here, and leaves those of somebody else', () => {
    const item = (name: string, left_on_site = false) => ({ name, left_on_site })
    const result = mergeDraft(
      rapport({ extra_materials: [item('Pumpe'), item('Leiter'), item('Vom KP')] }),
      draft(
        { extra_materials: [item('Pumpe', true), item('Schaufel')] },
        { extra_materials: [item('Pumpe'), item('Leiter')] },
      ),
    )
    expect(result.form.extra_materials).toEqual([item('Pumpe', true), item('Vom KP'), item('Schaufel')])
  })

  it('reads a draft of an older version: its ticks count only while nobody else has answered', () => {
    // It names no base.
    const outside = { data: form({ materials: [material({ left_on_site: true })] }) }
    expect(mergeDraft(rapport({ exists: false, materials: [material()] }), outside).form.materials[0].left_on_site).toBe(true)
    // Somebody saved: its lists can be a copy from long before that.
    const server = rapport({ vehicles: [vehicle({ present: false })], owner_name: 'A. Bürgin' })
    const result = mergeDraft(server, { data: form({ kurzbericht: 'Alt getippt', vehicles: [vehicle()] }) })
    expect(result.form).toMatchObject({ kurzbericht: 'Alt getippt', owner_name: 'A. Bürgin', vehicles: [{ present: false }] })
  })
})

describe('mergeVehicleTicks', () => {
  it('takes the fleet from the server and folds the local ticks onto it', () => {
    const merged = mergeVehicleTicks(
      [vehicle({ vehicle_id: 'f1' }), vehicle({ vehicle_id: 'f2', name: 'MTW' })],
      [vehicle({ vehicle_id: 'f1', present: false })],
    )
    expect(merged.map(row => row.vehicle_id)).toEqual(['f1', 'f2'])
    expect(merged[0].present).toBe(false)
    // A vehicle the draft knows nothing about keeps the server's prefill.
    expect(merged[1].present).toBe(true)
  })
})

describe('mergeMaterialTicks', () => {
  it('never lets an older draft mark a consumable as left on site', () => {
    const merged = mergeMaterialTicks(
      [material({ assignment_id: 'a1', consumable: true, name: 'Ölbindemittel' })],
      [material({ assignment_id: 'a1', consumable: false, used: true, left_on_site: true })],
    )
    expect(merged[0].used).toBe(true)
    expect(merged[0].left_on_site).toBe(false)
  })

  it('leaves rows the draft knows nothing about untouched', () => {
    const merged = mergeMaterialTicks([material({ assignment_id: 'neu' })], [])
    expect(merged[0].used).toBe(true)
  })
})

describe('isCorrected', () => {
  it('marks a value that disagrees with the board', () => {
    // The divergence is itself information: it says the board was behind.
    expect(isCorrected(8, 6)).toBe(true)
  })

  it('does not mark an agreeing value', () => {
    // Otherwise the "korrigiert" flag in the export stops being a signal.
    expect(isCorrected(6, 6)).toBe(false)
  })

  it('does not mark an empty field', () => {
    expect(isCorrected(null, 6)).toBe(false)
  })

  it('marks a zero that disagrees', () => {
    expect(isCorrected(0, 2)).toBe(true)
  })
})

describe('toFormData / toUpdate', () => {
  it('round-trips the checklist as assignment ids and two ticks', () => {
    const data = toFormData(rapport({ materials: [material({ used: true, left_on_site: true })] }))
    const update = toUpdate(data, true)
    expect(update.materials).toEqual([{ assignment_id: 'a1', used: true, left_on_site: true }])
    expect(update.is_draft).toBe(true)
  })

  it('sends blank text as null, not as an empty string', () => {
    const update = toUpdate(form({ kurzbericht: '   ', owner_name: 'A. Bürgin', owner_phone: '  ' }), false)
    expect(update.kurzbericht).toBeNull()
    expect(update.owner_name).toBe('A. Bürgin')
    expect(update.owner_phone).toBeNull()
    expect(update.is_draft).toBe(false)
  })

  it('round-trips the vehicle list as vehicle ids and one tick', () => {
    const data = toFormData(
      rapport({ vehicles: [vehicle({ vehicle_id: 'f1', present: false }), vehicle({ vehicle_id: 'f2' })] }),
    )
    const update = toUpdate(data, true)
    expect(update.vehicles).toEqual([
      { vehicle_id: 'f1', present: false },
      { vehicle_id: 'f2', present: true },
    ])
  })
})

describe('Weiteres Material — entries, not one string (§18.35)', () => {
  const entry = (name: string, leftOnSite = false) => ({ name, left_on_site: leftOnSite })

  it('adds names unticked, after what is there: nobody has been asked the question yet', () => {
    expect(addExtraMaterial([entry('Pumpe vom Nachbarzug', true)], ['Nassauger', ' Schaufel '])).toEqual([
      entry('Pumpe vom Nachbarzug', true),
      entry('Nassauger'),
      entry('Schaufel'),
    ])
  })

  it('never lets one name into the list twice, whatever the case', () => {
    expect(addExtraMaterial([entry('Nassauger', true)], ['nassauger', 'Schaufel', 'schaufel', ''])).toEqual([
      entry('Nassauger', true),
      entry('Schaufel'),
    ])
  })

  it('removes one entry by name and leaves the rest alone', () => {
    const entries = [entry('Nassauger'), entry('Pumpe vom Nachbarzug', true)]
    expect(removeExtraMaterial(entries, 'nassauger')).toEqual([entry('Pumpe vom Nachbarzug', true)])
  })

  it('flips one entry’s on-site answer, by name', () => {
    const entries = [entry('Nassauger'), entry('Pumpe vom Nachbarzug')]
    expect(setExtraMaterialLeftOnSite(entries, 'Pumpe vom Nachbarzug', true)).toEqual([
      entry('Nassauger'),
      entry('Pumpe vom Nachbarzug', true),
    ])
  })
})
