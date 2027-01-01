import { useEffect, useState } from 'react'

import { useAuth } from '@/lib/contexts/auth-context'
import { useEffectEvent } from '@/lib/hooks/use-effect-event'

/** The login that has seen the notice, or has shown an Ereignis. Per page load: a PC that starts
 *  again, and the next login, are asked again. */
let answeredLogin: string | null = null
/** The login that has shown an Ereignis here. Kept through a reload of this tab. */
const EVENT_LOGIN_KEY = 'kp-wall-had-event'

function eventLogin(): string | null {
  try {
    return sessionStorage.getItem(EVENT_LOGIN_KEY)
  } catch {
    return null // on the server, or with storage switched off
  }
}

/**
 * Does the wall board show `ViewOnlyNotice` now? Only to a read-only login, and never once an
 * Ereignis (`hasEvent`) was on this screen. `dismissNotice` lets the wall view through.
 */
export function useViewOnlyNotice(hasEvent: boolean) {
  const { user, isViewer } = useAuth()
  const login = user ? `${user.id} ${user.last_login ?? ''}` : null
  const [answered, setAnswered] = useState(() => answeredLogin ?? eventLogin())
  const dismissNotice = () => {
    answeredLogin = login
    setAnswered(login)
  }
  const eventShown = useEffectEvent(() => {
    dismissNotice()
    try {
      if (login) sessionStorage.setItem(EVENT_LOGIN_KEY, login)
    } catch {
      // Storage switched off: after a reload the notice may show for 20 seconds.
    }
  })
  useEffect(() => {
    if (hasEvent) eventShown()
  }, [hasEvent, login])
  return { showNotice: isViewer && !hasEvent && answered !== login, dismissNotice }
}

const INPUT_EVENTS = ['pointerdown', 'pointermove', 'wheel', 'keydown'] as const

/** Seconds left of `from`; calls `onEnd` once at 0. Any input starts it again: somebody is there.
 *  `paused` holds it where it is. */
export function useCountdown(from: number, paused: boolean, onEnd: () => void): number {
  const [left, setLeft] = useState(from)
  const end = useEffectEvent(onEnd)
  useEffect(() => {
    if (paused) return
    if (left <= 0) {
      end()
      return
    }
    const timer = setTimeout(() => setLeft(left - 1), 1000)
    return () => clearTimeout(timer)
  }, [left, paused])
  useEffect(() => {
    const restart = () => setLeft(from)
    for (const name of INPUT_EVENTS) window.addEventListener(name, restart, { passive: true })
    return () => {
      for (const name of INPUT_EVENTS) window.removeEventListener(name, restart)
    }
  }, [from])
  return left
}
