"use client"

/**
 * «Ebenen»: the one menu of the Lagekarte, on the desk and on the phone. Map or aerial photo, the
 * page's own marks and the Einsätze (`useMapViewOptions`), KP Front's layers and the flood maps
 * (`useMapLayers`), «Färben nach» last. This only shows and switches them.
 */

import { useId, type ReactNode } from "react"
import { useTranslations } from "next-intl"
import { Layers } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Switch } from "@/components/ui/switch"
import type { ApiMapLayer } from "@/lib/api/types"
import type { MapLayers } from "@/lib/hooks/use-map-layers"
import { COLOR_BY_SHORTCUTS, type MapToggle, type MapViewChange, type MapViewOptions } from "@/lib/hooks/use-map-view-options"
import { useNightTheme } from "@/lib/hooks/use-night-theme"
import type { ColorGroup } from "@/lib/kanban-utils"
import { dataDate, groupLayers, HAZARD_GROUP, isStreetLevel, layerColor, SURFACE_WATER_ID, type LayerStatus } from "@/lib/map-layers/layers"
import { SURFACE_WATER_CLASSES } from "@/lib/surface-water"
import type { StatusGroup } from "@/lib/types/incidents"
import { useIntlLocale } from "@/lib/date-locale"
import { cn } from "@/lib/utils"

/** What the page switches in «Ebenen» beside the layers. */
export interface MapMenu {
  options: MapViewOptions
  changeView: (change: MapViewChange) => void
  /** Without vehicle GPS the vehicles, Linien, Distanz and Fahrspuren are dead switches: not offered. */
  gpsAvailable: boolean
  /** «Wetter» is offered only where the backend serves weather. */
  weatherAvailable: boolean
  /** Sperrungen of the Ereignis, shown on their row so that hidden ones can be found; 0: no row. */
  closureCount: number
  /** The phone only: its status groups. The desk's are the headings of the rail. */
  statusGroupCounts: Record<StatusGroup, number> | null
  /** The key of the active «Färben nach». */
  colorLegend: readonly ColorGroup[]
}

const STATUS_GROUPS: readonly StatusGroup[] = ["open", "active", "completed"]

/** The day of the pipe data in the reader's format. */
export function useDataDate(layers: readonly ApiMapLayer[]): string | null {
  const locale = useIntlLocale()
  const date = dataDate(layers)
  return date && new Date(date).toLocaleDateString(locale, { day: "2-digit", month: "2-digit", year: "numeric" })
}

function useLayerName({ layers, names }: Pick<MapLayers, "layers" | "names">) {
  const tWater = useTranslations("map.surfaceWater")
  return (id: string) => (id === SURFACE_WATER_ID ? tWater("layer") : (layers.find((layer) => layer.id === id)?.label ?? names[id] ?? id))
}

/** The names of the layers that are on and still on their way; «Ebenen» while the list of layers is. */
export function useLoadingLayers(layers: Pick<MapLayers, "layers" | "names" | "status" | "pending">): string[] {
  const t = useTranslations("map.layers")
  const nameOf = useLayerName(layers)
  if (layers.pending) return [t("open")]
  return [...layers.status].flatMap(([id, status]) => (status === "loading" ? [nameOf(id)] : []))
}

/** The names of the layers that are on and failed. `hazard`: one of them is a hazard map, or may be
 *  one (without the list nobody knows). */
export function useMissingLayers(layers: Pick<MapLayers, "layers" | "names" | "status">): { failed: string[]; hazard: boolean } {
  const nameOf = useLayerName(layers)
  const failedIds = [...layers.status].flatMap(([id, status]) => (status === "failed" ? [id] : []))
  return {
    failed: failedIds.map(nameOf),
    hazard: failedIds.some((id) => (layers.layers.find((layer) => layer.id === id)?.kind ?? "raster") === "raster"),
  }
}

