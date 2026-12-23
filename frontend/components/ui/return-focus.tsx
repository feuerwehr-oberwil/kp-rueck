'use client'

import { useReturnFocus } from '@/lib/hooks/use-return-focus'

/**
 * `useReturnFocus` as a child of a window's content, where it is mounted exactly while the window
 * is open: `DialogContent`, `SheetContent` and `AlertDialogContent` carry it. Radix gives the focus
 * back to its own Trigger only, and nearly every window here opens from state. A window with its
 * own `onCloseAutoFocus` still decides: that runs after this.
 */
export function ReturnFocus() {
  useReturnFocus()
  return null
}
