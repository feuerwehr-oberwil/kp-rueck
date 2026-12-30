"use client"

import { skipToken, useQuery } from "@tanstack/react-query"
import { apiClient } from "@/lib/api-client"
import type { ApiDiveraResponsesSummary } from "@/lib/api/types"
import { queryKeys } from "@/lib/query/keys"
import { useReader } from "@/lib/query/reader"
import { usePollOptions } from "@/lib/query/poll"

/**
 * The Divera Rückmeldungen of one Ereignis, kept fresh only while a block shows them.
 *
 * The backend stores what its Divera poll already fetched and pushes
 * `divera_responses_update` when it changed, so with a live socket this reads once and then
 * on that event and on `personnel_update` (`lib/query/socket-bridge.ts`); without one it falls
 * back to the board's ~5 s rhythm. Nothing here talks to Divera. `null` until the first answer
 * — the caller shows nothing rather than a loader for a block that may not exist at all.
 * Neither Divera nor KP Alarm configured → it stops asking. KP Alarm pushes nothing here, so with it
 * (`poll`) the read repeats with a live socket too.
 */
export function useDiveraResponses(eventId: string | null, enabled: boolean): ApiDiveraResponsesSummary | null {
  const poll = usePollOptions(5000, { skipWhileWsConnected: true })
  const steady = usePollOptions(5000)
  const reader = useReader()
  const query = useQuery({
    queryKey: queryKeys.eventDiveraResponses.of(reader, eventId),
    queryFn: eventId ? () => apiClient.getEventDiveraResponses(eventId) : skipToken,
    enabled: (q) => enabled && q.state.data?.reason !== "not_configured",
    ...poll,
    refetchInterval: (q) => (q.state.data?.poll ? steady : poll).refetchInterval,
  })
  return query.data ?? null
}
