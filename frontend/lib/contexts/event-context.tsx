'use client'

import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react'
import { ApiError, apiClient, type ApiEvent } from '@/lib/api-client'
import type { Event } from '@/lib/types/incidents'
import { isValidUUID } from '@/lib/utils/validation'
import { useAuth } from './auth-context'
import { wsClient } from '@/lib/websocket-client'

/** What the archive dialog sends with «Archivieren» (checkout, the Restliste revision it showed). */
type ArchiveOptions = Parameters<typeof apiClient.archiveEvent>[1]

interface EventContextType {
  selectedEvent: Event | null
  setSelectedEvent: (event: Event | null) => void
  events: Event[]
  isLoading: boolean
  isEventLoaded: boolean // Track if localStorage event has been loaded
  error: string | null
  refreshEvents: () => Promise<void>
  createEvent: (name: string, trainingFlag: boolean, autoAttachDivera?: boolean) => Promise<Event>
  archiveEvent: (eventId: string, options?: ArchiveOptions) => Promise<void>
  unarchiveEvent: (eventId: string) => Promise<void>
  deleteEvent: (eventId: string) => Promise<void>
  /** Read the open Ereignis again: the board's polling fallback calls it when its version
   *  moved, so the archived strip follows with the socket down. Stable. */
  rereadSelectedEvent: () => void
}

const EventContext = createContext<EventContextType | undefined>(undefined)

const SELECTED_EVENT_KEY = 'kp-rueck-selected-event'

/**
 * Convert API event to frontend Event type
 */
export const apiEventToEvent = (apiEvent: ApiEvent): Event => ({
  id: apiEvent.id,
  name: apiEvent.name,
  training_flag: apiEvent.training_flag,
  created_at: new Date(apiEvent.created_at),
  updated_at: new Date(apiEvent.updated_at),
  archived_at: apiEvent.archived_at ? new Date(apiEvent.archived_at) : null,
  archived_by: apiEvent.archived_by ?? null,
  last_activity_at: new Date(apiEvent.last_activity_at),
  incident_count: apiEvent.incident_count,
})

