'use client'

import { useEffect, useState } from 'react'
import { onAppEvent } from '@/lib/app-events'

/** ⌘K / Ctrl+K. `toLowerCase`: Caps Lock or Shift makes it a «K». */
export const isPaletteKey = (e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey'>) =>
  (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k'

/**
 * Whether ⌘K is open, with the keys and the event that open it. Held by the shell, not by the
 * palette: the palette is a lazy chunk, and a ⌘K pressed before it is in opens it when it lands.
 *
 *   <CommandPalette {...useCommandPaletteOpen()} />
 */
export function useCommandPaletteOpen() {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (isPaletteKey(e)) {
        e.preventDefault()
        setOpen((was) => !was)
      }
    }
    document.addEventListener('keydown', down)
    const offOpen = onAppEvent('kp:open-command-palette', () => setOpen(true))
    return () => {
      document.removeEventListener('keydown', down)
      offOpen()
    }
  }, [])

  return { open, onOpenChange: setOpen }
}
