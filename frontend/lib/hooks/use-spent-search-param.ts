import { useEffect } from 'react'

/**
 * Take a search parameter off the address bar once the page runs: one that did its work on
 * the server, like the language of `/login?lang=fr` (middleware.ts). Left there, a reload
 * would apply it again. The history entry is replaced; nothing navigates.
 *
 *   useSpentSearchParam('lang')
 */
export function useSpentSearchParam(name: string): void {
  useEffect(() => {
    const url = new URL(window.location.href)
    if (!url.searchParams.has(name)) return
    url.searchParams.delete(name)
    window.history.replaceState(window.history.state, '', url)
  }, [name])
}
