import { useEffect } from 'react'
import { useEffectEvent } from '@/lib/hooks/use-effect-event'
import { keptPhotos, type WaitingPhoto } from '@/lib/waiting-photos'

/**
 * Hands `onFound` the photos this device kept for `scope`, when the form opens and when the
 * scope changes. Not while `disabled` (a form that cannot send), and never the photos of a
 * scope that was left while they were read. The caller drops what it already has.
 */
export function useKeptPhotos(scope: string, disabled: boolean, onFound: (photos: WaitingPhoto[]) => void) {
  const found = useEffectEvent(onFound)
  useEffect(() => {
    if (disabled) return
    let closed = false
    void keptPhotos(scope).then(photos => {
      if (!closed) found(photos)
    })
    return () => {
      closed = true
    }
  }, [scope, disabled])
}
