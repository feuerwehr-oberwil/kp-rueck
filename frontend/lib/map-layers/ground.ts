/**
 * The base map under the layers: which one a map without internet draws (this server's own slice, or
 * the station's tileserver), and how to tell it from what lies on it.
 */
import type { Map as MlMap } from 'maplibre-gl'
import { LAYER_SOURCE_PREFIX } from '@/lib/map-layers/layers'
import { SURFACE_WATER_SOURCE_ID } from '@/lib/surface-water'

/** West, south, east, north. */
export type GeoBounds = readonly [number, number, number, number]

const contains = (outer: GeoBounds, inner: GeoBounds) =>
  inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3]

/** Whether a source belongs to what a surface draws on the base map, not to the base map. */
export const isOverlaySource = (id: string | null, source: { type: string } | undefined): boolean =>
  source?.type === 'geojson' || source?.type === 'image' || id === SURFACE_WATER_SOURCE_ID || !!id?.startsWith(LAYER_SOURCE_PREFIX)

/** Whether the base map of the view is there, whatever its overlays still wait for. */
export function isGroundLoaded(map: MlMap): boolean {
  const ground = Object.entries(map.getStyle()?.sources ?? {}).filter(([id, source]) => !isOverlaySource(id, source))
  return ground.length > 0 && ground.every(([id]) => map.isSourceLoaded(id))
}

/** What the tiles of `zoom` that touch `bounds` cover together: the further out, the more beside it. */
export function tileExtent([west, south, east, north]: GeoBounds, zoom: number): GeoBounds {
  const tiles = 2 ** zoom
  const x = (lng: number) => ((lng + 180) / 360) * tiles
  const y = (lat: number) => ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * tiles
  const lng = (column: number) => (column / tiles) * 360 - 180
  const lat = (row: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * row) / tiles))) * 180) / Math.PI
  // A bound that lies on the grid stays there, whatever the last digits say.
  const near = 1e-6
  return [lng(Math.floor(x(west) + near)), lat(Math.ceil(y(south) - near)), lng(Math.ceil(x(east) - near)), lat(Math.floor(y(north) + near))]
}

/**
 * The own copy as long as the view lies inside it. Further out the tileserver, where it covers the
 * view; else the own copy again, which then ends inside the view (`covered: false`).
 *
 * `own` is null without a copy. `tileserver` is null without one, its `bounds` are null when it
 * does not say what it covers – then it is taken at its word. Before the map stands there is no `view`.
 */
export function offlineGround(
  own: GeoBounds | null,
  tileserver: { bounds: GeoBounds | null } | null,
  view: GeoBounds | null,
): { from: 'own' | 'tileserver' | null; covered: boolean } {
  const covers = (bounds: GeoBounds | null) => !view || !bounds || contains(bounds, view)
  if (own && covers(own)) return { from: 'own', covered: true }
  if (tileserver && covers(tileserver.bounds)) return { from: 'tileserver', covered: true }
  return { from: own ? 'own' : tileserver ? 'tileserver' : null, covered: false }
}
