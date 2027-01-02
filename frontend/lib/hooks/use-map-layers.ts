'use client'

import { useCallback, useMemo, useState } from 'react'
import { useQueries, useQuery } from '@tanstack/react-query'
import { apiClient } from '@/lib/api-client'
import type { ApiMapLayer, ApiMapLayerData } from '@/lib/api/types'
import { allLayersOff, dropLayer, pickLayer, pickPhoto, useLayerSelection } from '@/lib/map-layers/selection'
import { SURFACE_WATER_ID, type LayerStatus } from '@/lib/map-layers/layers'
import type { TilesState } from '@/lib/hooks/use-tiles-state'
import { useHosted } from '@/lib/hooks/use-deployment'
import { queryKeys } from '@/lib/query/keys'
import { useReader } from '@/lib/query/reader'

const NO_LAYERS: ApiMapLayer[] = []
/** How soon something that is missing or outdated is asked for again. */
const RETRY_MS = 60_000

const isLayerData = (value: unknown): value is ApiMapLayerData => typeof value === 'object' && value !== null && 'version' in value
/** The map reads the same object as long as it is the same version. */
const keepSameVersion = (before: unknown, next: unknown) =>
  isLayerData(before) && isLayerData(next) && before.version === next.version ? before : next

export interface MapLayers {
  /** KP Front's layers this board may show; empty without KP Front. Dated by the data on the map, once it is loaded. */
  layers: ApiMapLayer[]
  /** A layer is switched on and the list is not there yet, so its name is not known. */
  pending: boolean
  /** The base map of the first view is there, or was waited for long enough: only then the layers
   *  load and draw. Until `start`, a layer that is on counts as loading. */
  started: boolean
  start: () => void
  /** KP Front did not answer: the layers are the last copy. */
  fromCopy: boolean
  /** Also those that the list does not (any more) hold: their status is «failed». */
  on: ReadonlySet<string>
  /** How the layers that are on were called when they went on. */
  names: Readonly<Record<string, string>>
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
  /** A raster layer reports how its tiles of the view stand. */
  reportTiles: (id: string, state: TilesState) => void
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
export function useMapLayers(eventId: string | null): MapLayers {
  const reader = useReader()
  // KP Rück Offline runs without internet: the flood maps of Bund and Kanton come from there only.
  const hosted = useHosted()
  const selection = useLayerSelection(eventId)
  const { data: answer, isPending } = useLayerList()

  const listed = useMemo(
    () => answer?.layers.filter((layer) => hosted || layer.kind !== 'raster') ?? NO_LAYERS,
    [answer, hosted],
  )
  const listPending = isPending || hosted === undefined
  const on = useMemo(() => new Set(Object.keys(selection.picked).filter((id) => id !== SURFACE_WATER_ID)), [selection])
  const surfaceWater = hosted === true && SURFACE_WATER_ID in selection.picked

  const [started, setStarted] = useState(false)
  const start = useCallback(() => setStarted(true), [])
  const [tiles, setTiles] = useState<ReadonlyMap<string, TilesState>>(new Map())
  const reportTiles = useCallback((id: string, state: TilesState) => {
    setTiles((before) => (before.get(id) === state ? before : new Map(before).set(id, state)))
  }, [])

  const wanted = useMemo(
    () => (started ? listed.filter((layer) => layer.kind !== 'raster' && on.has(layer.id)) : NO_LAYERS),
    [started, listed, on],
  )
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
    const states = new Map<string, LayerStatus>()
    // On, and not in the list: no answer, no list known, or the layer is gone. It is missing, not off.
    if (!listPending) for (const id of on) if (!listed.some((layer) => layer.id === id)) states.set(id, 'failed')
    for (const layer of listed) if (on.has(layer.id)) states.set(layer.id, (layer.kind === 'raster' ? tiles : status).get(layer.id) ?? 'loading')
    if (surfaceWater) states.set(SURFACE_WATER_ID, tiles.get(SURFACE_WATER_ID) ?? 'loading')
    return states
  }, [status, listed, listPending, on, surfaceWater, tiles])
  const layers = useMemo(
    () => listed.map((layer) => ({ ...layer, updated_at: data.get(layer.id)?.updated_at ?? layer.updated_at })),
    [listed, data],
  )

  return {
    layers,
    pending: listPending && Object.keys(selection.picked).length > 0,
    started,
    start,
    fromCopy: answer?.configured === true && !answer.reachable,
    on,
    names: selection.picked,
    data,
    status: allStatus,
    photo: selection.photo,
    surfaceWaterOffered: hosted === true,
    surfaceWater,
    setPhoto: (photo) => pickPhoto(eventId, photo),
    toggle: (id) =>
      id in selection.picked ? dropLayer(eventId, id) : pickLayer(eventId, id, listed.find((layer) => layer.id === id)?.label ?? id),
    allOff: () => allLayersOff(eventId),
    reportTiles,
  }
}
