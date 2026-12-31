import { apiClient, type ApiEvent } from '@/lib/api-client'
import { isValidUUID } from '@/lib/utils/validation'

/**
 * The Ereignis of the Einsatz a link names (`?highlight=<id>`, on the board and the Lagekarte),
 * or null. Asked right after a login: the ended session took the chosen Ereignis with it, and
 * without one the link's Einsatz is not on any board. An Einsatz that is gone, or no answer,
 * leaves the choice to the person.
 */
export async function eventOfLink(path: string): Promise<ApiEvent | null> {
  const incidentId = new URL(path, window.location.origin).searchParams.get('highlight')
  if (!incidentId || !isValidUUID(incidentId)) return null
  try {
    const incident = await apiClient.getIncident(incidentId, { skipToast: true })
    return await apiClient.getEvent(incident.event_id, { skipToast: true })
  } catch (error) {
    console.warn('No Ereignis for the linked Einsatz:', error)
    return null
  }
}
