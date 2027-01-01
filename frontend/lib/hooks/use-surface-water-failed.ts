import { useEffect, useState } from "react"
import type { Map as MlMap, Tile } from "maplibre-gl"
import { SURFACE_WATER_SOURCE_ID } from "@/lib/surface-water"

/**
 * True while a tile of the current view did not arrive – then a map without violet says nothing.
 * MapLibre does not ask again for a tile that stays in view; `uses` is 0 once it has left.
 */
export function useSurfaceWaterFailed(map: MlMap | null, visible: boolean): boolean {
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!map || !visible) return
    const missing = new Set<Pick<Tile, "state" | "uses">>()
    const update = () => {
      for (const tile of missing) if (tile.state !== "errored" || tile.uses === 0) missing.delete(tile)
      setFailed(missing.size > 0)
    }
    const onError = (event: { type?: string; sourceId?: string; tile?: Tile }) => {
      if (event.sourceId !== SURFACE_WATER_SOURCE_ID || !event.tile) return
      missing.add(event.tile)
      update()
    }
    map.on("error", onError)
    map.on("sourcedata", update)
    map.on("idle", update)
    return () => {
      map.off("error", onError)
      map.off("sourcedata", update)
      map.off("idle", update)
      setFailed(false)
    }
  }, [map, visible])
  return failed
}
