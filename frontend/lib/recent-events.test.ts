import { describe, expect, it } from 'vitest'
import type { Event } from '@/lib/types/incidents'
import { recentOpenEvents } from './recent-events'

const NOW = new Date('2026-10-24T03:00:00Z')
const h = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000)

function ev(id: string, openedHoursAgo: number, activeHoursAgo: number, archived = false): Event {
  return {
    id,
    name: id,
    training_flag: false,
    created_at: h(openedHoursAgo),
    updated_at: h(activeHoursAgo),
    archived_at: archived ? h(1) : null,
    archived_by: null,
    last_activity_at: h(activeHoursAgo),
    incident_count: 0,
  }
}

describe('recentOpenEvents', () => {
  it('keeps open Ereignisse active in the last 24 h, however long ago they were opened, the latest first', () => {
    const events = [ev('uebung', 2, 1.5), ev('archiviert', 3, 0.05, true), ev('langer Sturm', 60, 0.1), ev('alt', 60, 25)]
    expect(recentOpenEvents(events, NOW).map((e) => e.id)).toEqual(['langer Sturm', 'uebung'])
  })

  it('is empty when nothing happened in the last 24 h – the fallback card', () => {
    expect(recentOpenEvents([ev('alt', 30, 24)], NOW)).toEqual([])
  })
})
