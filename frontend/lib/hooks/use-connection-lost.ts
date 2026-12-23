import { useEffect } from 'react'

import { claimOutageVoice } from '@/lib/api/http'
import { useHasRootFlag, useRootFlag } from '@/lib/hooks/use-root-flag'

/**
 * «What is on screen may be old», for the parts of the page that only change their colour: every
 * page head (`data-page-head`, globals.css) and the system bar above it (`ThemeColorSync`) turn
 * amber while a head carries the notice (`ConnectionNotice`). The notice claims it while it
 * shows, so a page without one (/feld, /alarm) stays as it is.
 */
const FLAG = 'data-connection-lost'

/** For the notice in a page head: colours the heads and speaks for the outage while mounted.
 *  `neverLoaded`: nothing has come yet, so it speaks for every failed read as well. */
export function useClaimConnectionLost({ neverLoaded }: { neverLoaded: boolean }) {
  useOutageVoice({ reads: neverLoaded })
  useRootFlag(FLAG)
}

export const useConnectionLost = () => useHasRootFlag(FLAG)

/** The calling component says on screen that the server does not answer: no toast says it again
 *  while it is mounted (`claimOutageVoice`). `reads`: nor that a read failed. */
export function useOutageVoice({ reads }: { reads: boolean }) {
  useEffect(() => claimOutageVoice({ reads }), [reads])
}
