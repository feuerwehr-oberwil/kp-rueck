/**
 * The Schadenplatz-Rapport's pure logic (plan 25, phase 2).
 *
 * Everything here is deliberately free of React and of the API client, for two
 * reasons: the same rules run on `/feld` and in the board's detail section (one
 * form component, two mounts — decision 28), and the draft-merge rule is the
 * kind of thing that is only ever wrong at 02:00 on a phone with a stale tab
 * open. Testable in isolation beats reasoned about in a component.
 */

import type {
  ApiRapportExtraMaterial,
  ApiRapportExtraPersonnel,
  ApiRapportMaterialRow,
  ApiRapportPersonnelRow,
  ApiRapportUpdate,
  ApiRapportVehicleRow,
  ApiSchadenplatzRapport,
} from '@/lib/api/types'
import { storable } from '@/lib/utils/storable-text'

/** The form's own state — flat, all strings where the input is a string. */
export interface RapportFormData {
  materials: ApiRapportMaterialRow[]
  vehicles: ApiRapportVehicleRow[]
  personnel: ApiRapportPersonnelRow[]
  extra_personnel: ApiRapportExtraPersonnel[]
  extra_materials: ApiRapportExtraMaterial[]
  kurzbericht: string
  handed_over_to: string
  owner_name: string
  owner_phone: string
  personnel_count: number | null
}

export const EMPTY_RAPPORT_FORM: RapportFormData = {
  materials: [],
  vehicles: [],
  personnel: [],
  extra_personnel: [],
  extra_materials: [],
  kurzbericht: '',
  handed_over_to: '',
  owner_name: '',
  owner_phone: '',
  personnel_count: null,
}

/** The server's answer as the form holds it. */
export function toFormData(rapport: ApiSchadenplatzRapport): RapportFormData {
  return {
    materials: rapport.materials,
    vehicles: rapport.vehicles,
    personnel: rapport.personnel ?? [],
    extra_personnel: rapport.extra_personnel ?? [],
    extra_materials: rapport.extra_materials ?? [],
    kurzbericht: rapport.kurzbericht ?? '',
    handed_over_to: rapport.handed_over_to ?? '',
    owner_name: rapport.owner_name ?? '',
    owner_phone: rapport.owner_phone ?? '',
    personnel_count: rapport.personnel_count,
  }
}

/** Has anybody actually typed anything? Ticks count; a prefilled list does not. */
export function hasContent(form: RapportFormData): boolean {
  // Every field is read defensively: this also runs against whatever a phone
  // put in localStorage weeks ago, and the form has already lost a Schadensart,
  // a vehicle count, five owner inputs and a free-text owner box. A draft from
  // an older shape must open as an empty form, never as "Rapport konnte nicht
  // geladen werden".
  const text = (value: string | null | undefined): string => (value ?? '').trim()
  return Boolean(
    text(form.kurzbericht) ||
      text(form.handed_over_to) ||
      (form.extra_materials ?? []).length > 0 ||
      (form.extra_personnel ?? []).length > 0 ||
      text(form.owner_name) ||
      text(form.owner_phone) ||
      // Both lists arrive prefilled from the board, so only a tick that
      // CONTRADICTS the prefill is evidence that somebody answered.
      (form.materials ?? []).some(row => row.used === false || row.left_on_site) ||
      (form.vehicles ?? []).some(row => row.present !== row.on_board) ||
      (form.personnel ?? []).some(row => row.present !== row.on_board),
  )
}

/** Where a phone keeps an unsent rapport, per Einsatz: `<key><incident>`. */
export const RAPPORT_DRAFT_KEY = 'feld-rapport-'
/** The words somebody else's version kept out, until the crew closes their note. */
export const RAPPORT_LEFT_OUT_KEY = 'feld-rapport-left-out-'

/** What the form keeps on the device while something is unsent. */
export interface RapportDraft {
  data: RapportFormData
  /** What the server had when `data` was typed. A draft of an older version of the form has none. */
  base?: RapportFormData
  /** What was sent since `base` without an answer. The server may have it all the same. */
  sent?: RapportFormData[]
}

/**
 * What the form opens with when the device still holds a draft — the whole offline story.
 *
 * What was changed HERE since `base` goes on top of what the server has now. No clock decides:
 * a phone in a dead spot types later than the KP and still knows less. Where somebody else
 * changed the same text, theirs stays and ours is in `leftOut`, to be shown – neither a stale
 * tab may overwrite a rapport, nor may typed words be gone without a trace.
 *
 * The same rule holds for a **submitted** rapport: it is amendable. Whether it is filed is the
 * server's to say, so a draft that comes back never un-does the submit.
 *
 * `usedLocal`: the form says something that the server does not have.
 */
