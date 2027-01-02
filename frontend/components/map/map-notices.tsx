"use client"

/** What the Lagekarte says about itself: Einsätze out of view at its left edge, layers that are not there (yet) in its top-right row. */

import { useMemo, type RefObject } from "react"
import type { Map as MlMap } from "maplibre-gl"
import { AlertTriangle, LocateFixed } from "lucide-react"
import { useTranslations } from "next-intl"
import { LoadingStatus } from "@/components/ui/shell-loader"
import type { MapLayers } from "@/lib/hooks/use-map-layers"
import { useOutsideCount } from "@/lib/hooks/use-outside-count"
import type { MapIncident } from "@/lib/map-incident"
import { fitTo, type ClientBox } from "@/lib/map-view"
import { useLoadingLayers, useMissingLayers } from "./layer-panel"
import { locatedPoints, type FitPadding } from "./use-map-camera"

const CHIP =
  "flex min-h-8 items-center gap-1.5 rounded-full border border-border bg-card/95 px-2.5 py-1 text-xs font-medium text-foreground shadow-md backdrop-blur-sm pointer-coarse:min-h-9"

/**
 * «1 Einsatz ausserhalb»: the located Einsätze outside the visible map (chrome over the map does
 * not count as visible). `root` holds the map and its chrome, `covers` measures the chrome. The chip
 * has a place of its own at the left edge and is not measured: coming and going, it moves nothing
 * that is, else the count could flip on and off. A click shows all Einsätze.
 */
export function OutsideChip({
  map,
  incidents,
  padding,
  root,
  covers,
  floating,
}: {
  map: MlMap | null
  incidents: MapIncident[]
  padding: FitPadding
  root: RefObject<HTMLElement | null>
  covers: () => ClientBox[]
  /** The phone Lagekarte: level with «Ebenen»; on the desk under «Messen». */
  floating: boolean
}) {
  const t = useTranslations("map.outside")
  const points = useMemo(() => locatedPoints(incidents), [incidents])
  const count = useOutsideCount(map, points, root, covers)
  if (!map || count === 0) return null
  return (
    <button
      type="button"
      data-testid="outside-chip"
      title={t("show")}
      onClick={() => fitTo(map, points, { padding: padding(60), maxZoom: 16, duration: 600 })}
      className={`${CHIP} absolute z-map-control whitespace-nowrap hover:bg-card ${floating ? "top-[266px] left-2.5" : "top-[176px] left-3 pointer-coarse:top-[210px]"}`}
    >
      <LocateFixed className="size-3.5 shrink-0" aria-hidden />
      <span className="tabular-nums">{t("count", { count })}</span>
    </button>
  )
}

/** Names what the map still waits for, so that nobody reads it as complete. */
export function LayersLoadingChip({ layers }: { layers: MapLayers }) {
  const t = useTranslations("map.layers")
  const names = useLoadingLayers(layers)
  if (names.length === 0) return null
  return (
    <p data-testid="layers-loading" className={`${CHIP} max-w-80 rounded-md`}>
      <LoadingStatus className="text-foreground">{t("loading", { names: names.join(", ") })}</LoadingStatus>
    </p>
  )
}

/** Names what the map should show and does not – a layer that is on and did not (wholly) load, a
 *  hazard map a storm cannot have: an empty map then says nothing. */
export function LayersFailedChip({ layers }: { layers: MapLayers }) {
  const t = useTranslations("map.layers")
  const { failed, unavailable, hazard } = useMissingLayers(layers)
  if (failed.length + unavailable.length === 0) return null
  return (
    <p role="status" data-testid="layers-failed" className={`${CHIP} max-w-80 rounded-md`}>
      <AlertTriangle className="size-3.5 shrink-0 text-warning" aria-hidden />
      <span>
        {failed.length > 0 && <span className="block">{t("failed", { names: failed.join(", ") })}</span>}
        {unavailable.length > 0 && <span className="block">{t("unavailable", { names: unavailable.join(", ") })}</span>}
        {hazard && <span className="block font-normal">{t("failedHazard")}</span>}
      </span>
    </p>
  )
}
