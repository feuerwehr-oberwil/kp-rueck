/**
 * The layers of the Lagekarte that lie on the base map: KP Front's (copied by our backend, services/map_layers.py)
 * and the federal surface-water map. Names, colours and order are KP Front's. Pure – the state is in
 * `selection.ts`, the drawing in `components/map/map-layers.tsx`.
 */
import type { ApiMapLayer } from '@/lib/api/types'

/** Every source of these layers; `base-map.tsx` keeps them above the base map by it. */
export const LAYER_SOURCE_PREFIX = 'kp-layer-'
export const SURFACE_WATER_ID = 'surface-water'
/** The empty layer above all of these; `base-map.tsx` puts the names of the base map right over it. */
export const LAYER_ANCHOR_ID = `${LAYER_SOURCE_PREFIX}anchor`

/** From this zoom single houses can be told apart, and there is room for a sign at every manhole. */
export const STREET_ZOOM = 15.75
/** Manholes and valves: so many that further out they hide the streets. Hydrants show at every zoom. */
export const isStreetLevel = (layer: ApiMapLayer) => layer.kind === 'point' && layer.symbol !== 'SI Ueberflurhydrant'

/**
 * The colours of the official hazard maps (the federal model that the cantons draw after), with the
 * legend's own words in `map.flood`. `hatched`: yellow and white stripes.
 */
export const FLOOD_CLASSES = [
  { key: 'high', color: '#ff5d51', hatched: false },
  { key: 'medium', color: '#558ed5', hatched: false },
  { key: 'low', color: '#fff867', hatched: false },
  { key: 'residual', color: '#fff867', hatched: true },
] as const
/** The Kanton's flood hazard map. Another picture layer of «Gefahren» has colours we do not know. */
export const isFloodMap = (layer: ApiMapLayer) => layer.kind === 'raster' && /hochwasser|gefahrengebiet/i.test(`${layer.id} ${layer.label}`)

/** KP Front's heading of the flood maps. */
export const HAZARD_GROUP = 'Gefahren'
/** The panel's headings, in order. A group KP Front adds later comes after them. */
const GROUP_ORDER = ['Wasser', 'Abwasser', HAZARD_GROUP, 'Gas']

/** How one layer stands: `failed` = not (wholly) loaded, so an empty map says nothing. */
export type LayerStatus = 'loading' | 'ready' | 'empty' | 'failed'

/** The layers under their headings. */
export function groupLayers(layers: readonly ApiMapLayer[]): Array<{ group: string; layers: ApiMapLayer[] }> {
  const groups = new Map<string, ApiMapLayer[]>()
  for (const layer of layers) groups.set(layer.group, [...(groups.get(layer.group) ?? []), layer])
  const rank = (group: string) => (GROUP_ORDER.includes(group) ? GROUP_ORDER.indexOf(group) : GROUP_ORDER.length)
  return [...groups].map(([group, members]) => ({ group, layers: members })).sort((a, b) => rank(a.group) - rank(b.group))
}

/** Pictures first, then lines, then points: nothing hides a smaller thing. */
export function drawOrder(layers: readonly ApiMapLayer[]): ApiMapLayer[] {
  const rank = { raster: 0, line: 1, point: 2 }
  return [...layers].sort((a, b) => rank[a.kind] - rank[b.kind])
}

/** The date of the pipe data: the oldest file among the given layers, null without one. */
export function dataDate(layers: readonly ApiMapLayer[]): string | null {
  return layers.reduce<string | null>(
    (oldest, { updated_at }) => (updated_at && (!oldest || updated_at < oldest) ? updated_at : oldest),
    null,
  )
}

/** The colour on the base map in view: at night and on the aerial photo the brighter one. */
export function layerColor(layer: ApiMapLayer, dark: boolean): string {
  return (dark && layer.night_color) || layer.color || '#0f52b5'
}
