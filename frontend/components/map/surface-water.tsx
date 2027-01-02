"use client"

/**
 * The federal surface-water map under everything else on the Lagekarte (lib/surface-water.ts).
 *
 * Always MOUNTED, like the rain radar: a layer that mounts later lands on top of the lines. «Off»
 * is `visibility: none`, and MapLibre asks for no tile of a source that nothing visible draws.
 */

import { Layer, Source, useMap } from "react-map-gl/maplibre"
import { useTilesState, type TilesState } from "@/lib/hooks/use-tiles-state"
import { vis } from "@/lib/map-view"
import { SURFACE_WATER_OPACITY, SURFACE_WATER_SOURCE_ID, SURFACE_WATER_TILES } from "@/lib/surface-water"

const PAINT = { "raster-opacity": SURFACE_WATER_OPACITY, "raster-fade-duration": 0 }

interface SurfaceWaterLayerProps {
  visible: boolean
  /** Whether the federal service has given every tile of the view. Keep it stable (a state setter). */
  onStateChange: (state: TilesState) => void
}

export function SurfaceWaterLayer({ visible, onStateChange }: SurfaceWaterLayerProps) {
  const map = useMap().current?.getMap() ?? null
  useTilesState(map, SURFACE_WATER_SOURCE_ID, visible, onStateChange)
  return (
    <Source id={SURFACE_WATER_SOURCE_ID} type="raster" {...SURFACE_WATER_TILES}>
      <Layer id="surface-water-layer" type="raster" layout={vis(visible)} paint={PAINT} />
    </Source>
  )
}
