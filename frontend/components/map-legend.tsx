"use client"

import { useEffect, useRef, useState, type ReactNode } from "react"
import { useTranslations } from "next-intl"
import { ChevronDown, List } from "lucide-react"
import { PRIORITY_MARKER_COLORS, incidentPinRings, incidentPinSize } from "@/lib/map-colors"
import type { StatusGroup } from "@/lib/types/incidents"
import { useCompactMap } from "@/lib/hooks/use-compact-map"
import { markerGlyphInk, priorityGlyphPath } from "@/lib/map-priority"
import type { Priority } from "@/lib/priority"
import { useIsMobile } from "@/components/ui/use-mobile"
import { type ColorByDimension, type ColorGroup } from "@/lib/kanban-utils"
import { ClusterBubble } from "@/components/map/cluster-bubble"
import { PinCountBadge } from "@/components/map/pin-count-badge"
import { VehiclePill } from "@/components/map/vehicle-marker"
import { ClosureGlyph } from "@/components/map/closure-marker"
import { DEFAULT_STALE_MINUTES } from "@/lib/map-vehicles"
import { FloodSwatch } from "@/components/map/flood-swatch"
import { FLOOD_CLASSES } from "@/lib/map-layers/layers"
import { SURFACE_WATER_CLASSES, SURFACE_WATER_INFO_URL, SURFACE_WATER_OPACITY } from "@/lib/surface-water"

