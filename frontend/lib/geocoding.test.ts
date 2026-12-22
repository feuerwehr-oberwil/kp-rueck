import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { geocodeAddress, reverseGeocode, searchAddress } from './geocoding'

/**
 * Address search used to bias towards whichever of sixteen hardcoded Basel-Landschaft
 * municipalities matched the home_city string, and fell back to a fixed Basel-region box
 * for everything else. Every station outside that list therefore had its address search
 * weighted towards a region it is nowhere near — silently, because biased results still
 * look like results. The bias now comes from the station's own configured coordinates.
 */

const originalFetch = globalThis.fetch

/** Rows as the backend answers them: ranked by the server, far before near. */
const NOMINATIM_ROWS = [
  { id: 'far', display_name: 'Far', lat: 47.9, lon: 8, formattedAddress: 'Fernweg 1', exact: false, outside_area: true },
  { id: 'near', display_name: 'Near', lat: 47.51, lon: 7.555, formattedAddress: 'Nahweg 2', exact: false, outside_area: false },
]

function paramsOfLastCall(): URLSearchParams {
  const [url] = vi.mocked(fetch).mock.calls[0]
  return new URL(String(url), 'http://localhost').searchParams
}

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({ ok: true, json: async () => NOMINATIM_ROWS })
  )
})

afterEach(() => {
  globalThis.fetch = originalFetch
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('searchAddress', () => {
  it('biases the search box around the configured station coordinates', async () => {
    await searchAddress('Hauptstrasse', { stationCenter: [9.377, 47.423] })

    const viewbox = paramsOfLastCall().get('viewbox')
    expect(viewbox).toBe('9.327,47.373,9.427,47.473')
  })

  it('keeps the server\'s order – it ranks by what was typed, not by distance', async () => {
    const results = await searchAddress('weg', { stationCenter: [7.555, 47.515] })

    expect(results?.map((r) => r.display_name)).toEqual(['Far', 'Near'])
  })

  it('sends no viewbox when the station has no coordinates configured', async () => {
    // The regression that mattered: this used to fall back to a fixed Basel box,
    // so an unconfigured station was quietly weighted towards someone else's canton.
    await searchAddress('Hauptstrasse')

    const params = paramsOfLastCall()
    expect(params.get('viewbox')).toBeNull()
    expect(params.get('bounded')).toBeNull()
  })

  it('reads a hit without the server\'s marks as neither exact nor outside (an older backend)', async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify([{ id: 'old', display_name: 'Old', lat: 47, lon: 8, formattedAddress: 'Altweg 1' }])))

    expect(await searchAddress('Altweg')).toMatchObject([{ exact: false, outside_area: false }])
  })

  it('restricts to Switzerland by default', async () => {
    await searchAddress('Hauptstrasse')

    expect(paramsOfLastCall().get('countrycodes')).toBe('ch')
  })

  it('accepts a country override so a deployment across the border can search', async () => {
    await searchAddress('Hauptstrasse', { countryCodes: 'de,at' })

    expect(paramsOfLastCall().get('countrycodes')).toBe('de,at')
  })
})


describe('geocodeAddress', () => {
  it('pins typed text only on the hit the server calls exact – never on the first or nearest one', async () => {
    // «Hauptstrase 4»: loose hits, the nearest of them 40 m from the station. None is the typed address.
    expect(await geocodeAddress('Hauptstrase 4', { stationCenter: [7.555, 47.51] })).toBeNull()

    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify([
      NOMINATIM_ROWS[0],
      { ...NOMINATIM_ROWS[1], exact: true },
    ])))
    expect(await geocodeAddress('Nahweg 2')).toEqual({ lat: 47.51, lon: 7.555 })
  })
})


