import { useEffect } from 'react'

import { useEffectEvent } from '@/lib/hooks/use-effect-event'

/**
 * Take a search parameter off the address bar once the page runs: one that did its work on
 * the server, like the language of `/login?lang=fr` (middleware.ts), or one the page acts on
 * once, like the board's `/?verlauf=1` (`onSpent` gets its value first). Left there, a reload
 * would apply it again. The history entry is replaced; nothing navigates.
 *
 *   useSpentSearchParam('lang')
 *   useSpentSearchParam('verlauf', () => openJournal())
 */
export function useSpentSearchParam(name: string, onSpent?: (value: string) => void): void {
  const spend = useEffectEvent((value: string) => onSpent?.(value))
  useEffect(() => {
    const url = new URL(window.location.href)
    const value = url.searchParams.get(name)
    if (value === null) return
    spend(value)
    url.searchParams.delete(name)
    window.history.replaceState(window.history.state, '', url)
  }, [name])
}
