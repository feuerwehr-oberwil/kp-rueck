import { useCallback, useEffect, useRef, useState } from 'react'

import { apiClient } from '@/lib/api-client'
import type { Person } from '@/lib/contexts/personnel-context'

/**
 * The check-in link behind the QR in the personnel sidebar, fetched once by itself while nobody is
 * available. Nobody pressed a button for it, so a failure is no toast: `retry` is set then, for the
 * place where the QR belongs.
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
  /** The Ereignis a request is under way for: one at a time, and an answer for another is dropped. */
  const asked = useRef<string>(undefined)

  const load = useCallback(async () => {
    if (!eventId || asked.current === eventId) return
    asked.current = eventId
    const link = await apiClient.generateCheckInLink(eventId, { skipToast: true }).then((answer) => answer.link, () => null)
    if (asked.current !== eventId) return
    asked.current = undefined
    setAnswer({ eventId, url: link && `${window.location.origin}${link}` })
  }, [eventId])

  const answered = !!current
  useEffect(() => {
    if (!eventId || answered || isLoading || personnel.some((p) => p.status === 'available')) return
    void load()
  }, [eventId, answered, isLoading, personnel, load])

  return { url, retry: current && !url ? load : undefined }
}
