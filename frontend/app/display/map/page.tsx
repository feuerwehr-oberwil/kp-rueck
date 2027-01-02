"use client"

import { useState, useEffect, useMemo } from "react"
import { useViewerSituation } from "@/lib/hooks/use-viewer-situation"
import { useEffectEvent } from "@/lib/hooks/use-effect-event"
import { toggleLines } from "@/lib/hooks/use-map-view-options"
import { useWallScale } from "@/lib/hooks/use-wall-scale"
import { useTranslations } from "next-intl"
import { useSearchParams } from "next/navigation"
import dynamic from "next/dynamic"
import { useIncidents, useOperations, type Operation } from "@/lib/contexts/operations-context"
import { useGroups } from "@/lib/contexts/groups-context"
import { useAuth } from "@/lib/contexts/auth-context"
import { toMapIncident } from "@/lib/map-incident"
import type { StatusGroup, IncidentStatus } from "@/lib/types/incidents"
import { STATUS_TO_GROUP } from "@/lib/types/incidents"
import type { IncidentGroup } from "@/lib/types/groups"
import { useCrossWindowSync } from "@/lib/hooks/use-cross-window-sync"
import { Check, Layers, ChevronDown } from "lucide-react"
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { colorGroupFor, COLOR_BY_STORAGE_KEY, COLOR_NONE, rekoColorOrder, type ColorByDimension, type ColorGroup } from "@/lib/kanban-utils"
import { IncidentDetailModal } from "@/components/lazy-surfaces"
import { LoadingStatus } from "@/components/ui/shell-loader"
import { translateOutsideReact } from "@/lib/i18n-messages"
import { useHostedConfirmed } from "@/lib/hooks/use-deployment"
import { HAZARD_GROUP } from "@/lib/map-layers/layers"
import { readWeatherLayerPref, writeWeatherLayerPref } from "@/lib/weather"
import { PersonNamingProvider } from "@/components/person-name"

const MapView = dynamic(() => import("@/components/map/map-view"), {
  ssr: false,
  loading: () => (
    <div className="w-full h-full flex items-center justify-center bg-muted rounded-lg">
      <LoadingStatus size="surface" className="text-sm">{translateOutsideReact('map.page.loading')}</LoadingStatus>
    </div>
  ),
})

/** All map display options in one bag so both auth and token variants share them. */
interface MapViewOptions {
  statusFilters: Record<StatusGroup, boolean>
  showLabels: boolean
  showAssignmentLines: boolean
  showDistances: boolean
  showVehicleTrails: boolean
  showVehicles: boolean
  showGroupRoutes: boolean
  /** «Wetter»: the radar layer (warnings show as a chip regardless). Per device, see lib/weather. */
  showWeather: boolean
  /** The federal surface-water map: off on every load. */
  showSurfaceWater: boolean
  colorBy: ColorByDimension
}

const DEFAULT_VIEW_OPTIONS: MapViewOptions = {
  statusFilters: { open: true, active: true, completed: false },
  showLabels: true,
  showAssignmentLines: true,
  // Routes stay on by default here — the display is a passive monitor, so
  // Auftrag context should be visible without anyone touching the screen.
  showGroupRoutes: true,
  showDistances: false,
  showVehicleTrails: true,
  showVehicles: true,
  showWeather: false,
  showSurfaceWater: false,
  colorBy: 'priority',
}

/**
 * /display/map — Full-bleed map display for command post monitors.
 *
 * Supports two auth modes:
 * - Editor auth (uses existing contexts)
 * - Viewer token (?token=xxx) (polls independently)
 */
