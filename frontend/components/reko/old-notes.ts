import { isRecord } from '@/lib/utils/safe-storage'
import { randomUuid } from '@/lib/utils/validation'
import type { ApiDangersAssessment, ApiEffortEstimation } from '@/lib/api/types'
import { OLD_REKO_DRAFT_KEY, REKO_DRAFT_KEY } from '@/lib/draft-keys'
import { changedFields, removeRevision, type DraftChanges, type StoredRevision } from './field-draft'
import { EMPTY_REKO_FORM, isPowerSupply, type RekoFormData } from './reko-report-form'

/**
 * Reko notes an older version left on this phone and never sent. Their keys do not say who
 * wrote them, so the form never restores them by itself: `OldNoteBox` shows each one, and only
 * a tap puts it into the form or deletes it. What «Übernehmen» cannot take stays in its box.
 */
export interface OldNote {
  /** Every stored copy: two tabs can have left the same note. */
  revisions: StoredRevision[]
  /** ms since 1970; null for a note that was stored without a time. */
  savedAt: number | null
  /** The answers today's form knows. */
  answers: DraftChanges
  /** Texts of fields and choices today's form does not know: shown, never sent. */
  unknownText: string[]
}

/** What «Übernehmen» left over. Its own prefix: a build after v0.9.0 restores and sends every value
 *  under `REKO_DRAFT_KEY`, and v0.9.0 and older cannot open a form over a `reko-form-…` value of another shape. */
const REST_KEY = 'reko-note-rest-'

/** `part` stands in `text` as one uninterrupted piece, not inside a word or a number. */
function contains(text: string, part: string): boolean {
  for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + 1)) {
    if (/(^|[\s(«"])$/.test(text.slice(0, at)) && /^[.,;:!?)»"]*(\s|$)/.test(text.slice(at + part.length))) return true
  }
  return false
}

/** `text` below `present`, or `present` alone when it holds the text already. */
function addText(present: string, text: string): string {
  const added = text.trim()
  const old = present.trim()
  if (!added || contains(present, added)) return present
  // Written on from the text that is there: the note holds all of it.
  if (!old || (added.startsWith(old) && contains(added, old))) return added
  return `${present.trimEnd()}\n${added}`
}

/** The form with the note added. Overwrites nothing: text goes below, empty answers are filled. */
export function addNote(form: RekoFormData, { answers }: Pick<OldNote, 'answers'>): RekoFormData {
  const { dangers_json: dangers = {}, effort_json: effort = {} } = answers
  // Only what the note holds is touched: a report can come without some of these fields.
  const lists = (['vehicles_needed', 'equipment_needed'] as const).filter(key => effort[key]?.length)
  const numbers = (['personnel_count', 'estimated_duration_hours'] as const).filter(key => effort[key] != null)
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
      ...Object.fromEntries(numbers.map(key => [key, form.effort_json[key] ?? effort[key]])),
      ...Object.fromEntries(lists.map(key => [key, [...new Set([...(form.effort_json[key] ?? []), ...(effort[key] ?? [])])]])),
    },
  }
}

/** The note beside a form: what it would add, and where it answers differently. */
export function compareNote(form: RekoFormData, note: Pick<OldNote, 'answers'>): { adds: DraftChanges; differs: DraftChanges } {
  const { is_relevant: relevant, power_supply: power, dangers_json: dangers = {}, effort_json: effort = {} } = note.answers
  const unticked = Object.entries(dangers).filter(([key, mark]) =>
    mark === false && form.dangers_json[key as keyof ApiDangersAssessment] === true)
  const numbers = (['personnel_count', 'estimated_duration_hours'] as const).filter(key =>
    effort[key] != null && form.effort_json[key] != null && effort[key] !== form.effort_json[key])
  return {
    adds: changedFields(form, addNote(form, note)),
    differs: {
      ...(relevant != null && form.is_relevant !== null && relevant !== form.is_relevant && { is_relevant: relevant }),
      ...(power && form.power_supply !== 'unknown' && power !== form.power_supply && { power_supply: power }),
      ...(unticked.length > 0 && { dangers_json: Object.fromEntries(unticked) }),
      ...(numbers.length > 0 && { effort_json: Object.fromEntries(numbers.map(key => [key, effort[key]])) }),
    },
  }
}

export const isNothing = (changes: DraftChanges) => Object.keys(changes).length === 0

const isText = (value: unknown): value is string => typeof value === 'string'
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const isEmpty = (value: unknown) =>
  value == null || value === false || (isText(value) && !value.trim()) || (Array.isArray(value) && !value.length)

/** Every text and number inside a value today's form does not know; a tick gives its name. */
function textsIn(key: string, value: unknown): string[] {
  if (isEmpty(value)) return []
  if (value === true) return [key]
  if (typeof value === 'object') return Object.entries(value as object).flatMap(([name, inner]) => textsIn(name, inner))
  return [String(value)]
}

/** Sorts a stored form into the answers today's form knows and the texts of the rest. `previous`
 *  is what a draft changed: only there is a missing tick known to be an answer. */