export function mergeDraft(
  server: ApiSchadenplatzRapport,
  stored: RapportDraft | null,
): { form: RapportFormData; usedLocal: boolean; leftOut: string[] } {
  const theirs = toFormData(server)
  const local = storable(stored)
  if (!local) return { form: theirs, usedLocal: false, leftOut: [] }

  const mine: RapportFormData = { ...EMPTY_RAPPORT_FORM, ...local.data }
  // Without a base nobody knows which ticks were made here. Once somebody else has saved, the
  // server's count.
  const { materials, vehicles, personnel } = mine
  const base: RapportFormData = {
    ...EMPTY_RAPPORT_FORM,
    ...(local.base ?? (server.exists ? { materials, vehicles, personnel } : {})),
  }
  // What the server can have from this device: every one of them is ours to change.
  const known = [base, ...(local.sent ?? []).map(sent => ({ ...EMPTY_RAPPORT_FORM, ...sent }))]
  // The board can add or remove rows while the phone was offline, so the checklists always come
  // from the server — with the ticks made here folded back onto the rows that still exist.
  const form: RapportFormData = {
    ...theirs,
    materials: mergeMaterialTicks(theirs.materials, mine.materials, known.map(form => form.materials)),
    vehicles: mergeVehicleTicks(theirs.vehicles, changedRows(mine.vehicles, known.map(form => form.vehicles), row => row.vehicle_id)),
    personnel: mergePersonnelTicks(theirs.personnel, changedRows(mine.personnel, known.map(form => form.personnel), row => row.personnel_id)),
    extra_personnel: mergeNamed(theirs.extra_personnel, mine.extra_personnel, known.map(form => form.extra_personnel)),
    extra_materials: mergeNamed(theirs.extra_materials, mine.extra_materials, known.map(form => form.extra_materials)),
  }

  const leftOut: string[] = []
  for (const field of ['kurzbericht', 'handed_over_to', 'owner_name', 'owner_phone'] as const) {
    const [here, there, before, ...sent] = [mine, theirs, ...known].map(version => version[field].trim())
    if (here === there) continue
    // Ours, when nobody else wrote: the server has the text from before, or one that we sent.
    // Only word for word – «Gas aus» and «Gas ausgetreten» begin the same.
    if (there === before || sent.includes(there)) form[field] = mine[field]
    else if (here && here !== before) leftOut.push(here)
  }
  return { form, usedLocal: JSON.stringify(form) !== JSON.stringify(theirs), leftOut }
}

/** The rows of `mine` that one of the versions in `known` does not have in the same words. */
function changedRows<T>(mine: T[], known: T[][], id: (row: T) => string): T[] {
  const versions = known.map(rows => new Map(rows.map(row => [id(row), JSON.stringify(row)])))
  return mine.filter(row => versions.some(version => version.get(id(row)) !== JSON.stringify(row)))
}

/** A list of names: the server's, with what was added, changed or taken out here since `known`. */
function mergeNamed<T extends { name: string }>(theirs: T[], mine: T[], known: T[][]): T[] {
  const byName = (rows: T[]) => new Map(rows.map(row => [nameKey(row.name), row]))
  const [here, before, there] = [byName(mine), byName(known.flat()), byName(theirs)]
  const changed = changedRows(mine, known, row => nameKey(row.name))
  const changedByName = byName(changed)
  return [
    ...theirs
      .filter(row => here.has(nameKey(row.name)) || !before.has(nameKey(row.name)))
      .map(row => changedByName.get(nameKey(row.name)) ?? row),
    ...changed.filter(row => !there.has(nameKey(row.name))),
  ]
}

/** Fold a local draft's ticks onto the server's (re-reconciled) vehicle list. A vehicle that the
 *  crew added itself is on no server list yet, so it comes along. */
export function mergeVehicleTicks(
  serverRows: ApiRapportVehicleRow[],
  localRows: ApiRapportVehicleRow[],
): ApiRapportVehicleRow[] {
  const local = new Map(localRows.map(row => [row.vehicle_id, row]))
  const known = new Set(serverRows.map(row => row.vehicle_id))
  return [
    ...serverRows.map(row => {
      const draft = local.get(row.vehicle_id)
      return draft ? { ...row, present: draft.present } : row
    }),
    ...localRows.filter(row => row.present && !row.on_board && !known.has(row.vehicle_id)),
  ]
}

/** Fold a local draft's ticks onto the server's (re-reconciled) crew list.
 *
 *  Same rule as the vehicles: the LIST comes from the server — people check in
 *  and get assigned while a phone is offline — and only the answers, and the
 *  people the crew added itself, come from the draft. */
function mergePersonnelTicks(
  serverRows: ApiRapportPersonnelRow[],
  localRows: ApiRapportPersonnelRow[],
): ApiRapportPersonnelRow[] {
  const local = new Map(localRows.map(row => [row.personnel_id, row]))
  const known = new Set(serverRows.map(row => row.personnel_id))
  return [
    ...serverRows.map(row => {
      const draft = local.get(row.personnel_id)
      return draft ? { ...row, present: draft.present } : row
    }),
    ...localRows.filter(row => row.present && !row.on_board && !known.has(row.personnel_id)),
  ]
}

/** Fold a local draft's ticks onto the server's (re-reconciled) checklist: of the two answers of a
 *  unit only those that one of the versions in `known` does not have, so the KP's «vor Ort» stays
 *  when the crew changed «gebraucht». */
