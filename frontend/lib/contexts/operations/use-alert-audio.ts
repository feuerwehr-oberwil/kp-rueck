"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { useAfterFirstScreen } from "@/lib/first-screen"

/** When a refused alert is tried again, in ms after the try before. */
const RETRY_DELAYS = [0, 500, 1500, 3000]

/**
 * The provider's `<audio>` element for the new-high-priority alert, primed on the
 * first user gesture so a later programmatic `.play()` is not blocked by the
 * browser's autoplay policy. The board load (`use-board-sync`) rings it with `ringAlert`.
 */
export function useAlertAudio() {
  const alertAudioRef = useRef<HTMLAudioElement | null>(null)
  // Browsers block .play() until the user has interacted with the page. Track
  // unlock state so we know whether the alert sound can actually fire and
  // retry without spamming the console.
  const alertAudioUnlockedRef = useRef<boolean>(false)
  // The latest alert that has asked for the sound and has not got it yet: refused before the first
  // gesture and tried again, or the file is still on its way (preload below). A gesture that unlocks
  // the sound meanwhile must not stop it – it is the alert's then. An alert that a newer one has
  // replaced here stops trying.
  const waitingAlertRef = useRef<symbol | null>(null)
  // The file is 220 KB: buffered once the first screen stands, not in front of it. A `play()`
  // before that fetches it by itself.
  const [alertAudioPreload, setAlertAudioPreload] = useState<"none" | "auto">("none")
  useAfterFirstScreen(() => setAlertAudioPreload("auto"))

  // Prime the alert audio element on the first user gesture so subsequent
  // programmatic .play() calls aren't blocked by the browser autoplay policy.
  useEffect(() => {
    if (typeof window === 'undefined') return
    const unlock = () => {
      const audio = alertAudioRef.current
      if (!audio) return
      audio.volume = 0.7
      // Older WebKit answers `play()` with undefined: it played, so it is unlocked.
      const prime: Promise<void> | undefined = audio.play()
      if (prime === undefined) {
        alertAudioUnlockedRef.current = true
        return
      }
      prime
        .then(() => {
          if (alertAudioUnlockedRef.current) return // by an alert, which rings now, or the gesture's other event
          alertAudioUnlockedRef.current = true
          if (waitingAlertRef.current) {
            waitingAlertRef.current = null // it rings now, its next try is not needed
            return
          }
          audio.pause()
          audio.currentTime = 0
        })
        .catch(() => {
          // Some browsers still refuse — leave unlocked=false; we'll retry on the next gesture.
        })
    }
    const opts: AddEventListenerOptions = { once: false, passive: true }
    const handler = () => {
      if (alertAudioUnlockedRef.current) return
      unlock()
    }
    window.addEventListener('pointerdown', handler, opts)
    window.addEventListener('keydown', handler, opts)
    window.addEventListener('touchstart', handler, opts)
    return () => {
      window.removeEventListener('pointerdown', handler, opts)
      window.removeEventListener('keydown', handler, opts)
      window.removeEventListener('touchstart', handler, opts)
    }
  }, [])

  const ringAlert = useCallback(() => {
    const audio = alertAudioRef.current
    if (!audio) return
    const alert = Symbol('alert')
    waitingAlertRef.current = alert
    audio.volume = 0.7
    audio.currentTime = 0
    const tryPlay = (attempt: number) => {
      if (waitingAlertRef.current !== alert) return
      if (attempt >= RETRY_DELAYS.length) {
        waitingAlertRef.current = null
        if (!alertAudioUnlockedRef.current) {
          console.warn('Alert sound suppressed: waiting for first user interaction to unlock audio.')
        }
        return
      }
      window.setTimeout(() => {
        if (waitingAlertRef.current !== alert) return
        // Older WebKit answers `play()` with undefined: it plays, nothing to retry then.
        const playPromise: Promise<void> | undefined = audio.play()
        Promise.resolve(playPromise).then(
          () => {
            if (waitingAlertRef.current === alert) waitingAlertRef.current = null
            alertAudioUnlockedRef.current = true
          },
          () => tryPlay(attempt + 1),
        )
      }, RETRY_DELAYS[attempt])
    }
    tryPlay(0)
  }, [])

  return { alertAudioRef, alertAudioPreload, ringAlert }
}
