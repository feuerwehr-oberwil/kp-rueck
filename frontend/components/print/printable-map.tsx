"use client"

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react"
import { useTranslations } from "next-intl"
import type { Map as MlMap } from "maplibre-gl"
import { Marker } from "react-map-gl/maplibre"
import { FloodSwatch } from "@/components/map/flood-swatch"
import { BaseMap } from "@/components/map/base-map"
import { LayerAnchor, MapLayers } from "@/components/map/map-layers"
import { SurfaceWaterLayer } from "@/components/map/surface-water"
import { useDataDate, useMissingLayers } from "@/components/map/layer-panel"
import { useEvent } from "@/lib/contexts/event-context"
import { useMapLayers } from "@/lib/hooks/use-map-layers"
import { isGroundLoaded } from "@/lib/map-layers/ground"
import type { TilesState } from "@/lib/hooks/use-tiles-state"
import { FLOOD_CLASSES, isFloodMap, isStreetLevel, layerColor, LAYER_SOURCE_PREFIX, SURFACE_WATER_ID } from "@/lib/map-layers/layers"
import { SURFACE_WATER_CLASSES, SURFACE_WATER_SOURCE_ID } from "@/lib/surface-water"
import type { Operation } from "@/lib/contexts/operations-context"
import { PRIORITY_MARKER_COLORS } from "@/lib/map-colors"
import { getIncidentLocationLabel } from "@/lib/incident-types"
import { isLocated } from "@/lib/utils/route-geo"
import { fitTo, type LatLngPoint } from "@/lib/map-view"

/**
 * Printed size of the map, in millimetres — deliberately NOT a percentage and
 * NOT pixels.
 *
 * The tile grid is laid out against the container size the map sees while the
 * print view sits hidden off-screen. If that size differs from the size the
 * same container has on paper (it did: the off-screen `.print-only` box is
 * 210mm wide with a 16px padding, the printed page is 190mm with a 5mm one),
 * the fitted bounds no longer centre what was fitted — which is why the old
 * print showed a region with none of its markers on it. One fixed millimetre
 * size for both media removes the discrepancy entirely.
 *
 * 178mm × 196mm fits inside the printable width (190mm page box less the
 * 5mm `.print-view` padding = 180mm) and leaves room on the page for the
 * heading, the legend and the marker key. Portrait, because the rest of the
 * sheet is portrait and the map now owns a whole page of it — a landscape map
 * would mean a page the operator has to turn sideways on the table.
 */
const MAP_WIDTH = "178mm"
const MAP_HEIGHT = "196mm"

/** Screen pixels kept clear around the fitted incidents, so no pin sits on the frame. */
const FIT_PADDING = 40

/**
 * Deepest zoom the fit is allowed to reach.
 *
 * On a full page the fit is limited by the spread of the incidents, not by the
 * container — a village-sized Lage may zoom in far enough for street names,
 * which is the whole point of the big map.
 */
const FIT_MAX_ZOOM = 15

/** Opening zoom before the first `fitBounds`, which lands on `load`; never actually seen. */
const INITIAL_ZOOM = 12

const MARKER_SIZE = 22

/**
 * Paper is always light, and the chrome of a live map is not part of a printout.
 *
 * The canvas filter covers the ONE surface where dark mode is still a CSS filter: the
 * offline VECTOR style, whose 47 layers leave no single layer to paint (see
 * `VECTOR_CANVAS_FILTER` in `base-map.tsx`). Every raster basemap is dimmed by GL paint
 * instead, which no CSS rule can undo — that one is pinned to day by `forceDayPaint`
 * below. Without both halves a dark-themed operator prints a black rectangle.
 *
 * The attribution control is a ⓘ button that opens on click: on paper it is a dot in the
 * corner that says nothing, so it is hidden here.
 *
 * Scoped to `.print-map` and kept in this component on purpose – `globals.css` no
 * longer carries any print rules for the map.
 */
