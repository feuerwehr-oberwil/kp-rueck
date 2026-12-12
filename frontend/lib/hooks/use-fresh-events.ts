import { useEffect } from "react"

import { useEvent } from "@/lib/contexts/event-context"

/**
 * `useEvent()`, with the Ereignis list read again when the calling screen opens. The context
 * loads the list once per session, so a screen that offers Ereignisse to switch to (the
 * «Welche Übung?» picker) would still offer one archived on another desk since.
 */
export function useFreshEvents() {
  const context = useEvent()
  const { refreshEvents } = context
  useEffect(() => {
    void refreshEvents()
  }, [refreshEvents])
  return context
}
