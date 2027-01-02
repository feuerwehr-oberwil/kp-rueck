import { useEffect } from "react"
import type { Map as MlMap } from "maplibre-gl"

/** A picked address is read against its houses. */
const PLACE_ZOOM = 16

/** The map goes to a newly picked address, at least as near as its houses. A new object is a new pick. */
export function useShowPlace(map: Pick<MlMap, "easeTo" | "getZoom"> | null, place: { lat: number; lon: number } | null) {
  useEffect(() => {
    if (map && place) map.easeTo({ center: [place.lon, place.lat], zoom: Math.max(map.getZoom(), PLACE_ZOOM) })
  }, [map, place])
}