export function mergeMaterialTicks(
  serverRows: ApiRapportMaterialRow[],
  localRows: ApiRapportMaterialRow[],
  known: ApiRapportMaterialRow[][] = [[]],
): ApiRapportMaterialRow[] {
  const byId = (rows: ApiRapportMaterialRow[]) => new Map(rows.map(row => [row.assignment_id, row]))
  const local = byId(localRows)
  const versions = known.map(byId)
  return serverRows.map(row => {
    const draft = local.get(row.assignment_id)
    if (!draft) return row
    const answer = (tick: 'used' | 'left_on_site') =>
      versions.some(version => version.get(row.assignment_id)?.[tick] !== draft[tick]) ? draft[tick] : row[tick]
    return {
      ...row,
      used: answer('used'),
      // A consumable that was used is gone: it can never be left on site, no
      // matter what an older draft says (decision 26).
      left_on_site: row.consumable ? false : answer('left_on_site'),
    }
  })
}

/**
 * Is this count a correction of what the board says?
 *
 * The divergence is itself information — it says the board was behind reality —
 * so an agreeing number must NOT carry the marker, or the "korrigiert" flag in
 * the export stops being a signal. The server decides authoritatively; this is
 * the same rule, so the form can show the hint before the round trip.
 */
export function isCorrected(value: number | null, boardValue: number): boolean {
  return value !== null && value !== boardValue
}

/** The form as the PUT payload. */
export function toUpdate(form: RapportFormData, isDraft: boolean): ApiRapportUpdate {
  const text = (value: string): string | null => (value.trim() ? value.trim() : null)
  return {
    is_draft: isDraft,
    materials: form.materials.map(row => ({
      assignment_id: row.assignment_id,
      used: row.used,
      left_on_site: row.left_on_site,
    })),
    vehicles: form.vehicles.map(row => ({
      vehicle_id: row.vehicle_id,
      present: row.present,
    })),
    personnel: (form.personnel ?? []).map(row => ({
      personnel_id: row.personnel_id,
      present: row.present,
      name: row.name,
    })),
    extra_personnel: (form.extra_personnel ?? []).map(entry => ({
      name: entry.name,
      note: entry.note,
    })),
    // Names and one tick each, never ids (decision 18). Sent whole: there is
    // nothing to patch against, so an empty list is a deletion.
    extra_materials: (form.extra_materials ?? []).map(entry => ({
      name: entry.name,
      left_on_site: entry.left_on_site,
    })),
    kurzbericht: text(form.kurzbericht),
    handed_over_to: text(form.handed_over_to),
    owner_name: text(form.owner_name),
    owner_phone: text(form.owner_phone),
    // Derived server-side from the two lists above; still sent so a rapport
    // saved from an older cached bundle keeps its number.
    personnel_count: form.personnel_count,
  }
}

/** The head count the form shows: ticked names plus hand-added ones. */
export function derivePersonnelCount(form: RapportFormData): number {
  return (form.personnel ?? []).filter(row => row.present).length + (form.extra_personnel ?? []).length
}

/**
 * "Weiteres gebrauchtes Material" — a list of entries (§18.35).
 *
 * The field is still **names and nothing else**: no id travels with a pick, and
 * `/feld` still never writes an assignment (decision 18). *Vor Ort verblieben*
 * is a question per item — one borrowed pump stays in the cellar while the
 * shovels go home — so the stored value is `{name, left_on_site}[]`. A name
 * gets in through «Material hinzufügen» (a catalogue pick or a typed name, same
 * shape either way), and a row's ✕ takes it out.
 *
 * There is deliberately **no `gebraucht` tick** on these rows. Listing a thing
 * here already says it was used; a second tick would only ever be ticked.
 */
const nameKey = (name: string) => name.trim().toLowerCase()

/**
 * Append names, unticked — nobody has been asked the on-site question yet. A
 * name already on the list (any case) is skipped, so one thing never appears twice.
 */
export function addExtraMaterial(entries: ApiRapportExtraMaterial[], names: string[]): ApiRapportExtraMaterial[] {
  const seen = new Set((entries ?? []).map(entry => nameKey(entry.name)))
  const next = [...(entries ?? [])]
  for (const raw of names) {
    const name = raw.trim()
    if (!name || seen.has(nameKey(name))) continue
    seen.add(nameKey(name))
    next.push({ name, left_on_site: false })
  }
  return next
}

/** Take one entry out, by name. */
export function removeExtraMaterial(entries: ApiRapportExtraMaterial[], name: string): ApiRapportExtraMaterial[] {
  return (entries ?? []).filter(entry => nameKey(entry.name) !== nameKey(name))
}

/** Flip one entry's "vor Ort verblieben", by name. */
export function setExtraMaterialLeftOnSite(
  entries: ApiRapportExtraMaterial[],
  name: string,
  leftOnSite: boolean,
): ApiRapportExtraMaterial[] {
  return (entries ?? []).map(entry =>
    nameKey(entry.name) === nameKey(name) ? { ...entry, left_on_site: leftOnSite } : entry,
  )
}
