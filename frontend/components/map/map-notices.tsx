"use client"

/** What the Lagekarte says about itself, in its top-right row: Einsätze out of view, layers that did not load. */

import { useMemo } from "react"
import type { Map as MlMap } from "maplibre-gl"
import { AlertTriangle, LocateFixed } from "lucide-react"
import { useTranslations } from "next-intl"
import type { MapLayers } from "@/lib/hooks/use-map-layers"
import { useOutsideCount } from "@/lib/hooks/use-outside-count"
import { SURFACE_WATER_ID } from "@/lib/map-layers/layers"
import type { MapIncident } from "@/lib/map-incident"
import { fitTo, type ClientBox } from "@/lib/map-view"
import { locatedPoints, type FitPadding } from "./use-map-camera"

const CHIP =
  "flex min-h-8 items-center gap-1.5 rounded-full border border-border bg-card/95 px-2.5 py-1 text-xs font-medium text-foreground shadow-md backdrop-blur-sm pointer-coarse:min-h-9"

/**
 * «1 Einsatz ausserhalb»: the located Einsätze outside the visible map (chrome over the map does
 * not count as visible), counted again when the map rests. A click shows all Einsätze.
 */
export function OutsideChip({
  map,
  incidents,
  padding,
  covers,
}: {
  map: MlMap | null
  incidents: MapIncident[]
  padding: FitPadding
  covers: () => ClientBox[]
}) {
  const t = useTranslations("map.outside")
  const points = useMemo(() => locatedPoints(incidents), [incidents])
  const count = useOutsideCount(map, points, covers)
  if (!map || count === 0) return null
  return (
    <button
      type="button"
      data-testid="outside-chip"
      title={t("show")}
      onClick={() => fitTo(map, points, { padding: padding(60), maxZoom: 16, duration: 600 })}
      className={`${CHIP} whitespace-nowrap hover:bg-card`}
    >
      <LocateFixed className="size-3.5 shrink-0" aria-hidden />
      <span className="tabular-nums">{t("count", { count })}</span>
    </button>
  )
}

/** Names the layers that are on and did not (wholly) load: an empty map then says nothing. */
export function LayersFailedChip({ layers }: { layers: MapLayers }) {
  const t = useTranslations("map.layers")
  const tWater = useTranslations("map.surfaceWater")
  const failed = [...layers.status].flatMap(([id, status]) => (status === "failed" ? [id] : []))
  if (failed.length === 0) return null
  const hazard = failed.some((id) => id === SURFACE_WATER_ID || layers.layers.find((layer) => layer.id === id)?.kind === "raster")
  const names = failed.map((id) => (id === SURFACE_WATER_ID ? tWater("layer") : (layers.layers.find((layer) => layer.id === id)?.label ?? id)))
  return (
    <p role="status" data-testid="layers-failed" className={`${CHIP} max-w-80 rounded-md`}>
      <AlertTriangle className="size-3.5 shrink-0 text-warning" aria-hidden />
      <span>
        {t("failed", { names: names.join(", ") })}
        {hazard && <span className="block font-normal">{t("failedHazard")}</span>}
      </span>
    </p>
  )
}
