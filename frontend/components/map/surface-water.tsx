"use client"

/**
 * The federal surface-water map under everything else on the Lagekarte (lib/surface-water.ts).
 *
 * Always MOUNTED, like the rain radar: a layer that mounts later lands on top of the lines. «Off»
 * is `visibility: none`, and MapLibre asks for no tile of a source that nothing visible draws.
 */

import { useEffect, useState } from "react"
import type { Map as MlMap } from "maplibre-gl"
import { Layer, Source } from "react-map-gl/maplibre"
import { vis } from "@/lib/map-view"
import { SURFACE_WATER_OPACITY, SURFACE_WATER_SOURCE_ID, SURFACE_WATER_TILES } from "@/lib/surface-water"

const PAINT = { "raster-opacity": SURFACE_WATER_OPACITY, "raster-fade-duration": 0 }

export function SurfaceWaterLayer({ visible }: { visible: boolean }) {
  return (
    <Source id={SURFACE_WATER_SOURCE_ID} type="raster" {...SURFACE_WATER_TILES}>
      <Layer id="surface-water-layer" type="raster" layout={vis(visible)} paint={PAINT} />
    </Source>
  )
}

/** True while the federal service does not answer – then a map without violet says nothing. */
export function useSurfaceWaterFailed(map: MlMap | null, visible: boolean): boolean {
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!map || !visible) return
    const onError = (event: object) => {
      if ("sourceId" in event && event.sourceId === SURFACE_WATER_SOURCE_ID) setFailed(true)
    }
    const onData = (event: { sourceId?: string; tile?: unknown }) => {
      if (event.sourceId === SURFACE_WATER_SOURCE_ID && event.tile) setFailed(false)
    }
    map.on("error", onError)
    map.on("sourcedata", onData)
    return () => {
      map.off("error", onError)
      map.off("sourcedata", onData)
      setFailed(false)
    }
  }, [map, visible])
  return failed
}
