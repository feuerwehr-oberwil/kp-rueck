"use client"

/**
 * «Messen» on the Lagekarte: each click sets a point, the yellow line says its length. Flat-line
 * distance over the ground, not the way a vehicle drives. The clicks are `lib/hooks/use-measuring.ts`.
 */

import { useMemo } from "react"
import { useTranslations } from "next-intl"
import { MoveHorizontal, Undo2, X } from "lucide-react"
import { Layer, Marker, Source } from "react-map-gl/maplibre"
import { MAP_INK, MEASURE_COLOR } from "@/lib/map-colors"
import type { Measuring } from "@/lib/hooks/use-measuring"
import { formatMeasured, pathMeters } from "@/lib/map-layers/measure"
import { Z, type FeatureCollectionData } from "@/lib/map-view"
import { cn } from "@/lib/utils"

/** The measured line, inside `<BaseMap>`. Always mounted: its place in the draw order is fixed. */
export function MeasureLine({ measuring }: { measuring: Measuring }) {
  const t = useTranslations("map.measure")
  const { points } = measuring
  const data = useMemo<FeatureCollectionData>(
    () => ({
      type: "FeatureCollection",
      features: [
        ...(points.length > 1
          ? [{ type: "Feature" as const, properties: {}, geometry: { type: "LineString" as const, coordinates: [...points] } }]
          : []),
        ...points.map((point) => ({ type: "Feature" as const, properties: {}, geometry: { type: "Point" as const, coordinates: point } })),
      ],
    }),
    [points],
  )
  const last = points.at(-1)
  return (
    <>
      <Source id="measure" type="geojson" data={data}>
        <Layer id="measure-casing" type="line" paint={{ "line-color": MAP_INK, "line-width": 6, "line-opacity": 0.7 }} layout={{ "line-cap": "round", "line-join": "round" }} />
        <Layer id="measure-line" type="line" paint={{ "line-color": MEASURE_COLOR, "line-width": 3, "line-dasharray": [3, 1.5] }} />
        <Layer
          id="measure-points"
          type="circle"
          filter={["==", ["geometry-type"], "Point"]}
          paint={{ "circle-color": MEASURE_COLOR, "circle-radius": 5, "circle-stroke-color": MAP_INK, "circle-stroke-width": 2 }}
        />
      </Source>
      {last && points.length > 1 && (
        <Marker longitude={last[0]} latitude={last[1]} anchor="left" offset={[12, 0]} style={{ zIndex: Z.distancePill, pointerEvents: "none" }}>
          <span
            data-testid="measured-distance"
            aria-label={t("total", { distance: formatMeasured(pathMeters(points)) })}
            role="status"
            className="rounded-full px-2 py-0.5 text-xs font-bold whitespace-nowrap tabular-nums shadow-md"
            style={{ background: MEASURE_COLOR, color: MAP_INK }}
          >
            {formatMeasured(pathMeters(points))}
          </span>
        </Marker>
      )}
    </>
  )
}

/** «Messen» over the map, under the zoom and fit buttons; while it runs, with «Zurück» and its hint. */
export function MeasureButton({ measuring, floating }: { measuring: Measuring; floating: boolean }) {
  const t = useTranslations("map.measure")
  const { active, points, toggle, undo } = measuring
  const tool = "flex items-center justify-center gap-1.5 rounded-md border shadow-md backdrop-blur-sm h-9 min-w-9 pointer-coarse:h-11 pointer-coarse:min-w-11"
  return (
    <div
      data-map-chrome
      className={cn(
        "absolute z-map-control flex items-center gap-1.5",
        floating ? "top-[210px] right-2.5 flex-row-reverse short:top-[62px] short:right-[166px]" : "top-[132px] left-3 pointer-coarse:top-[158px]",
      )}
    >
      <button
        type="button"
        onClick={toggle}
        aria-pressed={active}
        aria-label={active ? t("end") : t("start")}
        title={active ? t("end") : t("start")}
        className={cn(
          tool,
          !floating && "px-2.5",
          floating && "size-11",
          active ? "border-sel-edge bg-card bg-[image:linear-gradient(var(--sel-wash),var(--sel-wash))] text-sel-foreground" : "border-border bg-card/95 text-foreground hover:bg-card",
        )}
      >
        {active ? <X className="size-4" aria-hidden /> : <MoveHorizontal className="size-4" aria-hidden />}
        {!floating && <span className="text-xs font-medium">{active ? t("end") : t("start")}</span>}
      </button>
      {active && points.length > 0 && (
        <button type="button" onClick={undo} aria-label={t("undo")} title={t("undo")} className={cn(tool, "border-border bg-card/95 hover:bg-card")}>
          <Undo2 className="size-4" aria-hidden />
        </button>
      )}
      {active && points.length < 2 && (
        <span className="rounded-md border border-border bg-card/95 px-2 py-1 text-xs text-foreground shadow-md">
          {points.length === 0 ? t("first") : t("next")}
        </span>
      )}
    </div>
  )
}
