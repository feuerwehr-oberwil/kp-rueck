'use client'

import { useEffect, useMemo, useState } from 'react'
import { useOperations } from '@/lib/contexts/operations-context'
import type { SearchResult } from '@/lib/geocoding'
import { stationPoint } from '@/lib/station-point'

const DEBOUNCE_MS = 300
const MIN_CHARS = 3
const NONE: SearchResult[] = []

export interface AddressHits {
  hits: SearchResult[]
  /** `idle`: too short to search. `failed`: the lookup did not answer – not the same as no address. */
  status: 'idle' | 'searching' | 'done' | 'failed'
}

/** The addresses for a typed text, the station's area first (the Lagekarte's search). */
export function useAddressHits(query: string): AddressHits {
  const { settings } = useOperations()
  const station = useMemo(() => stationPoint(settings), [settings])
  const text = query.trim()
  const [answer, setAnswer] = useState<{ text: string; hits: SearchResult[] | null } | null>(null)

  useEffect(() => {
    if (text.length < MIN_CHARS) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      // Loaded with the first search: its answer check is heavy for a page's first screen.
      void import('@/lib/geocoding').then(({ searchAddress }) => searchAddress(text, { stationCenter: station ? [station[1], station[0]] : undefined, signal: controller.signal })).catch(() => null).then((hits) => {
        if (!controller.signal.aborted) setAnswer({ text, hits })
      })
    }, DEBOUNCE_MS)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [text, station])

  if (text.length < MIN_CHARS) return { hits: NONE, status: 'idle' }
  if (answer?.text !== text) return { hits: NONE, status: 'searching' }
  return answer.hits ? { hits: answer.hits, status: 'done' } : { hits: NONE, status: 'failed' }
}
