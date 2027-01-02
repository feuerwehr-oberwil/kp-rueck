"use client"

/**
 * «Ebenen» on the Lagekarte: map or aerial photo, KP Front's layers, the flood maps, and the
 * page's own marks (Sperrungen, vehicles). What is on lives in `useMapLayers`; this only shows it.
 */

import { useId, type ReactNode } from "react"
import { useTranslations } from "next-intl"
import { Layers } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Switch } from "@/components/ui/switch"
import type { ApiMapLayer } from "@/lib/api/types"
import type { MapLayers } from "@/lib/hooks/use-map-layers"
import { useNightTheme } from "@/lib/hooks/use-night-theme"
import { dataDate, groupLayers, isStreetLevel, layerColor, SURFACE_WATER_ID, type LayerStatus } from "@/lib/map-layers/layers"
import { SURFACE_WATER_CLASSES } from "@/lib/surface-water"
import { useIntlLocale } from "@/lib/date-locale"
import { cn } from "@/lib/utils"

/** A switch of the page's own marks, under «Lage». */
export interface SituationRow {
  key: string
  label: string
  on: boolean
  toggle: () => void
}

const HAZARD_GROUP = "Gefahren"

/** The day of the pipe data in the reader's format. */
export function useDataDate(layers: readonly ApiMapLayer[]): string | null {
  const locale = useIntlLocale()
  const date = dataDate(layers)
  return date && new Date(date).toLocaleDateString(locale, { day: "2-digit", month: "2-digit", year: "numeric" })
}

function useLayerName(layers: readonly ApiMapLayer[]) {
  const tWater = useTranslations("map.surfaceWater")
  return (id: string) => (id === SURFACE_WATER_ID ? tWater("layer") : (layers.find((layer) => layer.id === id)?.label ?? id))
}

/** The names of the layers that are on and still on their way. In a storm also while the list of
 *  layers is: then «Ebenen», for nobody knows yet which. */
export function useLoadingLayers(layers: Pick<MapLayers, "layers" | "status" | "pending" | "storm">): string[] {
  const t = useTranslations("map.layers")
  const nameOf = useLayerName(layers.layers)
  if (layers.pending && layers.storm) return [t("open")]
  return [...layers.status].flatMap(([id, status]) => (status === "loading" ? [nameOf(id)] : []))
}

/** The names of what the map should show and does not: layers that are on and failed, and the
 *  hazard maps a storm cannot have. `hazard`: one of them is a hazard map. */
export function useMissingLayers(layers: Pick<MapLayers, "layers" | "status" | "unavailable">): { failed: string[]; unavailable: string[]; hazard: boolean } {
  const t = useTranslations("map.layers")
  const nameOf = useLayerName(layers.layers)
  const failedIds = [...layers.status].flatMap(([id, status]) => (status === "failed" ? [id] : []))
  const layerOf = (id: string) => layers.layers.find((layer) => layer.id === id)
  return {
    failed: failedIds.map(nameOf),
    unavailable: layers.unavailable.map((one) => (one === "flood" ? t("flood") : nameOf(SURFACE_WATER_ID))),
    hazard: layers.unavailable.length > 0 || failedIds.some((id) => id === SURFACE_WATER_ID || layerOf(id)?.kind === "raster"),
  }
}

