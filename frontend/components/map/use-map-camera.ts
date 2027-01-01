/** The Lagekarte's camera: MapView's fits, flights and live zoom, and the padding they share. */

import { useEffect, useRef, useState, type RefObject } from "react"
import type { Map as MlMap } from "maplibre-gl"
import type { ApiVehiclePosition } from "@/lib/api-client"
import { isLocatedIncident, type MapIncident } from "@/lib/map-incident"
import { boxInside, fitTo, inView, VIEW_MARGIN, type ClientBox, type LatLngPoint } from "@/lib/map-view"
import { focusOffset } from "@/lib/map-labels"
import { useEffectEvent } from "@/lib/hooks/use-effect-event"
import { SELECTED_LABEL_ATTR } from "./incident-label"
import { INCIDENT_DOT_SIZE } from "./use-label-pass"

/** Every located incident as a `[lat, lng]` point — what `fitTo` frames. */
export function locatedPoints(incidents: MapIncident[]): LatLngPoint[] {
  return incidents
    .filter(isLocatedIncident)
    .map((inc): LatLngPoint => [inc.location_lat, inc.location_lng])
}

/** Leaflet's `padding: [x, y]`, in MapLibre's per-edge shape. */
export const pad = (value: number) => ({ top: value, bottom: value, left: value, right: value })

/** The fit padding for a base inset, measured at the moment of the fit (`chromeFitPadding`):
 *  the open legend and the top-right chip row widen their edges. */
export type FitPadding = (base: number) => ReturnType<typeof pad>

/** Live zoom level, so the vehicle pills can shrink when the operator zooms out. */
export function useMapZoom(map: MlMap | null, fallback: number): number {
  const [zoom, setZoom] = useState(fallback)
  useEffect(() => {
    if (!map) return
    const handler = () => setZoom(map.getZoom())
    handler()
    map.on("zoomend", handler)
    return () => { map.off("zoomend", handler) }
  }, [map])
  return zoom
}

/**
 * Auto-fit to every incident. Fits exactly once — the first time a locatable incident exists —
 * but keeps watching until then: on a cold cache the incidents arrive well after the map mounts,
 * and a mount-only effect would leave the operator at the default zoom forever.
 *
 * `settled`: whether the opening view is decided. It starts true when the map opened on a
 * remembered view (no fit at all) and turns true with the fit; `useRememberCamera` reads it, and
 * must be called BEFORE this hook so its listener hears the fit's own `moveend`.
 */
export function useFitBoundsOnce(map: MlMap | null, incidents: MapIncident[], padding: FitPadding, settled: RefObject<boolean>) {
  useEffect(() => {
    if (!map) return
    const points = locatedPoints(incidents)
    if (settled.current || points.length === 0) return
    // Before the fit: its own `moveend` is the first view to remember.
    settled.current = true
    fitTo(map, points, { padding: padding(50), maxZoom: 15, duration: 0 })
  }, [map, incidents, padding, settled])
}

/**
 * The band a focused incident is readable in — see `usePanToSelected`.
 *
 * Below 13 a marker sits somewhere in the Baselbiet with no street to read it
 * against; above 17 the map is one building and the operator loses the
 * neighbours. Between the two, whatever scale they chose is the right one.
 */
const MIN_FOCUS_ZOOM = 13
export const MAX_FOCUS_ZOOM = 17

/**
 * Pin + the selected label (its card on the board) as a box around the pin's anchor, px – read
 * from the rendered bubble, so the card's real width, side and height count, not a guess. Just
 * the pin when no label is drawn (the pin sits in an overlap bubble, say).
 */
function selectedLabelBox(map: MlMap, lngLat: [number, number]) {
  const half = INCIDENT_DOT_SIZE / 2
  const box = { left: -half, top: -half, right: half, bottom: half }
  const bubble = map.getContainer().querySelector(`[${SELECTED_LABEL_ATTR}]`)
  if (!bubble) return box
  const rect = boxInside(map.getContainer(), bubble)
  const anchor = map.project(lngLat)
  return {
    left: Math.min(box.left, rect.left - anchor.x),
    top: Math.min(box.top, rect.top - anchor.y),
    right: Math.max(box.right, rect.right - anchor.x),
    bottom: Math.max(box.bottom, rect.bottom - anchor.y),
  }
}

/**
 * Bring the selected incident into view, KEEPING the operator's zoom. A pin in view stays where it
 * is: the map moves only for one outside, or under the map's chrome. Then the desktop centres the
 * pin; a phone (`compact`) the pin AND its card – the pin lands left of centre so the card ends
 * inside the map, clear of the chrome (`focusOffset`).
 *
 * `quietId`: the Einsatz that came selected with the header link «Karte» or `G M`. It is selected
 * without a flight, in view or not – the map keeps the view the operator left – until `trigger`
 * asks for one.
 *
 * `waitForTarget` (`/map`): a link can select the Einsatz before the Einsätze have loaded, so it
 * waits until the Einsatz is on the map, and is then used up: once per selection and `trigger`,
 * whether the map had to move or not. Without it (the wall screen) a selection whose pin is not
 * there leaves the camera where it is.
 */
