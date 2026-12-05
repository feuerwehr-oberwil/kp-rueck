import { useEffect } from 'react'
import { useEffectEvent } from '@/lib/hooks/use-effect-event'

interface ViewMap {
  getBounds(): { contains(point: [number, number]): boolean }
  easeTo(options: { center: [number, number] }): unknown
}

/**
 * Brings a picked map point into view when it lies off screen; one on screen stays put. Runs on a
 * new `pickId` only, so a refetch of the same pick (a new `point` object) never pulls the map
 * back. `point` is `[lng, lat]`, MapLibre's order. Used by MapView for the selected Sperrung.
 */
export function useEaseIntoView(map: ViewMap | null, pickId: string | null, point: [number, number] | null) {
  const show = useEffectEvent(() => {
    if (map && point && !map.getBounds().contains(point)) map.easeTo({ center: point })
  })
  useEffect(() => {
    if (map && pickId) show()
  }, [map, pickId])
}