const PRINT_MAP_CSS = `
.print-map .maplibregl-canvas {
  filter: saturate(0.3) brightness(1.05) contrast(0.95) !important;
}
.print-map[data-true-colors="true"] .maplibregl-canvas {
  filter: none !important;
}
.print-map .maplibregl-ctrl-bottom-right {
  display: none !important;
}
`

/** Marker: priority colour, plus the number the incident carries in the list. */
function markerStyle(priority: string): CSSProperties {
  const color =
    PRIORITY_MARKER_COLORS[priority as keyof typeof PRIORITY_MARKER_COLORS] ?? PRIORITY_MARKER_COLORS.low

  return {
    width: MARKER_SIZE,
    height: MARKER_SIZE,
    backgroundColor: color,
    border: "2px solid white",
    borderRadius: "50%",
    boxShadow: "0 1px 3px rgba(0, 0, 0, 0.35)",
    color: "white",
    font: `700 12px/${MARKER_SIZE - 4}px system-ui, sans-serif`,
    textAlign: "center",
  }
}

/** How long the sheet waits for its map, and for the layers on it. */
const DEADLINE_MS = 20_000

interface PrintableMapProps {
  operations: Operation[]
  /** Every Einsatz of the board, also those the sheet leaves out: they say whether there is a storm. */
  board: Operation[]
  /** incident id → the number it carries in the printed incident list, so a pin
   *  can be looked up in the list and vice versa. */
  numbering: Map<string, number>
  /** Fired once the map has gone idle — tiles drawn, nothing left to fetch. The
   *  print button waits for it, because a canvas is printed as it stands. */
  onReady?: () => void
  /** Reports a stalled map without allowing an incomplete canvas to print. */
  onError?: () => void
  onLoading?: () => void
}

/**
 * Full-page map of the located incidents for the A4 status print.
 *
 * A dedicated, non-interactive `<BaseMap>` instance with `preserveDrawingBuffer`
 * — the only surface that sets it. Without it the WebGL back buffer is discarded
 * after every frame and the browser's print snapshot of the canvas comes out
 * blank; with it the canvas prints exactly what is on screen, and the numbered
 * pins stay real DOM elements so they print as crisp vector text rather than as
 * part of a rasterised capture.
 *
 * Colours print exactly (`printColorAdjust`) and the size is fixed in mm – see
 * MAP_WIDTH/MAP_HEIGHT above. The old `print-map-container` class is gone on
 * purpose (and so is its rule in globals.css): its `@media print` block pinned
 * the height to 250px with `!important`, which kept the map postage-stamp sized.
 *
 * The basemap comes from `<BaseMap>`, which means from the station's `map_mode`
 * setting — this used to hardcode online OSM tiles and printed an empty frame on
 * an offline station.
 */
