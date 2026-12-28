import { isRecord } from '@/lib/utils/safe-storage'
import type { ApiDangersAssessment, ApiEffortEstimation } from '@/lib/api/types'
import { changedFields, DRAFT_KEY, removeRevision, type DraftChanges, type StoredRevision } from './field-draft'
import { EMPTY_REKO_FORM, isPowerSupply, type RekoFormData } from './reko-report-form'

/**
 * Reko notes an older version left on this phone and never sent. Their keys do not say who
 * wrote them, so the form never restores them by itself: `OldNoteBox` shows each one, and only
 * a tap puts it into the form or deletes it.
 */
export interface OldNote {
  /** Every stored copy: two tabs can have left the same note. */
  revisions: StoredRevision[]
  /** ms since 1970; null for a note that was stored without a time. */
  savedAt: number | null
  /** The answers today's form knows. */
  answers: DraftChanges
  /** What it adds to the report at the KP. */
  adds: DraftChanges
  /** The first text the KP has not got, else ''. */
  text: string
  /** Text of fields and choices today's form does not know: shown, never sent. */
  unknownText: string[]
}

/** Whole words, in order, whatever the line breaks: «Öl» is not in «Ölheizung». */
function contains(text: string, part: string): boolean {
  const words = (value: string) => ` ${value.trim().split(/\s+/).join(' ')} `
  return words(text).includes(words(part))
}

/** `text` below `present`, without what is there already. */
function addText(present: string, text: string): string {
  const added = text.trim()
  const old = present.trim()
  if (!added || contains(present, added)) return present
  // Written on from the text that is there: the note holds all of it.
  if (!old || (added.startsWith(old) && !/^[\p{L}\p{N}]/u.test(added.slice(old.length)))) return added
  const lines = new Set(old.split('\n').map(line => line.trim()))
  const fresh = added.split('\n').filter(line => !line.trim() || !lines.has(line.trim())).join('\n').trim()
  return fresh ? `${present.trimEnd()}\n${fresh}` : present
}

/** The form with the note added. Overwrites nothing: text goes below, empty answers are filled. */
export function addNote(form: RekoFormData, { answers }: Pick<OldNote, 'answers'>): RekoFormData {
  const { dangers_json: dangers = {}, effort_json: effort = {} } = answers
  const list = (present: string[], added: string[] = []) => [...present, ...added.filter(item => !present.includes(item))]
  const ticks = Object.fromEntries(Object.entries(dangers).filter(([, value]) => value === true))
  return {
    ...form,
    is_relevant: form.is_relevant ?? answers.is_relevant ?? null,
    power_supply: form.power_supply === 'unknown' ? answers.power_supply ?? 'unknown' : form.power_supply,
    summary_text: addText(form.summary_text, answers.summary_text ?? ''),
    additional_notes: addText(form.additional_notes, answers.additional_notes ?? ''),
    dangers_json: {
      ...form.dangers_json, ...ticks,
      other_notes: dangers.other_notes ? addText(form.dangers_json.other_notes ?? '', dangers.other_notes) : form.dangers_json.other_notes,
    },
    effort_json: {
      ...form.effort_json,
      personnel_count: form.effort_json.personnel_count ?? effort.personnel_count ?? null,
      estimated_duration_hours: form.effort_json.estimated_duration_hours ?? effort.estimated_duration_hours ?? null,
      vehicles_needed: list(form.effort_json.vehicles_needed, effort.vehicles_needed),
      equipment_needed: list(form.effort_json.equipment_needed, effort.equipment_needed),
    },
  }
}

/** The KP has another answer to the same question. A copy of a form never has that. */
function contradicts(server: RekoFormData, answers: DraftChanges): boolean {
  const { is_relevant: relevant, power_supply: power, effort_json: effort } = answers
  return (relevant != null && relevant !== server.is_relevant) ||
    (power !== undefined && power !== 'unknown' && power !== server.power_supply) ||
    (['personnel_count', 'estimated_duration_hours'] as const).some(key =>
      effort?.[key] != null && effort[key] !== server.effort_json[key])
}

const isText = (value: unknown): value is string => typeof value === 'string'
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const isEmpty = (value: unknown) =>
  value == null || value === false || (isText(value) && !value.trim()) || (Array.isArray(value) && !value.length)

