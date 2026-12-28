import { useEffect } from 'react'
import { useEffectEvent } from '@/lib/hooks/use-effect-event'
import { keptPhotos, type WaitingPhoto } from '@/lib/waiting-photos'

/**
 * Hands `onFound` the photos this device kept for `scope`, when the form opens and when the
 * scope changes. Not while `disabled` (a form that cannot send), and never the photos of a
 * scope that was left while they were read. A storage that could not be read is read again when
 * the page is visible again or comes online. The caller drops what it already has.
 */
export function useKeptPhotos(scope: string, disabled: boolean, onFound: (photos: WaitingPhoto[]) => void) {
  const found = useEffectEvent(onFound)
  useEffect(() => {
    if (disabled) return
    let closed = false
    /** Being read, or read already. */
    let asked = false
    const read = () => {
      if (asked) return
      asked = true
      void keptPhotos(scope).then(photos => {
        if (photos === null) asked = false
        else if (!closed) found(photos)
      })
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') read()
    }
    read()
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('online', read)
    return () => {
      closed = true
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('online', read)
    }
  }, [scope, disabled])
}