export function LayerPanel({
  layers,
  menu,
  phone,
  zoomedIn,
  open,
  onOpenChange,
}: {
  layers: MapLayers
  menu: MapMenu
  /** The phone Lagekarte: a 44px square in the column of the map's buttons, and no letters. */
  phone: boolean
  /** The map stands close enough for manholes and valves (`STREET_ZOOM`). */
  zoomedIn: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const t = useTranslations("map.layers")
  const tMap = useTranslations("map")
  const tWater = useTranslations("map.surfaceWater")
  const night = useNightTheme()
  const { options, changeView, gpsAvailable, weatherAvailable, closureCount, statusGroupCounts, colorLegend } = menu
  const utilities = layers.layers.filter((layer) => layer.kind !== "raster")
  const date = useDataDate(utilities)
  // What lies on the map beyond the quiet one: «Alle Ebenen aus» brings it to 0.
  const marksOn = [
    gpsAvailable && options.showAssignmentLines,
    gpsAvailable && options.showDistances,
    gpsAvailable && options.showVehicleTrails,
    options.showGroupRoutes,
    weatherAvailable && options.showWeather,
  ].filter(Boolean).length
  const onCount = layers.on.size + (layers.surfaceWater ? 1 : 0) + marksOn
  const statusFiltered = statusGroupCounts !== null && (!options.statusFilters.open || !options.statusFilters.active || options.statusFilters.completed)
  const changed =
    onCount > 0 || layers.photo || !options.showLabels || (gpsAvailable && !options.showVehicles) || (closureCount > 0 && !options.showClosures) || options.colorBy !== "priority" || statusFiltered
  const groups = groupLayers(layers.layers)
  // The federal surface-water map stands with the Kanton's flood areas – also where there are none.
  if (layers.surfaceWaterOffered && !groups.some(({ group }) => group === HAZARD_GROUP)) groups.push({ group: HAZARD_GROUP, layers: [] })
  const mark = (option: MapToggle) => ({ on: options[option], onToggle: () => changeView({ type: "toggle", option }) })
  const letter = (key: string) => !phone && <Kbd className="text-2xs">{key}</Kbd>

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="map-layers-button"
          aria-label={onCount > 0 ? t("openWithCount", { count: onCount }) : t("open")}
          title={t("open")}
          className={cn(
            "flex items-center justify-center gap-1.5 rounded-md border text-xs font-medium shadow-md backdrop-blur-sm",
            phone ? "relative size-11" : "h-9 px-3 pointer-coarse:h-11",
            changed
              ? "border-sel-edge bg-card bg-[image:linear-gradient(var(--sel-wash),var(--sel-wash))] text-sel-foreground"
              : "border-border bg-card/95 text-foreground hover:bg-card",
          )}
        >
          <Layers className="size-4" aria-hidden />
          {!phone && t("open")}
          {onCount > 0 && (
            <span
              aria-hidden
              className={cn(
                "flex h-4 min-w-4 items-center justify-center rounded-full bg-sel px-1 text-2xs font-semibold text-background tabular-nums",
                phone && "absolute -top-1 -right-1",
              )}
            >
              {onCount}
            </span>
          )}
        </button>
      </PopoverTrigger>
      {/* The list scrolls and «Alle Ebenen aus» stays in view under it. */}
      <PopoverContent
        data-map-layers-panel
        align="end"
        side={phone ? "left" : "bottom"}
        collisionPadding={8}
        aria-label={t("open")}
        className="flex w-72 flex-col overflow-hidden p-0"
      >
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain p-3">
          <Section heading={t("base")}>
            <div role="group" aria-label={t("base")} className="grid grid-cols-2 gap-1">
              {([false, true] as const).map((photo) => (
                <Choice key={String(photo)} chosen={layers.photo === photo} onChoose={() => layers.setPhoto(photo)}>
                  {photo ? t("photo") : t("map")}
                </Choice>
              ))}
            </div>
          </Section>

          <Section heading={t("situation")}>
            {gpsAvailable && (
              <>
                <LayerRow label={tMap("page.vehicles")} {...mark("showVehicles")} />
                <LayerRow nested label={tMap("page.lines")} {...mark("showAssignmentLines")} end={letter("I")} />
                <LayerRow nested label={tMap("page.distance")} {...mark("showDistances")} />
                <LayerRow nested label={tMap("page.trails")} {...mark("showVehicleTrails")} />
              </>
            )}
            {closureCount > 0 && <LayerRow label={tMap("page.closures")} {...mark("showClosures")} count={closureCount} />}
            <LayerRow label={tMap("page.groupRoutes")} hint={tMap("page.groupRoutesColorHint")} {...mark("showGroupRoutes")} />
            {weatherAvailable && <LayerRow label={tMap("weather.layer")} hint={tMap("weather.layerHint")} {...mark("showWeather")} />}
          </Section>

          <Section heading={tMap("page.incidentsHeadingPlain")}>
            {statusGroupCounts &&
              STATUS_GROUPS.map((group) => (
                <LayerRow
                  key={group}
                  label={tMap(`statusGroups.${group}`)}
                  on={options.statusFilters[group]}
                  onToggle={() => changeView({ type: "statusGroup", group })}
                  count={statusGroupCounts[group]}
                />
              ))}
            <LayerRow label={tMap("page.labels")} {...mark("showLabels")} end={letter("L")} />
          </Section>

          {groups.map(({ group, layers: members }) => (
            // The names of groups and layers are KP Front's, as its map shows them.
            <Section key={group} heading={group}>
              {members.map((layer) => (
                <LayerRow
                  key={layer.id}
                  label={layer.label}
                  on={layers.on.has(layer.id)}
                  onToggle={() => layers.toggle(layer.id)}
                  status={layers.status.get(layer.id)}
                  tooFar={!zoomedIn && isStreetLevel(layer)}
                  end={layer.kind !== "raster" && <Swatch color={layerColor(layer, night)} dot={layer.kind === "point"} />}
                />
              ))}
              {group === HAZARD_GROUP && layers.surfaceWaterOffered && (
                <LayerRow
                  label={tWater("layer")}
                  on={layers.surfaceWater}
                  onToggle={() => layers.toggle(SURFACE_WATER_ID)}
                  status={layers.status.get(SURFACE_WATER_ID)}
                  end={<Swatch color={SURFACE_WATER_CLASSES[0].color} dot={false} />}
                />
              )}
            </Section>
          ))}

          {(date || layers.fromCopy) && (
            <p className="text-xs text-muted-foreground">
              {[date && t("dataDate", { date }), layers.fromCopy && t("fromCopy")].filter(Boolean).join(" ")}
            </p>
          )}

          <Section heading={tMap("common.colorByMenuLabel")}>
            {options.showGroupRoutes && options.colorBy === "auftrag" && (
              <p className="pb-1.5 text-xs text-muted-foreground">{tMap("page.colorByRoutesOverride")}</p>
            )}
            <div role="group" aria-label={tMap("common.colorByMenuLabel")} className="grid grid-cols-2 gap-1">
              {COLOR_BY_SHORTCUTS.map(([key, dimension]) => (
                <Choice key={dimension} chosen={options.colorBy === dimension} onChoose={() => changeView({ type: "colorBy", colorBy: dimension })}>
                  {tMap(`colorBy.${dimension}`)}
                  {letter(key.toUpperCase())}
                </Choice>
              ))}
            </div>
            {colorLegend.length > 0 && (
              <ul className="space-y-1 pt-2">
                {colorLegend.map((entry) => (
                  <li key={entry.key} className="flex items-center gap-2 text-xs">
                    <span aria-hidden className="size-3 shrink-0 rounded-sm" style={{ backgroundColor: entry.color }} />
                    <span className="truncate">{entry.label}</span>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>
        <div className="border-t border-border p-3">
          <Button
            variant="outline"
            size="xs"
            className="w-full"
            disabled={onCount === 0}
            onClick={() => {
              layers.allOff()
              changeView({ type: "allOff" })
            }}
          >
            {t("allOff")}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

function Section({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    <section className="space-y-0.5">
      <h3 className="pb-1 text-xs font-semibold text-muted-foreground">{heading}</h3>
      {children}
    </section>
  )
}

/** One of a few that exclude each other: the base map, «Färben nach». */
function Choice({ chosen, onChoose, children }: { chosen: boolean; onChoose: () => void; children: ReactNode }) {
  return (
    <Button size="xs" variant={chosen ? "selected" : "outline"} aria-pressed={chosen} onClick={onChoose}>
      {children}
    </Button>
  )
}

/** The layer's colour: a dash for a line, a dot for a point. */
function Swatch({ color, dot }: { color: string; dot: boolean }) {
  return <span aria-hidden className={cn("shrink-0 rounded-full", dot ? "size-2.5" : "h-1 w-5")} style={{ backgroundColor: color }} />
}

function LayerRow({
  label,
  on,
  onToggle,
  status,
  tooFar = false,
  nested = false,
  hint,
  count,
  end,
}: {
  label: string
  on: boolean
  onToggle: () => void
  status?: LayerStatus
  /** Loaded, and left out at this zoom. */
  tooFar?: boolean
  /** Belongs to the row above it. */
  nested?: boolean
  hint?: string
  /** How many there are, also while they are hidden; the description of the switch. */
  count?: number
  /** At the right edge: the layer's colour, the key. */
  end?: ReactNode
}) {
  const t = useTranslations("map.layers")
  const id = useId()
  return (
    <div className={cn("flex min-h-8 items-center gap-2.5 pointer-coarse:min-h-11 max-md:min-h-11", nested && "pl-5")}>
      <Switch id={id} checked={on} onCheckedChange={onToggle} aria-describedby={count === undefined ? undefined : `${id}-count`} />
      <label htmlFor={id} className="min-w-0 flex-1 cursor-pointer py-1 text-sm">
        {label}
        {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
        {on && status && status !== "ready" && (
          <span className={cn("block text-xs", status === "failed" ? "font-medium text-warning-foreground" : "text-muted-foreground")}>
            {t(`status.${status}`)}
          </span>
        )}
        {on && status === "ready" && tooFar && <span className="block text-xs text-muted-foreground">{t("status.tooFar")}</span>}
      </label>
      {count !== undefined && <span id={`${id}-count`} className="text-xs tabular-nums text-muted-foreground">{count}</span>}
      {end}
    </div>
  )
}
