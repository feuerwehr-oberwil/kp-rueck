import type { ApiDiveraPollingStatus } from '@/lib/api/types'

/**
 * What the user menu's Divera dot says about the alarm polling fallback
 * (`GET /api/divera/polling/status`).
 *
 * «Verbunden» used to follow from any successful poll ever, so a refused key or a stopped loop
 * stayed green while no alarm came through (Astra hunt 2026-12-12, kp-rueck-5). Now:
 * - `off`: no access key.
 * - `waiting`: no poll answered yet while the loop runs, and on a standby or demo that never
 *   starts it.
 * - `broken`: two polls in a row failed, a loop that started has stopped, or the server says
 *   `stale` (no success for the regular gap plus two missed polls – judged on the server clock,
 *   so a board clock that is off does not matter). Carries the last success, if any.
 * - `ok`: otherwise.
 */
export type DiveraPollState =
  | { kind: 'off' }
  | { kind: 'waiting' }
  | { kind: 'ok' }
  | { kind: 'broken'; lastSuccess: string | null }

export function diveraPollState(status: ApiDiveraPollingStatus): DiveraPollState {
  if (!status.configured) return { kind: 'off' }
  const broken = status.consecutive_failures >= 2 || (!status.polling && status.started) || status.stale
  if (broken) return { kind: 'broken', lastSuccess: status.last_poll }
  return status.last_poll ? { kind: 'ok' } : { kind: 'waiting' }
}
