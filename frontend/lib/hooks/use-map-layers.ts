'use client'

import { useCallback, useMemo, useState } from 'react'
import { useQueries, useQuery } from '@tanstack/react-query'
import { apiClient } from '@/lib/api-client'
import type { ApiMapLayer, ApiMapLayerData } from '@/lib/api/types'
import { allLayersOff, isLayerOn, pickLayer, pickPhoto, useLayerSelection } from '@/lib/map-layers/selection'
import { SURFACE_WATER_ID, type LayerStatus } from '@/lib/map-layers/layers'
import { useHosted } from '@/lib/hooks/use-deployment'
import { queryKeys } from '@/lib/query/keys'
import { useReader } from '@/lib/query/reader'
import { STATUS_TO_GROUP } from '@/lib/types/incidents'
import type { MapIncident } from '@/lib/map-incident'

const NO_LAYERS: ApiMapLayer[] = []
/** How soon something that is missing or outdated is asked for again. */
const RETRY_MS = 60_000

/** A hazard map of a storm that this board cannot show at all. */
export type MissingHazard = 'flood' | 'surfaceWater'

const isLayerData = (value: unknown): value is ApiMapLayerData => typeof value === 'object' && value !== null && 'version' in value
/** The map reads the same object as long as it is the same version. */
const keepSameVersion = (before: unknown, next: unknown) =>
  isLayerData(before) && isLayerData(next) && before.version === next.version ? before : next

/** What of an Einsatz says «storm». */
interface StormSign {
  type: string
  status: MapIncident['status']
}

/** An open Elementarereignis: then sewers, manholes and flood areas show by themselves. */
export function isStorm(incidents: readonly StormSign[]): boolean {
  return incidents.some((one) => one.type === 'elementarereignis' && STATUS_TO_GROUP[one.status] !== 'completed')
}

export interface MapLayers {
  /** KP Front's layers this board may show; empty without KP Front. Dated by the data on the map, once it is loaded. */
  layers: ApiMapLayer[]
  /** The list is not there yet, so nobody knows what a storm would show. */
  pending: boolean
  /** In a storm: the hazard maps that belong on the map and cannot be had. None after «Alle Ebenen aus». */
  unavailable: readonly MissingHazard[]
  /** KP Front did not answer: the layers are the last copy. */
  fromCopy: boolean
  on: ReadonlySet<string>
  /** The GeoJSON of the line and point layers that are on and loaded. */
  data: ReadonlyMap<string, ApiMapLayerData>
  status: ReadonlyMap<string, LayerStatus>
  photo: boolean
  /** The federal surface-water map: offered, and on. */
  surfaceWaterOffered: boolean
  surfaceWater: boolean
  setPhoto: (photo: boolean) => void
  toggle: (id: string) => void
  allOff: () => void
  /** A raster layer reports that a tile of the view is missing. */
  reportFailed: (id: string, failed: boolean) => void
}

/** What our backend offers of KP Front's layers (`configured: false` without KP Front). */
export function useLayerList() {
  const reader = useReader()
  return useQuery({
    queryKey: queryKeys.mapLayers.for(reader),
    queryFn: () => apiClient.getMapLayers(),
    staleTime: 5 * 60_000,
    refetchInterval: ({ state: { data, status } }) =>
      status === 'error' || (data?.configured && !data.known) ? RETRY_MS : false,
  })
}

/**
 * The layers of a signed-in map, with what is on (`selection.ts`) and their data, fetched when a
 * layer first goes on. Used by the Lagekarte and the print sheet.
 */