function sortAnswers(stored: Record<string, unknown>, previous: unknown): Pick<OldNote, 'answers' | 'unknownText'> {
  const ticked = isRecord(previous) && isRecord(previous.dangers_json) ? previous.dangers_json : {}
  const answers: DraftChanges = {}
  const dangers: Partial<ApiDangersAssessment> = {}
  const effort: Partial<ApiEffortEstimation> = {}
  const unknownText: string[] = []
  for (const [key, value] of Object.entries(stored)) {
    // The photos of a stored form are at the KP (only an uploaded one had a name).
    // «Nein» is an answer; every other false is an empty tick.
    if (key === 'is_relevant' && typeof value === 'boolean') answers.is_relevant = value
    else if (isEmpty(value) || key === 'photos_json') continue
    else if (key === 'power_supply' && isText(value) && isPowerSupply(value)) {
      if (value !== 'unknown') answers.power_supply = value
    }
    else if ((key === 'summary_text' || key === 'additional_notes') && isText(value)) answers[key] = value
    else if (key === 'dangers_json' && isRecord(value)) {
      for (const [danger, mark] of Object.entries(value)) {
        if (isEmpty(mark) && !(mark === false && ticked[danger] === true)) continue
        if (danger === 'other_notes' && isText(mark)) dangers.other_notes = mark
        else if (danger !== 'other_notes' && Object.hasOwn(EMPTY_REKO_FORM.dangers_json, danger) && typeof mark === 'boolean') {
          dangers[danger as Exclude<keyof ApiDangersAssessment, 'other_notes'>] = mark
        } else unknownText.push(...textsIn(danger, mark))
      }
    } else if (key === 'effort_json' && isRecord(value)) {
      for (const [name, amount] of Object.entries(value)) {
        if (isEmpty(amount)) continue
        if (name === 'personnel_count' && Number.isInteger(amount)) effort.personnel_count = amount as number
        else if (name === 'estimated_duration_hours' && isNumber(amount)) effort.estimated_duration_hours = amount
        else if ((name === 'vehicles_needed' || name === 'equipment_needed') && Array.isArray(amount) && amount.every(isText)) effort[name] = amount
        else unknownText.push(...textsIn(name, amount))
      }
    } else unknownText.push(...textsIn(key, value))
  }
  if (Object.keys(dangers).length) answers.dangers_json = dangers
  if (Object.keys(effort).length) answers.effort_json = effort
  return { answers, unknownText }
}

/** The note a stored value holds, or null for a damaged one. */
function parse(raw: string): Omit<OldNote, 'revisions'> | null {
  const stored: unknown = JSON.parse(raw)
  if (!isRecord(stored)) return null
  // The releases stored the whole form as `data`, the builds after v0.9.0 the changed fields.
  const form = stored.data ?? stored.changes
  if (!isRecord(form)) return null
  const time = isText(stored.timestamp) ? Date.parse(stored.timestamp) : stored.savedAt
  const savedAt = isNumber(time) && !Number.isNaN(new Date(time).getTime()) ? time : null
  return { ...sortAnswers(form, stored.previous), savedAt }
}

/**
 * The old notes for this Einsatz, newest first. Deletes those that hold nothing the report at
 * the KP has not got: the old versions stored every form that was only opened. A damaged value
 * stays and is not shown.
 */
export function readOldNotes(incidentId: string, reportId: string, server: RekoFormData): OldNote[] {
  const report = REKO_DRAFT_KEY + reportId
  // Never `…@<person>/` or `…@link-<id>/`: those have an owner (`ReportDrafts`).
  const keys = Object.keys(localStorage).filter(key =>
    key === OLD_REKO_DRAFT_KEY + incidentId || key === report || key.startsWith(`${report}/`) || key.startsWith(`${report}@link/`) ||
    key.startsWith(`${REST_KEY}${reportId}/`))
  const notes = new Map<string, OldNote>()
  for (const key of keys) {
    try {
      const raw = localStorage.getItem(key)
      const note = raw && parse(raw)
      if (!note) continue
      const { adds, differs } = compareNote(server, note)
      if (isNothing(adds) && isNothing(differs) && !note.unknownText.length) {
        removeRevision({ key, raw })
        continue
      }
      const signature = JSON.stringify([note.answers, note.unknownText])
      const twin = notes.get(signature)
      if (twin) {
        twin.revisions.push({ key, raw })
        twin.savedAt = Math.max(twin.savedAt ?? 0, note.savedAt ?? 0) || null
      } else {
        notes.set(signature, { ...note, revisions: [{ key, raw }] })
      }
    } catch {
      // A damaged value must not hide the other notes.
    }
  }
  return [...notes.values()].sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0))
}

/** Whether the phone still holds the note as it was read: another tab may have taken it. */
export function isStored(note: OldNote): boolean {
  return note.revisions.some(({ key, raw }) => localStorage.getItem(key) === raw)
}

/**
 * Deletes a note whose content the form has now, and stores what the form did not take as a note
 * of its own (`REST_KEY`), first. Returns that rest, or null.
 */
export function storeRest(reportId: string, note: OldNote, differs: DraftChanges): OldNote | null {
  let rest: OldNote | null = null
  if (!isNothing(differs) || note.unknownText.length) {
    const key = `${REST_KEY}${reportId}/${randomUuid()}`
    const unticked = Object.keys(differs.dangers_json ?? {}).map(danger => [danger, true])
    const raw = JSON.stringify({
      changes: { ...differs, unknownText: note.unknownText },
      previous: { dangers_json: Object.fromEntries(unticked) },
      savedAt: note.savedAt,
    })
    localStorage.setItem(key, raw)
    rest = { ...note, answers: differs, revisions: [{ key, raw }] }
  }
  note.revisions.forEach(removeRevision)
  return rest
}
