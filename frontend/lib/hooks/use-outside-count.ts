import { useEffect, useState } from "react"
import type { Map as MlMap } from "maplibre-gl"
import { inView, type ClientBox, type LatLngPoint } from "@/lib/map-view"

/**
 * How many of `points` lie outside the visible map, where `covers` measures the
 * boxes that lie over it. Counted again whenever the map rests. Keep `points` and `covers` stable.
 */
export function useOutsideCount(
  map: MlMap | null,
  points: readonly LatLngPoint[],
  covers: () => ClientBox[],
): number {
  const [count, setCount] = useState(0)
  useEffect(() => {
    if (!map) return
    const recount = () => {
      const boxes = covers()
      setCount(points.filter((point) => !inView(map, point, boxes)).length)
    }
    recount()
    map.on("moveend", recount)
    map.on("resize", recount)
    return () => {
      map.off("moveend", recount)
      map.off("resize", recount)
    }
  }, [map, points, covers])
  return count
}
