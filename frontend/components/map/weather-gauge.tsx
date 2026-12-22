"use client"

/**
 * The one configured river gauge (block 35 B, owner pick 04.12.2026): a block under the radar in
 * the Wetter panel – level in m ü. M., the trend per hour, the age of the reading, BAFU's credit
 * line – and, on the map, only a small ink disc at the gauge's place. Facts in ink, no colour.
 * Nothing at all while no gauge is configured (Einstellungen → «Pegel»).
 */

import { ArrowDownRight, ArrowRight, ArrowUpRight, Waves } from "lucide-react"
import { useTranslations } from "next-intl"
import { Marker } from "react-map-gl/maplibre"
import { formatAgo } from "@/lib/duration"
import { useIntlLocale } from "@/lib/date-locale"
import { MAP_INK } from "@/lib/map-colors"
import { Z } from "@/lib/map-view"
import { formatWeatherTime, gaugeIsStale, type WeatherGauge } from "@/lib/weather"
import { cn } from "@/lib/utils"

/** Below this many cm/h the level counts as steady (→). */
const STEADY_CM_PER_H = 1

/** The gauge block in the Wetter panel (`WeatherRadarControls`). */
export function GaugeBlock({ gauge, now }: { gauge: WeatherGauge; now: number }) {
  const t = useTranslations("map.weather")
  const tDuration = useTranslations("common.duration")
  const intlLocale = useIntlLocale()
  const stale = gaugeIsStale(gauge, now)
  const title = t("gaugeTitle", { water: gauge.water ?? gauge.name ?? gauge.station_id })
  const trend = gauge.trend_cm_per_h
  const TrendIcon = trend === null || Math.abs(trend) < STEADY_CM_PER_H ? ArrowRight : trend > 0 ? ArrowUpRight : ArrowDownRight
  const trendText =
    trend === null
      ? null
      : new Intl.NumberFormat(intlLocale, { maximumFractionDigits: 0, signDisplay: "exceptZero" }).format(trend)

  return (
    <div className="mt-2 border-t border-border pt-2" role="group" aria-label={title}>
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5 font-medium" title={gauge.name ?? undefined}>
          <Waves className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate">{title}</span>
        </span>
        {gauge.measured_at && (
          <span className="shrink-0 tabular-nums text-[11px] text-muted-foreground">
            {formatAgo(now - Date.parse(gauge.measured_at), tDuration)}
          </span>
        )}
      </div>
      {gauge.level_m === null ? (
        <p className="mt-1 text-[11px] text-muted-foreground">{t("gaugeNoData", { station: gauge.station_id })}</p>
      ) : (
        <div className={cn("mt-1 flex items-baseline gap-3", stale && "text-muted-foreground")}>
          <span className="text-sm font-semibold tabular-nums">
            {t("gaugeLevel", {
              level: new Intl.NumberFormat(intlLocale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(gauge.level_m),
            })}
          </span>
          {trendText !== null && (
            <span className="flex items-center gap-0.5 tabular-nums" aria-label={t("gaugeTrendAria", { trend: trendText })}>
              <TrendIcon className="size-3.5" aria-hidden />
              {t("gaugeTrend", { trend: trendText })}
            </span>
          )}
        </div>
      )}
      {stale && gauge.measured_at && (
        <p className="mt-1 text-[11px] font-medium text-muted-foreground">
          {t("stale", { time: formatWeatherTime(gauge.measured_at, intlLocale, now) })}
        </p>
      )}
      {/* BAFU's data is Open-Use; it is credited anyway, as the radar credits MeteoSchweiz. */}
      <p className="mt-1 text-2xs text-muted-foreground">
        <a href={gauge.source_url} target="_blank" rel="noreferrer" className="underline-offset-2 hover:text-foreground hover:underline">
          {t("gaugeSource")}
        </a>
      </p>
    </div>
  )
}

/** The gauge's place on the map: a small ink disc, no text (the reading is in the panel). */
export function GaugeMarker({ gauge }: { gauge: WeatherGauge }) {
  const t = useTranslations("map.weather")
  if (gauge.latitude === null || gauge.longitude === null) return null
  const title = t("gaugeTitle", { water: gauge.water ?? gauge.name ?? gauge.station_id })
  return (
    <Marker longitude={gauge.longitude} latitude={gauge.latitude} style={{ zIndex: Z.station }}>
      <span
        role="img"
        aria-label={title}
        title={title}
        className="flex size-[18px] items-center justify-center rounded-full border-2 border-white shadow-[0_1px_4px_rgb(0_0_0/0.3)]"
        style={{ background: MAP_INK }}
      >
        <Waves className="size-2.5 text-white" strokeWidth={2.5} aria-hidden />
      </span>
    </Marker>
  )
}
