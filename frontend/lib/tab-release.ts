"use client"

import { useSyncExternalStore } from "react"
import { wsClient } from "@/lib/websocket-client"

/**
 * A released tab: it let go of the server and asks nothing more until it is loaded again.
 *
 * The public demo sleeps when nobody uses it (docs/RAILWAY.md), and one request every few
 * minutes from a forgotten tab is enough to keep frontend, backend and database awake. So a
 * demo tab nobody looks at lets go, and loads the page again the moment it is in front: the
 * demo may have slept since, and every wake resets it. That is why there is no way back from
 * released but a new page. Two things release a tab, both in the demo only:
 *
 *  - it was hidden for ten minutes (`releaseTab`, from `components/demo-banner.tsx`);
 *  - the demo was reset while it was hidden (`reloadWhenSeen`: the socket's `demo_reset` and
 *    the banner's countdown). A page somebody looks at loads the new demo at once.
 *
 * Nothing on a station releases a tab. A wall display keeps its socket and its polls however
 * long it reports «hidden» (`usePolling`).
 *
 * What stops: every `usePolling` and `usePollOptions` poll, the board's fallback poll and its
 * automatic loads, the weather read, the update check and a wall's reload for a new build.
 * ⚠️ A timer of your own that asks the server does not stop by itself: read `isTabReleased()`
 * in its tick, or `useTabReleased()` for a query's `refetchInterval`.
 */
let released = false
const listeners = new Set<() => void>()

/**
 * For a tab nobody looks at: close the socket, whoever holds it, and stop every timer that
 * asks the server. Once. The page loads again the moment the tab is in front.
 */
export function releaseTab(): void {
  if (released) return
  released = true
  wsClient.forceDisconnect()
  listeners.forEach((listener) => listener())
  document.addEventListener("visibilitychange", reloadWhenSeen)
}

/**
 * What this page shows is gone (the demo was reset): load it again – where somebody sees it.
 * A hidden tab's reload would wake a sleeping demo and hold a socket again, so it is released
 * instead and loads the new page the moment it is in front.
 */
export function reloadWhenSeen(): void {
  if (document.visibilityState === "visible") window.location.reload()
  else releaseTab()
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
