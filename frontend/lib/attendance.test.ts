import { describe, expect, it } from 'vitest'
import type { ApiPersonnelListItem } from '@/lib/api-client'
import { attendanceFacts, attendanceState, summarizeAttendance } from './attendance'

function person(overrides: Partial<ApiPersonnelListItem> & { name: string }): ApiPersonnelListItem {
  return {
    id: overrides.name,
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
    ...overrides,
  }
}

const present = person({ name: 'Bürgin Anton', checked_in: true, checked_in_at: '2026-08-10T17:04:00Z' })
const left = person({
  name: 'Hofer Silvia',
  checked_in: false,
  checked_in_at: '2026-08-10T17:07:00Z',
  checked_out_at: '2026-08-10T19:12:00Z',
})
const absent = person({ name: 'Frey Marc' })
const unavailable = person({ name: 'Ammann Urs', status: 'unavailable' })

describe('attendance state', () => {
  it('separates somebody who left from somebody who never came', () => {
    expect(attendanceState(present)).toBe('present')
    expect(attendanceState(left)).toBe('left')
    expect(attendanceState(absent)).toBe('absent')
  })

  it('counts present, gone and the whole roster', () => {
    expect(summarizeAttendance([present, left, absent, unavailable])).toEqual({
      present: 1,
      left: 1,
      total: 4,
    })
  })

  it('counts an unavailable person as roster but never as present', () => {
    expect(summarizeAttendance([unavailable])).toEqual({ present: 0, left: 0, total: 1 })
  })
})

describe('what a row says besides the name', () => {
  it('a present person: since when, then where they are assigned', () => {
    expect(attendanceFacts(present, '14 · Talstrasse 25')).toEqual([
      { kind: 'since', time: expect.stringMatching(/^\d\d:\d\d$/) },
      { kind: 'assigned', where: '14 · Talstrasse 25' },
    ])
  })

  it('somebody who left: when they went, never «zugewiesen»', () => {
    expect(attendanceFacts(left, '14 · Talstrasse 25')).toEqual([
      { kind: 'left', time: expect.stringMatching(/^\d\d:\d\d$/) },
    ])
  })

  it('a plan joins the time line: here «since – until», not here yet «ab …»', () => {
    expect(attendanceFacts({ ...present, planned_until: '2026-08-10T20:00:00Z' }, null)).toEqual([
      { kind: 'stay', from: expect.stringMatching(/^\d\d:\d\d$/), until: expect.stringMatching(/^\d\d:\d\d$/) },
    ])
    expect(attendanceFacts({ ...absent, planned_from: '2026-08-10T19:00:00Z' }, null)).toEqual([
      { kind: 'from', time: expect.stringMatching(/^\d\d:\d\d$/) },
    ])
  })

  it('somebody who came back: the ended stints first, oldest first', () => {
    const back = {
      ...present,
      earlier_stints: [
        { checked_in_at: '2026-08-10T15:00:00Z', checked_out_at: '2026-08-10T16:10:00Z' },
        { checked_in_at: '2026-08-10T16:30:00Z', checked_out_at: '2026-08-10T16:50:00Z' },
      ],
    }
    expect(attendanceFacts(back, null)).toEqual([
      { kind: 'earlier', spans: [expect.stringMatching(/^\d\d:\d\d–\d\d:\d\d$/), expect.stringMatching(/–/)] },
      { kind: 'since', time: expect.stringMatching(/^\d\d:\d\d$/) },
    ])
  })

  it('nothing for somebody who never came, «nicht verfügbar» before anything else', () => {
    expect(attendanceFacts(absent, null)).toEqual([])
    expect(attendanceFacts({ ...unavailable, checked_in: true, checked_in_at: present.checked_in_at }, 'x')).toEqual([
      { kind: 'unavailable' },
    ])
  })
})
