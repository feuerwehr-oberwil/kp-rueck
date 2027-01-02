import { useEffect, useState } from 'react'
import { getApiUrl } from '@/lib/env'
import type { ApiOwnMap } from '@/lib/api/types'

const NONE: ApiOwnMap = { base: null, photo: null }
const isCopy = (value: unknown) =>
  value === null || (typeof value === 'object' && 'bounds' in value && Array.isArray(value.bounds) && value.bounds.length === 4 &&
    'min_zoom' in value && typeof value.min_zoom === 'number' && 'max_zoom' in value && typeof value.max_zoom === 'number')
const isOwnMap = (value: unknown): value is ApiOwnMap =>
  typeof value === 'object' && value !== null && 'base' in value && isCopy(value.base) && 'photo' in value && isCopy(value.photo)

/**
 * This server's own copy of the swisstopo map, asked for only where it matters (`needed`: a map
 * without internet, the map mode in the settings). The route is open, so the wall display reads it too. Null until the server has
 * answered; a failed request = no copy.
 */
export function useOwnMap(needed: boolean): ApiOwnMap | null {
  const [own, setOwn] = useState<ApiOwnMap | null>(null)
  useEffect(() => {
    if (!needed) return
    const controller = new AbortController()
    fetch(`${getApiUrl()}/api/map-layers/own-map/`, { signal: controller.signal })
      .then(async (answer) => {
        const body: unknown = await answer.json()
        setOwn(answer.ok && isOwnMap(body) ? body : NONE)
      })
      .catch(() => {
        if (!controller.signal.aborted) setOwn(NONE)
      })
    return () => controller.abort()
  }, [needed])
  return own
}
