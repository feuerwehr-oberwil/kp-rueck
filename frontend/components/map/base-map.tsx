'use client'

/**
 * The one MapLibre `<Map>` wrapper every map surface mounts (plan 28).
 *
 * It owns everything that is the same on all of them and was copy-pasted per surface under
 * Leaflet: which basemap the station's `map_mode`/`map_style` settings resolve to, the one-way
 * auto→offline fallback, container resizing inside a dialog, WebGL context recovery, the dark-mode
 * look, and attribution. Surfaces contribute only their own content – markers, sources and layers
 * go in as children, so react-map-gl re-applies them across a `mapStyle` swap.
 */

import 'maplibre-gl/dist/maplibre-gl.css'

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'
import { setWorkerUrl, type Map as MlMap, type RequestTransformFunction } from 'maplibre-gl'
import Map, {
  Layer,
  Source,
  type ErrorEvent,
  type MapEvent,
  type MapLayerMouseEvent,
  type ViewStateChangeEvent,
} from 'react-map-gl/maplibre'

import { DARK_BASE_PAINT, DAY_BASE_PAINT, EMPTY_STYLE, MAPLIBRE_WORKER_URL, NIGHT_BASE_PAINT, NIGHT_PHOTO_PAINT, PHOTO_PAINT } from '@/lib/map-view'
import { LAYER_ANCHOR_ID } from '@/lib/map-layers/layers'
import { getApiUrl } from '@/lib/env'
import { isOverlaySource, offlineGround, tileExtent } from '@/lib/map-layers/ground'
import { offlineSources, useMapMode, type RasterBasemap } from '@/lib/hooks/use-map-mode'
import { useOwnMap } from '@/lib/hooks/use-own-map'
import { useTilesState, type TilesState } from '@/lib/hooks/use-tiles-state'
import { useViewBounds } from '@/lib/hooks/use-view-bounds'
import { useTileAvailability } from '@/lib/hooks/use-tile-availability'
import { useEnlargedCanvas } from '@/lib/hooks/use-enlarged-canvas'
import { useGlRecovery } from '@/lib/hooks/use-gl-recovery'
import { useNightTheme } from '@/lib/hooks/use-night-theme'
import { reportClientError } from '@/lib/report-error'
import type { ApiOwnMapCopy } from '@/lib/api/types'
import { AERIAL_PHOTO, inSwitzerland, SWISSTOPO_ATTRIBUTION, swisstopoStyle } from '@/lib/swisstopo-style'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { MapAttribution } from './map-attribution'

// MapLibre's worker, from a real same-origin file. Left to itself MapLibre 6 derives the URL from
// `import.meta.url`, which webpack turns into a build-machine `file://` path – it then spawns the
// page as a worker, no GeoJSON source ever loads and the map never fires `load` (see
// `scripts/copy-maplibre-worker.mjs`). Must run before the first map is created; every map
// surface imports this module.
if (typeof window !== 'undefined') setWorkerUrl(MAPLIBRE_WORKER_URL)

const SWISSTOPO_ATTRIBUTION_TEXT = '© swisstopo'

/** Ids of the basemap source/layer pair. Surface layers stay above it by rendering after it. */
export const BASE_SOURCE_ID = 'kp-basemap'
export const BASE_LAYER_ID = 'kp-basemap-tiles'
/** swisstopo's vector tiles. An id of their own: a raster basemap that follows them would else bind to this source. */
const SWISS_SOURCE_ID = 'kp-basemap-swisstopo'

/**
 * WebGL context attributes for the one surface that captures the canvas (print).
 *
 * MapLibre 5 moved `preserveDrawingBuffer` (and the other raw WebGL flags) off `MapOptions` and
 * into `canvasContextAttributes`. Module-level so the object identity is stable across renders –
 * the attributes are read once when the GL context is created.
 */
const PRESERVE_DRAWING_BUFFER = { preserveDrawingBuffer: true } as const

/**
 * How long a tile failure waits before it flips the whole map to offline.
 *
 * An outage fails every tile in the viewport at once, and the fallback is a style swap now, not a
 * per-tile URL change – so this collapses the burst into exactly one flip.
 */
const TILE_FALLBACK_DEBOUNCE_MS = 750

