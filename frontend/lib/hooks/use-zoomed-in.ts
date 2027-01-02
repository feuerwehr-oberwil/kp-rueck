import { useEffect, useState } from "react"
import type { Map as MlMap } from "maplibre-gl"

/** Whether `map` stands at `zoom` or closer. False without a map. */
export function useZoomedIn(map: Pick<MlMap, "on" | "off" | "getZoom"> | null, zoom: number): boolean {
  const [zoomedIn, setZoomedIn] = useState(false)
  useEffect(() => {
    if (!map) return
    const read = () => setZoomedIn(map.getZoom() >= zoom)
    read()
    map.on("zoom", read)
    return () => void map.off("zoom", read)
  }, [map, zoom])
  return zoomedIn
}
