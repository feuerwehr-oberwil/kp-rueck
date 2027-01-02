import { useEffect } from "react"
import type { Map as MlMap } from "maplibre-gl"
import { isGroundLoaded } from "@/lib/map-layers/ground"

/** A base map that is slow or missing holds the layers back no longer than this. */
export const GROUND_FIRST_MS = 4_000

/** Calls `start` once the base map of the first view is there, at the latest after `GROUND_FIRST_MS`. Keep `start` stable. */
export function useGroundFirst(map: MlMap | null, start: () => void): void {
  useEffect(() => {
    if (!map) return
    const stop = () => {
      clearTimeout(latest)
      map.off("sourcedata", check)
      map.off("idle", check)
    }
    const go = () => {
      stop()
      start()
    }
    const check = () => {
      if (isGroundLoaded(map)) go()
    }
    const latest = setTimeout(go, GROUND_FIRST_MS)
    map.on("sourcedata", check)
    map.on("idle", check)
    return stop
  }, [map, start])
}
