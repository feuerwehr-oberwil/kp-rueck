import { useEffect } from 'react'
import { launchCover } from '@/lib/boot-cover'
import { useEffectEvent } from '@/lib/hooks/use-effect-event'

/** How long a page nobody touches is left alone after its first screen. */
const QUIET_MS = 2_000
/** The operator is about to do something: what opens next is fetched now. */
const SIGNS = ['pointerdown', 'pointermove', 'keydown'] as const

/**
 * Runs `run` once the first screen stands: the launch cover is gone (`lib/boot-cover.ts`) and then
 * the operator moves, taps or types, or nothing happens for `QUIET_MS`. For code the first screen
 * does not need – fetched right after hydration it shares the line and the processor with the
 * board's own data and holds the cover up (measured 22.12.2026). Returns the cancel.
 */
export function afterFirstScreen(run: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let unsubscribe = () => {}
  const stop = () => {
    unsubscribe()
    clearTimeout(timer)
    SIGNS.forEach((sign) => window.removeEventListener(sign, go, true))
  }
  const go = () => {
    stop()
    run()
  }
  const watch = () => {
    if (launchCover.isUp()) return
    unsubscribe()
    timer = setTimeout(go, QUIET_MS)
    SIGNS.forEach((sign) => window.addEventListener(sign, go, true))
  }
  unsubscribe = launchCover.subscribe(watch)
  watch()
  return stop
}

/** `afterFirstScreen` for a component: once per mount. */
export function useAfterFirstScreen(run: () => void) {
  const latest = useEffectEvent(run)
  useEffect(() => afterFirstScreen(() => latest()), [])
}
