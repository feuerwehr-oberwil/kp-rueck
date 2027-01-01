import type { Event } from '@/lib/types/incidents'

/** Still open and active lately: it takes new alarms, and the start screen offers it. The limit is
 *  the server's (`active_until`). */
export const isRunning = (event: Event, now: Date): boolean =>
  !event.archived_at && event.active_until.getTime() > now.getTime()

/**
 * The Ereignisse the no-Ereignis start screen lists as rows: the running ones, the most recently
 * active first – that first row is the one the ink «Öffnen» and ↵ go to. Not by when they were
 * opened: a storm that runs for two days is the one to continue. Empty → the screen shows its
 * fallback card.
 */
export function recentOpenEvents(events: readonly Event[], now: Date): Event[] {
  return events
    .filter((e) => isRunning(e, now))
    .sort((a, b) => new Date(b.last_activity_at).getTime() - new Date(a.last_activity_at).getTime())
}

/** A real alarm is on it: a call, not an Ereignis somebody prepares. */
export const isCall = (event: Event): boolean => !event.training_flag && event.alarm_count > 0

/** The call that runs now – the newest, when there are two. Opening KP Rück leads to it
 *  (`event-context.tsx`). */
export function runningCall(events: readonly Event[], now: Date): Event | null {
  return events
    .filter((e) => isCall(e) && isRunning(e, now))
    .reduce<Event | null>((newest, e) => (newest && newest.created_at >= e.created_at ? newest : e), null)
}

/**
 * The call the open board does not show and has to name (`CallElsewhereStrip`): a real alarm during
 * an Übung opened its own Ereignis, or one went to a newer Ereignis than this one. Null while
 * nothing is open, and for a call that was there before and that the operator left on purpose.
 */
export function callElsewhere(events: readonly Event[], open: Event | null, now: Date): Event | null {
  if (!open) return null
  const openRuns = isRunning(open, now)
  const isNews = (call: Event) =>
    !openRuns || (open.training_flag ? call.last_activity_at : call.created_at) > open.created_at
  return runningCall(events.filter((e) => e.id !== open.id && isNews(e)), now)
}
