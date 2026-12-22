import { useEffect, useSyncExternalStore } from 'react'

import { claimOutageVoice } from '@/lib/api/http'

/**
 * «What is on screen may be old», for the parts of the page that only change their colour: every
 * page head (`data-page-head`, globals.css) and the system bar above it (`ThemeColorSync`) turn
 * amber while a head carries the notice (`ConnectionNotice`). The notice claims it while it
 * shows, so a page without one (/feld, /alarm) stays as it is.
 */
let claims = 0
const listeners = new Set<() => void>()

function change(by: 1 | -1) {
  claims += by
  document.documentElement.toggleAttribute('data-connection-lost', claims > 0)
  listeners.forEach((listener) => listener())
}

/** For the notice in a page head: colours the heads and speaks for the outage while mounted. */
export function useClaimConnectionLost() {
  useOutageVoice()
  useEffect(() => {
    change(1)
    return () => change(-1)
  }, [])
}

/** The calling component says on screen that the server does not answer: no toast says it again
 *  while it is mounted (`claimOutageVoice`). */
export function useOutageVoice() {
  useEffect(() => claimOutageVoice(), [])
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export function useConnectionLost(): boolean {
  return useSyncExternalStore(subscribe, () => claims > 0, () => false)
}
