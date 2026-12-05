import { describe, expect, it } from 'vitest'
import type { ApiWeather, WeatherWarning } from '@/lib/weather'
import { declineWarning, preparedEventName, warningToOffer } from '@/lib/warning-offer'

const NOW = Date.parse('2026-12-04T15:00:00Z')

function warning(overrides: Partial<WeatherWarning>): WeatherWarning {
  return {
    id: 'meteoalarm:a',
    source: 'meteoswiss',
    level: 3,
    color: 'orange',
    kind: 'rain',
    sent: '2026-12-04T10:00:00Z',
    onset: '2026-12-04T17:00:00Z',
    expires: '2026-12-05T05:00:00Z',
    sender: 'MeteoSwiss',
    link: null,
    region: 'Oberwil',
    texts: { de: { event: 'Starker Regen', headline: 'Starker Regen', description: '', instructions: [] } },
    fetched_at: '2026-12-04T14:55:00Z',
    ...overrides,
  }
}

function weather(...items: WeatherWarning[]): ApiWeather {
  return {
    enabled: true,
    station_configured: true,
    generated_at: '2026-12-04T15:00:00Z',
    radar: null,
    gauge: null,
    warnings: { items, sources: {}, stale_after_seconds: 25 * 60 },
  }
}

describe('warningToOffer', () => {
  it('offers an orange MeteoSchweiz warning – not a yellow one, not Alertswiss, not a stale feed', () => {
    expect(warningToOffer(weather(warning({})), NOW, [])?.id).toBe('meteoalarm:a')
    expect(warningToOffer(weather(warning({ level: 2 })), NOW, [])).toBeNull()
    expect(warningToOffer(weather(warning({ source: 'alertswiss' })), NOW, [])).toBeNull()
    expect(warningToOffer(weather(warning({ fetched_at: '2026-12-04T14:00:00Z' })), NOW, [])).toBeNull()
  })

  it('«Nicht jetzt» holds for updates of the same kind; a new kind or a higher level asks again', () => {
    const declined = declineWarning([], warning({}), NOW)
    expect(warningToOffer(weather(warning({ id: 'meteoalarm:update' })), NOW, declined)).toBeNull()
    expect(warningToOffer(weather(warning({ id: 'meteoalarm:wind', kind: 'wind' })), NOW, declined)?.id).toBe('meteoalarm:wind')
    expect(warningToOffer(weather(warning({ id: 'meteoalarm:red', level: 4 })), NOW, declined)?.id).toBe('meteoalarm:red')
    // After the declined warning's end, a new message of that kind asks again.
    const later = Date.parse('2026-12-05T06:00:00Z')
    const next = warning({ id: 'meteoalarm:next', onset: '2026-12-05T07:00:00Z', expires: '2026-12-05T20:00:00Z', fetched_at: '2026-12-05T05:58:00Z' })
    expect(warningToOffer({ ...weather(next), generated_at: '2026-12-05T06:00:00Z' }, later, declined)?.id).toBe('meteoalarm:next')
  })
})

it('names the Ereignis with the source’s German word and the day', () => {
  expect(preparedEventName(warning({}), new Date(2026, 11, 4, 16, 0))).toBe('Starker Regen 2026-12-04')
})
