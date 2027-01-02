/**
 * Incidents (event-scoped): CRUD, order, status, timeline, duplicates and merge.
 *
 * One slice of `apiClient` (`lib/api-client.ts` mixes every resource class into
 * the one client object). Methods go through the shared transport in `../http`.
 */

import { request as httpRequest, requestVoid } from '../http'
import {
  type IncidentStatus,
  type ApiIncident,
  type ApiIncidentUpdateResponse,
  type ApiIncidentCreate,
  type ApiDuplicateCandidatesResponse,
  type ApiMergeResponse,
  type ApiUnmergeResponse,
  type ApiIncidentUpdate,
  type ApiIncidentTimelineResponse,
  type ApiIncidentParticipantsResponse,
  type ApiKpFrontPreview,
  type ApiKpFrontAnswer,
  type ApiKpFrontHandoffResponse,
} from '../types'

/** The candidate lookup's query string, shared by the board's and `/feld`'s. */
export function duplicateQuery(params: {
  eventId?: string
  lat?: number | null
  lng?: number | null
  address?: string | null
  excludeId?: string | null
}): URLSearchParams {
  const query = new URLSearchParams()
  if (params.eventId) query.set('event_id', params.eventId)
  if (params.lat != null && params.lng != null) {
    query.set('lat', params.lat.toFixed(7))
    query.set('lng', params.lng.toFixed(7))
  }
  if (params.address?.trim()) query.set('address', params.address.trim())
  if (params.excludeId) query.set('exclude_id', params.excludeId)
  return query
}

export class IncidentsApi {
  // Version of an event's board – the cheap check the polling fallback makes before reloading.
  async getSyncVersion(eventId: string): Promise<{ version: string }> {
    return httpRequest<{ version: string }>(`/api/incidents/sync-version?event_id=${encodeURIComponent(eventId)}`)
  }

  /**
   * Every Einsatz of an Ereignis in one answer, the closed ones too: what the board draws.
   * There is no page to ask for – the paged list (`GET /api/incidents/`, at most 500) has no
   * method here, so no screen can show a part of an Ereignis by accident.
   *
   * ⚠️ Rejects with `NetworkError` when the request never got an answer: a failed load and
   * an Ereignis without incidents must never be the same value.
   */
  async getBoardIncidents(eventId: string): Promise<ApiIncident[]> {
    return httpRequest<ApiIncident[]>(`/api/incidents/board?event_id=${encodeURIComponent(eventId)}`)
  }

  async getIncident(id: string, options?: { skipToast?: boolean }): Promise<ApiIncident> {
    return httpRequest<ApiIncident>(`/api/incidents/${id}`, options)
  }

  async createIncident(data: ApiIncidentCreate): Promise<ApiIncident> {
    return httpRequest<ApiIncident>('/api/incidents/', {
      method: 'POST',
      body: JSON.stringify(data),
    })
  }

