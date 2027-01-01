/**
 * The Lagekarte's layers from KP Front (`/api/map-layers/`): the list, and one layer's GeoJSON.
 *
 * One slice of `apiClient` (`lib/api-client.ts`). Methods go through the shared transport in `../http`.
 */

import type { FeatureCollectionData } from '@/lib/map-view'
import { request as httpRequest } from '../http'
import type { ApiMapLayers } from '../types'

/** KP Front or the network missing is this map's news (the panel says «nicht geladen»), not the board's. */
const QUIET = { skipToast: true, reportsOutage: false, maxRetries: 0 } as const

/** The first reader of a layer waits until our server has fetched it from KP Front. */
const FIRST_COPY_TIMEOUT_MS = 70_000

export class MapLayersApi {
  async getMapLayers(): Promise<ApiMapLayers> {
    return httpRequest<ApiMapLayers>('/api/map-layers/', QUIET)
  }

  async getMapLayerData(layerId: string): Promise<FeatureCollectionData> {
    return httpRequest<FeatureCollectionData>(`/api/map-layers/${encodeURIComponent(layerId)}/data`, {
      ...QUIET,
      signal: AbortSignal.timeout(FIRST_COPY_TIMEOUT_MS),
    })
  }
}
