'use client'

/**
 * The Appell's roll-call for a page: `lib/appell-store.ts` bound to React and to the server.
 *
 * - The store lives for one visit of the page (the page keys it by Ereignis and signed-in user).
 *   Leaving closes it: it sends nothing after that. A write that is still on its way then is
 *   waited for; a «no» or a missing answer still reaches the operator as a toast.
 * - The list is the shared roster read (`queryKeys.eventRoster`). Another device's change comes in
 *   through the socket bridge; this tab's own writes carry `TAB_ORIGIN`, so their echo reads
 *   nothing again (`lib/own-push.ts`) – the page applied the answer itself. After a write
 *   without an answer no echo is skipped any more.
 * - Leaving the page reads the board and the roster once when the visit SENT a write, answered
 *   or not, because those echoes were skipped.
 * - A tab that closes while a write is on its way asks first.
 * - ⌘Z / Ctrl+Z takes a step back, with Shift it redoes one. A text field keeps its own undo,
 *   and with no step to take the chord stays the app's.
 */

import { useEffect, useState, useSyncExternalStore } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import { apiClient, type ApiPersonnelListItem } from '@/lib/api-client'
import { AppellStore, type AppellHooks, type AppellSnapshot } from '@/lib/appell-store'
import { useEffectEvent } from '@/lib/hooks/use-effect-event'
import { useOperations } from '@/lib/contexts/operations-context'
import { skipOwnEcho, TAB_ORIGIN } from '@/lib/own-push'
import { queryKeys } from '@/lib/query/keys'
import { useReader } from '@/lib/query/reader'

export interface Appell extends AppellSnapshot {
  store: AppellStore
  /** No list has come yet. */
  loading: boolean
  /** The list did not load and there is none to show. */
  failed: boolean
  /** Reads the list again; the store has it when this resolves. */
  reload: () => Promise<void>
}

/** What the page tells the operator about a «no» and about a write without an answer. `left`:
 *  the page is gone, so only a toast still reaches them. */
export type AppellSays = Pick<AppellHooks, 'onUnsaved' | 'onPartial'> & {
  onRefused(...args: [...Parameters<AppellHooks['onRefused']>, left: boolean]): void
}

export function useAppell(eventId: string, eventStart: string | null, says: AppellSays): Appell {
  const queryClient = useQueryClient()
  const { refreshOperations } = useOperations()
  const queryKey = queryKeys.eventRoster.of(useReader(), eventId)

  // A list the board read already shows at once; the page's own read follows.
  const [store] = useState(() => {
    const made = new AppellStore(eventId, eventStart, apiClient, TAB_ORIGIN)
    const cached = queryClient.getQueryData<ApiPersonnelListItem[]>(queryKey)
    if (cached) made.setList(cached)
    return made
  })
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)

  const roster = useQuery({
    queryKey,
    // A list asked for before a write was answered shows the row as it was: read again. The
    // store takes the list here, in the tick that checked it: no answer can come between.
    queryFn: async () => {
      for (;;) {
        const writes = store.writes
        const { personnel } = await apiClient.getEventCheckInList(eventId)
        if (writes !== store.writes) continue
        store.setList(personnel)
        return personnel
      }
    },
  })

  const readAgain = useEffectEvent(() => void queryClient.invalidateQueries({ queryKey, exact: true }))
  // The last ones stay after the page is left: a write that is answered late still says so.
  useEffect(() => {
    store.hooks = {
      ...says,
      onRefused: (people, why) => says.onRefused(people, why, store.closed),
      onUnsaved: (people) => {
        skipOwnEcho(false)
        says.onUnsaved(people)
      },
      reload: readAgain,
    }
  }, [store, says])

  const catchUp = useEffectEvent(() => {
    readAgain()
    void queryClient.invalidateQueries({ predicate: queryKeys.eventDiveraResponses.byId(eventId) })
    void refreshOperations()
  })
  useEffect(() => {
    const writesAtOpen = store.writes
    const guard = (event: BeforeUnloadEvent) => {
      if (store.inFlight > 0) event.preventDefault()
    }
    window.addEventListener('beforeunload', guard)
    store.closed = false
    skipOwnEcho(true)
    return () => {
      store.closed = true
      void store.settled().then(() => {
        window.removeEventListener('beforeunload', guard)
        if (store.writes !== writesAtOpen) catchUp()
      })
    }
  }, [store])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'z' || !(event.metaKey || event.ctrlKey) || event.altKey) return
      if (event.target instanceof HTMLElement && event.target.closest('input, textarea, [contenteditable="true"]')) return
      const { canUndo, canRedo } = store.getSnapshot()
      // With no step of its own the chord is the app's (`useUndoShortcut`): the newest undo toast.
      if (!(event.shiftKey ? canRedo : canUndo)) return
      event.preventDefault()
      if (event.shiftKey) store.redo()
      else store.undo()
    }
    // Capture: before the app's listener, which stands down for a chord that is taken.
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [store])

  return {
    ...snapshot,
    store,
    loading: roster.data === undefined && !roster.isError,
    failed: roster.isError && roster.data === undefined,
    reload: async () => void (await roster.refetch()),
  }
}