/** The GL canvas fills the wrapper; the wrapper is what surfaces size. */
const MAP_CANVAS_STYLE: CSSProperties = { width: '100%', height: '100%' }

/**
 * Give root-relative URLs an origin, because the tile worker has none.
 *
 * In a deployment the tileserver sits at `/tiles` on the app's own origin, so the vector style
 * names its tiles root-relative. MapLibre fetches the style, its TileJSON and the glyphs on the
 * main thread – all fine – but the tiles themselves are fetched inside a worker created from a
 * `blob:` URL, which has no base to resolve against: `new Request('/tiles/data/v3/13/…pbf')`
 * throws «Failed to parse URL». The result is a map that looks like it loaded and then draws
 * nothing. Unconditional on purpose: it is a no-op for the absolute online tile URLs.
 *
 * A flood layer's tiles come from our own backend behind the login, so they carry the session
 * also where the backend has another origin than the page.
 */
const transformRequest: RequestTransformFunction = (url) => {
  const absolute = url.startsWith('/') ? window.location.origin + url : url
  return absolute.includes('/api/map-layers/') ? { url: absolute, credentials: 'include' } : { url: absolute }
}

const NO_SOURCES: ReturnType<typeof offlineSources> = { own: null, tileserver: null }

/** The aerial photo as a raster basemap: swisstopo's, or this server's own copy. */
export const aerialPhoto = (own: ApiOwnMapCopy | null): RasterBasemap => ({
  tiles: own ? [`${getApiUrl()}/api/map-layers/own-map/photo/{z}/{x}/{y}`] : AERIAL_PHOTO.tiles,
  tileSize: 256,
  maxzoom: own ? own.max_zoom : AERIAL_PHOTO.maxzoom,
  ...(own && { minzoom: own.min_zoom }),
  bounds: own ? own.bounds : AERIAL_PHOTO.bounds,
  attribution: SWISSTOPO_ATTRIBUTION,
  dark: false,
})

/** The zoom of the own copy's tiles that are on screen at the map's `zoom`: the photo's have 256 px,
 *  one level deeper than the map's, and past the copy's deepest zoom its last tiles are stretched. */
export const tileZoomAt = (zoom: number, own: ApiOwnMapCopy, photo: boolean) =>
  Math.min(photo ? Math.round(zoom + 1) : Math.floor(zoom), own.max_zoom)

/**
 * Muting for the offline VECTOR style, where the basemap is not ours to paint.
 *
 * The vector style brings its own 47 layers, so there is no single layer to hang `raster-*` paint
 * on – the only lever left is a filter over the whole canvas, which also catches the overlay
 * layers drawn into it. That is a real compromise, taken only here: offline vector is the rare
 * path, and plan 28's Phase F replaces it with a proper dark variant of the style itself. Every
 * raster basemap (all online modes, the offline raster fallback) uses per-layer paint instead –
 * see `DAY_BASE_PAINT` / `NIGHT_BASE_PAINT`.
 *
 * The values reproduce the pre-migration Leaflet look: a lightly desaturated day map, a fully
 * desaturated and dimmed night map.
 */
const VECTOR_CANVAS_FILTER =
  '[&_.maplibregl-canvas]:[filter:saturate(0.3)_brightness(1.05)_contrast(0.95)] ' +
  'dark:[&_.maplibregl-canvas]:[filter:saturate(0)_brightness(0.6)_contrast(1.1)]'
/** The same while a layer is on whose colours are its message: the night map is dimmed, not greyed. */
const VECTOR_CANVAS_FILTER_TRUE_COLORS = 'dark:[&_.maplibregl-canvas]:[filter:brightness(0.6)_contrast(1.1)]'

/**
 * Map controls sit at the TOP of the z-order.
 *
 * MapLibre puts DOM markers in the canvas container, which carries no z-index of its own, while
 * the `.maplibregl-ctrl-*` corners sit at `z-index: 2`. A marker with an inline z-index – the
 * surfaces go up to 1000 for labels and hovered pins (`Z` in lib/map-view.ts) – therefore paints
 * over the zoom buttons near a corner and swallows their clicks. Leaflet guaranteed the opposite;
 * this restores it. `z-maplibre-ctrl` is the rung for exactly this, one notch above the marker
 * range – see the z-order block in app/globals.css.
 *
 * `!` is not decorative: Tailwind's utilities live in `@layer utilities`, `maplibre-gl.css` is
 * imported unlayered, and unlayered CSS wins over ANY layered rule whatever its specificity.
 * Without the important flag these four classes are emitted, matched – and ignored.
 */
