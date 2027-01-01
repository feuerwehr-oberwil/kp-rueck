'use client'

import React, { createContext, useContext, useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react'
import { usePathname } from 'next/navigation'
import { toast } from 'sonner'
import { ApiError, apiClient, isRefused, type ApiEvent, type ApiEventUpdate } from '@/lib/api-client'
import type { Event } from '@/lib/types/incidents'
import { isValidUUID } from '@/lib/utils/validation'
import { useAuth } from './auth-context'
import { wsClient } from '@/lib/websocket-client'
import { isRunning, runningCall } from '@/lib/recent-events'
import { usePolling } from '@/lib/hooks/use-polling'
import { onAppEvent } from '@/lib/app-events'
import { translateOutsideReact } from '@/lib/i18n-messages'
import { readItem, readJson, removeItem, writeItem, writeJson } from '@/lib/utils/safe-storage'

/** What the archive dialog sends with «Archivieren» (checkout, the Restliste revision it showed). */
type ArchiveOptions = Parameters<typeof apiClient.archiveEvent>[1]

type TakeAlarms = NonNullable<Parameters<typeof apiClient.createEvent>[0]['take_alarms']>

interface EventContextType {
  selectedEvent: Event | null
  setSelectedEvent: (event: Event | null) => void
  events: Event[]
  /** How many Ereignisse the server has: more than `events.length` when the list is capped. */
  eventsTotal: number
  isLoading: boolean
  isEventLoaded: boolean // Track if localStorage event has been loaded
  /** While the selection is being restored (`!isEventLoaded`): how the Ereignis was called when
   *  this device last had it open, so a title can stand at its width before the read answers.
   *  Null once loaded, and on a device that has none. */
  restoringEvent: RestoringEvent | null
  /** Why the list was not read. While it stands, an empty `events` says nothing: show
   *  «nicht geladen» (`EventsNotLoaded`), never «kein Ereignis». The read repeats by itself. */
  error: string | null
  refreshEvents: () => Promise<void>
  /** `takeAlarms`: alarms on other Ereignisse that come along (`getTakeableAlarms`). */
  createEvent: (name: string, trainingFlag: boolean, autoAttachDivera?: boolean, takeAlarms?: TakeAlarms) => Promise<Event>
  /** A new name, or «Später» on the start panel. */
  updateEvent: (eventId: string, changes: Pick<ApiEventUpdate, 'name' | 'start_panel_closed'>) => Promise<void>
  archiveEvent: (eventId: string, options?: ArchiveOptions) => Promise<void>
  unarchiveEvent: (eventId: string) => Promise<void>
  deleteEvent: (eventId: string) => Promise<void>
  /** Read the open Ereignis again. Every board load calls it, so the archived strip follows a
   *  reload and the polling fallback with the socket down. False only when the read failed
   *  and should be tried again (the load then counts as failed). Stable. */
  rereadSelectedEvent: () => Promise<boolean>
}

const EventContext = createContext<EventContextType | undefined>(undefined)

const SELECTED_EVENT_KEY = 'kp-rueck-selected-event'

/** For the page load that follows: the Microsoft callback leaves its document (app/auth/callback). */
export const rememberEvent = (eventId: string) => writeItem(SELECTED_EVENT_KEY, eventId)
/** How long after a failed read of the list or the remembered Ereignis the next one goes out. */
const REREAD_MS = 10_000
/** The title of the selected Ereignis, remembered beside its id (`restoringEvent`). */
const SELECTED_EVENT_TITLE_KEY = 'kp-rueck-selected-event-title'

type RestoringEvent = Pick<Event, 'id' | 'name' | 'training_flag'>

const isRestoringEvent = (value: unknown): value is RestoringEvent =>
  typeof value === 'object' && value !== null
  && 'id' in value && typeof value.id === 'string'
  && 'name' in value && typeof value.name === 'string'
  && 'training_flag' in value && typeof value.training_flag === 'boolean'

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
  active_until: new Date(apiEvent.active_until),
  incident_count: apiEvent.incident_count,
  alarm_count: apiEvent.alarm_count,
  opened_by_alarm: apiEvent.opened_by_alarm,
  start_panel_closed: apiEvent.start_panel_closed,
})

/** The server's reason why a reading login lost its Ereignis. */
const sayArchived = (error: ApiError) =>
  toast.info(translateOutsideReact('events.archivedStrip.editorsOnlyTitle'), {
    id: 'event-archived-editors-only',
    description: error.message,
  })

