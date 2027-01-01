'use client'

import { useCallback, useMemo, useState } from 'react'
import { useQueries, useQuery } from '@tanstack/react-query'
import { apiClient } from '@/lib/api-client'
import type { ApiMapLayer } from '@/lib/api/types'
import { isLayerOn, pickLayers, pickPhoto, useLayerSelection } from '@/lib/map-layers/selection'
import { SURFACE_WATER_ID, type LayerStatus } from '@/lib/map-layers/layers'
import { useHostedConfirmed } from '@/lib/hooks/use-deployment'
import type { FeatureCollectionData } from '@/lib/map-view'
import { queryKeys } from '@/lib/query/keys'
import { useReader } from '@/lib/query/reader'
import { STATUS_TO_GROUP } from '@/lib/types/incidents'
import type { MapIncident } from '@/lib/map-incident'

const NO_LAYERS: ApiMapLayer[] = []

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
  /** KP Front's layers this board may show; empty without KP Front. */
  layers: ApiMapLayer[]
  /** KP Front did not answer: the layers are the last copy. */
  fromCopy: boolean
  on: ReadonlySet<string>
  /** The GeoJSON of the line and point layers that are on and loaded. */
  data: ReadonlyMap<string, FeatureCollectionData>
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
  })
}

/**
 * The layers of a signed-in map, with what is on (`selection.ts`) and their data, fetched when a
 * layer first goes on. Used by the Lagekarte and the print sheet.
 */
export function useMapLayers(eventId: string | null, incidents: readonly StormSign[]): MapLayers {
  const reader = useReader()
  // KP Rück Offline runs without internet: the flood maps of Bund and Kanton come from there only.
  const hosted = useHostedConfirmed()
  const selection = useLayerSelection(eventId)
  const storm = isStorm(incidents)
  const { data: answer } = useLayerList()

  const layers = useMemo(
    () => answer?.layers.filter((layer) => hosted || layer.kind !== 'raster') ?? NO_LAYERS,
    [answer, hosted],
  )
  const on = useMemo(
    () => new Set(layers.filter((layer) => isLayerOn(selection, layer, storm)).map((layer) => layer.id)),
    [layers, selection, storm],
  )
  const surfaceWater = hosted && selection.picked[SURFACE_WATER_ID] === true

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

  const wanted = useMemo(() => layers.filter((layer) => layer.kind !== 'raster' && on.has(layer.id)), [layers, on])
  const { data, status } = useQueries({
    queries: wanted.map((layer) => ({
      queryKey: queryKeys.mapLayerData.of(reader, `${layer.id}@${layer.version}`),
      queryFn: () => apiClient.getMapLayerData(layer.id),
      staleTime: Infinity,
      retry: 1,
      // The map reads the same object as long as it is the same version.
      structuralSharing: false as const,
    })),
    combine: useCallback(
      (results: Array<{ data?: FeatureCollectionData; isError: boolean }>) => {
        const loaded = new Map<string, FeatureCollectionData>()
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
    for (const layer of layers) if (layer.kind === 'raster' && on.has(layer.id)) states.set(layer.id, failedTiles.has(layer.id) ? 'failed' : 'ready')
    if (surfaceWater) states.set(SURFACE_WATER_ID, failedTiles.has(SURFACE_WATER_ID) ? 'failed' : 'ready')
    return states
  }, [status, layers, on, surfaceWater, failedTiles])

  return {
    layers,
    fromCopy: answer?.configured === true && !answer.reachable,
    on,
    data,
    status: allStatus,
    photo: selection.photo,
    surfaceWaterOffered: hosted,
    surfaceWater,
    setPhoto: (photo) => pickPhoto(eventId, photo),
    toggle: (id) => pickLayers(eventId, [id], !(id === SURFACE_WATER_ID ? surfaceWater : on.has(id))),
    allOff: () => pickLayers(eventId, [...layers.map((layer) => layer.id), SURFACE_WATER_ID], false),
    reportFailed,
  }
}
