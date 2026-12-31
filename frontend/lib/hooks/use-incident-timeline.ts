"use client"

import { skipToken, useQuery } from "@tanstack/react-query"

import { apiClient, type ApiIncidentTimelineEvent } from "@/lib/api-client"
import { queryKeys } from "@/lib/query/keys"
import { useReader } from "@/lib/query/reader"
import { failedRead } from "@/lib/query/failed-read"

export interface IncidentTimelineState {
  /** Newest first, as the API returns it. */
  events: ApiIncidentTimelineEvent[] | null
  /** No answer for this incident yet; a refresh keeps the held list on screen. */
  isLoading: boolean
  /** A read is out, the first one or a refresh. */
  isFetching: boolean
  /** The last read failed; stays so while the next one is out. */
  failed: boolean
  /** Reads again now, for what this device just changed: a read already out is dropped. */
  reload: () => Promise<unknown>
  /** For a retry button. Joins a read already out, so two boxes on one screen send one. */
  retry: () => Promise<unknown>
}

/**
 * The incident's merged history: status changes, assignments and the crew's
 * Freitext-Meldungen.
 *
 * Read **once per detail view** and handed down, because two surfaces read the
 * same feed: the Verlauf tab renders all of it, the Rapport tab renders only
 * the messages as a thread next to the Feldmeldungen.
 *
 * `enabled` is what keeps a board click cheap — the caller turns it on when one
 * of those two tabs is actually in front, and every re-enable reads again; the socket reads it
 * again when the Einsatz changes (`socket-bridge.ts`). A
 * history panel that quietly stopped updating while a running incident sat open
 * is worse than one that takes a moment to appear. A failure is non-fatal: the
 * surfaces show a retry rather than a toast.
 */
export function useIncidentTimeline(incidentId: string | null, enabled: boolean): IncidentTimelineState {
  const reader = useReader()
  const query = useQuery({
    queryKey: queryKeys.incidentTimeline.of(reader, incidentId),
    queryFn: incidentId ? () => apiClient.getIncidentTimeline(incidentId) : skipToken,
    select: (result) => result.events,
    enabled,
  })
  const events = query.data ?? null
  const failed = failedRead(query)
  return {
    events,
    isLoading: query.isFetching && !events && !failed,
    isFetching: query.isFetching,
    failed,
    reload: () => query.refetch(),
    retry: () => query.refetch({ cancelRefetch: false }),
  }
}