export default function DisplayMapPage() {
  const t = useTranslations('display')
  const searchParams = useSearchParams()
  const token = searchParams.get("token")
  const { isAuthenticated } = useAuth()

  const [selectedIncidentId, setSelectedIncidentId] = useState<string | null>(null)
  const [detailIncidentId, setDetailIncidentId] = useState<string | null>(null)
  const [panTrigger, setPanTrigger] = useState(0)

  // View options — mirrors the filters on the normal map view. "Färben nach"
  // shares the persisted setting with the board/map; the storage listener keeps
  // the display in sync when the mode is switched from another window.
  const [options, setOptions] = useState<MapViewOptions>(DEFAULT_VIEW_OPTIONS)
  // Reported by the map: no GPS, no Linien/Distanz options (see DisplayMapControls).
  const [gpsAvailable, setGpsAvailable] = useState(false)
  // Reported by the map: no weather served (WEATHER_ENABLED=false), no «Wetter» option.
  const [weatherAvailable, setWeatherAvailable] = useState(false)
  useEffect(() => {
    setOptions((prev) => ({ ...prev, showWeather: readWeatherLayerPref() }))
  }, [])
  useEffect(() => {
    const read = (value: string | null) => {
      if (value === 'reko' || value === 'vehicle' || value === 'type' || value === 'priority' || value === 'auftrag') {
        setOptions((prev) => ({ ...prev, colorBy: value }))
      }
    }
    read(localStorage.getItem(COLOR_BY_STORAGE_KEY))
    const onStorage = (e: StorageEvent) => {
      if (e.key === COLOR_BY_STORAGE_KEY) read(e.newValue)
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  const setColorBy = (value: ColorByDimension) => {
    setOptions((prev) => ({ ...prev, colorBy: value }))
    if (typeof window !== 'undefined') localStorage.setItem(COLOR_BY_STORAGE_KEY, value)
  }
  const toggleOption = (key: 'showLabels' | 'showAssignmentLines' | 'showDistances' | 'showVehicleTrails' | 'showVehicles' | 'showGroupRoutes' | 'showWeather' | 'showSurfaceWater') => {
    if (key === 'showWeather') writeWeatherLayerPref(!options.showWeather)
    setOptions((prev) => (key === 'showAssignmentLines' || key === 'showDistances' ? toggleLines(prev, key) : { ...prev, [key]: !prev[key] }))
  }
  const toggleStatusFilter = (group: StatusGroup) => {
    setOptions((prev) => ({
      ...prev,
      statusFilters: { ...prev.statusFilters, [group]: !prev.statusFilters[group] },
    }))
  }

  // Cross-window sync
  const { broadcast } = useCrossWindowSync({
    onMessage: (msg) => {
      if (msg.type === "incident:selected") {
        setSelectedIncidentId(msg.incidentId)
        setPanTrigger((p) => p + 1)
      }
    },
  })

  // A marker tap selects (and broadcasts, so a board next to this monitor
  // highlights the card) AND opens the read-only incident detail dialog.
  const handleMarkerClick = (incidentId: string) => {
    if (incidentId === selectedIncidentId) {
      setPanTrigger((p) => p + 1)
    } else {
      setSelectedIncidentId(incidentId)
      broadcast("incident:selected", incidentId)
    }
    setDetailIncidentId(incidentId)
  }

  const sharedProps = {
    selectedIncidentId,
    onMarkerClick: handleMarkerClick,
    panTrigger,
    options,
    onToggleStatusFilter: toggleStatusFilter,
    onToggleOption: toggleOption,
    onSetColorBy: setColorBy,
    detailIncidentId,
    onCloseDetail: () => setDetailIncidentId(null),
    gpsAvailable,
    onGpsAvailabilityChange: setGpsAvailable,
    weatherAvailable,
    onWeatherAvailabilityChange: setWeatherAvailable,
  }

  // If authenticated (editor mode), use contexts directly
  if (isAuthenticated && !token) {
    return <AuthenticatedDisplayMap {...sharedProps} />
  }

  // Token mode — poll viewer data
  if (token) {
    return <TokenDisplayMap token={token} {...sharedProps} />
  }

  // No auth, no token
  return (
    <div className="flex h-full items-center justify-center text-muted-foreground">
      {t('map.authRequired')}
    </div>
  )
}

interface DisplayMapVariantProps {
  selectedIncidentId: string | null
  onMarkerClick: (id: string) => void
  panTrigger: number
  options: MapViewOptions
  onToggleStatusFilter: (group: StatusGroup) => void
  onToggleOption: (key: 'showLabels' | 'showAssignmentLines' | 'showDistances' | 'showVehicleTrails' | 'showVehicles' | 'showGroupRoutes' | 'showWeather' | 'showSurfaceWater') => void
  onSetColorBy: (value: ColorByDimension) => void
  detailIncidentId: string | null
  onCloseDetail: () => void
  gpsAvailable: boolean
  onGpsAvailabilityChange: (available: boolean) => void
  weatherAvailable: boolean
  onWeatherAvailabilityChange: (available: boolean) => void
}

/** Compact overlay with the same view filters as the normal map: status pills
 *  plus «Ebenen» (marks, labels, Färben nach, surface water). */
function DisplayMapControls({
  options,
  statusCounts,
  onToggleStatusFilter,
  onToggleOption,
  onSetColorBy,
  colorLegend,
  gpsAvailable,
  trailsAvailable = false,
  weatherAvailable,
}: {
  options: MapViewOptions
  statusCounts: Record<StatusGroup, number>
  onToggleStatusFilter: (group: StatusGroup) => void
  onToggleOption: (key: 'showLabels' | 'showAssignmentLines' | 'showDistances' | 'showVehicleTrails' | 'showVehicles' | 'showGroupRoutes' | 'showWeather' | 'showSurfaceWater') => void
  onSetColorBy: (value: ColorByDimension) => void
  colorLegend: ColorGroup[]
  /** Linien/Distanz need vehicle GPS; without it they are dead switches. */
  gpsAvailable: boolean
  /** The viewer link carries positions but no Fahrspuren. */
  trailsAvailable?: boolean
  /** «Wetter» only where the backend serves weather. */
  weatherAvailable: boolean
}) {
  const t = useTranslations('map')
  // As on /map (useMapLayers): KP Rück Offline has no internet to read it from.
  const surfaceWaterOffered = useHostedConfirmed()
  const optionsChanged =
    !options.showLabels || (gpsAvailable && (!options.showAssignmentLines || options.showDistances || !options.showVehicles))
    || (trailsAvailable && !options.showVehicleTrails)
    || !options.showGroupRoutes || options.colorBy !== 'priority' || (weatherAvailable && options.showWeather)
    || options.showSurfaceWater

  return (
    // No box of its own: the pills and «Ebenen» are items of MapView's top-right control row
    // (`topRightControls`), next to its «ohne Koordinaten» chip. Positioned over the map on their
    // own, they lay on top of that chip (owner, 03.10.).
    <>
      {/* Status filters — toggles in one solid track. Each toggle has its own corners: square
          segments clipped by the track's 12px curve left the wash and its ring short of the
          corners, and the translucent track let the map tint the wash (owner, 08.11.). */}
      <div className="inline-flex gap-0.5 rounded-lg border border-border bg-background p-0.5 shadow-md">
        {(['open', 'active', 'completed'] as StatusGroup[]).map((group) => (
          <button
            key={group}
            onClick={() => onToggleStatusFilter(group)}
            aria-pressed={options.statusFilters[group]}
            className={`rounded-sm px-2.5 py-1 text-xs font-medium transition-colors ${
              options.statusFilters[group]
                ? 'sel-choice'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground'
            }`}
          >
            {t(`statusGroups.${group}`)} ({statusCounts[group]})
          </button>
        ))}
      </div>

      {/* «Ebenen», named and ordered as on the Lagekarte (`components/map/layer-panel.tsx`), with what
          a wall has of it. */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            className={`px-3 py-1.5 text-xs font-medium rounded-lg border shadow-md backdrop-blur-sm transition-colors flex items-center gap-1.5 ${
              optionsChanged
                ? 'border-sel-edge bg-secondary/80 text-foreground'
                : 'bg-background/80 text-muted-foreground border-border hover:bg-muted'
            }`}
          >
            <Layers className="h-3 w-3" />
            {t('layers.open')}
            <ChevronDown className="h-3 w-3 opacity-60" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
          <DropdownMenuLabel>{t('layers.situation')}</DropdownMenuLabel>
          {/* e.preventDefault keeps the menu open so several options can be
              flipped in one visit (and the legend updates live). */}
          {gpsAvailable && (
            <>
              <DropdownMenuCheckboxItem
                checked={options.showVehicles}
                onSelect={(e) => { e.preventDefault(); onToggleOption('showVehicles') }}
              >
                {t('page.vehicles')}
              </DropdownMenuCheckboxItem>
              <DropdownMenuCheckboxItem
                checked={options.showAssignmentLines}
                onSelect={(e) => { e.preventDefault(); onToggleOption('showAssignmentLines') }}
              >
                {t('page.lines')}
              </DropdownMenuCheckboxItem>
              <DropdownMenuCheckboxItem
                checked={options.showDistances}
                onSelect={(e) => { e.preventDefault(); onToggleOption('showDistances') }}
              >
                {t('page.distance')}
              </DropdownMenuCheckboxItem>
              {trailsAvailable && (
                <DropdownMenuCheckboxItem
                  checked={options.showVehicleTrails}
                  onSelect={(e) => { e.preventDefault(); onToggleOption('showVehicleTrails') }}
                >
                  {t('page.trails')}
                </DropdownMenuCheckboxItem>
              )}
            </>
          )}
          <DropdownMenuCheckboxItem
            checked={options.showGroupRoutes}
            onSelect={(e) => { e.preventDefault(); onToggleOption('showGroupRoutes') }}
          >
            {t('page.groupRoutes')}
          </DropdownMenuCheckboxItem>
          {weatherAvailable && (
            <DropdownMenuCheckboxItem
              checked={options.showWeather}
              onSelect={(e) => { e.preventDefault(); onToggleOption('showWeather') }}
            >
              {t('weather.layer')}
            </DropdownMenuCheckboxItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuLabel>{t('page.incidentsHeadingPlain')}</DropdownMenuLabel>
          <DropdownMenuCheckboxItem
            checked={options.showLabels}
            onSelect={(e) => { e.preventDefault(); onToggleOption('showLabels') }}
          >
            {t('page.labels')}
          </DropdownMenuCheckboxItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>{t('common.colorByMenuLabel')}</DropdownMenuLabel>
          {(['priority', 'reko', 'vehicle', 'type', 'auftrag'] as ColorByDimension[]).map((dim) => (
            <DropdownMenuItem
              key={dim}
              onSelect={(e) => { e.preventDefault(); onSetColorBy(dim) }}
              className="cursor-pointer justify-between"
            >
              {t(`colorBy.${dim}`)}
              {options.colorBy === dim && <Check className="h-3.5 w-3.5" />}
            </DropdownMenuItem>
          ))}
          {colorLegend.length > 0 && (
            <>
              <DropdownMenuSeparator />
              <div className="px-2 py-1.5 space-y-1 max-h-48 overflow-y-auto">
                {colorLegend.map((g) => (
                  <div key={g.key} className="flex items-center gap-2 text-xs">
                    <span className="h-3 w-3 rounded-sm flex-shrink-0" style={{ backgroundColor: g.color }} />
                    <span className="truncate">{g.label}</span>
                  </div>
                ))}
              </div>
            </>
          )}
          {surfaceWaterOffered && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>{HAZARD_GROUP}</DropdownMenuLabel>
              <DropdownMenuCheckboxItem
                checked={options.showSurfaceWater}
                onSelect={(e) => { e.preventDefault(); onToggleOption('showSurfaceWater') }}
              >
                {t('surfaceWater.layer')}
              </DropdownMenuCheckboxItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}

/** incidentId → accent colour + legend for the active "Färben nach" dimension. The special
 *  functions give each Reko person their colour turn (`rekoColorOrder`). */
function useColorAccents(
  operations: Operation[],
  colorBy: ColorByDimension,
  groups: IncidentGroup[],
  specialFunctions: readonly { personnel_id: string; function_type: string }[],
) {
  const tMap = useTranslations('map')
  const rekoOrder = useMemo(() => rekoColorOrder(specialFunctions), [specialFunctions])

  const markerAccents = useMemo(() => {
    // Priority uses the markers' built-in priority fill — no override.
    if (colorBy === 'priority') return undefined
    const m = new Map<string, string>()
    for (const op of operations) {
      const g = colorGroupFor(op, colorBy, groups, rekoOrder)
      m.set(op.id, g ? g.color : COLOR_NONE)
    }
    return m
  }, [operations, colorBy, groups, rekoOrder])

  const colorLegend = useMemo<ColorGroup[]>(() => {
    if (colorBy === 'priority') return []
    const map = new Map<string, ColorGroup>()
    let hasNone = false
    for (const op of operations) {
      const g = colorGroupFor(op, colorBy, groups, rekoOrder)
      if (g) { if (!map.has(g.key)) map.set(g.key, g) }
      else hasNone = true
    }
    const arr = [...map.values()]
    if (hasNone) {
      const noneLabel = colorBy === 'auftrag' ? tMap('common.noAuftrag') : tMap('common.noAssignment')
      arr.push({ key: '__none__', label: noneLabel, color: COLOR_NONE })
    }
    return arr
  }, [operations, colorBy, groups, rekoOrder, tMap])

  return { markerAccents, colorLegend }
}

/** The share payload without special functions (older backends). */
const NO_FUNCTIONS: readonly { personnel_id: string; function_type: string }[] = []

function countByStatusGroup(statuses: string[]): Record<StatusGroup, number> {
  const counts: Record<StatusGroup, number> = { open: 0, active: 0, completed: 0 }
  for (const status of statuses) {
    const group = STATUS_TO_GROUP[status as IncidentStatus]
    if (group) counts[group]++
  }
  return counts
}

function AuthenticatedDisplayMap({
  selectedIncidentId,
  onMarkerClick,
  panTrigger,
  options,
  onToggleStatusFilter,
  onToggleOption,
  onSetColorBy,
  detailIncidentId,
  onCloseDetail,
  gpsAvailable,
  onGpsAvailabilityChange,
  weatherAvailable,
  onWeatherAvailabilityChange,
}: DisplayMapVariantProps) {
  const wallScale = useWallScale()
  const { incidents, refreshIncidents } = useIncidents()
  const { operations, specialFunctions } = useOperations()
  const { groups } = useGroups()

  // One refresh when the display map mounts. `refreshIncidents` is the
  // operations context's callback and changes identity with the selected event;
  // read through an effect event, so this stays a mount effect.
  const refreshOnMount = useEffectEvent(() => refreshIncidents())
  useEffect(() => {
    void refreshOnMount()
  }, [])

  // id → Operation lookup for the read-only Auftrag route overlay (stops are
  // real incidents). Matches how /map renders GroupRoutes.
  const operationsById = useMemo(
    () => new Map(operations.map((op) => [op.id, op] as const)),
    [operations],
  )

  const { markerAccents, colorLegend } = useColorAccents(operations, options.colorBy, groups, specialFunctions)
  const statusCounts = useMemo(
    () => countByStatusGroup(incidents.map((inc) => inc.status)),
    [incidents],
  )
  const detailOperation = detailIncidentId
    ? operations.find((op) => op.id === detailIncidentId) ?? null
    : null

  return (
    <div className="relative w-full h-full">
      <MapView
        wallScale={wallScale}
        selectedIncidentId={selectedIncidentId}
        onMarkerClick={onMarkerClick}
        panTrigger={panTrigger}
        statusFilters={options.statusFilters}
        showAssignmentLines={options.showAssignmentLines}
        showDistances={options.showDistances}
        showVehicleTrails={options.showVehicleTrails}
        showVehicles={options.showVehicles}
        showLabels={options.showLabels}
        markerAccents={markerAccents}
        colorBy={options.colorBy}
        colorGroups={colorLegend}
        showGroupRoutes={options.showGroupRoutes}
        groups={groups}
        operationsById={operationsById}
        onGroupStopMarkerClick={onMarkerClick}
        onGpsAvailabilityChange={onGpsAvailabilityChange}
        showWeather={options.showWeather}
        showSurfaceWater={options.showSurfaceWater}
        onWeatherAvailabilityChange={onWeatherAvailabilityChange}
        topRightControls={
          <DisplayMapControls
            options={options}
            statusCounts={statusCounts}
            onToggleStatusFilter={onToggleStatusFilter}
            onToggleOption={onToggleOption}
            onSetColorBy={onSetColorBy}
            colorLegend={colorLegend}
            gpsAvailable={gpsAvailable}
            trailsAvailable={gpsAvailable}
            weatherAvailable={weatherAvailable}
          />
        }
      />

      {/* The logged-in map, so the report endpoints answer. The modal still
          drops the Schadenplatz-Rapport for a viewer — it is editor-gated over
          citizen PII. */}
      <IncidentDetailModal
        operation={detailOperation}
        open={!!detailOperation}
        onOpenChange={(open) => { if (!open) onCloseDetail() }}
        showReports
      />
    </div>
  )
}

function TokenDisplayMap({
  token,
  selectedIncidentId,
  onMarkerClick,
  panTrigger,
  options,
  onToggleStatusFilter,
  onToggleOption,
  onSetColorBy,
  detailIncidentId,
  onCloseDetail,
  gpsAvailable,
  onGpsAvailabilityChange,
  weatherAvailable,
  onWeatherAvailabilityChange,
}: DisplayMapVariantProps & { token: string }) {
  const wallScale = useWallScale()
  const { payload: data, data: situation, groups } = useViewerSituation()

  // Full operation view-model (crew/materials/reko from the payload's
  // assignments) — the pins, the route overlay, "Färben nach" and the detail dialog.
  const operations = situation.operations
  const incidents = useMemo(() => operations.map(toMapIncident), [operations])
  const operationsById = useMemo(
    () => new Map(operations.map((op) => [op.id, op] as const)),
    [operations],
  )
  const { markerAccents, colorLegend } = useColorAccents(operations, options.colorBy, groups, data.special_functions ?? NO_FUNCTIONS)
  const statusCounts = useMemo(
    () => countByStatusGroup(data.incidents.map((inc) => inc.status)),
    [data],
  )
  const detailOperation = detailIncidentId
    ? operations.find((op) => op.id === detailIncidentId) ?? null
    : null

  return (
    <PersonNamingProvider roster={situation.personnel}>
    <div className="flex w-full h-full flex-col">
      <div className="relative min-h-0 flex-1">
      <MapView
        wallScale={wallScale}
        selectedIncidentId={selectedIncidentId}
        onMarkerClick={onMarkerClick}
        panTrigger={panTrigger}
        statusFilters={options.statusFilters}
        showAssignmentLines={options.showAssignmentLines}
        showDistances={options.showDistances}
        showVehicleTrails={options.showVehicleTrails}
        showVehicles={options.showVehicles}
        showLabels={options.showLabels}
        markerAccents={markerAccents}
        colorBy={options.colorBy}
        colorGroups={colorLegend}
        incidentsOverride={incidents}
        vehiclesOverride={data.vehicles}
        positionsOverride={data.vehicle_positions}
        vehicleStaleMinutes={data.gps_stale_minutes}
        viewerToken={token}
        showGroupRoutes={options.showGroupRoutes && groups.length > 0}
        groups={groups}
        operationsById={operationsById}
        onGroupStopMarkerClick={onMarkerClick}
        onGpsAvailabilityChange={onGpsAvailabilityChange}
        showWeather={options.showWeather}
        showSurfaceWater={options.showSurfaceWater}
        onWeatherAvailabilityChange={onWeatherAvailabilityChange}
        topRightControls={
          <DisplayMapControls
            options={options}
            statusCounts={statusCounts}
            onToggleStatusFilter={onToggleStatusFilter}
            onToggleOption={onToggleOption}
            onSetColorBy={onSetColorBy}
            colorLegend={colorLegend}
            gpsAvailable={gpsAvailable}
            weatherAvailable={weatherAvailable}
          />
        }
      />

      <IncidentDetailModal
        operation={detailOperation}
        open={!!detailOperation}
        onOpenChange={(open) => { if (!open) onCloseDetail() }}
        materialsOverride={situation.materials}
        groupsOverride={groups}
        viewerToken={token}
      />
      </div>
    </div>
    </PersonNamingProvider>
  )
}
