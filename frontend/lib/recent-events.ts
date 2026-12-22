import type { Event } from '@/lib/types/incidents'

/** How long after its last activity the start screen offers an Ereignis to continue. */
export const RECENT_EVENT_WINDOW_MS = 24 * 60 * 60 * 1000

/**
 * The Ereignisse the no-Ereignis start screen lists as rows: still open (not archived) and
 * active less than 24 h before `now`, the most recently active first – that first row is the
 * one the ink «Öffnen» and ↵ go to. Not by when they were opened: a storm that runs for two
 * days is the one to continue. Empty → the screen shows its fallback card.
 */
export function recentOpenEvents(events: readonly Event[], now: Date): Event[] {
  const since = now.getTime() - RECENT_EVENT_WINDOW_MS
  return events
    .filter((e) => !e.archived_at && new Date(e.last_activity_at).getTime() > since)
    .sort((a, b) => new Date(b.last_activity_at).getTime() - new Date(a.last_activity_at).getTime())
}