const CONTROL_Z_ORDER =
  '[&_.maplibregl-ctrl-top-left]:z-maplibre-ctrl! [&_.maplibregl-ctrl-top-right]:z-maplibre-ctrl! ' +
  '[&_.maplibregl-ctrl-bottom-left]:z-maplibre-ctrl! [&_.maplibregl-ctrl-bottom-right]:z-maplibre-ctrl!'

/**
 * MapLibre's stock controls in the app's own surface, not its fixed white.
 *
 * The zoom group and the compact attribution ⓘ ship as white boxes with dark icons, which on the
 * dark board looked pasted on (hill climb r1, finding 9). Here they take the card / border tokens
 * (dark board, dark controls; light stays light), the small-control radius (`rounded-sm` – each
 * button is 29px), a hairline ring + restrained shadow instead of MapLibre's 2px grey halo, and
 * a muted hover. The zoom icons are MapLibre's own dark SVG backgrounds, so dark mode inverts
 * them rather than redrawing them. The attribution ⓘ is the zoom group's surface in a 24px
 * circle – card fill, the 1px border ring, a muted 14/600 «i» drawn as text – not MapLibre's
 * solid near-black disc, which was the heaviest object in the light chrome (hill climb r23);
 * its 24px box (and the hit pad in globals.css) is unchanged. `!` for the same reason as
 * CONTROL_Z_ORDER below.
 */
const CONTROL_LOOK =
  '[&_.maplibregl-ctrl-group]:bg-card! [&_.maplibregl-ctrl-group]:rounded-sm! [&_.maplibregl-ctrl-group]:overflow-hidden ' +
  '[&_.maplibregl-ctrl-group:not(:empty)]:shadow-[0_0_0_1px_var(--border),0_1px_2px_rgb(0_0_0/0.25)]! ' +
  '[&_.maplibregl-ctrl-group_button+button]:border-border! ' +
  '[&_.maplibregl-ctrl-group_button:not(:disabled):hover]:bg-muted! ' +
  'dark:[&_.maplibregl-ctrl-icon]:invert ' +
  '[&_.maplibregl-ctrl-attrib.maplibregl-compact]:bg-card! [&_.maplibregl-ctrl-attrib.maplibregl-compact]:text-card-foreground! ' +
  '[&_.maplibregl-ctrl-attrib.maplibregl-compact]:shadow-[0_0_0_1px_var(--border),0_1px_2px_rgb(0_0_0/0.25)] ' +
  '[&_.maplibregl-ctrl-attrib.maplibregl-compact]:rounded-full! ' +
  '[&_.maplibregl-ctrl-attrib_a]:text-card-foreground! ' +
  '[&_.maplibregl-ctrl-attrib-button]:bg-none! [&_.maplibregl-ctrl-attrib-button]:bg-transparent! ' +
  "[&_.maplibregl-ctrl-attrib-button]:before:absolute [&_.maplibregl-ctrl-attrib-button]:before:inset-0 [&_.maplibregl-ctrl-attrib-button]:before:flex [&_.maplibregl-ctrl-attrib-button]:before:items-center [&_.maplibregl-ctrl-attrib-button]:before:justify-center [&_.maplibregl-ctrl-attrib-button]:before:content-['i'] " +
  '[&_.maplibregl-ctrl-attrib-button]:before:font-sans [&_.maplibregl-ctrl-attrib-button]:before:text-sm [&_.maplibregl-ctrl-attrib-button]:before:leading-none [&_.maplibregl-ctrl-attrib-button]:before:font-semibold [&_.maplibregl-ctrl-attrib-button]:before:text-muted-foreground'

/**
 * …and all of that stays INSIDE the map.
 *
 * Those z-indices (markers up to 1000, controls `z-maplibre-ctrl`) only mean something against
 * each other. Without a stacking context of its own the wrapper let them compete with the page:
 * on the phone the zoom buttons, the address labels and the ⓘ drew over the «Mehr» sheet, the
 * «Ansicht» menu and every other overlay (`z-overlay`) that opened above the Lagekarte (owner,
 * iPhone, 02.10.2026). `isolation: isolate` makes the whole map ONE layer in the page's order – nothing
 * inside it can rise above an overlay, whatever its z-index – while popups, hover cards and
 * controls keep their order relative to the tiles. Every map surface goes through this wrapper.
 */
