'use client'

/**
 * The Appell's roll-call for a page: `lib/appell-store.ts` bound to React and to the server.
 *
 * - The store lives for one visit of the page (the page keys it by Ereignis and signed-in user).
 *   Leaving closes it: it sends nothing after that. A write that is still on its way then is
 *   waited for; a «no» or a missing answer still reaches the operator as a toast.
 * - The list is a query of its own (`queryKeys.appellRoster`): the list and the write generation
 *   it was read at. One effect hands every fetch to the store, unless a write moved since.
 * - Another device's change comes in through the socket bridge. This tab's own writes carry
 *   `TAB_ORIGIN`, so their echo reads nothing again (`lib/own-push.ts`) – the page applied the
 *   answer itself. After a write without an answer no echo is skipped any more.
 * - Leaving the page reads the board and the roster once when the visit SENT a write, answered
 *   or not, because those echoes were skipped.
 * - A tab that closes while a write is on its way asks first.
 * - ⌘Z / Ctrl+Z takes a step back, with Shift it redoes one. A text field keeps its own undo,
 *   and with no step to take the chord stays the app's.
 */

import { useEffect, useState, useSyncExternalStore } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import { apiClient } from '@/lib/api-client'
import { AppellStore, writeGeneration, type AppellHooks, type AppellSnapshot } from '@/lib/appell-store'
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
  const queryKey = queryKeys.appellRoster.of(useReader(), eventId)

  const [store] = useState(() => new AppellStore(eventId, eventStart, apiClient, TAB_ORIGIN))
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)

  const roster = useQuery({
    queryKey,
    // A list asked for before a write was answered shows the row as it was: read again. `stamp`
    // is the write generation the list belongs to.
    queryFn: async () => {
      for (;;) {
        const stamp = writeGeneration()
        const { personnel } = await apiClient.getEventCheckInList(eventId)
        if (stamp === writeGeneration()) return { personnel, stamp }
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

  // Every fetch, also one with an equal list, goes to the store of the page that shows now – if
  // no write moved since it was read. Else it is read again.
  const [listed, setListed] = useState(false)
  useEffect(() => {
    if (!roster.data) return
    if (roster.data.stamp !== writeGeneration()) return readAgain()
    store.setList(roster.data.personnel)
    setListed(true)
  }, [store, roster.data, roster.dataUpdatedAt])

  // Also the Appell's own list: a visit that opened before this one's last write settled read
  // the roster without it, and the echo was skipped.
  const catchUp = useEffectEvent(() => {
    readAgain()
    void queryClient.invalidateQueries({ predicate: queryKeys.eventRoster.byId(eventId) })
    void queryClient.invalidateQueries({ predicate: queryKeys.eventDiveraResponses.byId(eventId) })
    void refreshOperations()
  })
  useEffect(() => {
    const writesAtOpen = writeGeneration()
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
        if (writeGeneration() !== writesAtOpen) catchUp()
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
    // Both say what this page's store has: once it took a list, a later read hides nothing.
    loading: !listed && !roster.isError,
    failed: !listed && roster.isError,
    reload: async () => void (await roster.refetch()),
  }
}
