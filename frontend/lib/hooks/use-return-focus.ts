import { useEffect, useState } from 'react'
import { isTypingTarget } from '@/lib/typing-target'

/** What opened each window that is open now, the newest last. */
const openWindows: HTMLElement[][] = []

/**
 * The focused control and, when it sits in a menu or in another window, what opened that: a menu
 * item and a button in a sheet that hands over («Links & QR» → Appell) are gone when the new
 * window closes. So is the ✕ of a thing the window deleted: its list carries `data-focus-home`
 * (and `tabIndex={-1}`), and the next Tab goes on from there.
 */
function openers(): HTMLElement[] {
  const control = document.activeElement
  if (!(control instanceof HTMLElement) || control === document.body) return []
  const menu = control.closest('[role="menu"]')
  const trigger = menu && document.getElementById(menu.getAttribute('aria-labelledby') ?? '')
  const inWindow = (trigger ?? control).closest('[role="dialog"], [role="alertdialog"]')
  const home = control.closest<HTMLElement>('[data-focus-home]')
  return [control, ...(trigger ? [trigger] : []), ...(home ? [home] : []), ...(inWindow ? (openWindows.at(-1) ?? []) : [])]
}

/**
 * For a window that has no trigger of its own: remembers the control that had the focus when it
 * opened, and gives the focus back when it goes. A focus somebody else took meanwhile stays there.
 * It runs before a window that opens in the same step takes the focus. On a touch screen a text
 * field does not get it back: that would raise the on-screen keyboard again.
 */
export function useReturnFocus() {
  // Read on the first render: after that the window has the focus itself.
  const [chain] = useState(() => (typeof document === 'undefined' ? [] : openers()))
  useEffect(() => {
    openWindows.push(chain)
    return () => {
      openWindows.splice(openWindows.indexOf(chain), 1)
      if (document.activeElement !== document.body) return
      for (const opener of chain) {
        if (isTypingTarget(opener) && window.matchMedia('(pointer: coarse)').matches) return
        opener.focus({ preventScroll: true })
        if (document.activeElement === opener) return
      }
    }
  }, [chain])
}