const MAP_STACKING = 'isolate'

/** The view a map opens at. No bearing – the board never rotates. */
export interface BaseMapViewState {
  longitude: number
  latitude: number
  zoom: number
}

export interface BaseMapProps {
  /** Opening view. Consumed once per map instance; a recovery remount resumes the live view. */
  initialViewState: BaseMapViewState
  /** Sizing/rounding for the wrapper. The map itself always fills it. */
  className?: string
  /** `false` for a static instance (print) – no pan, no zoom, no keyboard. */
  interactive?: boolean
  /** CSS cursor over the map, e.g. `crosshair` while placing a pin. */
  cursor?: string
  /** Layer ids whose features `onClick` should report in `event.features`. */
  interactiveLayerIds?: string[]
  /** Keep the GL back-buffer so the canvas can be captured. Print only – it costs memory. */
  preserveDrawingBuffer?: boolean
  /**
   * Pin the raster basemap to its DAY paint, whatever the operator's theme is. Print only:
   * paper is always light, and the night paint puts a near-black rectangle on it. A CSS filter
   * cannot undo this – `NIGHT_BASE_PAINT` is handed to the GL renderer, not to the canvas.
   */
  forceDayPaint?: boolean
  /**
   * How much a CSS transform around the map enlarges it (the wall map). The canvas gets that many
   * more pixels and the raster basemap finer tiles, so both stay as sharp as without it – the
   * raster's street names keep their size on screen.
   */
  enlarged?: number
  /** A layer is on that is read by its colours (surface water): mute nothing that is drawn. */
  trueColors?: boolean
  /** The aerial photo instead of the map – in Switzerland only. */
  photo?: boolean
  /** A note beside the map's source – the date of the pipe data. */
  sourceNote?: string | null
  onClick?: (event: MapLayerMouseEvent) => void
  /** The live instance, for surfaces that drive it from outside (`fitBounds`, `flyTo`). */
  onLoad?: (map: MlMap) => void
  /** Markers, sources and layers of the surface. */
  children?: ReactNode
}

/**
 * Did this error come from the basemap's own tiles?
 *
 * MapLibre has no per-tile error event – a failed tile arrives as a map `error` naming the source
 * it belongs to. That field is not in react-map-gl's `ErrorEvent` type, hence the narrowing.
 */
function isBasemapTileError(event: ErrorEvent): boolean {
  const { sourceId } = event as { sourceId?: unknown }
  return sourceId === BASE_SOURCE_ID || sourceId === SWISS_SOURCE_ID
}

/**
 * Did the map fail to come up at all – no WebGL on this machine, or the library itself refusing?
 *
 * There is no event for this. react-map-gl builds the map inside a promise and routes a rejection
 * to `onError` with `target: null`, because there is no map instance to attach it to; every
 * runtime error carries one. That is the reliable signal, and it is version-proof in the right
 * direction: a message check is the second opinion, not the first.
 *
 * It matters because the failure is otherwise mute. No canvas is created, so `webglcontextlost`
 * never fires and `useGlRecovery` sees nothing – the operator gets the full map chrome around an
 * empty rectangle. Measured on a browser started with WebGL disabled; MapLibre's own message is
 * «Failed to initialize WebGL», either bare or wrapped in a JSON diagnostic.
 */
function isMapInitFailure(event: ErrorEvent): boolean {
  if ((event as { target?: unknown }).target == null) return true
  const message = event.error instanceof Error ? event.error.message : ''
  return message.includes('Failed to initialize WebGL') || message.includes('not supported by this browser')
}

/**
 * How many DISTINCT map errors get reported to the station's server log per session.
 *
 * An uplink outage fails every tile in the viewport, and each failure is its own map `error` – so
 * the point is one report of the problem, not one per tile. Distinct messages, because the second
 * kind of failure is the interesting one. Past the cap the console still gets everything.
 */
const MAX_REPORTED_MAP_ERRORS = 3
const reportedMapErrors = new Set<string>()