  async updateIncident(
    id: string,
    data: ApiIncidentUpdate,
    expectedUpdatedAt?: string
  ): Promise<ApiIncidentUpdateResponse> {
    const queryParams = expectedUpdatedAt
      ? `?expected_updated_at=${encodeURIComponent(expectedUpdatedAt)}`
      : ''

    return httpRequest<ApiIncidentUpdateResponse>(`/api/incidents/${id}${queryParams}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
      // Survive page hide/unload: debounced board edits are flushed from a
      // pagehide handler and must outlive the document (payloads are tiny).
      keepalive: true,
    })
  }

  /**
   * Persist the manual top-to-bottom order of one status column.
   * `orderedIds` is the column's cards in their new order (204 No Content).
   */
  async reorderIncidents(eventId: string, orderedIds: string[]): Promise<void> {
    await requestVoid('/api/incidents/reorder', {
      method: 'POST',
      body: JSON.stringify({ event_id: eventId, ordered_ids: orderedIds }),
    })
  }

  async updateIncidentStatus(
    id: string,
    fromStatus: IncidentStatus,
    toStatus: IncidentStatus,
    notes?: string
  ): Promise<ApiIncidentUpdateResponse> {
    return httpRequest<ApiIncidentUpdateResponse>(`/api/incidents/${id}/status`, {
      method: 'POST',
      body: JSON.stringify({
        from_status: fromStatus,
        to_status: toStatus,
        notes,
      }),
    })
  }

  async getIncidentTimeline(id: string): Promise<ApiIncidentTimelineResponse> {
    return httpRequest<ApiIncidentTimelineResponse>(`/api/incidents/${id}/timeline`)
  }

  async deleteIncident(id: string): Promise<void> {
    return requestVoid(`/api/incidents/${id}`, {
      method: 'DELETE',
    })
  }

  // --- Duplicate reports (services/duplicates.py) ---

  /** Open incidents of the Ereignis within 50 m or at the same address. */
  async getDuplicateCandidates(params: {
    eventId: string
    lat?: number | null
    lng?: number | null
    address?: string | null
    excludeId?: string | null
  }): Promise<ApiDuplicateCandidatesResponse> {
    // Advice, never a failure the operator has to read: no transport toast, no retries.
    return httpRequest<ApiDuplicateCandidatesResponse>(
      `/api/incidents/duplicate-candidates?${duplicateQuery(params).toString()}`,
      { skipToast: true, maxRetries: 0 },
    )
  }

  /** «Zusammenführen» before a card exists: the report becomes a Nachtrag on `targetId`. */
  async mergeReport(targetId: string, incident: ApiIncidentCreate): Promise<ApiMergeResponse> {
    return httpRequest<ApiMergeResponse>('/api/incidents/merge-report', {
      method: 'POST',
      body: JSON.stringify({ target_id: targetId, incident }),
    })
  }

  /** «Zusammenführen» on a flagged card: fold `incidentId` into `targetId`. */
  async mergeIncidentInto(incidentId: string, targetId: string): Promise<ApiMergeResponse> {
    return httpRequest<ApiMergeResponse>(`/api/incidents/${incidentId}/merge`, {
      method: 'POST',
      body: JSON.stringify({ target_id: targetId }),
    })
  }

  /** «Trennen» / «Rückgängig»: the merged report is its own card again (409 when it is not merged). */
  async unmergeIncident(mergedIncidentId: string): Promise<ApiUnmergeResponse> {
    return httpRequest<ApiUnmergeResponse>(`/api/incidents/${mergedIncidentId}/unmerge`, { method: 'POST' })
  }

  /** «Kein Duplikat»: the flag goes, the card stays. */
  async dismissDuplicate(incidentId: string): Promise<ApiIncident> {
    return httpRequest<ApiIncident>(`/api/incidents/${incidentId}/not-duplicate`, { method: 'POST' })
  }

  /** «Neue Adresse» on a card: take the address (the map point moves with it) or keep the old one.
   *  `shown`: what the board showed. 409 `new_address_changed` when another board answered differently, or it is
   *  another address or place by now. */
  async answerNewAddress(incidentId: string, shown: { address: string; rev?: string | null }, take: boolean): Promise<ApiIncident> {
    return httpRequest<ApiIncident>(`/api/incidents/${incidentId}/new-address`, {
      method: 'POST',
      body: JSON.stringify({ address: shown.address, rev: shown.rev, take }),
    })
  }

  /** One tap on the live link's block. 409 `kp_front_link_changed` when another board answered
   *  differently or KP Front changed it since. */
  async answerKpFrontLink(incidentId: string, reply: ApiKpFrontAnswer): Promise<ApiIncident> {
    return httpRequest<ApiIncident>(`/api/incidents/${incidentId}/kp-front/link`, {
      method: 'POST',
      body: JSON.stringify(reply),
    })
  }

  /** What «An KP Front übergeben» would send now, with the fingerprint the send carries back. */
  async getKpFrontPreview(incidentId: string): Promise<ApiKpFrontPreview> {
    return httpRequest<ApiKpFrontPreview>(`/api/incidents/${incidentId}/kp-front`, { skipToast: true })
  }

  /** «An KP Front übergeben»: resolves once KP Front has the Einsatz, with the card marked and
   *  `created` (false: KP Front had it already and keeps that version). `fingerprint` is the
   *  confirmed preview's – a changed Einsatz answers 409 `kp_front_changed`. The dialog says a
   *  refusal itself (`skipToast`). */
  async handOverToKpFront(incidentId: string, fingerprint: string): Promise<ApiKpFrontHandoffResponse> {
    return httpRequest<ApiKpFrontHandoffResponse>(`/api/incidents/${incidentId}/kp-front`, {
      method: 'POST',
      body: JSON.stringify({ fingerprint }),
      skipToast: true,
    })
  }

  /** «Per Funk abgeglichen»: the version of the preview (`fingerprint`) was read out to KP Front. A
   *  card changed since answers 409 `kp_front_changed`. The popover says a refusal itself. */
  async markKpFrontRadio(incidentId: string, fingerprint: string): Promise<ApiIncident> {
    return httpRequest<ApiIncident>(`/api/incidents/${incidentId}/kp-front/radio`, {
      method: 'POST',
      body: JSON.stringify({ fingerprint }),
      skipToast: true,
    })
  }

  /** «Zurücknehmen» of «Per Funk abgeglichen». */
  async clearKpFrontRadio(incidentId: string): Promise<ApiIncident> {
    return httpRequest<ApiIncident>(`/api/incidents/${incidentId}/kp-front/radio`, { method: 'DELETE', skipToast: true })
  }

  async restoreIncident(id: string): Promise<ApiIncident> {
    return httpRequest<ApiIncident>(`/api/incidents/${id}/restore`, {
      method: 'POST',
      skipToast: true, // The restore flow offers a retry with the reason.
    })
  }

  /**
   * Everyone and everything that was on this incident, including resources
   * already released. Completing an incident empties its crew list, so this is
   * the only thing that still answers "who was there" afterwards.
   */
  async getIncidentParticipants(id: string): Promise<ApiIncidentParticipantsResponse> {
    return httpRequest<ApiIncidentParticipantsResponse>(`/api/incidents/${id}/participants`)
  }
}
