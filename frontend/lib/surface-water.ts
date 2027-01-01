/**
 * «Oberflächenabfluss»: the federal map of where rain water runs off and gathers
 * (Gefährdungskarte Oberflächenabfluss, BAFU), as a layer of the Lagekarte.
 *
 * It is read from the federal tile service by the browser, like an online basemap, and it covers
 * all of Switzerland and Liechtenstein. Open data: free use, the source must be named – in the
 * legend and in the map's ⓘ. What the map does not know (sewers, culverts, underpasses, rivers) is
 * in the legend too: an empty place on it is not a dry place.
 */

const LAYER = 'ch.bafu.gefaehrdungskarte-oberflaechenabfluss'

export const SURFACE_WATER_HOST = 'https://wmts.geo.admin.ch'
export const SURFACE_WATER_SOURCE_ID = 'surface-water'
export const SURFACE_WATER_INFO_URL = 'https://www.bafu.admin.ch/de/oberflaechenabfluss'

export const SURFACE_WATER_TILES = {
  tiles: [`${SURFACE_WATER_HOST}/1.0.0/${LAYER}/default/current/3857/{z}/{x}/{y}.png`],
  tileSize: 256,
  maxzoom: 19,
  /** What the service covers; outside it every tile is an error. */
  bounds: [5.140242, 45.398181, 11.47757, 48.230651] as [number, number, number, number],
  attribution: `Oberflächenabfluss: <a href="${SURFACE_WATER_INFO_URL}">BAFU</a>`,
}

/** How much of the basemap shows through; the legend's samples wear the same. */
export const SURFACE_WATER_OPACITY = 0.65

/** The federal legend, deepest first. Colours as the tiles draw them. */
export const SURFACE_WATER_CLASSES = [
  { key: 'deep', color: '#8400a8' },
  { key: 'medium', color: '#df73ff' },
  { key: 'shallow', color: '#ffbdff' },
  { key: 'openWater', color: '#00a6ff' },
] as const
