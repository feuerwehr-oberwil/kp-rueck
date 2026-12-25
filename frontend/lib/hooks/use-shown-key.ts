import { useLayoutEffect, useRef, type RefObject } from 'react'

/**
 * What the operator looks at NOW, for an answer that comes after they moved on: the current
 * `key`, and null while there is none or once the component is gone. A window that stays mounted
 * and is opened for one Einsatz after the other reads it when a slow request answers
 * (components/divera/divera-send-dialog.tsx).
 */
export function useShownKey(key: string | null): RefObject<string | null> {
  const shown = useRef<string | null>(null)
  // In the commit itself: an answer can come between it and a passive effect.
  useLayoutEffect(() => {
    shown.current = key
    return () => {
      shown.current = null
    }
  }, [key])
  return shown
}
