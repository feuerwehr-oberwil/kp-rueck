'use client'

import { useEffect } from 'react'
import { useEffectEvent } from './use-effect-event'

/**
 * Lets go of something a hidden tab holds: once the tab has been hidden for `afterMs`, `release`
 * runs. A shorter look away does nothing. Off while `enabled` is false.
 *
 * The public demo uses it (components/demo-banner.tsx) to release a hidden tab
 * (lib/tab-release.ts): its socket and polls would keep the sleeping demo awake for as long as
 * the browser keeps the tab.
 *
 *   useHiddenRelease({ enabled: isDemo, afterMs: 10 * 60_000, release: releaseTab })
 */
export function useHiddenRelease({
  enabled,
  afterMs,
  release,
}: {
  enabled: boolean
  afterMs: number
  release: () => void
}): void {
  const releaseNow = useEffectEvent(release)

  useEffect(() => {
    if (!enabled) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        timer ??= setTimeout(releaseNow, afterMs)
        return
      }
      clearTimeout(timer)
      timer = undefined
    }
    onVisibilityChange()
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      clearTimeout(timer)
    }
  }, [enabled, afterMs])
}
