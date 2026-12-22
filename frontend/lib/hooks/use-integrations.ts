'use client'

import { useQuery } from '@tanstack/react-query'
import { apiClient } from '@/lib/api-client'
import type { ApiIntegrations, ApiKpFrontHandoff, ApiProviderCapability } from '@/lib/api/types'
import { useLastKnown } from '@/lib/hooks/use-last-known'
import { queryKeys } from '@/lib/query/keys'
import { useReader } from '@/lib/query/reader'
import { isRecord } from '@/lib/utils/safe-storage'

/**
 * Welcher Anbieter für einen Bereich eingerichtet ist – aus der Fähigkeiten-Registratur
 * des Backends (`GET /api/integrations`, `backend/app/api/integrations.py`).
 *
 * Zweck hier: Bedienelemente, die ohne Anbieter nichts bewirken, sperren und den Grund
 * nennen (`<SettingUnavailableNote>`). Die Antwort leitet das Backend aus der
 * Server-Konfiguration ab, also aus Werten, die sich zur Laufzeit einer Sitzung nicht
 * ändern – darum eine Antwort pro Seitenaufruf, geteilt von allen Aufrufern, wie bei
 * `useDeployment`. Wer einen Schlüssel neu einträgt, lädt danach ohnehin neu.
 *
 * Bis die Antwort da ist, gilt die letzte, die dieses Gerät bekam: Sie entscheidet, ob ein
 * Hinweis über den Zeilen steht, und der darf sie nicht nachträglich nach unten schieben.
 * Kennt das Gerät noch keine: `null`. Das heisst «wir wissen es noch nicht» und darf NICHT
 * als «nicht eingerichtet» gelesen werden – ein Schalter, der kurz nach dem Laden von
 * selbst sperrt, ist schlimmer als einer, der eine halbe Sekunde später sperrt.
 */
export type IntegrationDomain = 'alarms' | 'alerting' | 'personnel' | 'vehicles'

const isCapability = (value: unknown): value is ApiProviderCapability =>
  isRecord(value) && typeof value.configured === 'boolean'

export function useIntegrationCapability(domain: IntegrationDomain): ApiProviderCapability | null {
  const answer = useIntegrations((integrations) => integrations[domain]) ?? undefined
  return useLastKnown(`kp-capability-${domain}`, answer, isCapability) ?? null
}

/** «An KP Front übergeben» auf diesem System (`kp_front`) – `null`, solange unbekannt. */
export function useKpFrontHandoff(): ApiKpFrontHandoff | null {
  return useIntegrations((integrations) => integrations.kp_front)
}

/** Die eine geteilte Abfrage der Registratur, `pick` wählt den Teil. */
function useIntegrations<T>(pick: (integrations: ApiIntegrations) => T): T | null {
  const reader = useReader()
  const query = useQuery({
    queryKey: queryKeys.integrations.for(reader),
    queryFn: () => apiClient.getIntegrations(),
    staleTime: Infinity,
    select: pick,
  })
  // Keine Antwort heisst «unbekannt», nicht «nicht eingerichtet» – siehe oben.
  return query.data ?? null
}
