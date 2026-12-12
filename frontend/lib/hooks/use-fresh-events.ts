import { useEffect, useState } from "react"

import { useEvent } from "@/lib/contexts/event-context"

/**
 * `useEvent()`, with the Ereignis list read again when the calling screen opens. The context
 * loads the list once per session, so a screen that offers Ereignisse to switch to (the
 * «Welche Übung?» picker) would still offer one archived on another desk since. `fresh` turns
 * true once that read has ended (also when it failed – `error` says so); until then the
 * cached `events` are not to be offered.
 */
export function useFreshEvents() {
  const context = useEvent()
  const { refreshEvents } = context
  const [fresh, setFresh] = useState(false)
  useEffect(() => {
    void refreshEvents().finally(() => setFresh(true))
  }, [refreshEvents])
  return { ...context, fresh }
}
