import { useSyncExternalStore } from 'react'

/**
 * The Aufgebot of each Einsatz whose outcome is open: on its way, without an answer, or both when it
 * is sent once more. Board and map each mount their own window
 * (components/divera/divera-send-dialog.tsx), so this lives outside of them: who changes the page
 * during a slow alarm must not find a window that knows nothing of it. A reload forgets it.
 */
interface AlarmProgress {
  readonly sending: boolean
  /** Which way the one without an answer went. Stays until an alarm of this Einsatz went out: also a refused
   *  second one leaves the first open. */
  readonly unanswered: 'kp-alarm' | 'divera' | null
}

const NONE: AlarmProgress = { sending: false, unanswered: null }
const byIncident = new Map<string, AlarmProgress>()
const listeners = new Set<() => void>()

export function setAlarmProgress(incidentId: string, change: Partial<AlarmProgress>): void {
  byIncident.set(incidentId, { ...(byIncident.get(incidentId) ?? NONE), ...change })
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useAlarmProgress(incidentId: string | undefined): AlarmProgress {
  return useSyncExternalStore(
    subscribe,
    () => (incidentId === undefined ? NONE : (byIncident.get(incidentId) ?? NONE)),
    () => NONE,
  )
}
