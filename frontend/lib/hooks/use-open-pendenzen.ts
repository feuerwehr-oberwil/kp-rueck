"use client"

import { skipToken, useQuery } from "@tanstack/react-query"
import { apiClient } from "@/lib/api-client"
import { queryKeys } from "@/lib/query/keys"
import { useReader } from "@/lib/query/reader"
import { usePollOptions } from "@/lib/query/poll"

/**
 * How many Pendenzen of the Ereignis nobody has ticked off – the count on the board's
 * «Verlauf» button, so the next operator sees them without opening the Verlauf (Fable hunt
 * 11.12.2026, kp-rueck-2). Reads `GET …/journal/pendenzen` once and again on every
 * `journal_update` (`lib/query/socket-bridge.ts`); every 30 s while the socket is down.
 * Undefined until the first answer.
 */
export function useOpenPendenzenCount(eventId: string | null): number | undefined {
  const poll = usePollOptions(30_000, { skipWhileWsConnected: true })
  const reader = useReader()
  const query = useQuery({
    queryKey: queryKeys.eventPendenzen.of(reader, eventId),
    queryFn: eventId ? () => apiClient.getOpenPendenzen(eventId) : skipToken,
    ...poll,
  })
  return query.data?.length
}
