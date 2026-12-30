"use client"

import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query"
import { apiClient } from "@/lib/api-client"
import { queryKeys } from "@/lib/query/keys"
import { usePollOptions } from "@/lib/query/poll"
import { useReader } from "@/lib/query/reader"

/**
 * Who alarms the people of an Einsatz now, for its open send window (`undefined` = closed). Asked afresh
 * each time it opens, and again every few seconds until a provider is named: without one no order may
 * leave the window. `askAgain` forgets the answer, for when the server says that it changed.
 */
export function useAlarmTarget(incidentId: string | undefined) {
  const queryKey = queryKeys.alarmTarget.of(useReader(), incidentId)
  const client = useQueryClient()
  const poll = usePollOptions(3000)
  const query = useQuery({
    queryKey,
    queryFn: incidentId ? () => apiClient.getAlarmTarget() : skipToken,
    gcTime: 0,
    ...poll,
    refetchInterval: (q) => (q.state.data?.provider ? false : poll.refetchInterval),
  })
  const target = query.data?.provider ? query.data : null
  return {
    target,
    /** It was asked, and nobody can say it yet. */
    unknown: !target && (query.isError || query.isSuccess),
    askAgain: () => void client.resetQueries({ queryKey, exact: true }),
  }
}
