import { useEffect, useState } from 'react'

/**
 * For a window that has no trigger of its own: remembers the control that had the focus when it
 * opened, and gives the focus back when it goes. A focus somebody else took meanwhile stays there.
 * It runs before a window that opens in the same step takes the focus.
 */
export function useReturnFocus() {
  // Read on the first render: after that the window has the focus itself.
  const [opener] = useState(() =>
    typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null,
  )
  useEffect(
    () => () => {
      if (document.activeElement === document.body) opener?.focus({ preventScroll: true })
    },
    [opener],
  )
}
