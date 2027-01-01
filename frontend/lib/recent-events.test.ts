import { describe, expect, it } from 'vitest'
import type { Event } from '@/lib/types/incidents'
import { callElsewhere, recentOpenEvents, runningCall } from './recent-events'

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
    active_until: h(activeHoursAgo - 24),
    incident_count: 0,
    alarm_count: 0,
    opened_by_alarm: false,
    start_panel_closed: false,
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

const call = (id: string, openedHoursAgo: number, activeHoursAgo: number): Event => ({
  ...ev(id, openedHoursAgo, activeHoursAgo),
  alarm_count: 1,
  incident_count: 1,
})

describe('runningCall', () => {
  it('is the newest open Ereignis with a real alarm, and no Übung, quiet or archived one', () => {
    const events = [
      call('alt', 5, 1),
      call('neu', 2, 1),
      call('still', 1, 25),
      ev('geplant', 0.5, 0.5),
      { ...call('uebung', 0.2, 0.1), training_flag: true },
      { ...call('archiv', 0.1, 0.1), archived_at: h(0) },
    ]
    expect(runningCall(events, NOW)?.id).toBe('neu')
  })
})

describe('callElsewhere', () => {
  const uebung = { ...ev('uebung', 2, 0.1), training_flag: true }

  it('names the real alarm that came in during an Übung', () => {
    expect(callElsewhere([uebung, call('echt', 0.1, 0.1)], uebung, NOW)?.id).toBe('echt')
  })

  it('says nothing about a call that was over before the Übung began', () => {
    expect(callElsewhere([uebung, call('am Morgen', 8, 5)], uebung, NOW)).toBeNull()
  })

  it('names the call that got an alarm during the Übung, also beside a newer one that is over', () => {
    const events = [uebung, call('neuer Alarm', 8, 0.1), call('am Morgen', 5, 3)]
    expect(callElsewhere(events, uebung, NOW)?.id).toBe('neuer Alarm')
  })

  it('names a newer one, not an older one the operator left', () => {
    const open = call('offen', 2, 0.1)
    expect(callElsewhere([open, call('neuer', 1, 1)], open, NOW)?.id).toBe('neuer')
    expect(callElsewhere([open, call('älter', 5, 1)], open, NOW)).toBeNull()
  })
})
