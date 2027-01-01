/**
 * The layers of the Lagekarte that lie on the base map: KP Front's (copied by our backend, services/map_layers.py)
 * and the federal surface-water map. Names, colours and order are KP Front's. Pure – the state is in
 * `selection.ts`, the drawing in `components/map/map-layers.tsx`.
 */
import type { ApiMapLayer } from '@/lib/api/types'

/** Every source of these layers; `base-map.tsx` keeps them above the base map by it. */
export const LAYER_SOURCE_PREFIX = 'kp-layer-'
export const SURFACE_WATER_ID = 'surface-water'

/** The panel's headings, in order. A group KP Front adds later comes after them. */
const GROUP_ORDER = ['Wasser', 'Abwasser', 'Gefahren', 'Gas']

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
