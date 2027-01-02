"use client"

import { MapPin, X } from "lucide-react"
import { useTranslations } from "next-intl"
import type { Map as MlMap } from "maplibre-gl"
import { Marker } from "react-map-gl/maplibre"
import { useShowPlace } from "@/lib/hooks/use-show-place"
import { Z } from "@/lib/map-view"
import type { MapPlace } from "./map-place"

/** The picked address on the map, inside `<BaseMap>`; the map goes there once. */
export function PlaceMark({ map, place, onClear }: { map: MlMap | null; place: MapPlace | null; onClear: () => void }) {
  const t = useTranslations("map.place")
  useShowPlace(map, place)
  if (!place) return null
  return (
    <Marker longitude={place.lon} latitude={place.lat} anchor="bottom" style={{ zIndex: Z.closureSelected }}>
      <div data-testid="map-place" className="font-sans flex flex-col items-center">
        <span className="flex items-center gap-1 rounded-md border border-border bg-card pl-2 text-xs font-medium text-foreground shadow-md">
          <span className="max-w-56 py-1">{place.formattedAddress}</span>
          <button
            type="button"
            aria-label={t("clear")}
            title={t("clear")}
            onClick={(event) => {
              event.stopPropagation()
              onClear()
            }}
            className="flex size-7 items-center justify-center rounded-md hover:bg-muted pointer-coarse:size-11"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </span>
        <MapPin className="size-7 fill-foreground stroke-background" aria-hidden />
      </div>
    </Marker>
  )
}