export function EventProvider({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, loading: authLoading, sessionUnknown, isViewer } = useAuth()
  const pathname = usePathname()
  const [selectedEvent, setSelectedEventState] = useState<Event | null>(null)
  const [events, setEvents] = useState<Event[]>([])
  const [eventsTotal, setEventsTotal] = useState(0)
  const [isLoading, setIsLoading] = useState(true)
  /** When the list was last asked for; what it says about «running» is as old as that. */
  const [listReadAt, setListReadAt] = useState<Date | null>(null)
  const [isEventLoaded, setIsEventLoaded] = useState(false)
  /** The Ereignis this page load starts on is decided. */
  const [started, setStarted] = useState(false)
  const [restoringEvent, setRestoringEvent] = useState<RestoringEvent | null>(null)
  const [error, setError] = useState<string | null>(null)
  // The remembered Ereignis was not read (no answer, a server fault): it stays remembered.
  const [restoreFailed, setRestoreFailed] = useState(false)
  /** The rows of the newest read of the list, under way or done; none after a failure. */
  const listRead = useRef<Promise<ApiEvent[]>>(Promise.resolve([]))
  // One freshness counter for the answers about the open Ereignis – the re-reads and this
  // desk's own archive/restore answers: only the newest applies, so a read that left before a
  // restore cannot lock the board again. An answer for another Ereignis than the one open now
  // never applies (and a late 404 cannot clear the selection made since).
  const readSeq = useRef(0)
  /** Counts the sign-outs: a list asked for before one says nothing to the next person. */
  const session = useRef(0)
  const selectedIdRef = useRef<string | undefined>(undefined)
  /** Every change of the selection goes through here, so the ref follows at once. */
  const showSelected = useCallback((event: Event | null) => {
    selectedIdRef.current = event?.id
    setSelectedEventState(event)
  }, [])
  /** Take this answer about an Ereignis as the newest: the open one, and its row in the list. */
  const take = useCallback((event: Event) => {
    setEvents((list) => list.map((row) => (row.id === event.id ? event : row)))
    if (event.id !== selectedIdRef.current) return
    readSeq.current++
    setSelectedEventState((current) => (current?.id === event.id ? event : current))
  }, [])

  // Read after hydration (the server knows no title), before the first frame of the app.
  useLayoutEffect(() => {
    const title = readJson(SELECTED_EVENT_TITLE_KEY, isRestoringEvent, null)
    if (title && title.id === readItem(SELECTED_EVENT_KEY)) setRestoringEvent(title)
  }, [])
  useEffect(() => {
    if (!selectedEvent) return
    const { id, name, training_flag } = selectedEvent
    writeJson(SELECTED_EVENT_TITLE_KEY, { id, name, training_flag })
  }, [selectedEvent])

  /** Read the Ereignis this device remembers and open it. Only a 404 forgets it: a server fault
   *  or no network is no proof that it is gone, and in a storm a forgotten Ereignis is opened a
   *  second time (sweep 22.12.2026). */
  const restoreSelected = useCallback(async () => {
    const savedEventId = readItem(SELECTED_EVENT_KEY)
    // An answer counts only while nobody chose another Ereignis meanwhile.
    const stillAsked = () => selectedIdRef.current === undefined && readItem(SELECTED_EVENT_KEY) === savedEventId
    let failed = false
    if (savedEventId && !isValidUUID(savedEventId)) {
      console.warn('Invalid event ID in localStorage, removing:', savedEventId)
      removeItem(SELECTED_EVENT_KEY)
    } else if (savedEventId) {
      // «Loaded» and the restored Ereignis land in ONE step (below), never as two: a render
      // that saw «loaded, no Ereignis» even once would let the board declare itself loaded and
      // empty, and the launch cover would lift onto «Kein Ereignis ausgewählt» (owner, prod,
      // 03.10.2026: that frame, then the restored board).
      try {
        const event = apiEventToEvent(await apiClient.getEvent(savedEventId, { skipToast: true }))
        if (stillAsked()) showSelected(event)
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) {
          if (stillAsked()) removeItem(SELECTED_EVENT_KEY)
        } else if (ApiError.isArchiveRefusal(err)) {
          if (stillAsked()) {
            removeItem(SELECTED_EVENT_KEY)
            sayArchived(err)
          }
        } else if (!isRefused(err)) { // Another refusal (403) will not pass by asking again.
          // The list may name it although the read by id had a fault: «kein Ereignis» beside a
          // list that has it would invite a second one.
          const row = (await listRead.current).find((event) => event.id === savedEventId)
          if (stillAsked() && row) showSelected(apiEventToEvent(row))
          else failed = stillAsked()
        }
      }
    }
    setRestoreFailed(failed)
    setIsEventLoaded(true)
  }, [showSelected])
  useEffect(() => {
    if (authLoading || !isAuthenticated) return
    void restoreSelected()
  }, [authLoading, isAuthenticated, restoreSelected])

  // On logout, drop the selected event (state + localStorage) so the next user
  // on a shared command-post machine doesn't land inside the previous operator's
  // event, and the list: the next sign-in chooses from its own. Only on a real sign-out: not during the initial auth probe, and not while the
  // server did not say who is signed in.
  useEffect(() => {
    if (authLoading || isAuthenticated || sessionUnknown) return
    showSelected(null)
    setRestoringEvent(null)
    session.current++
    setEvents([])
    setEventsTotal(0)
    setListReadAt(null)
    setError(null)
    setStarted(false)
    removeItem(SELECTED_EVENT_KEY)
    removeItem(SELECTED_EVENT_TITLE_KEY)
  }, [authLoading, isAuthenticated, sessionUnknown, showSelected])

  // Save selected event to localStorage when it changes
  const setSelectedEvent = useCallback((event: Event | null) => {
    if (event) {
      // Validate event ID before setting - reject invalid events
      if (!event.id || !isValidUUID(event.id)) {
        console.warn('Attempted to select event with invalid ID:', event.id)
        // Don't set invalid events - keep current selection
        return
      }
      showSelected(event)
      writeItem(SELECTED_EVENT_KEY, event.id)
    } else {
      showSelected(null)
      removeItem(SELECTED_EVENT_KEY)
    }
  }, [showSelected])

  // The last error stands until a read gets through: cleared at the start, «nicht geladen» and
  // «wird geladen» would take turns while the server is down.
  const readEvents = useCallback(async (options?: { skipToast: boolean }) => {
    setIsLoading(true)
    const askedAt = new Date()
    const askedIn = session.current
    try {
      const read = apiClient.getEvents(true, options) // Include archived
      listRead.current = read.then((response) => response.events, () => [])
      const response = await read
      if (askedIn !== session.current) return
      setEvents(response.events.map(apiEventToEvent))
      setEventsTotal(response.total)
      setListReadAt(askedAt)
      setError(null)
    } catch (err) {
      if (askedIn === session.current) setError(err instanceof Error ? err.message : 'Failed to load events')
    } finally {
      if (askedIn === session.current) setIsLoading(false)
    }
  }, [])
  const refreshEvents = useCallback(() => readEvents(), [readEvents])

  // What was not read is read again, without a toast each time. Also in a hidden tab: a wall
  // screen has nobody to bring it to the front.
  const readAgain = useCallback(
    () => Promise.all([restoreFailed ? restoreSelected() : undefined, error !== null ? readEvents({ skipToast: true }) : undefined]),
    [restoreFailed, restoreSelected, error, readEvents],
  )
  usePolling(readAgain, {
    intervalMs: REREAD_MS,
    enabled: isAuthenticated && (restoreFailed || error !== null),
    immediate: false,
    pauseWhenHidden: false,
  })

  const createEvent = useCallback(async (name: string, trainingFlag: boolean, autoAttachDivera: boolean = false, takeAlarms: TakeAlarms = []): Promise<Event> => {
    const apiEvent = await apiClient.createEvent({ name, training_flag: trainingFlag, auto_attach_divera: autoAttachDivera, take_alarms: takeAlarms })
    const event = apiEventToEvent(apiEvent)
    await refreshEvents()
    return event
  }, [refreshEvents])

  // Another desk archived, restored or deleted an Ereignis (mock pick 14): the open one is
  // read again, so the board shows its archived strip and locks «Neuer Einsatz» at once, and
  // the lists follow. A socket that comes back reads it again too – a push sent while it was
  // down is lost – and so does every board load. Only the state: the selection itself
  // (localStorage) stays, unless a 404 says it was deleted. A read overtaken by a newer answer
  // or another selection counts as done.
  // A reading login loses an archived Ereignis (the server refuses it): the selection goes, and one
  // toast says why.
  const rereading = useRef(0)
  const rereadSelectedEvent = useCallback(async (): Promise<boolean> => {
    const eventId = selectedIdRef.current
    if (!eventId) return true
    const read = ++readSeq.current
    rereading.current++
    const stillNewest = () => read === readSeq.current && selectedIdRef.current === eventId
    try {
      const event = apiEventToEvent(await apiClient.getEvent(eventId, { skipToast: true }))
      if (stillNewest()) take(event)
      return true
    } catch (error: unknown) {
      if (!stillNewest()) return true
      if (error instanceof ApiError && error.status === 404) {
        setSelectedEvent(null)
        return true
      }
      if (ApiError.isArchiveRefusal(error)) {
        setSelectedEvent(null)
        sayArchived(error)
        void readEvents({ skipToast: true }) // The list still offers it as running.
        return true
      }
      return false
    } finally {
      rereading.current--
    }
  }, [take, setSelectedEvent, readEvents])
  // Without the push (a socket that is down) a list of the board is refused first. Its refusal may
  // be about the Ereignis open before, so the open one is asked for; that read refuses too, hence
  // the count.
  useEffect(
    () =>
      onAppEvent('kp:archive-refused', () => {
        if (rereading.current === 0) void rereadSelectedEvent()
      }),
    [rereadSelectedEvent],
  )

  // This desk's own archive/restore answer: the acting desk follows it, as it may not hear its
  // own push. A read that left meanwhile may be older or newer than it – the order is unknown,
  // so the Ereignis is read once more instead.
  const applyOwnAnswer = useCallback(async (request: Promise<ApiEvent>) => {
    const before = readSeq.current
    const event = apiEventToEvent(await request)
    if (readSeq.current === before) take(event)
    else void rereadSelectedEvent()
    await refreshEvents()
  }, [take, rereadSelectedEvent, refreshEvents])

  // The archived Ereignis stays open: the board shows its strip, as on every other desk.
  const archiveEvent = useCallback(
    (eventId: string, options?: ArchiveOptions) => applyOwnAnswer(apiClient.archiveEvent(eventId, options)),
    [applyOwnAnswer],
  )

  const unarchiveEvent = useCallback(
    (eventId: string) => applyOwnAnswer(apiClient.unarchiveEvent(eventId)),
    [applyOwnAnswer],
  )

  const updateEvent = useCallback<EventContextType['updateEvent']>(
    (eventId, changes) => applyOwnAnswer(apiClient.updateEvent(eventId, changes)),
    [applyOwnAnswer],
  )

  const deleteEvent = useCallback(async (eventId: string) => {
    await apiClient.deleteEvent(eventId)
    if (selectedEvent?.id === eventId) {
      setSelectedEvent(null)
    }
    await refreshEvents()
  }, [selectedEvent, setSelectedEvent, refreshEvents])

  useEffect(() => {
    if (authLoading || !isAuthenticated) return
    // Without an open Ereignis too: an alarm may open the one this screen has to show.
    const offEvent = wsClient.on('event_update', ({ event_id }) => {
      if (event_id === null || event_id === selectedIdRef.current) void rereadSelectedEvent()
      void refreshEvents()
    })
    let last = wsClient.getStatus()
    const offStatus = wsClient.onStatusChange((status) => {
      if (status === last) return // the subscription replays the current status
      last = status
      if (status !== 'connected') return
      void rereadSelectedEvent()
      void refreshEvents() // the list «Aktuelles Ereignis wählen» shows missed the pushes too
    })
    return () => {
      offEvent()
      offStatus()
    }
  }, [authLoading, isAuthenticated, refreshEvents, rereadSelectedEvent])

  // Load events on mount (only when authenticated). While the session itself is still read, the
  // list counts as loading: «read, and empty» here made pages draw and remember an empty list.
  useEffect(() => {
    if (authLoading) return
    if (!isAuthenticated) {
      setIsLoading(false)
      return
    }

    void refreshEvents()
  }, [authLoading, isAuthenticated, refreshEvents])

  // Opening KP Rück leads to the board of the running call. A screen without an Ereignis takes it at
  // any time. One that remembers an archived or quiet Ereignis takes it while it starts; later the
  // operator's own choice stands, and the board names the call instead (`CallElsewhereStrip`). A
  // wall or a reading phone has nobody to choose, so it follows at any time. Nobody is taken off a
  // running one, so «quiet» is judged by the list and its time: a screen that stands open for days
  // without a push holds an old copy, which is no sign that nobody works there.
  const now = listReadAt ?? new Date()
  const shownRow = events.find((event) => event.id === selectedEvent?.id) ?? selectedEvent
  const follows = isViewer || !!pathname?.startsWith('/display')
  const mayLeave = shownRow === null || ((follows || !started) && !isRunning(shownRow, now))
  const ready = isAuthenticated && isEventLoaded && !restoreFailed
  const call = ready && mayLeave ? runningCall(events, now) : null
  // Until the list is in, «loaded, no Ereignis» would show the start screen for a frame.
  const choosing = ready && !started && mayLeave && listReadAt === null && error === null
  useLayoutEffect(() => {
    if (call) setSelectedEvent(call)
    else if (isEventLoaded && !choosing) setStarted(true)
  }, [call, isEventLoaded, choosing, setSelectedEvent])
  const shownLoaded = isEventLoaded && !choosing && !call

  return (
    <EventContext.Provider
      value={{
        selectedEvent,
        setSelectedEvent,
        events,
        eventsTotal,
        isLoading,
        isEventLoaded: shownLoaded,
        restoringEvent: shownLoaded ? null : restoringEvent,
        error,
        refreshEvents,
        createEvent,
        updateEvent,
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