export function LayerPanel({
  layers,
  situation,
  iconOnly,
  zoomedIn,
  open,
  onOpenChange,
}: {
  layers: MapLayers
  situation: readonly SituationRow[]
  /** The phone Lagekarte: a 44px square in the column of the map's buttons. */
  iconOnly: boolean
  /** The map stands close enough for manholes and valves (`STREET_ZOOM`). */
  zoomedIn: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const t = useTranslations("map.layers")
  const tWater = useTranslations("map.surfaceWater")
  const night = useNightTheme()
  const utilities = layers.layers.filter((layer) => layer.kind !== "raster")
  const date = useDataDate(utilities)
  const onCount = layers.on.size + (layers.surfaceWater ? 1 : 0)
  const changed = onCount > 0 || layers.photo
  const groups = groupLayers(layers.layers)
  // The federal surface-water map stands with the Kanton's flood areas – also where there are none.
  if (layers.surfaceWaterOffered && !groups.some(({ group }) => group === HAZARD_GROUP)) groups.push({ group: HAZARD_GROUP, layers: [] })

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
            iconOnly ? "relative size-11" : "h-9 px-3 pointer-coarse:h-11",
            changed
              ? "border-sel-edge bg-card bg-[image:linear-gradient(var(--sel-wash),var(--sel-wash))] text-sel-foreground"
              : "border-border bg-card/95 text-foreground hover:bg-card",
          )}
        >
          <Layers className="size-4" aria-hidden />
          {!iconOnly && t("open")}
          {onCount > 0 && (
            <span
              aria-hidden
              className={cn(
                "flex h-4 min-w-4 items-center justify-center rounded-full bg-sel px-1 text-2xs font-semibold text-background tabular-nums",
                iconOnly && "absolute -top-1 -right-1",
              )}
            >
              {onCount}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent data-map-layers-panel align="end" side={iconOnly ? "left" : "bottom"} collisionPadding={8} aria-label={t("open")} className="w-72 space-y-3 p-3">
        <Section heading={t("base")}>
          <div role="group" aria-label={t("base")} className="grid grid-cols-2 gap-1">
            {([false, true] as const).map((photo) => (
              <Button
                key={String(photo)}
                size="xs"
                variant={layers.photo === photo ? "selected" : "outline"}
                aria-pressed={layers.photo === photo}
                onClick={() => layers.setPhoto(photo)}
              >
                {photo ? t("photo") : t("map")}
              </Button>
            ))}
          </div>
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
                swatch={layer.kind === "raster" ? null : <Swatch color={layerColor(layer, night)} dot={layer.kind === "point"} />}
              />
            ))}
            {group === HAZARD_GROUP && layers.surfaceWaterOffered && (
              <LayerRow
                label={tWater("layer")}
                on={layers.surfaceWater}
                onToggle={() => layers.toggle(SURFACE_WATER_ID)}
                status={layers.status.get(SURFACE_WATER_ID)}
                swatch={<Swatch color={SURFACE_WATER_CLASSES[0].color} dot={false} />}
              />
            )}
          </Section>
        ))}

        {(date || layers.fromCopy) && (
          <p className="text-xs text-muted-foreground">
            {[date && t("dataDate", { date }), layers.fromCopy && t("fromCopy")].filter(Boolean).join(" ")}
          </p>
        )}
        <Button variant="outline" size="xs" className="w-full" disabled={onCount === 0 && layers.unavailable.length === 0} onClick={layers.allOff}>
          {t("allOff")}
        </Button>

        {/* Below the button, apart from the layers: it does not switch these off. */}
        {situation.length > 0 && (
          <div className="border-t border-border pt-3">
            <Section heading={t("situation")}>
              {situation.map(({ key, label, on, toggle }) => (
                <LayerRow key={key} label={label} on={on} onToggle={toggle} />
              ))}
            </Section>
          </div>
        )}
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
  swatch,
}: {
  label: string
  on: boolean
  onToggle: () => void
  status?: LayerStatus
  /** Loaded, and left out at this zoom. */
  tooFar?: boolean
  swatch?: ReactNode
}) {
  const t = useTranslations("map.layers")
  const id = useId()
  return (
    <div className="flex min-h-8 items-center gap-2.5 pointer-coarse:min-h-11 max-md:min-h-11">
      <Switch id={id} checked={on} onCheckedChange={onToggle} />
      <label htmlFor={id} className="min-w-0 flex-1 cursor-pointer py-1 text-sm">
        {label}
        {on && status && status !== "ready" && (
          <span className={cn("block text-xs", status === "failed" ? "font-medium text-warning-foreground" : "text-muted-foreground")}>
            {t(`status.${status}`)}
          </span>
        )}
        {on && status === "ready" && tooFar && <span className="block text-xs text-muted-foreground">{t("status.tooFar")}</span>}
      </label>
      {swatch}
    </div>
  )
}
