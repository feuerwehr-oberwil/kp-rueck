import { skipToken, useQuery } from '@tanstack/react-query'

import { apiClient } from '@/lib/api-client'
import type { Person } from '@/lib/contexts/personnel-context'
import { queryKeys } from '@/lib/query/keys'
import { useReader } from '@/lib/query/reader'

/**
 * The check-in link behind the QR in the personnel sidebar, fetched once by itself while nobody is
 * available. Nobody pressed a button for it, so a failure is no toast: `retry` is set then and
 * until the link is there, for the place where the QR belongs. «Link neu erzeugen» resets the query (`links-qr-sheet.tsx`), so the
 * QR never stays on a link that has ended.
 */
export function useCheckInLink({
  eventId,
  personnel,
  isLoading,
}: {
  /** The open Ereignis, or undefined when there is nothing to fetch. */
  eventId: string | undefined
  personnel: Pick<Person, 'status'>[]
  isLoading: boolean
}): { url: string | null; retry?: () => Promise<unknown> } {
  const nobodyFree = !isLoading && !personnel.some((p) => p.status === 'available')
  const { data, errorUpdateCount, refetch } = useQuery({
    queryKey: queryKeys.checkInLink.of(useReader(), eventId ?? null),
    queryFn: eventId && nobodyFree
      ? async () => `${window.location.origin}${(await apiClient.generateCheckInLink(eventId)).link}`
      : skipToken,
    staleTime: Infinity,
  })
  return { url: data ?? null, retry: !data && errorUpdateCount > 0 ? refetch : undefined }
}
