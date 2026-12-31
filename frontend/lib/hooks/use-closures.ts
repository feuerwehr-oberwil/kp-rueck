"use client"

import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query"
import { useCallback } from "react"
import { apiClient } from "@/lib/api-client"
import type { ApiClosure } from "@/lib/api/types"
import { queryKeys } from "@/lib/query/keys"
import { usePollOptions } from "@/lib/query/poll"
import { useReader } from "@/lib/query/reader"
import { failedRead } from "@/lib/query/failed-read"

const NO_CLOSURES: ApiClosure[] = []

/**
 * The Sperrungen of the open Ereignis (block 31 C) and the three writes on them.
 *
 * The socket's `closure_update` refetches the list on every board (`socket-bridge.ts`); while
 * the socket is down it polls every 30 s. Each write refetches here too, so the window that
 * wrote it does not wait for its own broadcast. A write that fails rejects – the caller says so.
 */
export function useClosures(eventId: string | null | undefined) {
  const reader = useReader()
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: queryKeys.eventClosures.of(reader, eventId),
    queryFn: eventId ? () => apiClient.getClosures(eventId) : skipToken,
    ...usePollOptions(30_000, { skipWhileWsConnected: true }),
  })
  const refresh = useCallback(
    () => queryClient.invalidateQueries({ predicate: queryKeys.eventClosures.byId(eventId ?? "") }),
    [queryClient, eventId],
  )

  const create = useCallback(
    async (point: { latitude: number; longitude: number }, text: string) => {
      if (!eventId) return
      await apiClient.createClosure({ event_id: eventId, ...point, text })
      await refresh()
    },
    [eventId, refresh],
  )
  const rename = useCallback(
    async (closureId: string, text: string) => {
      await apiClient.updateClosureText(closureId, text)
      await refresh()
    },
    [refresh],
  )
  const remove = useCallback(
    async (closureId: string) => {
      await apiClient.removeClosure(closureId)
      await refresh()
    },
    [refresh],
  )

  return {
    closures: query.data ?? NO_CLOSURES,
    /** Whether the list is an answer: an empty one says «none» only when it is «loaded». */
    status: query.data ? "loaded" as const : failedRead(query) ? "failed" as const : "loading" as const,
    create,
    rename,
    remove,
    reload: refresh,
  }
}
