import { useEffect, useState } from 'react'
import type { Map as MlMap } from 'maplibre-gl'
import type { GeoBounds } from '@/lib/map-layers/ground'

/** The part of the world `map` shows, read again whenever it rests. Null without a map. */
export function useViewBounds(map: MlMap | null): GeoBounds | null {
  const [bounds, setBounds] = useState<GeoBounds | null>(null)
  useEffect(() => {
    if (!map) return
    const read = () => {
      const view = map.getBounds()
      setBounds([view.getWest(), view.getSouth(), view.getEast(), view.getNorth()])
    }
    read()
    map.on('moveend', read)
    return () => {
      map.off('moveend', read)
      setBounds(null)
    }
  }, [map])
  return bounds
}
