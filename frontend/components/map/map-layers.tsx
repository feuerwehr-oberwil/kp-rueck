"use client"

/**
 * KP Front's layers on the base map: flood areas as pictures, pipes as lines, hydrants, valves and manholes as
 * signs or dots, in KP Front's colours and sizes. Inside `<BaseMap>`, on the Lagekarte and on paper.
 *
 * Their list comes after the map has started, and a source that mounts late lands on top of the
 * routes and lines. So every layer goes in before `ANCHOR_ID`, which `LayerAnchor` mounts at its
 * place in the order from the start. «Off» is `visibility: none` (`vis`).
 */

import { useCallback, useMemo } from "react"
import { Layer, Source, useMap } from "react-map-gl/maplibre"
import type { Map as MlMap } from "maplibre-gl"
import type { ApiMapLayer } from "@/lib/api/types"
import { getApiUrl } from "@/lib/env"
import type { MapLayers as MapLayersState } from "@/lib/hooks/use-map-layers"
import { useMapImage } from "@/lib/hooks/use-map-image"
import { useTilesFailed } from "@/lib/hooks/use-tiles-failed"
import { MAP_PAPER } from "@/lib/map-colors"
import { drawOrder, layerColor, LAYER_SOURCE_PREFIX } from "@/lib/map-layers/layers"
import { drawSign, isSign } from "@/lib/map-layers/signs"
import { vis, type FeatureCollectionData } from "@/lib/map-view"

const ANCHOR_ID = `${LAYER_SOURCE_PREFIX}anchor`
const NOTHING: FeatureCollectionData = { type: "FeatureCollection", features: [] }

/** An empty layer that holds the place of KP Front's layers in the draw order. */
export function LayerAnchor() {
  return (
    <Source id={ANCHOR_ID} type="geojson" data={NOTHING}>
      <Layer id={ANCHOR_ID} type="line" />
    </Source>
  )
}

/** The layers themselves; mount `<LayerAnchor>` before them. `dark`: the base in view is dark or the photo. */
export function MapLayers({ layers, dark }: { layers: MapLayersState; dark: boolean }) {
  const map = useMap().current?.getMap() ?? null
  return drawOrder(layers.layers).map((layer) => {
    const on = layers.on.has(layer.id)
    if (layer.kind === "raster") {
      return <HazardLayer key={layer.id} layer={layer} on={on} map={map} onFailed={layers.reportFailed} />
    }
    return <UtilityLayer key={layer.id} layer={layer} on={on} map={map} data={layers.data.get(layer.id) ?? NOTHING} dark={dark} />
  })
}

interface LayerProps {
  layer: ApiMapLayer
  on: boolean
  map: MlMap | null
}

function HazardLayer({ layer, on, map, onFailed }: LayerProps & { onFailed: (id: string, failed: boolean) => void }) {
  const source = `${LAYER_SOURCE_PREFIX}${layer.id}`
  useTilesFailed(map, source, on, useCallback((failed: boolean) => onFailed(layer.id, failed), [onFailed, layer.id]))
  const tiles = useMemo(() => [`${getApiUrl()}/api/map-layers/${encodeURIComponent(layer.id)}/tiles/{z}/{x}/{y}`], [layer.id])
  return (
    <Source id={source} type="raster" tiles={tiles} tileSize={256} attribution={layer.attribution ?? undefined} {...(layer.max_zoom != null && { maxzoom: layer.max_zoom })}>
      <Layer
        id={source}
        beforeId={ANCHOR_ID}
        type="raster"
        layout={vis(on)}
        // KP Front stores the opacity in percent.
        paint={{ "raster-opacity": (layer.opacity ?? 65) / 100, "raster-fade-duration": 0 }}
      />
    </Source>
  )
}

function UtilityLayer({ layer, on, map, data, dark }: LayerProps & { data: FeatureCollectionData; dark: boolean }) {
  const source = `${LAYER_SOURCE_PREFIX}${layer.id}`
  const color = layerColor(layer, dark)
  const sign = isSign(layer.symbol) ? layer.symbol : null
  const image = `${source}-${color}`
  useMapImage(map, sign && image, useCallback(() => drawSign(sign ?? "SI Schieber", color), [sign, color]))
  return (
    <Source id={source} type="geojson" data={data} attribution={layer.attribution ?? undefined}>
      {layer.kind === "line" ? (
        <Layer
          id={source}
          beforeId={ANCHOR_ID}
          type="line"
          layout={{ ...vis(on), "line-cap": "round", "line-join": "round" }}
          paint={{ "line-color": color, "line-width": ["interpolate", ["linear"], ["zoom"], 14, 0.6, 17, 1.6, 20, 4] }}
        />
      ) : sign ? (
        <Layer
          id={source}
          beforeId={ANCHOR_ID}
          type="symbol"
          layout={{
            ...vis(on),
            "icon-image": image,
            "icon-allow-overlap": true,
            "icon-size": ["interpolate", ["linear"], ["zoom"], 14, 0.12, 15.5, 0.2, 16.5, 0.4, 18, 0.56],
          }}
        />
      ) : (
        <Layer
          id={source}
          beforeId={ANCHOR_ID}
          type="circle"
          layout={vis(on)}
          paint={{
            "circle-color": color,
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 14, 2, 17, 4, 20, 7],
            "circle-stroke-color": MAP_PAPER,
            "circle-stroke-width": 1.2,
          }}
        />
      )}
    </Source>
  )
}
