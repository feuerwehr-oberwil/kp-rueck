import { useEffect } from "react"
import type { Map as MlMap } from "maplibre-gl"

/**
 * Keeps the drawn image `id` (null: none) on the map. MapLibre asks for an image while it lays out
 * a tile, also after the style was replaced – so it is added now and whenever it is missing.
 * Keep `draw` stable. The image is twice its size in px, for sharp screens.
 */
export function useMapImage(map: Pick<MlMap, "on" | "off" | "hasImage" | "addImage"> | null, id: string | null, draw: () => ImageData) {
  useEffect(() => {
    if (!map || !id) return
    const add = (missing: { id: string }) => {
      if (missing.id === id && !map.hasImage(id)) map.addImage(id, draw(), { pixelRatio: 2 })
    }
    add({ id })
    map.on("styleimagemissing", add)
    return () => void map.off("styleimagemissing", add)
  }, [map, id, draw])
}
