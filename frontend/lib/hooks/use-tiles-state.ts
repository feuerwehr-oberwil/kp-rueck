import { useEffect } from "react"
import type { Map as MlMap, Tile } from "maplibre-gl"

/** How a raster source stands in the current view. `failed`: a tile of the view is missing. */
export type TilesState = "loading" | "ready" | "failed"

/** After the first load, a pan that fetches new tiles counts as loading only when it takes this long. */
const SLOW_MS = 1_000

/**
 * Reports how the raster source `source` stands, from `loading` on: a map without its colours says
 * nothing (surface water, flood areas) while a tile is on its way or missing. Call it from the
 * layer: that mounts with each new map, before its first tile request. MapLibre does not ask again
 * for a tile that stays in view; `uses` is 0 once it has left. Keep `onChange` stable.
 */
export function useTilesState(map: MlMap | null, source: string, visible: boolean, onChange: (state: TilesState) => void): void {
  useEffect(() => {
    if (!map || !visible) return
    const missing = new Set<Pick<Tile, "state" | "uses">>()
    let reported: TilesState = "loading"
    let slow: ReturnType<typeof setTimeout> | null = null
    const stopSlow = () => {
      if (slow !== null) clearTimeout(slow)
      slow = null
    }
    const report = (state: TilesState) => {
      stopSlow()
      if (state === reported) return
      reported = state
      onChange(state)
    }
    // After a frame, never between two: only the frame tells a source that it is visible, and
    // until then an unused one counts as loaded.
    const update = () => {
      for (const tile of missing) if (tile.state !== "errored" || tile.uses === 0) missing.delete(tile)
      if (missing.size > 0) report("failed")
      else if (map.getSource(source) && map.isSourceLoaded(source)) report("ready")
      else if (reported === "failed") report("loading")
      else if (reported === "ready") slow ??= setTimeout(() => report("loading"), SLOW_MS)
    }
    const onError = (event: { type?: string; sourceId?: string; tile?: Tile }) => {
      if (event.sourceId !== source || !event.tile) return
      missing.add(event.tile)
      report("failed")
    }
    onChange("loading")
    map.on("error", onError)
    map.on("render", update)
    return () => {
      stopSlow()
      map.off("error", onError)
      map.off("render", update)
      onChange("loading")
    }
  }, [map, source, visible, onChange])
}
