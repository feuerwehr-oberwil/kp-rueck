"use client"

import { skipToken, useQuery } from "@tanstack/react-query"
import { apiClient } from "@/lib/api-client"
import { queryKeys } from "@/lib/query/keys"
import { useReader } from "@/lib/query/reader"

/**
 * The full check-in address of one Ereignis, for the QR in an empty Personal sidebar. `null`
 * asks for nothing: the link is a credential, so a viewer never gets one. Asked once per
 * Ereignis; after a failure `refetch` asks again.
 */
export function useCheckInLink(eventId: string | null) {
  const reader = useReader()
  return useQuery({
    queryKey: queryKeys.checkInLink.of(reader, eventId),
    queryFn: eventId
      ? async () => `${window.location.origin}${(await apiClient.generateCheckInLink(eventId)).link}`
      : skipToken,
    staleTime: Infinity,
  })
}