export function EventProvider({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, loading: authLoading } = useAuth()
  const [selectedEvent, setSelectedEventState] = useState<Event | null>(null)
  const [events, setEvents] = useState<Event[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [isEventLoaded, setIsEventLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // One freshness counter for every answer about the open Ereignis – the re-reads and this
  // desk's own archive/restore answers: only the newest applies, so a read that left before a
  // restore cannot lock the board again, and none started for an earlier selection applies.
  const readSeq = useRef(0)
  const selectedIdRef = useRef<string | undefined>(undefined)
  /** Take this answer about an Ereignis as the newest, if it is the open one. */
  const applyFresh = useCallback((event: Event) => {
    readSeq.current++
    setSelectedEventState((current) => (current?.id === event.id ? event : current))
  }, [])

  // Load selected event from localStorage on mount (only when authenticated)
  useEffect(() => {
    if (authLoading || !isAuthenticated) {
      return
    }

    const savedEventId = localStorage.getItem(SELECTED_EVENT_KEY)
    if (savedEventId) {
      // Validate that the saved ID is a valid UUID before making API call
      if (!isValidUUID(savedEventId)) {
        console.warn('Invalid event ID in localStorage, removing:', savedEventId)
        localStorage.removeItem(SELECTED_EVENT_KEY)
        setIsEventLoaded(true)
        return
      }

      // skipToast: this is a bootstrap probe; a stale event in localStorage
      // shouldn't surface as an "API Fehler" toast — we just clear it.
      // «Loaded» and the restored Ereignis land in ONE callback, never as two steps: a render
      // that saw «loaded, no Ereignis» even once would let the board declare itself loaded and
      // empty, and the launch cover would lift onto «Kein Ereignis ausgewählt» (owner, prod,
      // 03.10.2026: that frame, then the restored board).
      apiClient.getEvent(savedEventId, { skipToast: true })
        .then(apiEvent => {
          setSelectedEventState(apiEventToEvent(apiEvent))
          setIsEventLoaded(true)
        })
        .catch(err => {
          console.warn('Stale event in localStorage, clearing:', err)
          localStorage.removeItem(SELECTED_EVENT_KEY)
          setIsEventLoaded(true)
        })
    } else {
      setIsEventLoaded(true)
    }
  }, [authLoading, isAuthenticated])

  // On logout, drop the selected event (state + localStorage) so the next user
  // on a shared command-post machine doesn't land inside the previous operator's
  // event. Guarded by authLoading so it only fires on a real sign-out, not during
  // the initial auth probe.
  useEffect(() => {
    if (authLoading || isAuthenticated) return
    setSelectedEventState(null)
    localStorage.removeItem(SELECTED_EVENT_KEY)
  }, [authLoading, isAuthenticated])

  // Save selected event to localStorage when it changes
  const setSelectedEvent = useCallback((event: Event | null) => {
    if (event) {
      // Validate event ID before setting - reject invalid events
      if (!event.id || !isValidUUID(event.id)) {
        console.warn('Attempted to select event with invalid ID:', event.id)
        // Don't set invalid events - keep current selection
        return
      }
      setSelectedEventState(event)
      localStorage.setItem(SELECTED_EVENT_KEY, event.id)
    } else {
      setSelectedEventState(null)
      localStorage.removeItem(SELECTED_EVENT_KEY)
    }
  }, [])

  const refreshEvents = useCallback(async () => {
    setIsLoading(true)
    setError(null)
    try {
      const response = await apiClient.getEvents(true) // Include archived
      setEvents(response.events.map(apiEventToEvent))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load events')
    } finally {
      setIsLoading(false)
    }
  }, [])

  const createEvent = useCallback(async (name: string, trainingFlag: boolean, autoAttachDivera: boolean = false): Promise<Event> => {
    const apiEvent = await apiClient.createEvent({ name, training_flag: trainingFlag, auto_attach_divera: autoAttachDivera })
    const event = apiEventToEvent(apiEvent)
    await refreshEvents()
    return event
  }, [refreshEvents])

  // The archived Ereignis stays open: the board shows its strip, as on every other desk.
  const archiveEvent = useCallback(async (eventId: string, options?: ArchiveOptions) => {
    applyFresh(apiEventToEvent(await apiClient.archiveEvent(eventId, options)))
    await refreshEvents()
  }, [applyFresh, refreshEvents])

  // The restoring desk unlocks from its own answer – it may not hear its own push.
  const unarchiveEvent = useCallback(async (eventId: string) => {
    applyFresh(apiEventToEvent(await apiClient.unarchiveEvent(eventId)))
    await refreshEvents()
  }, [applyFresh, refreshEvents])

  const deleteEvent = useCallback(async (eventId: string) => {
    await apiClient.deleteEvent(eventId)
    if (selectedEvent?.id === eventId) {
      setSelectedEvent(null)
    }
    await refreshEvents()
  }, [selectedEvent, setSelectedEvent, refreshEvents])

  // Another desk archived, restored or deleted an Ereignis (mock pick 14): the open one is
  // read again, so the board shows its archived strip and locks «Neuer Einsatz» at once, and
  // the lists follow. A socket that comes back reads it again too – a push sent while it was
  // down is lost – and so does the board's polling fallback (`rereadSelectedEvent`). Only the
  // state: the selection itself (localStorage) stays, unless a 404 says it was deleted.
  const rereadSelectedEvent = useCallback(() => {
    const eventId = selectedIdRef.current
    if (!eventId) return
    const read = ++readSeq.current
    apiClient.getEvent(eventId, { skipToast: true })
      .then((apiEvent) => {
        if (read === readSeq.current) applyFresh(apiEventToEvent(apiEvent))
      })
      .catch((error: unknown) => {
        if (read !== readSeq.current) return
        if (error instanceof ApiError && error.status === 404) setSelectedEvent(null)
      })
  }, [applyFresh, setSelectedEvent])

  const selectedEventId = selectedEvent?.id
  useEffect(() => {
    selectedIdRef.current = selectedEventId
    readSeq.current++ // a read for the previous selection no longer applies
    if (!selectedEventId) return
    const offEvent = wsClient.on('event_update', ({ event_id }) => {
      if (event_id === null || event_id === selectedEventId) rereadSelectedEvent()
      void refreshEvents()
    })
    let last = wsClient.getStatus()
    const offStatus = wsClient.onStatusChange((status) => {
      if (status === last) return // the subscription replays the current status
      last = status
      if (status === 'connected') rereadSelectedEvent()
    })
    return () => {
      offEvent()
      offStatus()
    }
  }, [selectedEventId, refreshEvents, rereadSelectedEvent])

  // Load events on mount (only when authenticated)
  useEffect(() => {
    if (authLoading || !isAuthenticated) {
      setIsLoading(false)
      return
    }

    void refreshEvents()
  }, [authLoading, isAuthenticated, refreshEvents])

  return (
    <EventContext.Provider
      value={{
        selectedEvent,
        setSelectedEvent,
        events,
        isLoading,
        isEventLoaded,
        error,
        refreshEvents,
        createEvent,
        archiveEvent,
        unarchiveEvent,
        deleteEvent,
        rereadSelectedEvent,
      }}
    >
      {children}
    </EventContext.Provider>
  )
}

export function useEvent() {
  const context = useContext(EventContext)
  if (!context) {
    throw new Error('useEvent must be used within EventProvider')
  }
  return context
}