/** Log every map error; report the first few distinct ones. Exported for tests only. */
export function reportMapError(
  error: unknown,
  seen: Set<string> = reportedMapErrors,
  max: number = MAX_REPORTED_MAP_ERRORS,
): boolean {
  console.error('[base-map]', error)
  const message = error instanceof Error ? error.message : String(error ?? 'unknown')
  if (seen.has(message) || seen.size >= max) return false
  seen.add(message)
  reportClientError(error, { kind: 'error' })
  return true
}

/** One layer as the order guard sees it. */
export interface OrderedLayer {
  id: string
  /** The app's own raster basemap, or a layer the arriving style brought with it. */
  isBase: boolean
  /** A base layer that writes: street and place names, house numbers. */
  isName?: boolean
}

/** A `moveLayer(id, beforeId)` the guard wants performed; without `beforeId` to the top. */
export interface LayerMove {
  id: string
  beforeId: string | undefined
}

/**
 * Which basemap layers stand in the wrong place, and where they belong: the drawing under every
 * overlay, the names over the map layers (pipes, flood areas) but under routes and lines. A surface
 * without map layers has no `LAYER_ANCHOR_ID`; there the names stay with the drawing.
 *
 * The auto→offline fallback swaps `mapStyle`, and a style swap is exactly when react-map-gl
 * re-appends the children's sources and layers – KP Front's nastiest recorded bug: a basemap that
 * (re)loads after the overlays stacks on top and paints over them. On Rück that would bury the
 * assignment lines under the map on a station whose uplink just died, i.e. at the worst possible
 * moment. The base layers keep their own relative order.
 *
 * Returning an empty list when nothing has drifted is not an optimisation but the loop guard: the
 * caller runs on `styledata`, and a `moveLayer` fires `styledata` again.
 */
export function baseLayerMoves(layers: OrderedLayer[]): LayerMove[] {
  const firstOverlay = layers.findIndex((layer) => !layer.isBase)
  if (firstOverlay < 0) return []
  const anchor = layers.findIndex((layer) => layer.id === LAYER_ANCHOR_ID)
  const isName = (layer: OrderedLayer) => anchor >= 0 && layer.isBase && layer.isName === true
  const moves: LayerMove[] = layers
    .slice(firstOverlay + 1)
    .filter((layer) => layer.isBase && !isName(layer))
    .map((layer) => ({ id: layer.id, beforeId: layers[firstOverlay].id }))

  const aboveNames = layers.findIndex((layer, index) => index > anchor && !layer.isBase)
  const inPlace = (index: number) => index > anchor && (aboveNames < 0 || index < aboveNames)
  if (layers.some((layer, index) => isName(layer) && !inPlace(index))) {
    for (const layer of layers) if (isName(layer)) moves.push({ id: layer.id, beforeId: layers[aboveNames]?.id })
  }
  return moves
}

/**
 * The live layer order, classified by source (`isOverlaySource`): everything that no surface brought
 * is basemap – our raster, swisstopo's layers, the offline vector style's own ~47.
 */
function orderedLayers(map: MlMap): OrderedLayer[] {
  const style = map.getStyle()
  const sources = style.sources ?? {}
  return (style.layers ?? []).map((layer) => {
    const id = 'source' in layer && typeof layer.source === 'string' ? layer.source : null
    return {
      id: layer.id,
      isBase: layer.id === BASE_LAYER_ID || !isOverlaySource(id, id ? sources[id] : undefined),
      isName: layer.type === 'symbol',
    }
  })
}

