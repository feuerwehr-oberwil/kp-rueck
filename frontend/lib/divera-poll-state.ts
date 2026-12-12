import type { ApiDiveraPollingStatus } from '@/lib/api/types'

/**
 * What the user menu's Divera dot says about the alarm polling fallback
 * (`GET /api/divera/polling/status`).
 *
 * «Verbunden» used to follow from any successful poll ever, so a refused key or a stopped loop
 * stayed green while no alarm came through (Astra hunt 2026-12-12, kp-rueck-5). Now:
 * - `off`: no access key.
 * - `waiting`: no poll answered yet – at startup, and on a standby or demo that never polls.
 * - `broken`: two polls in a row failed, a loop that ran has stopped, or the last success is
 *   older than the regular interval plus two missed ones. Carries the last success, if any.
 * - `ok`: otherwise.
 */
export type DiveraPollState =
  | { kind: 'off' }
  | { kind: 'waiting' }
  | { kind: 'ok' }
  | { kind: 'broken'; lastSuccess: string | null }

export function diveraPollState(status: ApiDiveraPollingStatus, now: number): DiveraPollState {
  if (!status.configured) return { kind: 'off' }
  const ran = status.poll_count + status.error_count > 0
  const failing = status.consecutive_failures >= 2 || (!status.polling && ran)
  if (!status.last_poll) return failing ? { kind: 'broken', lastSuccess: null } : { kind: 'waiting' }
  const stale = now - Date.parse(status.last_poll) > 3 * status.interval_seconds * 1000
  return failing || stale ? { kind: 'broken', lastSuccess: status.last_poll } : { kind: 'ok' }
}