export default function PrintableMap({ operations, board, numbering, onReady, onError, onLoading }: PrintableMapProps) {
  const t = useTranslations("print.map")
  const tWater = useTranslations("map.surfaceWater")
  const tFlood = useTranslations("map.flood")
  // The layers that are on in this tab's Lagekarte print along, by its own rules (storm included).
  const { selectedEvent } = useEvent()
  const layers = useMapLayers(
    selectedEvent?.id ?? null,
    useMemo(() => board.map((one) => ({ type: one.incidentType, status: one.status })), [board]),
  )
  const { reportTiles } = layers
  const reportSurfaceWater = useCallback((state: TilesState) => reportTiles(SURFACE_WATER_ID, state), [reportTiles])
  const shownLayers = layers.layers.filter((layer) => layers.on.has(layer.id))
  const dataDate = useDataDate(shownLayers)
  const shownNames = [...shownLayers.map((layer) => layer.label), ...(layers.surfaceWater ? [tWater("layer")] : [])]
  // FIT_MAX_ZOOM lies below STREET_ZOOM: the sheet never draws these, so it says so.
  const tooSmall = shownLayers.filter(isStreetLevel)
  const missing = useMissingLayers(layers)
  const layersLoading = layers.pending || [...layers.status.values()].includes("loading")
  // What the sheet no longer waits for, by name; `list`: not even the list of layers was there.
  const [late, setLate] = useState<{ names: string[]; list: boolean } | null>(null)
  const failedNames = [...new Set([...missing.failed, ...(late?.names ?? [])])]
  const [ready, setReady] = useState(false)
  const mapRef = useRef<MlMap | null>(null)
  const deadlineRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const detachRef = useRef<(() => void) | null>(null)

  // Located operations, in the order the list prints them — so the key below
  // reads 1, 2, 3 rather than in whatever order the board happened to hold.
  const mappableOperations = useMemo(
    () =>
      operations
        .filter(isLocated)
        .sort((a, b) => (numbering.get(a.id) ?? 0) - (numbering.get(b.id) ?? 0)),
    [operations, numbering],
  )

  const points = useMemo<LatLngPoint[]>(
    () => mappableOperations.map((operation) => operation.coordinates),
    [mappableOperations],
  )

  const geometryKey = points.map((point) => point.join(",")).sort().join(";")
  const lastGeometryRef = useRef(geometryKey)
  // A layer that goes on, or arrives, is drawn before the sheet is ready again.
  const layerKey = `${layers.pending};` + [...layers.status].map(([id, status]) => `${id}:${status === "loading"}`).join(";")
  const lastLayerRef = useRef(layerKey)

  const fit = useCallback(
    (map: MlMap) => {
      try {
        fitTo(map, points, { padding: FIT_PADDING, maxZoom: FIT_MAX_ZOOM, animate: false })
      } catch {
        /* the instance is already torn down – a GL recovery remount brings a new one */
      }
    },
    [points],
  )

  // The resize handler must always run the CURRENT fit, and `onReady` must not
  // re-arm the load handler — both live behind refs so `handleLoad` can stay
  // subscribed for the lifetime of the map instance.
  const fitRef = useRef(fit)
  const onReadyRef = useRef(onReady)
  onReadyRef.current = onReady
  const onErrorRef = useRef(onError)
  onErrorRef.current = onError
  const onLoadingRef = useRef(onLoading)
  onLoadingRef.current = onLoading
  // A layer still on its way is missing on paper: the map counts as ready only without one.
  const loadingRef = useRef(layersLoading)
  loadingRef.current = layersLoading
  // At the deadline: with its base map there the sheet prints and names the layers it lacks. Without
  // the base map there is nothing to print.
  const giveUp = () => {
    const map = mapRef.current
    if (!map || !isGroundLoaded(map)) {
      onErrorRef.current?.()
      return
    }
    const isLate = (id: string, source: string) =>
      layers.status.get(id) === "loading" || (map.getSource(source) !== undefined && !map.isSourceLoaded(source))
    setLate({
      names: [
        ...shownLayers.filter((layer) => isLate(layer.id, LAYER_SOURCE_PREFIX + layer.id)).map((layer) => layer.label),
        ...(layers.surfaceWater && isLate(SURFACE_WATER_ID, SURFACE_WATER_SOURCE_ID) ? [tWater("layer")] : []),
      ],
      list: layers.pending,
    })
    setReady(true)
    onReadyRef.current?.()
  }
  const giveUpRef = useRef(giveUp)
  giveUpRef.current = giveUp
  const stopDeadline = useCallback(() => {
    if (deadlineRef.current !== null) clearTimeout(deadlineRef.current)
    deadlineRef.current = null
  }, [])
  const awaitIdle = useCallback(() => {
    stopDeadline()
    setReady(false)
    setLate(null)
    onLoadingRef.current?.()
    deadlineRef.current = setTimeout(() => {
      deadlineRef.current = null
      giveUpRef.current()
    }, DEADLINE_MS)
  }, [stopDeadline])

  useEffect(() => {
    fitRef.current = fit
    const geometryChanged = lastGeometryRef.current !== geometryKey
    lastGeometryRef.current = geometryKey
    const layersChanged = lastLayerRef.current !== layerKey
    lastLayerRef.current = layerKey
    if (!mapRef.current || (!geometryChanged && !layersChanged)) return
    // One deadline for all layers: one that arrives does not give the next a new one.
    if (geometryChanged || deadlineRef.current === null) awaitIdle()
    if (geometryChanged) fit(mapRef.current)
    else mapRef.current.triggerRepaint()
  }, [fit, geometryKey, layerKey, awaitIdle])

  // Nothing to map means nothing to wait for: without this the print button, which
  // holds until the map reports in, would stay disabled forever on a board whose
  // incidents carry no coordinates.
  const hasMap = mappableOperations.length > 0
  useEffect(() => {
    if (!hasMap) {
      onReadyRef.current?.()
      return
    }
    // Start before onLoad: a stalled style or tile request may prevent load itself.
    awaitIdle()
    return () => {
      stopDeadline()
      detachRef.current?.()
      mapRef.current = null
    }
  }, [hasMap, awaitIdle, stopDeadline])

  const handleLoad = useCallback((map: MlMap) => {
    detachRef.current?.()
    mapRef.current = map
    awaitIdle()
    fitRef.current(map)
    // `<BaseMap>`'s ResizeObserver calls `map.resize()`, which keeps the centre but not the
    // fit — so re-frame on every resize. This is what replaces the old dance of calling
    // `invalidateSize()` four times on a 0/100/300/500ms guess at when the box would settle.
    const resize = () => {
      awaitIdle()
      fitRef.current(map)
    }
    const idle = () => {
      if (loadingRef.current) return
      stopDeadline()
      setLate(null)
      setReady(true)
      onReadyRef.current?.()
    }
    map.on("resize", resize)
    map.on("idle", idle)
    detachRef.current = () => {
      map.off("resize", resize)
      map.off("idle", idle)
    }
  }, [awaitIdle, stopDeadline])

  if (!hasMap) {
    return (
      <div className="h-[250px] bg-paper-panel flex items-center justify-center text-paper-dim text-sm border border-paper-rule">
        {t("noCoordinates")}
      </div>
    )
  }

  const center = {
    longitude:
      mappableOperations.reduce((sum, op) => sum + op.coordinates[1], 0) / mappableOperations.length,
    latitude:
      mappableOperations.reduce((sum, op) => sum + op.coordinates[0], 0) / mappableOperations.length,
  }

  return (
    // `printColorAdjust` is inherited, so one declaration here keeps the tiles
    // and the coloured markers from being stripped by the print pipeline.
    <div style={{ printColorAdjust: "exact", WebkitPrintColorAdjust: "exact" }}>
      <style>{PRINT_MAP_CSS}</style>
      <div
        className="print-map border border-paper-rule"
        style={{ height: MAP_HEIGHT, width: MAP_WIDTH }}
        data-testid="printable-map"
        data-true-colors={shownNames.length > 0 || layers.photo ? "true" : "false"}
        data-map-ready={ready ? "true" : "false"}
      >
        <BaseMap
          initialViewState={{ ...center, zoom: INITIAL_ZOOM }}
          interactive={false}
          // Print only: the back buffer has to survive the frame for the browser to
          // be able to put the canvas on paper. It costs memory, hence nowhere else.
          preserveDrawingBuffer
          // Paper is light in every theme – see PRINT_MAP_CSS.
          forceDayPaint
          trueColors={shownNames.length > 0}
          photo={layers.photo}
          onLoad={handleLoad}
        >
          <SurfaceWaterLayer visible={layers.surfaceWater && layers.started} onStateChange={reportSurfaceWater} />
          <LayerAnchor />
          <MapLayers layers={layers} dark={layers.photo} />
          {mappableOperations.map((operation) => (
            <Marker
              key={operation.id}
              longitude={operation.coordinates[1]}
              latitude={operation.coordinates[0]}
            >
              <div style={markerStyle(operation.priority)}>
                {numbering.get(operation.id) ?? "•"}
              </div>
            </Marker>
          ))}
        </BaseMap>
      </div>

      {/* Legend */}
      <div className="flex gap-4 mt-1 text-[10px]" style={{ width: MAP_WIDTH }}>
        <div className="flex items-center gap-1">
          <span className="inline-block w-3 h-3 rounded-full border border-white" style={{ backgroundColor: PRIORITY_MARKER_COLORS.high }}></span>
          <span>{t("legendHigh")}</span>
        </div>
        <div className="flex items-center gap-1">
          <span className="inline-block w-3 h-3 rounded-full border border-white" style={{ backgroundColor: PRIORITY_MARKER_COLORS.medium }}></span>
          <span>{t("legendMedium")}</span>
        </div>
        <div className="flex items-center gap-1">
          <span className="inline-block w-3 h-3 rounded-full border border-white" style={{ backgroundColor: PRIORITY_MARKER_COLORS.low }}></span>
          <span>{t("legendLow")}</span>
        </div>
      </div>

      {(shownNames.length > 0 || failedNames.length > 0 || missing.unavailable.length > 0 || late?.list) && (
        <div className="mt-1 text-[9px] leading-tight" style={{ width: MAP_WIDTH }} data-testid="print-map-layers">
          <div className="flex flex-wrap gap-x-3">
            {shownLayers.filter((layer) => !isStreetLevel(layer)).map((layer) => (
              <span key={layer.id} className="flex items-center gap-1">
                {layer.kind !== "raster" && (
                  <span className={layer.kind === "line" ? "h-0.5 w-3" : "size-1.5 rounded-full"} style={{ backgroundColor: layerColor(layer, layers.photo) }} />
                )}
                {layer.label}
              </span>
            ))}
            {layers.surfaceWater && (
              <span className="flex items-center gap-1">
                <span className="h-1.5 w-3" style={{ backgroundColor: SURFACE_WATER_CLASSES[0].color }} />
                {tWater("layer")}
              </span>
            )}
            {shownLayers.some(isFloodMap) &&
              FLOOD_CLASSES.map(({ key, color, hatched }) => (
                <span key={key} className="flex items-center gap-1">
                  <FloodSwatch color={color} hatched={hatched} className="h-2 w-3" />
                  {tFlood(key)}
                </span>
              ))}
            {tooSmall.length > 0 && <span>{t("tooSmall", { names: tooSmall.map((layer) => layer.label).join(", ") })}</span>}
            {dataDate && <span>{t("dataDate", { date: dataDate })}</span>}
          </div>
          {(failedNames.length > 0 || missing.unavailable.length > 0 || late?.list) && (
            <p className="font-semibold">
              {[
                failedNames.length > 0 && t("failed", { names: failedNames.join(", ") }),
                missing.unavailable.length > 0 && t("unavailable", { names: missing.unavailable.join(", ") }),
                late?.list && t("listMissing"),
                t("emptyMeansNothing"),
              ].filter(Boolean).join(" ")}
            </p>
          )}
        </div>
      )}

      {/* Marker key – a pin is only useful if it can be named without turning
          the page. Three columns so a dozen incidents cost four lines. */}
      <div
        className="mt-1 text-[9px] leading-tight"
        style={{ width: MAP_WIDTH, columnCount: 3, columnGap: "6mm" }}
      >
        {mappableOperations.map((operation) => (
          <div key={operation.id} className="break-inside-avoid">
            <span className="font-semibold">{numbering.get(operation.id) ?? "•"}.</span>{" "}
            {getIncidentLocationLabel(operation)}
          </div>
        ))}
      </div>
    </div>
  )
}