describe('authenticated geocoding transport', () => {
  it('uses the backend and includes login cookies', async () => {
    await searchAddress('Testweg')
    const [url, init] = vi.mocked(fetch).mock.calls[0]
    expect(String(url)).toContain('/api/geocoding/search?')
    expect(String(url)).not.toContain('nominatim')
    expect(init?.credentials).toBe('include')
  })

  it('forwards field credentials only in a header', async () => {
    document.cookie = 'feld-device-token=test-bound-device; path=/'
    try {
      await searchAddress('Testweg')
      const [url, init] = vi.mocked(fetch).mock.calls[0]
      expect(new Headers(init?.headers).get('X-Feld-Token')).toBe('test-bound-device')
      expect(String(url)).not.toContain('test-bound-device')
    } finally {
      document.cookie = 'feld-device-token=; Max-Age=0; path=/'
    }
  })

  it('forwards the /alarm link token in a header – the page has no login (owner, 24.11.2026)', async () => {
    window.history.replaceState(null, '', '/alarm?token=alarm-link')
    try {
      await searchAddress('Binningerstr')
      const [url, init] = vi.mocked(fetch).mock.calls[0]
      expect(new Headers(init?.headers).get('X-Intake-Token')).toBe('alarm-link')
      expect(String(url)).not.toContain('alarm-link')
    } finally {
      window.history.replaceState(null, '', '/')
    }
  })

  it('sends no intake token outside /alarm', async () => {
    window.history.replaceState(null, '', '/reko?token=reko-link')
    try {
      await searchAddress('Testweg')
      expect(new Headers(vi.mocked(fetch).mock.calls[0][1]?.headers).get('X-Intake-Token')).toBeNull()
    } finally {
      window.history.replaceState(null, '', '/')
    }
  })

  it('tells a failed lookup apart from an empty one', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 401 }))
    expect(await searchAddress('Binningerstr')).toBeNull()
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify([])))
    expect(await searchAddress('Binningerstr')).toEqual([])
  })

  it('rejects malformed coordinates from a provider', async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify([{ ...NOMINATIM_ROWS[0], lat: 999 }])))
    expect(await searchAddress('Testweg')).toBeNull()
  })

  it('cancels a superseded search during rate-limit backoff', async () => {
    vi.useFakeTimers()
    try {
      vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 429, headers: { 'Retry-After': '2' } }))
      const controller = new AbortController()
      const result = searchAddress('Testweg', { signal: controller.signal })
      await vi.advanceTimersByTimeAsync(0)
      controller.abort()
      expect(await result).toBeNull()
      await vi.advanceTimersByTimeAsync(5000)
      expect(fetch).toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers() }
  })

  it('retries busy responses a bounded number of times', async () => {
    vi.useFakeTimers()
    try {
      vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 429, headers: { 'Retry-After': '2' } }))
      const result = searchAddress('Testweg')
      await vi.advanceTimersByTimeAsync(6000)
      expect(await result).toBeNull()
      expect(fetch).toHaveBeenCalledTimes(3)
    } finally { vi.useRealTimers() }
  })

  it('normalizes reverse results and handles provider unavailability', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ address: 'Testweg 1' })))
    expect(await reverseGeocode(47, 8)).toBe('Testweg 1')
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 503 }))
    expect(await reverseGeocode(47, 8)).toBeNull()
  })
})


describe('compatible cancellation and deadline', () => {
  it('works without AbortSignal static composition and releases its caller listener', async () => {
    vi.spyOn(AbortSignal, 'any').mockImplementation(() => { throw new Error('unsupported') })
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => { throw new Error('unsupported') })
    const caller = new AbortController()
    const remove = vi.spyOn(caller.signal, 'removeEventListener')
    expect(await searchAddress('Testweg', { signal: caller.signal })).toHaveLength(2)
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function))
    expect(AbortSignal.any).not.toHaveBeenCalled()
    expect(AbortSignal.timeout).not.toHaveBeenCalled()
  })

  it('does not fetch when the caller has already cancelled', async () => {
    const caller = new AbortController()
    caller.abort()
    expect(await searchAddress('Testweg', { signal: caller.signal })).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('cancels an in-flight request from the caller and clears its timer', async () => {
    vi.useFakeTimers()
    try {
      vi.mocked(fetch).mockImplementation((_url, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
      }))
      const caller = new AbortController()
      const result = searchAddress('Testweg', { signal: caller.signal })
      caller.abort()
      expect(await result).toBeNull()
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })

  it('keeps its ten-second deadline while reading a slow response body', async () => {
    vi.useFakeTimers()
    try {
      let requestSignal: AbortSignal | null | undefined
      vi.mocked(fetch).mockImplementation(async (_url, init) => {
        requestSignal = init?.signal
        return { ok: true, status: 200, json: () => new Promise((_resolve, reject) => {
          requestSignal?.addEventListener('abort', () => reject(requestSignal?.reason), { once: true })
        }) } as Response
      })
      const result = searchAddress('Testweg')
      await vi.advanceTimersByTimeAsync(9_999)
      expect(requestSignal?.aborted).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(await result).toBeNull()
      expect(requestSignal?.reason.name).toBe('TimeoutError')
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })
})
