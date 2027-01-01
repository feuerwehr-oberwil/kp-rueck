import { useEffect, useState } from 'react'

import { useAuth } from '@/lib/contexts/auth-context'
import { useEffectEvent } from '@/lib/hooks/use-effect-event'

/** The login that has seen the notice, or has shown an Ereignis. Per page load: a PC that starts
 *  again, and the next login, are asked again. */
let answeredLogin: string | null = null

/**
 * Does the wall board show `ViewOnlyNotice` now? Only to a read-only login, and never once an
 * Ereignis (`hasEvent`) was on this screen. `dismissNotice` lets the wall view through.
 */
export function useViewOnlyNotice(hasEvent: boolean) {
  const { user, isViewer } = useAuth()
  const login = user ? `${user.id} ${user.last_login ?? ''}` : null
  const [answered, setAnswered] = useState(answeredLogin)
  const dismissNotice = () => {
    answeredLogin = login
    setAnswered(login)
  }
  const eventShown = useEffectEvent(dismissNotice)
  useEffect(() => {
    if (hasEvent) eventShown()
  }, [hasEvent, login])
  return { showNotice: isViewer && !hasEvent && answered !== login, dismissNotice }
}

/** Seconds left of `from`; calls `onEnd` once at 0. `paused` holds it where it is. */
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
  return left
}
