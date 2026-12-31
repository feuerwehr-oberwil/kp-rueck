"use client"

import { useSyncExternalStore } from "react"
import type { Query } from "@tanstack/react-query"
import { wsClient } from "@/lib/websocket-client"
import { useTabReleased } from "@/lib/tab-release"

const subscribeSocket = (onChange: () => void) => wsClient.onStatusChange(onChange)
const socketConnected = () => wsClient.getStatus() === "connected"

/**
 * The polling part of a query's options, with `usePolling`'s rules (`lib/hooks/use-polling.ts`).
 * Spread it into `useQuery`: `useQuery({ ...options, ...usePollOptions(10_000) })`.
 *
 * - `pauseWhenHidden` (default true): no tick while the tab is hidden, one read the moment it
 *   is visible again. Pass false on the unattended walls (`/display/*`).
 * - `skipWhileWsConnected`: no tick while the socket is up – its events refetch the read
 *   (`socket-bridge.ts`, which also refetches once when the socket comes back). A read that
 *   failed ticks on anyway until one answers: no event may come for hours.
 *
 * A tick never starts a second read while one is out; the next tick waits for the interval.
 * No tick at all in a released tab (`lib/tab-release.ts`, the public demo) – a wall's too.
 */
export function usePollOptions(
  intervalMs: number,
  { pauseWhenHidden = true, skipWhileWsConnected = false }: { pauseWhenHidden?: boolean; skipWhileWsConnected?: boolean } = {},
) {
  const connected = useSyncExternalStore(subscribeSocket, socketConnected, () => false)
  const released = useTabReleased()
  return {
    refetchInterval: (query: Pick<Query, "state">) => {
      if (released) return false
      return skipWhileWsConnected && connected && query.state.status !== "error" ? false : intervalMs
    },
    refetchIntervalInBackground: !pauseWhenHidden,
    refetchOnWindowFocus: pauseWhenHidden,
  } as const
}