/** Sorts a stored form into the answers today's form knows and the rest. */
function sortAnswers(stored: Record<string, unknown>) {
  const answers: DraftChanges = {}
  const dangers: Partial<ApiDangersAssessment> = {}
  const effort: Partial<ApiEffortEstimation> = {}
  const unknown: unknown[] = []
  for (const [key, value] of Object.entries(stored)) {
    // The photos of a stored form are at the KP (only an uploaded one had a name).
    // «Nein» is an answer; every other false is an empty tick.
    if (key === 'is_relevant' && typeof value === 'boolean') answers.is_relevant = value
    else if (isEmpty(value) || key === 'photos_json') continue
    else if (key === 'power_supply' && isText(value) && isPowerSupply(value)) answers.power_supply = value
    else if ((key === 'summary_text' || key === 'additional_notes') && isText(value)) answers[key] = value
    else if (key === 'dangers_json' && isRecord(value)) {
      for (const [danger, mark] of Object.entries(value)) {
        if (isEmpty(mark)) continue
        if (danger === 'other_notes' && isText(mark)) dangers.other_notes = mark
        else if (danger !== 'other_notes' && Object.hasOwn(EMPTY_REKO_FORM.dangers_json, danger) && mark === true) {
          dangers[danger as Exclude<keyof ApiDangersAssessment, 'other_notes'>] = true
        } else unknown.push(mark)
      }
    } else if (key === 'effort_json' && isRecord(value)) {
      for (const [name, amount] of Object.entries(value)) {
        if (isEmpty(amount)) continue
        if (name === 'personnel_count' && Number.isInteger(amount)) effort.personnel_count = amount as number
        else if (name === 'estimated_duration_hours' && isNumber(amount)) effort.estimated_duration_hours = amount
        else if ((name === 'vehicles_needed' || name === 'equipment_needed') && Array.isArray(amount) && amount.every(isText)) effort[name] = amount
        else unknown.push(amount)
      }
    } else unknown.push(value)
  }
  if (Object.keys(dangers).length) answers.dangers_json = dangers
  if (Object.keys(effort).length) answers.effort_json = effort
  return { answers, unknown }
}

/** The stored form and its time, or null for a damaged value. */
function parse(raw: string): { form: Record<string, unknown>; savedAt: number | null } | null {
  try {
    const stored: unknown = JSON.parse(raw)
    if (!isRecord(stored)) return null
    // The releases stored the whole form as `data`, the builds after v0.9.0 the changed fields.
    const form = stored.data ?? stored.changes
    if (!isRecord(form)) return null
    const time = isText(stored.timestamp) ? Date.parse(stored.timestamp) : stored.savedAt
    return { form, savedAt: isNumber(time) ? time : null }
  } catch {
    return null
  }
}

/**
 * The old notes for this Einsatz, newest first, measured against the report at the KP. Deletes
 * the copies it has already: the old versions stored every form that was only opened. A damaged
 * value stays, and so does one whose only news is another answer than the KP's.
 */
export function readOldNotes(incidentId: string, reportId: string, server: RekoFormData): OldNote[] {
  const report = DRAFT_KEY + reportId
  // Never `…@<person>/` or `…@link-<id>/`: those have an owner (`ReportDrafts`).
  const keys = Object.keys(localStorage).filter(key =>
    key === `reko-form-${incidentId}` || key === report || key.startsWith(`${report}/`) || key.startsWith(`${report}@link/`))
  const notes = new Map<string, OldNote>()
  for (const key of keys) {
    const raw = localStorage.getItem(key)
    const stored = raw && parse(raw)
    if (!stored) continue
    const { answers, unknown } = sortAnswers(stored.form)
    const adds = changedFields(server, addNote(server, { answers }))
    const unknownText = unknown.filter(value => isText(value) || isNumber(value)).map(String)
    if (!Object.keys(adds).length && !unknownText.length) {
      if (!unknown.length && !contradicts(server, answers)) removeRevision({ key, raw })
      continue
    }
    const signature = JSON.stringify([answers, unknownText])
    const twin = notes.get(signature)
    if (twin) {
      twin.revisions.push({ key, raw })
      twin.savedAt = Math.max(twin.savedAt ?? 0, stored.savedAt ?? 0) || null
      continue
    }
    const text = (adds.summary_text && answers.summary_text) || (adds.additional_notes && answers.additional_notes) ||
      (adds.dangers_json?.other_notes && answers.dangers_json?.other_notes) || ''
    notes.set(signature, { revisions: [{ key, raw }], savedAt: stored.savedAt, answers, adds, text, unknownText })
  }
  return [...notes.values()].sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0))
}