export function usePanToSelected(
  map: MlMap | null,
  selectedIncidentId: string | null,
  incidents: MapIncident[],
  trigger: number,
  compact: boolean,
  padding: FitPadding,
  covers: () => ClientBox[],
  quietId: string | null = null,
  waitForTarget = false,
) {
  // The incidents are read, not depended on: a poll tick must not re-fly the map.
  const incidentsRef = useRef(incidents)
  useEffect(() => { incidentsRef.current = incidents }, [incidents])

  // The surface and the chrome are read at the moment of the flight: turning the phone or opening
  // the legend must not re-fly the map.
  const focusOffsetFor = useEffectEvent((center: [number, number]) =>
    compact && map
      ? focusOffset({
          width: map.getContainer().clientWidth,
          height: map.getContainer().clientHeight,
          padding: padding(VIEW_MARGIN),
          box: selectedLabelBox(map, center),
        })
      : undefined,
  )

  const isInView = useEffectEvent((point: LatLngPoint) => map !== null && inView(map, point, covers()))
  // Read, not depended on: the page lets the quiet id go when the selection moves on, and that
  // alone must not fly the map.
  const staysQuiet = useEffectEvent(() => selectedIncidentId === quietId)

  // Waited for, then not moved to again: the same Einsatz coming back under a status filter
  // keeps the view.
  const targetOnMap = waitForTarget && incidents.some((inc) => inc.id === selectedIncidentId && isLocatedIncident(inc))
  const shownFor = useRef<string | null>(null)

  useEffect(() => {
    if (!selectedIncidentId) {
      shownFor.current = null
      return
    }
    const request = `${selectedIncidentId}:${trigger}`
    if (!map || staysQuiet() || (waitForTarget && shownFor.current === request)) return
    const incident = incidentsRef.current.find((inc) => inc.id === selectedIncidentId)
    if (!incident || !incident.location_lat || !incident.location_lng) return
    shownFor.current = request
    if (isInView([incident.location_lat, incident.location_lng])) return

    // This used to fly to 16 every time, so clicking down a list of incidents zoomed in, out, in
    // again — the operator set a working scale and every click threw it away. The zoom is only
    // touched when it is outside the band where a marker is actually readable.
    const clamped = Math.min(Math.max(map.getZoom(), MIN_FOCUS_ZOOM), MAX_FOCUS_ZOOM)
    const center: [number, number] = [incident.location_lng, incident.location_lat]
    // Measured before the flight, at the current zoom: the card is screen-sized, so its box
    // around the pin is the same at the zoom the flight ends on. Left OUT when there is none:
    // MapLibre spreads the options over its `offset: [0, 0]`, so an explicit `undefined` wins
    // and `Point.convert(undefined)` throws – the «Kartenfehler» on every desktop hop from a
    // selected card to the map (19.11.2026).
    const offset = focusOffsetFor(center)
    map.flyTo({ center, zoom: clamped, ...(offset ? { offset } : {}), duration: 800 })
  }, [map, selectedIncidentId, trigger, targetOnMap, waitForTarget])
}

/** Zoom in on a specific vehicle by name (keyboard shortcuts 1-5). */
export function usePanToVehicle(
  map: MlMap | null,
  vehicleName: string | null,
  trigger: number,
  positions: ApiVehiclePosition[],
) {
  const positionsRef = useRef(positions)
  useEffect(() => { positionsRef.current = positions }, [positions])

  useEffect(() => {
    if (!map || !vehicleName || !trigger) return
    const vp = positionsRef.current.find(
      (p) => p.device_name.toLowerCase() === vehicleName.toLowerCase()
    )
    if (!vp) return
    map.flyTo({ center: [vp.longitude, vp.latitude], zoom: 17, duration: 800 })
  }, [map, vehicleName, trigger])
}

/** Reset zoom to show all incidents (the `z` shortcut / panel resize). */
export function useResetZoom(map: MlMap | null, trigger: number, incidents: MapIncident[], padding: FitPadding) {
  const incidentsRef = useRef(incidents)
  useEffect(() => { incidentsRef.current = incidents }, [incidents])

  useEffect(() => {
    if (!map || trigger === 0) return
    // The trigger also fires on a panel resize. `<BaseMap>` watches the container itself, so this
    // is only a belt-and-braces nudge — it replaces Leaflet's `invalidateSize()` double-timeout.
    map.resize()
    fitTo(map, locatedPoints(incidentsRef.current), { padding: padding(50), maxZoom: 15, duration: 800 })
  }, [map, trigger, padding])
}
