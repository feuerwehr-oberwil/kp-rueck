import { useEffect, useState } from 'react'
import type { Map as MlMap } from 'maplibre-gl'
import type { GeoBounds } from '@/lib/map-layers/ground'

/** The part of the world `map` shows and its zoom, read again whenever it rests. Null without a map. */
export function useViewBounds(map: MlMap | null): { bounds: GeoBounds; zoom: number } | null {
  const [view, setView] = useState<{ bounds: GeoBounds; zoom: number } | null>(null)
  useEffect(() => {
    if (!map) return
    const read = () => {
      const box = map.getBounds()
      setView({ bounds: [box.getWest(), box.getSouth(), box.getEast(), box.getNorth()], zoom: map.getZoom() })
    }
    read()
    map.on('moveend', read)
    return () => {
      map.off('moveend', read)
      setView(null)
    }
  }, [map])
  return view
}