export function BaseMap({
  initialViewState,
  className,
  interactive = true,
  cursor,
  interactiveLayerIds,
  preserveDrawingBuffer,
  forceDayPaint,
  enlarged = 1,
  trueColors = false,
  photo = false,
  sourceNote = null,
  onClick,
  onLoad,
  children,
}: BaseMapProps) {
  const t = useTranslations('map')
  const mapWords = {
    'AttributionControl.ToggleAttribution': t('controls.attribution'),
    'Map.Title': t('controls.map'),
    'Marker.Title': t('controls.marker'),
    'NavigationControl.ZoomIn': t('controls.zoomIn'),
    'NavigationControl.ZoomOut': t('controls.zoomOut'),
    'Popup.Close': t('controls.closePopup'),
  }
  const { isOnline, mapStyle: station, getOnlineRasterBasemap, handleTileError } = useMapMode()
  // swisstopo draws Switzerland alone: a map that opens abroad keeps OpenStreetMap.
  const [swiss] = useState(() => inSwitzerland(initialViewState))
  const ownMap = useOwnMap(!isOnline)
  const { availability } = useTileAvailability()
  // A paint spec is data handed to the renderer, so unlike a CSS class it has to be recomputed
  // when the operator flips the theme.
  const night = useNightTheme() && !forceDayPaint

  const mapRef = useRef<MlMap | null>(null)
  const [liveMap, setLiveMap] = useState<MlMap | null>(null)
  const ready = liveMap !== null
  // The map never came up (no WebGL). Tracked separately from `gl.lost`, which watches a canvas
  // that in this case was never created – but it ends in the same panel, because from the
  // operator's side it is the same situation: chrome, no map, and something to click.
  const [initFailed, setInitFailed] = useState(false)

  // The view as it stands right now, kept in a ref rather than state: a recovery remount has to
  // resume the operator's framing, and putting the live view in state would re-render the map on
  // every pan.
  const viewRef = useRef<BaseMapViewState | null>(null)

  const gl = useGlRecovery(
    () => mapRef.current,
    ready,
    useCallback(() => {
      mapRef.current = null
      setLiveMap(null)
    }, []),
  )

  // What the offline mode can actually render on THIS station: the own copy, the tileserver's
  // vector style (the normal case after `just tiles-download`) or plain raster tileset, or – on an
  // empty bootstrap volume, an unreachable tileserver, or before the check has answered – nothing.
  const { own: ownBase, tileserver: offline } = useMemo(
    () => (isOnline ? NO_SOURCES : offlineSources(ownMap, availability)),
    [isOnline, ownMap, availability],
  )

  // Offline with nothing installed keeps the ONLINE source up rather than pointing at endpoints
  // that 404: the bootstrap stub has no style and no raster tiles, so "offline" against it is a
  // blank rectangle with no error. Settings already refuses to select offline in that state; this
  // is what happens if it becomes effective anyway.
  const onlineRaster = useMemo(() => getOnlineRasterBasemap(), [getOnlineRasterBasemap])
  // The aerial photo and swisstopo's map, online or from this server's own copy. Offline without
  // such a copy, or outside it, the tileserver's map stands in for both; until the server has said
  // which copies it holds, the map in view stays.
  const view = useViewBounds(isOnline ? null : liveMap)
  const ownPhoto = (photo && swiss && ownMap?.photo) || null
  const ownCopy = ownPhoto ?? ownBase
  const ground = offlineGround(
    ownCopy && (view ? tileExtent(ownCopy.bounds, tileZoomAt(view.zoom, ownCopy, ownPhoto !== null)) : ownCopy.bounds),
    offline && { bounds: availability.status === 'installed' ? availability.bounds : null },
    view?.bounds ?? null,
  )
  const live = isOnline || !ownMap
  const fromOwn = ground.from === 'own'
  const photoRaster = useMemo(
    () => (photo && swiss && (live || (ownPhoto && fromOwn)) ? aerialPhoto(live ? null : ownPhoto) : null),
    [photo, swiss, live, ownPhoto, fromOwn],
  )
  const swissStyle = useMemo(() => {
    if (photoRaster) return null
    if (live) return station === 'swisstopo' && swiss ? swisstopoStyle(SWISS_SOURCE_ID, night) : null
    if (!ownBase || !fromOwn) return null
    return swisstopoStyle(SWISS_SOURCE_ID, night, { tiles: `${getApiUrl()}/api/map-layers/own-map/base/{z}/{x}/{y}`, bounds: ownBase.bounds, maxzoom: ownBase.max_zoom })
  }, [photoRaster, station, swiss, live, night, ownBase, fromOwn])
  const tileserver = photoRaster || swissStyle ? null : offline
  const raster = photoRaster ?? (swissStyle ? null : tileserver?.kind === 'raster' ? tileserver.source : tileserver ? null : onlineRaster)

  // An empty ground can look like a quiet area: say that the map is missing there.
  const [groundState, setGroundState] = useState<TilesState>('loading')
  useTilesState(liveMap, swissStyle ? SWISS_SOURCE_ID : BASE_SOURCE_ID, true, setGroundState)
  const groundMissing = groundState === 'failed' || (!live && availability.status !== 'checking' && ground.from !== null && !ground.covered)

  const fallbackScheduled = useRef(false)
  const fallbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (fallbackTimer.current) clearTimeout(fallbackTimer.current)
    },
    [],
  )

  const handleError = useCallback(
    (event: ErrorEvent) => {
      // react-map-gl's default handler only console.error's and then the app carries on, which is
      // how a station whose tiles quietly stopped loading has nothing to report. This puts it in
      // the station's own server log instead – capped, because an outage arrives per tile.
      reportMapError(event.error)
      if (isMapInitFailure(event)) {
        setInitFailed(true)
        return
      }
      if (!isOnline || !isBasemapTileError(event) || fallbackScheduled.current) return
      fallbackScheduled.current = true
      fallbackTimer.current = setTimeout(handleTileError, TILE_FALLBACK_DEBOUNCE_MS)
    },
    [isOnline, handleTileError],
  )

  const handleRetry = useCallback(() => {
    setInitFailed(false)
    gl.recover()
  }, [gl])

  // No ResizeObserver of our own. MapLibre 6 watches its container itself (`trackResize`, on by
  // default): throttled to 50ms and followed by a redraw – a map in a Radix dialog that animates
  // its size in, a rail dragged or slid beside it, a resized window all come out right. The one
  // this replaced called `resize()` on every observed frame with no redraw, and `resize()`
  // resets the canvas size, which clears the WebGL buffer: the map flickered for as long as the
  // Auftrags-Editor rail was dragged (owner, 09.11.2026).

  // Keep the basemap in its place across a style swap – see `baseLayerMoves()`. Re-armed on
  // every new map instance (a GL recovery builds one), because the listener sits on the instance.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return

    const keepBaseInPlace = () => {
      try {
        // Not only once `isStyleLoaded()`: that also waits for tiles, and a rebuilt basemap (another
        // style, another `enlarged`) stayed on top of the lines until the next style change.
        for (const move of baseLayerMoves(orderedLayers(map))) {
          map.moveLayer(move.id, move.beforeId)
        }
      } catch {
        /* the style is mid-swap or the map is gone – the next styledata settles it */
      }
    }

    map.on('styledata', keepBaseInPlace)
    keepBaseInPlace()
    return () => {
      map.off('styledata', keepBaseInPlace)
    }
  }, [ready, gl.generation])

  useEnlargedCanvas(mapRef, ready ? gl.generation : null, enlarged)

  const handleLoad = useCallback(
    (event: MapEvent) => {
      mapRef.current = event.target
      setLiveMap(event.target)
      onLoad?.(event.target)
    },
    [onLoad],
  )

  const handleMoveEnd = useCallback((event: ViewStateChangeEvent) => {
    const { longitude, latitude, zoom } = event.viewState
    viewRef.current = { longitude, latitude, zoom }
  }, [])

  return (
    <div
      data-testid="base-map"
      className={cn(
        'relative h-full w-full',
        MAP_STACKING,
        CONTROL_Z_ORDER,
        CONTROL_LOOK,
        tileserver?.kind === 'vector' && (trueColors ? VECTOR_CANVAS_FILTER_TRUE_COLORS : VECTOR_CANVAS_FILTER),
        className,
      )}
    >
      <Map
        // A changed key rebuilds the whole map – the only way back from a lost WebGL context.
        key={gl.generation}
        // Consumed once per instance, so on a recovery remount it must see the view as it stood a
        // moment ago: healing must not throw the operator back to the opening framing.
        initialViewState={viewRef.current ?? initialViewState}
        mapStyle={swissStyle ?? (tileserver?.kind === 'vector' ? tileserver.styleUrl : EMPTY_STYLE)}
        style={MAP_CANVAS_STYLE}
        transformRequest={transformRequest}
        interactive={interactive}
        cursor={cursor}
        interactiveLayerIds={interactiveLayerIds}
        canvasContextAttributes={preserveDrawingBuffer ? PRESERVE_DRAWING_BUFFER : undefined}
        onClick={onClick}
        onLoad={handleLoad}
        onMoveEnd={handleMoveEnd}
        onError={handleError}
        // The board is a north-up desktop surface: nothing rotates, nothing tilts.
        maxPitch={0}
        dragRotate={false}
        // Zoom and gesture handling stay at MapLibre's defaults – continuous zoom is the point of
        // the migration, so nothing here re-imposes Leaflet's stepping.
        attributionControl={false}
        // MapLibre's own words (zoom buttons, canvas, markers) in the app's language.
        locale={mapWords}
      >
        <MapAttribution />

        {/* The basemap. Rendered first so every surface layer added as a child sits above it.
            Absent when the offline vector style is in charge – it brings its own.
            The muting lives on THIS layer, not on the canvas, so the overlay layers the surfaces
            draw above it keep their full colour. */}
        {raster && (
          <Source
            // A different basemap is a NEW source, not an edited one.
            //
            // react-map-gl can only patch a raster source when `tiles` is the ONLY prop that
            // changed; every style switch changes `maxzoom` and `attribution` along with it, so it
            // gives up with «Unable to update <Source> prop» and the map silently keeps the first
            // basemap it was ever given. That is always the `osm` default, because the station's
            // `map_style` arrives one fetch after the first render – i.e. choosing a style in
            // Einstellungen did nothing until the page was reloaded twice. Keying on the tile URL
            // rebuilds source and layer instead. The re-added layer lands ON TOP of the overlays;
            // the `styledata` guard above (`baseLayerMoves`) puts it back underneath. The tile size
            // is in the key for the same reason: it changes with `enlarged`.
            key={`${raster.tiles[0]} ${enlarged}`}
            id={BASE_SOURCE_ID}
            type="raster"
            tiles={raster.tiles}
            tileSize={raster.tileSize / enlarged}
            maxzoom={raster.maxzoom}
            {...(raster.minzoom !== undefined && { minzoom: raster.minzoom })}
            {...(raster.bounds && { bounds: raster.bounds })}
            attribution={raster.attribution}
          >
            {/* An already-dark raster («Dunkel (CARTO)») is lifted in BOTH themes, print included:
                the day paint desaturates it to mud and the night paint's brightness cap crushes
                it to black. Light theme included on purpose – the operator picked a dark map. */}
            <Layer
              id={BASE_LAYER_ID}
              type="raster"
              paint={
                photoRaster ? (night ? NIGHT_PHOTO_PAINT : PHOTO_PAINT)
                  : raster.dark ? DARK_BASE_PAINT : night ? NIGHT_BASE_PAINT : DAY_BASE_PAINT
              }
            />
          </Source>
        )}

        {children}
      </Map>

      {/* swisstopo's terms ask for the source in view; the ⓘ beside it holds the rest. */}
      {(photoRaster || swissStyle || sourceNote) && (
        <p
          data-map-source
          className="pointer-events-none absolute right-10 bottom-2 rounded-sm bg-card/80 px-1 text-2xs text-card-foreground"
        >
          {[sourceNote, (photoRaster || swissStyle) && SWISSTOPO_ATTRIBUTION_TEXT].filter(Boolean).join(' · ')}
        </p>
      )}

      {groundMissing && (
        <p
          role="status"
          data-testid="ground-missing"
          className="pointer-events-none absolute inset-x-2 bottom-9 mx-auto w-fit max-w-80 rounded-md border border-border bg-card/95 px-2.5 py-1 text-center text-xs font-medium text-card-foreground"
        >
          {t('view.groundMissing')}
        </p>
      )}

      {/* No map, working chrome. Either auto-healing gave up (the GPU keeps dropping the context)
          or it never started at all (no WebGL on this machine – the wall-display case). Both are
          a blank rectangle the operator cannot otherwise explain, so both say so and offer the
          way out; the retry rebuilds the map, which is the cure for the first and the test for
          the second. */}
      {(gl.lost || initFailed) && (
        <div className="absolute inset-0 z-raised flex flex-col items-center justify-center gap-3 bg-background/90 p-4 text-center">
          <p className="text-sm text-muted-foreground">{t('view.glLost')}</p>
          <Button size="sm" onClick={handleRetry}>
            {t('view.retry')}
          </Button>
        </div>
      )}
    </div>
  )
}
