/**
 * «Ereignis vorbereiten?» on the no-Ereignis start card (block 32 C, owner pick 04.12.2026):
 * which official warning the card offers to prepare for, and what «Nicht jetzt» remembers.
 *
 * Offered: a MeteoSchweiz warning of level 3 (orange) or 4 (red) that is still in force or yet
 * to come, from a source that answered lately – an old warning does not keep asking. The
 * highest first. Nothing is created or sent by itself: the card asks, the editor clicks.
 *
 * «Nicht jetzt» is per device and per warning. MeteoAlarm sends an update of a warning under a
 * new id, so a declined warning also covers later messages of the same kind (rain, wind …) up
 * to its level until it expires. A new kind, or a higher level, asks again.
 */

import { activeWarnings, warningIsStale, warningText, type ApiWeather, type WeatherWarning } from '@/lib/weather'

/** MeteoAlarm's orange: from here on a warning is worth an Ereignis before the first call. */
export const OFFER_MIN_LEVEL = 3

/** A warning the operator answered «Nicht jetzt» to. `until`: ms epoch when it no longer counts. */
export interface DeclinedWarning {
  id: string
  kind: string | null
  level: number
  until: number
}

/** How long a decline of a warning without an end («bis auf Widerruf») holds. */
const DECLINE_WITHOUT_END_MS = 24 * 60 * 60 * 1000

export function isDeclinedWarningList(value: unknown): value is DeclinedWarning[] {
  return (
    Array.isArray(value) &&
    value.every(
      (entry: unknown) =>
        typeof entry === 'object' &&
        entry !== null &&
        'id' in entry &&
        typeof entry.id === 'string' &&
        'level' in entry &&
        typeof entry.level === 'number' &&
        'until' in entry &&
        typeof entry.until === 'number' &&
        'kind' in entry &&
        (entry.kind === null || typeof entry.kind === 'string'),
    )
  )
}

function declined(warning: WeatherWarning, list: readonly DeclinedWarning[], now: number): boolean {
  return list.some(
    (entry) =>
      entry.id === warning.id ||
      (entry.kind !== null && entry.kind === warning.kind && warning.level <= entry.level && now < entry.until),
  )
}

/** The warning the start card offers now, or null. */
export function warningToOffer(
  weather: ApiWeather | null,
  now: number,
  declinedList: readonly DeclinedWarning[],
): WeatherWarning | null {
  if (!weather?.enabled) return null
  return (
    activeWarnings(weather, now).find(
      (warning) =>
        warning.source === 'meteoswiss' &&
        warning.level >= OFFER_MIN_LEVEL &&
        !warningIsStale(weather, warning, now) &&
        !declined(warning, declinedList, now),
    ) ?? null
  )
}

/** The list after «Nicht jetzt» to `warning`: expired entries dropped, the new one added. */
export function declineWarning(list: readonly DeclinedWarning[], warning: WeatherWarning, now: number): DeclinedWarning[] {
  const expires = warning.expires ? Date.parse(warning.expires) : Number.NaN
  const entry: DeclinedWarning = {
    id: warning.id,
    kind: warning.kind,
    level: warning.level,
    until: Number.isFinite(expires) ? expires : now + DECLINE_WITHOUT_END_MS,
  }
  return [...list.filter((other) => other.until > now && other.id !== warning.id), entry]
}

/** The new Ereignis's name: the source's own German word and the day – «Starker Regen 2026-12-04».
 *  German like every Ereignis name: it is data the whole station reads, not the device's UI. */
export function preparedEventName(warning: WeatherWarning, today: Date): string {
  const text = warningText(warning, 'de')
  const day = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, '0'), String(today.getDate()).padStart(2, '0')].join('-')
  return `${text.event || text.headline} ${day}`.trim()
}
