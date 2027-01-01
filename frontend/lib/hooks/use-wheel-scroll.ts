'use client'

import { useEffect, useRef, type RefObject } from 'react'

/** A looping wheel holds its list this many times and keeps the finger in the middle copy: three
 *  copies of runway each way is further than a fling carries. */
export const WHEEL_LOOPS = 7
const MID = 3
/** After this long without a scroll event the strip rests. */
const SETTLE_MS = 90

/**
 * The scrolling of one column of the time wheel (`components/ui/wheel-picker.tsx`): the row under
 * the band is the value.
 *
 * - The strip follows `index` when it is set from outside, without fighting the finger: a looping
 *   wheel that shows the value in ANY copy stays where it is.
 * - The strip snaps by proximity, so a flick sails through several rows. Once it rests, `onScroll`
 *   lands the row exactly and reports it through `onIndex`.
 * - Near an end of its strip a looping wheel hops back to the middle copy: same rows, unseen.
 *
 * `base` is the row of value 0 in the copy the wheel rests in (0 for a wheel that does not loop).
 */
export function useWheelScroll({
  index,
  count,
  rowHeight,
  loop,
  onIndex,
}: {
  index: number
  count: number
  rowHeight: number
  loop: boolean
  onIndex: (index: number) => void
}): { ref: RefObject<HTMLDivElement | null>; base: number; onScroll: () => void } {
  const ref = useRef<HTMLDivElement>(null)
  const settle = useRef<number | undefined>(undefined)
  const base = loop ? MID * count : 0

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const at = Math.round(el.scrollTop / rowHeight)
    const shown = loop ? ((at % count) + count) % count : at
    if (shown !== index) el.scrollTop = (base + index) * rowHeight
  }, [index, loop, count, base, rowHeight])
  useEffect(() => () => window.clearTimeout(settle.current), [])

  const onScroll = () => {
    window.clearTimeout(settle.current)
    settle.current = window.setTimeout(() => {
      const el = ref.current
      if (!el) return
      const at = Math.round(el.scrollTop / rowHeight)
      const next = loop ? ((at % count) + count) % count : Math.max(0, Math.min(count - 1, at))
      const target = (base + next) * rowHeight
      if (loop && (at < count || at >= (WHEEL_LOOPS - 1) * count)) el.scrollTop = target
      else if (!loop && Math.round(el.scrollTop) !== target) {
        const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches
        el.scrollTo({ top: target, behavior: calm ? 'auto' : 'smooth' })
      }
      if (next !== index) onIndex(next)
    }, SETTLE_MS)
  }

  return { ref, base, onScroll }
}
