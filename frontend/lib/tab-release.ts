"use client"

import { useSyncExternalStore } from "react"
import { wsClient } from "@/lib/websocket-client"

/**
 * A released tab: it let go of the server and asks nothing more until it is loaded again.
 *
 * The public demo sleeps when nobody uses it (docs/RAILWAY.md), and one request every few
 * minutes from a forgotten tab is enough to keep frontend, backend and database awake. So a
 * demo tab that was hidden for ten minutes releases itself (`components/demo-banner.tsx`) and
 * reloads the moment it is in front again: the demo may have slept since, and every wake resets
 * it. That is why there is no way back from released but a new page.
 *
 * Nothing on a station releases a tab. A wall display keeps its socket and its polls however
 * long it reports «hidden» (`usePolling`).
 *
 * What stops: every `usePolling` and `usePollOptions` poll, the board's fallback poll, the
 * weather read, the update check, and the banner's reload at the demo's reset time.
 * ⚠️ A timer of your own that asks the server does not stop by itself: read `isTabReleased()`
 * in its tick, or `useTabReleased()` for a query's `refetchInterval`.
 */
let released = false
const listeners = new Set<() => void>()

/** Close the socket, whoever holds it, and stop every timer that asks the server. Once. */
export function releaseTab(): void {
  if (released) return
  released = true
  wsClient.forceDisconnect()
  listeners.forEach((listener) => listener())
}

/** For a timer's tick: true once the tab is released. */
export function isTabReleased(): boolean {
  return released
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** `isTabReleased()` for a component: it renders again when the tab is released. */
export function useTabReleased(): boolean {
  return useSyncExternalStore(subscribe, isTabReleased, () => false)
}