// SVG marker for the legend – the map's IncidentPin at rest, same geometry and frame
// (`incidentPinRings`, phone or desktop by the same `useCompactMap` test the markers use).
// The frame takes `--muted-foreground` rather than the markers' gray-700: the key sits on the
// card, where gray-700 all but vanished in dark mode (STATUS_RING in lib/map-colors.ts).
function LegendMarker({
  fillColor,
  group,
  priority,
}: {
  /** null in the status section: there the frame carries the meaning, and a grey
   *  dot in the middle only invites the question which status "grey" is. */
  fillColor: string | null
  /** Whose frame to draw; the fill sections draw the solid (active) one. */
  group: StatusGroup
  /** The priority section draws the marker's glyph too (chevron / dash, lib/map-priority.ts). */
  priority?: Priority
}) {
  const compact = useCompactMap()
  const size = incidentPinSize(false, compact)
  const rings = incidentPinRings(size, compact, group)

  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="flex-shrink-0" aria-hidden="true">
      {fillColor && (
        <circle
          cx={rings.r}
          cy={rings.r}
          r={rings.fillR}
          fill={fillColor}
          stroke="white"
          strokeWidth={rings.halo}
        />
      )}
      {fillColor && priority && (
        <path
          d={priorityGlyphPath(priority, rings.r, rings.r, size / 24)}
          fill="none"
          stroke={markerGlyphInk(fillColor)}
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      <circle
        cx={rings.r}
        cy={rings.r}
        r={rings.ringR}
        fill="none"
        className="stroke-muted-foreground"
        strokeWidth={rings.ringWidth}
        strokeDasharray={rings.dasharray}
        strokeLinecap={rings.linecap}
      />
    </svg>
  )
}

/**
 * A status group's member caption («Rückfahrt · Abgeschlossen»), or null when it only repeats
 * the group's own name («Rückfahrt & Abgeschlossen»): every member already reads in the name, so
 * the caption adds nothing and only costs a line (hill climb r22). The rule, not a special case –
 * it follows the catalogue in every language. Used by the legend and the Lagekarte's list rail.
 */
export function statusGroupCaption(name: string, members: string): string | null {
  const said = name.toLocaleLowerCase()
  const repeats = members.split(" · ").every((member) => said.includes(member.toLocaleLowerCase()))
  return repeats ? null : members
}

/**
 * The board columns a status frame stands for, under its group name – «Disponiert / Anfahrt ·
 * Im Einsatz». The catalogue keeps them as ONE « · »-joined string; each name is drawn unbroken
 * (its « ·» glued to it) so the 208px legend wraps only between names, never inside one
 * («Disponiert / Anfahrt · Im / Einsatz», hill climb r18). Draws nothing when the caption only
 * repeats the name (`statusGroupCaption`).
 */
function StatusMembers({ label, names }: { label: string; names: string }) {
  const caption = statusGroupCaption(label, names)
  if (!caption) return null
  const parts = caption.split(" · ")
  return (
    <span className="block text-2xs leading-tight text-muted-foreground">
      {parts.map((name, i) => (
        <span key={name}>
          <span className="whitespace-nowrap">{i < parts.length - 1 ? `${name} ·` : name}</span>
          {i < parts.length - 1 && " "}
        </span>
      ))}
    </span>
  )
}

export function MapLegend({
  colorBy = "priority",
  colorGroups = [],
  showVehicles = true,
  showAssignments = true,
  showClosures = false,
  surfaceWater = null,
  flood = null,
  staleMinutes = DEFAULT_STALE_MINUTES,
  folded = false,
  onUnfold,
  floating = false,
}: {
  colorBy?: ColorByDimension
  colorGroups?: ColorGroup[]
  /** false when no vehicle is reporting a position — a station without GPS should not be
   *  taught to look for blue truck squares that can never appear. */
  showVehicles?: boolean
  /** false when the assignment lines are switched off, or when there are no vehicles to draw
   *  them from. A legend entry for something that cannot be on screen is not documentation,
   *  it is a promise the map does not keep. */
  showAssignments?: boolean
  /** true while a Sperrung is on the map (block 31 C) – the key explains only what is there. */
  showClosures?: boolean
  /** The federal surface-water layer: null = off, `failed` = its service does not answer. */
  surfaceWater?: "on" | "failed" | null
  /** The Kanton's flood hazard map under its name in «Ebenen»: null = off. */
  flood?: string | null
  /** The station's threshold from which a pill shows its last-report time (`gps.stale_after_minutes`). */
  staleMinutes?: number
  /** Shown as its «Legende» pill whatever its own state – while another panel on the map's right
   *  edge is open (the «ohne Koordinaten» list). Its own state is kept and returns afterwards. */
  folded?: boolean
  /** The pill was pressed while `folded`: the other panel should close. */
  onUnfold?: () => void
  /** The phone Lagekarte's floating family (MapView `floating`): the pill is a 44px control with
   *  the family's corner, and pill and panel stand 8px above the 44px ⓘ. */
  floating?: boolean
}) {
  const t = useTranslations('map')
  // For priority the markers use the built-in priority colours (static legend
  // below). For reko/vehicle/type/auftrag the fill encodes that dimension, so
  // swap the Priorität section for the active grouping's colours. The heading
  // follows the chosen dimension even while no incident is on the map yet –
  // a legend that says «Priorität» under a menu that says «Reko-Person» reads
  // as the switch having failed.
  const coloring = colorBy !== "priority"

  const isMobile = useIsMobile()
  // The bubble's frame follows the surface's pin geometry, as the map's does.
  const compact = useCompactMap()
  const [open, setOpen] = useState<boolean | null>(null)

  // A "Färben nach" dimension is unreadable without its key — arbitrary colours
  // with nothing to map them back to. So selecting one always brings the legend
  // back up, even if it was folded away or we're on mobile. It can still be
  // closed again afterwards; this only overrides the *default*.
  // Only on an actual CHANGE, not on mount: a persisted non-priority colouring
  // would otherwise force the panel open on every page load, including on
  // mobile where the documented default is closed.
  const previousColorBy = useRef(colorBy)
  useEffect(() => {
    const changed = previousColorBy.current !== colorBy
    previousColorBy.current = colorBy
    if (changed && colorBy !== "priority") setOpen(true)
  }, [colorBy])

  // The same for the surface-water layer: its colours and its limits are only here.
  const surfaceWaterOn = surfaceWater !== null
  const [surfaceWaterBefore, setSurfaceWaterBefore] = useState(surfaceWaterOn)
  if (surfaceWaterBefore !== surfaceWaterOn) {
    setSurfaceWaterBefore(surfaceWaterOn)
    if (surfaceWaterOn) setOpen(true)
  }

  // Open by default on desktop (Bastian's verdict from the field round: a
  // legend you have to find is a legend that gets skipped), collapsed on
  // mobile where it would cover half the map. The «Legende» pill is the
  // folded form either way – a WORD, not an ⓘ: a round ⓘ sat right above
  // MapLibre's round ⓘ attribution, and the brighter bottom one gave you a
  // copyright line (sweep 2026-10, VISUAL-08).
  const expanded = open ?? !isMobile

  // `--legend-top` (set by MapView while its top-right chip row holds something): the panel never
  // reaches that row (10px + a 32px chip + a gap), however tall the key grows – it scrolls instead.
  // On the phone Lagekarte (`floating`) it is 17rem: the panel's top stays under fit-all (202px).
  // `bottom-11 right-2.5`: the legend stands just ABOVE the map's attribution ⓘ (bottom-right,
  // 10px in), never on it. They used to overlap and the ⓘ only won because map controls leaked
  // above everything; now that the map is isolated (MAP_STACKING in base-map.tsx) the legend
  // would bury the OSM attribution.

  if (!expanded || folded) {
    return (
      <button
        onClick={() => {
          setOpen(true)
          if (folded) onUnfold?.()
        }}
        className={`absolute right-2.5 z-map-chrome flex items-center gap-1.5 bg-card/95 font-medium text-foreground backdrop-blur-sm border border-border hover:bg-card ${
          floating ? 'bottom-[62px] h-11 rounded-md px-3.5 text-sm shadow-md' : 'bottom-11 h-8 rounded-full px-3 text-xs shadow-lg'
        }`}
        aria-label={t('legend.show')}
      >
        <List className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
        {t('legend.title')}
      </button>
    )
  }

  return (
    // `data-map-legend-panel`: MapView measures the open panel so a fit keeps markers out from
    // under it (`chromeFitPadding`). Width: `--map-chrome-w`, the weather pill's ceiling.
    <div data-map-legend-panel className={`absolute right-2.5 max-h-[calc(100%-var(--legend-top,3.5rem))] w-(--map-chrome-w) overflow-y-auto bg-card/95 backdrop-blur-sm border border-border p-3 shadow-lg z-map-chrome ${floating ? 'bottom-[62px] rounded-md' : 'bottom-11 rounded-lg'}`}>
      <button
        onClick={() => setOpen(false)}
        className="relative hit-area flex items-center justify-between w-full mb-3"
        aria-label={t('legend.hide')}
      >
        <h3 className="font-bold text-sm">{t('legend.title')}</h3>
        <ChevronDown className="h-4 w-4 text-muted-foreground" />
      </button>

      {/* First, so that it is in view the moment the layer goes on. */}
      {surfaceWater && <SurfaceWaterLegend failed={surfaceWater === "failed"} />}
      {flood && <FloodLegend name={flood} />}

      {/* Fill Legend — "Färben nach" groups when active, else priority */}
      <div className="space-y-2">
        <p className="text-xs font-semibold text-muted-foreground tracking-wide">
          {coloring ? t(`colorBy.${colorBy}`) : t('legend.priority')}
        </p>
        <div className="space-y-1.5">
          {coloring ? (
            colorGroups.length > 0 ? (
              colorGroups.map((g) => (
                <div key={g.key} className="flex items-center gap-2">
                  <LegendMarker fillColor={g.color} group="active" />
                  <span className="text-xs">{g.label}</span>
                </div>
              ))
            ) : (
              <p className="text-xs text-muted-foreground">{t('legend.noIncidents')}</p>
            )
          ) : (
            <>
              <div className="flex items-center gap-2">
                <LegendMarker fillColor={PRIORITY_MARKER_COLORS.high} group="active" priority="high" />
                <span className="text-xs">{t('common.priorityHigh')}</span>
              </div>
              <div className="flex items-center gap-2">
                <LegendMarker fillColor={PRIORITY_MARKER_COLORS.medium} group="active" priority="medium" />
                <span className="text-xs">{t('common.priorityMedium')}</span>
              </div>
              <div className="flex items-center gap-2">
                <LegendMarker fillColor={PRIORITY_MARKER_COLORS.low} group="active" priority="low" />
                <span className="text-xs">{t('common.priorityLow')}</span>
              </div>
            </>
          )}
          {/* Several Einsätze at ONE address: the most urgent one's pin with their count
              (lib/map-spots.ts). Drawn as a Hoch, like the bubble below, under any colouring. */}
          {/* pt-1: room for the badge, which stands 6px above the sample. */}
          <div className="flex items-center gap-2 pt-1">
            <span className="relative flex-shrink-0">
              <LegendMarker fillColor={PRIORITY_MARKER_COLORS.high} group="active" priority="high" />
              <PinCountBadge count={3} />
            </span>
            <span className="text-xs">{t('legend.spot')}</span>
          </div>
          {/* The count bubble below zoom 16: the number of Einsätze under it, in the mark of the
              most urgent one (lib/map-clusters.ts). 38px keeps its count at 11px (the screen
              floor); the -3px each side keeps the label on the 32px samples' text edge. */}
          <div className="flex items-center gap-2">
            <span className="-mx-[3px] flex-shrink-0">
              <ClusterBubble count={3} priority="high" group="active" size={38} compact={compact} legend />
            </span>
            <span className="text-xs">{t('legend.cluster')}</span>
          </div>
        </div>
      </div>

      {/* Status Legend */}
      <div className="space-y-2 mt-4 pt-3 border-t border-border">
        <p className="text-xs font-semibold text-muted-foreground tracking-wide">
          {t('legend.statusFrame')}
        </p>
        {/* Each frame style stands for a GROUP of board columns, so the legend
            names them: the group label alone left «Rückfahrt» ambiguous — is a
            vehicle driving back still running, or finished? The dash patterns are the
            markers' own (incidentPinRings); the key draws every frame at full
            strength – the map dims finished markers, but a dimmed sample was a key nobody
            could read (hill climb r2). */}
        <div className="space-y-1.5">
          <div className="flex items-start gap-2">
            <LegendMarker fillColor={null} group="open" />
            <span className="text-xs">
              {t('legend.statusOpen')}
              <StatusMembers label={t('legend.statusOpen')} names={t('statusGroups.openMembers')} />
            </span>
          </div>
          <div className="flex items-start gap-2">
            <LegendMarker fillColor={null} group="active" />
            <span className="text-xs">
              {t('legend.statusActive')}
              <StatusMembers label={t('legend.statusActive')} names={t('statusGroups.activeMembers')} />
            </span>
          </div>
          <div className="flex items-start gap-2">
            <LegendMarker fillColor={null} group="completed" />
            <span className="text-xs">
              {t('legend.statusCompleted')}
              <StatusMembers label={t('legend.statusCompleted')} names={t('statusGroups.completedMembers')} />
            </span>
          </div>
        </div>
      </div>

      {/* Vehicle Legend — only when something actually reports a position */}
      {showVehicles && (
      <div className="space-y-2 mt-4 pt-3 border-t border-border">
        <p className="text-xs font-semibold text-muted-foreground tracking-wide">
          {t('legend.vehiclesGps')}
        </p>
        {/* The map's own pills (components/map/vehicle-marker.tsx), not a symbol for them. The
            samples sit in a fixed 84px column so the three texts start on one edge. */}
        <div className="space-y-1.5">
          <LegendPillRow sample={<VehiclePill online label={t('legend.sampleOnline')} />} aria={t('legend.vehicleOnline')}>
            {t('legend.pillOnline')}
          </LegendPillRow>
          <LegendPillRow sample={<VehiclePill online={false} label={t('legend.sampleOffline')} time="18:41" />} aria={t('legend.vehicleOffline')}>
            {t('legend.pillStale', { minutes: staleMinutes })}
          </LegendPillRow>
          <LegendPillRow sample={<VehiclePill online label="3" offlinePart="2" />} aria={t('legend.pillSpot')}>
            {t('legend.pillSpot')}
          </LegendPillRow>
        </div>
      </div>
      )}
      {/* Assignment Lines Legend — only when such a line can actually be drawn */}
      {showAssignments && (
      <div className="space-y-2 mt-4 pt-3 border-t border-border">
        <p className="text-xs font-semibold text-muted-foreground tracking-wide">
          {t('legend.assignments')}
        </p>
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            {/* The map draws the line in its ink; on the card that is the foreground token,
                which stays readable at night (the map ink would vanish on the dark card). */}
            <svg width="24" height="6" viewBox="0 0 24 6" className="flex-shrink-0 text-foreground" aria-hidden="true">
              <line
                x1="0" y1="3" x2="24" y2="3"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeDasharray="4,6"
                strokeLinecap="round"
              />
            </svg>
            <span className="text-xs">
              {t('legend.vehicleToIncident')} <span className="text-muted-foreground">{t('legend.onlineOnly')}</span>
            </span>
          </div>
        </div>
      </div>
      )}
      {showClosures && (
      <div className="space-y-2 mt-4 pt-3 border-t border-border">
        <p className="text-xs font-semibold text-muted-foreground tracking-wide">
          {t('legend.closures')}
        </p>
        <div className="flex items-center gap-2">
          <span className="flex w-8 shrink-0 justify-center">
            <ClosureGlyph />
          </span>
          <span className="text-xs">{t('legend.closure')}</span>
        </div>
      </div>
      )}
    </div>
  )
}

/** An open legend can be scrolled down when this section arrives at its top. */
const scrollLegendToTop = (section: HTMLElement | null) => {
  if (section?.parentElement) section.parentElement.scrollTop = 0
}

/** The Kanton's flood hazard map: what its colours mean, in the official words. */
function FloodLegend({ name }: { name: string }) {
  const t = useTranslations("map.flood")
  return (
    <div ref={scrollLegendToTop} className="mb-3 space-y-2 border-b border-border pb-3">
      <p className="text-xs font-semibold text-muted-foreground tracking-wide">{name}</p>
      <div className="space-y-1.5">
        {FLOOD_CLASSES.map(({ key, color, hatched }) => (
          <div key={key} className="flex items-center gap-2">
            <FloodSwatch color={color} hatched={hatched} className="h-3.5 w-8 border border-border" />
            <span className="text-xs">{t(key)}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

/** The federal surface-water map: its depth classes, what it leaves out, and its source. */
function SurfaceWaterLegend({ failed }: { failed: boolean }) {
  const t = useTranslations("map.surfaceWater")
  return (
    <div ref={scrollLegendToTop} className="mb-3 space-y-2 border-b border-border pb-3">
      <p className="text-xs font-semibold text-muted-foreground tracking-wide">{t("layer")}</p>
      {failed && <p className="text-xs font-medium">{t("unavailable")}</p>}
      <div className="space-y-1.5">
        {SURFACE_WATER_CLASSES.map(({ key, color }) => (
          <div key={key} className="flex items-center gap-2">
            {/* White under the colour: the layer lies half clear on a light map. */}
            <span className="h-3.5 w-8 shrink-0 overflow-hidden rounded-sm border border-border bg-white" aria-hidden="true">
              <span className="block size-full" style={{ backgroundColor: color, opacity: SURFACE_WATER_OPACITY }} />
            </span>
            <span className="text-xs">{t(key)}</span>
          </div>
        ))}
      </div>
      <p className="text-xs">{t("limits")}</p>
      <p className="text-2xs text-muted-foreground">
        <a href={SURFACE_WATER_INFO_URL} target="_blank" rel="noreferrer" className="underline-offset-2 hover:text-foreground hover:underline">
          {t("source")}
        </a>
      </p>
    </div>
  )
}

/** One vehicle sample in the legend: the real pill (scaled to the key's size), then its words. */
function LegendPillRow({ sample, aria, children }: { sample: ReactNode; aria: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <span role="img" aria-label={aria} className="flex h-6 w-[84px] shrink-0 items-center">
        <span className="pointer-events-none">{sample}</span>
      </span>
      <span className="text-xs">{children}</span>
    </div>
  )
}
