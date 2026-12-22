import { useEffect, useState } from 'react'
import { isTypingTarget } from '@/lib/typing-target'

/**
 * For a window that has no trigger of its own: remembers the control that had the focus when it
 * opened, and gives the focus back when it goes. A focus somebody else took meanwhile stays there.
 * It runs before a window that opens in the same step takes the focus. On a touch screen a text
 * field does not get it back: that would raise the on-screen keyboard again.
 */
export function useReturnFocus() {
  // Read on the first render: after that the window has the focus itself.
  const [opener] = useState(() =>
    typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null,
  )
  useEffect(
    () => () => {
      if (document.activeElement !== document.body) return
      if (isTypingTarget(opener) && window.matchMedia('(pointer: coarse)').matches) return
      opener?.focus({ preventScroll: true })
    },
    [opener],
  )
}
