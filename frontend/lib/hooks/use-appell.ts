'use client'

/**
 * The Appell's roll-call for a page: `lib/appell-store.ts` bound to React and to the server.
 *
 * - The list is the shared roster read (`queryKeys.eventRoster`). Another device's change comes in
 *   through the socket bridge; this tab's own writes carry `TAB_ORIGIN`, so their echo reads
 *   nothing again (`lib/own-push.ts`).
 * - The store lives as long as the tab works on the Ereignis, not as long as the page: a write
 *   that got no answer is still there after a look at the board, and goes out again when the
 *   socket is back.
 * - Leaving the page reads the board once, because the echoes that would have done it were skipped.
 * - ⌘Z / Ctrl+Z takes a step back, with Shift it redoes one. A text field keeps its own undo.
 */

import { useEffect, useSyncExternalStore } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import { apiClient } from '@/lib/api-client'
import { AppellStore, type AppellSnapshot } from '@/lib/appell-store'
import { useEffectEvent } from '@/lib/hooks/use-effect-event'
import { useOperations } from '@/lib/contexts/operations-context'
import { TAB_ORIGIN } from '@/lib/own-push'
import { queryKeys } from '@/lib/query/keys'
import { useReader } from '@/lib/query/reader'
import { wsClient } from '@/lib/websocket-client'

let current: { store: AppellStore; dispose: () => void } | null = null

/** The tab's store for `eventId`. Another Ereignis gets a new one. */
function storeFor(eventId: string, eventStart: string | null): AppellStore {
  if (current?.store.eventId === eventId) return current.store
  current?.dispose()
  const store = new AppellStore(eventId, eventStart, apiClient, TAB_ORIGIN)
  const offSocket = wsClient.onStatusChange((status) => {
    if (status === 'connected') store.retry()
  })
  // A tab that closes takes its unsent writes with it: the browser asks first.
  const guard = (event: BeforeUnloadEvent) => {
    if (store.getSnapshot().saving > 0) event.preventDefault()
  }
  window.addEventListener('beforeunload', guard)
  current = {
    store,
    dispose: () => {
      offSocket()
      window.removeEventListener('beforeunload', guard)
    },
  }
  return store
}

export interface Appell extends AppellSnapshot {
  store: AppellStore
  /** No list has come yet. */
  loading: boolean
  /** The list did not load and there is none to show. */
  failed: boolean
  reload: () => Promise<unknown>
}

/** `hooks`: what the page does with a «no» from the server (`AppellStore.hooks`). */
export function useAppell(eventId: string, eventStart: string | null, hooks: AppellStore['hooks']): Appell {
  const store = storeFor(eventId, eventStart)
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const queryClient = useQueryClient()
  const { refreshOperations } = useOperations()
  const queryKey = queryKeys.eventRoster.of(useReader(), eventId)

  const roster = useQuery({
    queryKey,
    // A list asked for before a write was answered shows the row as it was: read again.
    queryFn: async () => {
      for (;;) {
        const writes = store.writes
        const { personnel } = await apiClient.getEventCheckInList(eventId)
        if (writes === store.writes) return personnel
      }
    },
  })
  useEffect(() => {
    if (roster.data) store.setList(roster.data)
  }, [store, roster.data])

  useEffect(() => {
    store.hooks = hooks
  }, [store, hooks])

  const catchUp = useEffectEvent(() => {
    void queryClient.invalidateQueries({ queryKey, exact: true })
    void queryClient.invalidateQueries({ predicate: queryKeys.eventDiveraResponses.byId(eventId) })
    void refreshOperations()
  })
  useEffect(() => {
    const writesAtOpen = store.writes
    return () => {
      void store.settled().then(() => {
        if (store.writes !== writesAtOpen) catchUp()
      })
    }
  }, [store])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'z' || !(event.metaKey || event.ctrlKey) || event.altKey) return
      if (event.target instanceof HTMLElement && event.target.closest('input, textarea, [contenteditable="true"]')) return
      event.preventDefault()
      if (event.shiftKey) store.redo()
      else store.undo()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [store])

  return {
    ...snapshot,
    store,
    loading: roster.data === undefined && !roster.isError,
    failed: roster.isError && roster.data === undefined,
    reload: roster.refetch,
  }
}
