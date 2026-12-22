import { useCallback, useEffect, useState } from 'react'

import { apiClient } from '@/lib/api-client'
import type { Person } from '@/lib/contexts/personnel-context'

/**
 * The check-in link behind the QR in the personnel sidebar, fetched by itself while nobody is
 * available – and asked again with every new roster until it comes. Nobody pressed a button for it,
 * so a failure is no toast: `retry` is set then, for the place where the QR belongs.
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
}): { url: string | null; retry?: () => Promise<void> } {
  const [answer, setAnswer] = useState<{ eventId: string; url: string | null }>()
  // A link of the Ereignis that was open before is no link for this one.
  const current = answer?.eventId === eventId ? answer : undefined
  const url = current?.url ?? null

  const load = useCallback(async () => {
    if (!eventId) return
    try {
      const { link } = await apiClient.generateCheckInLink(eventId, { skipToast: true })
      setAnswer({ eventId, url: `${window.location.origin}${link}` })
    } catch {
      setAnswer({ eventId, url: null })
    }
  }, [eventId])

  useEffect(() => {
    if (!eventId || url || isLoading || personnel.some((p) => p.status === 'available')) return
    void load()
  }, [eventId, url, isLoading, personnel, load])

  return { url, retry: current && !url ? load : undefined }
}
