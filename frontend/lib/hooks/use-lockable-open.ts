'use client'

import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from 'react'

/**
 * An open/closed flag whose opening `locked` refuses – for a form nothing may open while the
 * situation forbids it, whoever asks (a button, a shortcut, the command palette). A form that
 * is already open stays open when the lock comes, so its text is not thrown away.
 *
 * Usage: `const [open, setOpen] = useLockableOpen(!!selectedEvent?.archived_at)` – the board's
 * «Neuer Einsatz» on an archived Ereignis (app/page.tsx). `setOpen` keeps one identity.
 */
export function useLockableOpen(locked: boolean): [boolean, Dispatch<SetStateAction<boolean>>] {
  const [open, setOpenState] = useState(false)
  const lockedRef = useRef(locked)
  lockedRef.current = locked
  const setOpen = useCallback<Dispatch<SetStateAction<boolean>>>(
    (next) =>
      setOpenState((current) => {
        const wanted = typeof next === 'function' ? next(current) : next
        return wanted && !current && lockedRef.current ? current : wanted
      }),
    [],
  )
  return [open, setOpen]
}