export function useMapLayers(eventId: string | null, incidents: readonly StormSign[]): MapLayers {
  const reader = useReader()
  // KP Rück Offline runs without internet: the flood maps of Bund and Kanton come from there only.
  const hosted = useHosted()
  const selection = useLayerSelection(eventId)
  const storm = isStorm(incidents)
  const { data: answer, isPending, isError } = useLayerList()

  const listed = useMemo(
    () => answer?.layers.filter((layer) => hosted || layer.kind !== 'raster') ?? NO_LAYERS,
    [answer, hosted],
  )
  const on = useMemo(
    () => new Set(listed.filter((layer) => isLayerOn(selection, layer, storm)).map((layer) => layer.id)),
    [listed, selection, storm],
  )
  const surfaceWater = hosted === true && selection.picked[SURFACE_WATER_ID] === true

  const [failedTiles, setFailedTiles] = useState<ReadonlySet<string>>(new Set())
  const reportFailed = useCallback((id: string, failed: boolean) => {
    setFailedTiles((before) => {
      if (before.has(id) === failed) return before
      const next = new Set(before)
      if (failed) next.add(id)
      else next.delete(id)
      return next
    })
  }, [])

  const wanted = useMemo(() => listed.filter((layer) => layer.kind !== 'raster' && on.has(layer.id)), [listed, on])
  const { data, status } = useQueries({
    queries: wanted.map((layer) => ({
      queryKey: queryKeys.mapLayerData.of(reader, `${layer.id}@${layer.version}`),
      queryFn: () => apiClient.getMapLayerData(layer.id),
      staleTime: Infinity,
      retry: 1,
      // An older copy stood in while KP Front was away: ask until the listed one is there.
      refetchInterval: ({ state }: { state: { data?: ApiMapLayerData; status: string } }) =>
        state.status === 'error' || (state.data && layer.version !== null && state.data.version < layer.version) ? RETRY_MS : (false as const),
      structuralSharing: keepSameVersion,
    })),
    combine: useCallback(
      (results: Array<{ data?: ApiMapLayerData; isError: boolean }>) => {
        const loaded = new Map<string, ApiMapLayerData>()
        const states = new Map<string, LayerStatus>()
        results.forEach((result, index) => {
          const id = wanted[index].id
          if (result.data) loaded.set(id, result.data)
          states.set(id, result.data ? (result.data.features.length > 0 ? 'ready' : 'empty') : result.isError ? 'failed' : 'loading')
        })
        return { data: loaded, status: states }
      },
      [wanted],
    ),
  })
  const allStatus = useMemo(() => {
    const states = new Map(status)
    for (const layer of listed) if (layer.kind === 'raster' && on.has(layer.id)) states.set(layer.id, failedTiles.has(layer.id) ? 'failed' : 'ready')
    if (surfaceWater) states.set(SURFACE_WATER_ID, failedTiles.has(SURFACE_WATER_ID) ? 'failed' : 'ready')
    return states
  }, [status, listed, on, surfaceWater, failedTiles])
  const layers = useMemo(
    () => listed.map((layer) => ({ ...layer, updated_at: data.get(layer.id)?.updated_at ?? layer.updated_at })),
    [listed, data],
  )

  // A station whose KP Front has no flood map, or that has no KP Front, misses none.
  const floodMissing = answer
    ? answer.configured && (!answer.known || (hosted === false && answer.layers.some((layer) => layer.kind === 'raster')))
    : isError
  const stormShows = storm && !selection.quiet
  const unavailable = useMemo<MissingHazard[]>(
    () => (stormShows ? [...(floodMissing ? ['flood' as const] : []), ...(hosted === false ? ['surfaceWater' as const] : [])] : []),
    [stormShows, floodMissing, hosted],
  )

  return {
    layers,
    pending: isPending || hosted === undefined,
    unavailable,
    fromCopy: answer?.configured === true && !answer.reachable,
    on,
    data,
    status: allStatus,
    photo: selection.photo,
    surfaceWaterOffered: hosted === true,
    surfaceWater,
    setPhoto: (photo) => pickPhoto(eventId, photo),
    toggle: (id) => pickLayer(eventId, id, !(id === SURFACE_WATER_ID ? surfaceWater : on.has(id))),
    allOff: () => allLayersOff(eventId),
    reportFailed,
  }
}
