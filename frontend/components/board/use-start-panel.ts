"use client"

import { useCallback, useState } from "react"
import { useEvent } from "@/lib/contexts/event-context"
import { useOperations } from "@/lib/contexts/operations-context"
import { isCall } from "@/lib/recent-events"
import type { Event } from "@/lib/types/incidents"

/**
 * When the start panel stands at the right of the board (`start-panel.tsx`).
 *
 * It comes up when the board of a call is opened on this screen and nobody said «Später» for that
 * Ereignis – a fact of the server, so one «Später» counts on every desk. It is decided once per
 * opening: an alarm that joins a board somebody already works on does not push it in. «Später» on
 * one desk (`close`) closes it on all; `hide` only takes it off this one. `available`: the footer
 * shows «Start».
 */
export function useStartPanel({ event, enabled }: { event: Event | null; enabled: boolean }) {
  const { paintedEventId } = useOperations()
  const { updateEvent } = useEvent()
  const available = enabled && !!event && isCall(event) && !event.archived_at
  const [openFor, setOpenFor] = useState<string | null>(null)
  const [decidedFor, setDecidedFor] = useState<string | null>(null)

  const painted = enabled && event !== null && paintedEventId === event.id
  const eventId = event?.id ?? null
  const comesUp = available && !event.start_panel_closed
  if (painted && decidedFor !== eventId) {
    setDecidedFor(eventId)
    setOpenFor(comesUp ? eventId : null)
  }

  const closedForAll = !!event?.start_panel_closed
  const [wasClosed, setWasClosed] = useState(closedForAll)
  if (closedForAll !== wasClosed) {
    setWasClosed(closedForAll)
    if (closedForAll) setOpenFor(null)
  }

  const hide = useCallback(() => setOpenFor(null), [])
  const close = useCallback(() => {
    setOpenFor(null)
    if (!event || event.start_panel_closed) return
    // Not worth a message: the panel is gone here, and it only comes up again after a reload.
    updateEvent(event.id, { start_panel_closed: true }).catch((error: unknown) => {
      console.error("Remembering «Später» failed:", error)
    })
  }, [event, updateEvent])

  return {
    available,
    open: available && openFor === eventId,
    close,
    hide,
    show: useCallback(() => setOpenFor(eventId), [eventId]),
  }
}
