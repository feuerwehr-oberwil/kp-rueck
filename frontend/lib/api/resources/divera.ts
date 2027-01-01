/**
 * Divera 24/7, the integration registry and the roster snapshot.
 *
 * One slice of `apiClient` (`lib/api-client.ts` mixes every resource class into
 * the one client object). Methods go through the shared transport in `../http`.
 */

import { request as httpRequest, requestVoid, requestWithStatus } from '../http'
import type {
  ApiDiveraResponsesSummary,
  ApiIncident,
  ApiDiveraEmergencyListResponse,
  ApiDiveraSyncPreview,
  ApiDiveraSyncResult,
  ApiDiveraAlarmResult,
  ApiDiveraMemberPreview,
  ApiDiveraGroup,
  ApiDiveraMessageResult,
  ApiDiveraPollingStatus,
  ApiIntegrations,
  ApiRosterSnapshot,
  SendDiveraAlarmOptions,
  SendDiveraMessageOptions,
} from '../types'
import { ApiError, isUnanswered } from '../types'

/**
 * How long the board waits for one alarm. The server looks and tries for at most 57.5 s
 * (backend/app/services/divera_alarm.py, `TRY_SECONDS`): who gives up before it reads «failed» while
 * the alarm still goes out, and alarms twice. A test holds the two together.
 */
export const ALARM_TIMEOUT_MS = 75_000

/** True unless it is known that no alarm went out: refused by the server (429: too many), or by the provider. */
export function isAlarmUnanswered(error: unknown): boolean {
  return isUnanswered(error) && !(error instanceof ApiError && error.code === 'alerting_send_failed')
}

export class DiveraApi {
  // Divera 24/7 Integration
  async getDiveraEmergencies(params?: {
    attached?: boolean
    event_id?: string
    include_archived?: boolean
    skip?: number
    limit?: number
  }): Promise<ApiDiveraEmergencyListResponse> {
    const queryParams = new URLSearchParams()

    if (params) {
      if (params.attached !== undefined) {
        queryParams.append('attached', String(params.attached))
      }
      if (params.event_id) {
        queryParams.append('event_id', params.event_id)
      }
      if (params.include_archived !== undefined) {
        queryParams.append('include_archived', String(params.include_archived))
      }
      if (params.skip !== undefined) {
        queryParams.append('skip', String(params.skip))
      }
      if (params.limit !== undefined) {
        queryParams.append('limit', String(params.limit))
      }
    }

    const endpoint = `/api/divera/emergencies${queryParams.toString() ? `?${queryParams.toString()}` : ''}`
    return httpRequest<ApiDiveraEmergencyListResponse>(endpoint)
  }

  /** `mergeIntoIncidentId`: the operator answered «Zusammenführen» to the
   *  duplicate hint — the alarm becomes a Nachtrag on that card and the
   *  response is that card. `created` is false when the alarm's card stood there already:
   *  then there is nothing to undo. */
  async attachEmergencyToEvent(
    emergencyId: string,
    eventId: string,
    mergeIntoIncidentId?: string | null,
  ): Promise<{ incident: ApiIncident; created: boolean }> {
    const { status, body } = await requestWithStatus<ApiIncident>(`/api/divera/emergencies/${emergencyId}/attach`, {
      method: 'POST',
      body: JSON.stringify({
        event_id: eventId,
        ...(mergeIntoIncidentId ? { merge_into_incident_id: mergeIntoIncidentId } : {}),
      }),
    })
    return { incident: body, created: status === 201 }
  }

  /** «Rückgängig» of an attach: the alarm goes back into the pool and the card it made
   *  goes away – refused (409) once that card was worked on or moved to another Ereignis. */
  async detachEmergency(emergencyId: string, incidentId: string, eventId: string): Promise<void> {
    return requestVoid(`/api/divera/emergencies/${emergencyId}/detach`, {
      method: 'POST',
      body: JSON.stringify({ incident_id: incidentId, event_id: eventId }),
      // The refusal is said by the caller, in its own toast.
      skipToast: true,
    })
  }

  async bulkAttachEmergencies(
    emergencyIds: string[],
    eventId: string,
  ): Promise<{ created: ApiIncident[]; errors: string[] }> {
    return httpRequest<{ created: ApiIncident[]; errors: string[] }>('/api/divera/emergencies/bulk-attach', {
      method: 'POST',
      body: JSON.stringify({
        emergency_ids: emergencyIds,
        event_id: eventId,
      }),
    })
  }

  async getDiveraSyncPreview(): Promise<ApiDiveraSyncPreview> {
    return httpRequest<ApiDiveraSyncPreview>('/api/divera/personnel-sync/preview')
  }

  async executeDiveraSync(options: { remove_stale: boolean }): Promise<ApiDiveraSyncResult> {
    return httpRequest<ApiDiveraSyncResult>('/api/divera/personnel-sync/execute', {
      method: 'POST',
      body: JSON.stringify(options),
    })
  }

  /**
   * Send an outbound Divera alarm to selected personnel assigned to an incident.
   * Returns per-recipient results (sent vs skipped). A 200 with `success: false`
   * means nothing was sent (e.g. no linked recipients); gating failures
   * (disabled / training / demo / no key) reject with a 4xx.
   *
   * The caller says every failure itself: without an answer (`isAlarmUnanswered`) the alarm
   * can have arrived, and the page's own words for a lost request would say it did not.
   */
  async sendIncidentDiveraAlarm(
    incidentId: string,
    options: SendDiveraAlarmOptions,
  ): Promise<ApiDiveraAlarmResult> {
    return httpRequest<ApiDiveraAlarmResult>(`/api/divera/incidents/${incidentId}/alarm`, {
      method: 'POST',
      body: JSON.stringify(options),
      signal: AbortSignal.timeout(ALARM_TIMEOUT_MS),
      skipToast: true,
      reportsOutage: false,
    })
  }

  /** List Divera members (id + name) – for picking a test-alarm recipient. */
  async getDiveraMembers(): Promise<ApiDiveraMemberPreview[]> {
    return httpRequest<ApiDiveraMemberPreview[]>('/api/divera/members')
  }

  /** Send a setup test alarm (push only) directly to a Divera member. */
  async sendDiveraTestAlarm(diveraUserId: number, name?: string): Promise<ApiDiveraAlarmResult> {
    return httpRequest<ApiDiveraAlarmResult>('/api/divera/test-alarm', {
      method: 'POST',
      body: JSON.stringify({ divera_user_id: diveraUserId, name }),
    })
  }

  /** The unit's Divera groups – the recipient choices for a Mitteilung. */
  async getDiveraGroups(): Promise<ApiDiveraGroup[]> {
    return httpRequest<ApiDiveraGroup[]>('/api/divera/groups')
  }

  /**
   * Post an informational Divera Mitteilung (not an alarm) – the checklist's
   * standby message. Recipients are explicit: named groups, or a deliberate
   * `target: 'all'`. No answer is no «not sent», as for the alarm: `isAlarmUnanswered`.
   */
  async sendDiveraMessage(options: SendDiveraMessageOptions): Promise<ApiDiveraMessageResult> {
    return httpRequest<ApiDiveraMessageResult>('/api/divera/message', {
      method: 'POST',
      body: JSON.stringify(options),
      signal: AbortSignal.timeout(ALARM_TIMEOUT_MS),
      skipToast: true,
      reportsOutage: false,
    })
  }

  /** Divera Rückmeldungen («Komme» / «Komme nicht») for every Divera alarm of an Ereignis. */
  async getEventDiveraResponses(eventId: string): Promise<ApiDiveraResponsesSummary> {
    return httpRequest<ApiDiveraResponsesSummary>(`/api/divera/events/${encodeURIComponent(eventId)}/responses`)
  }

  /** Divera polling/connection status – for the Verbindung indicator. */
  async getDiveraPollingStatus(): Promise<ApiDiveraPollingStatus> {
    return httpRequest<ApiDiveraPollingStatus>('/api/divera/polling/status')
  }

  /** Provider capability registry – which integrations are configured, per domain. */
  async getIntegrations(): Promise<ApiIntegrations> {
    return httpRequest<ApiIntegrations>('/api/integrations')
  }

  async getRosterSnapshot(): Promise<ApiRosterSnapshot> {
    return httpRequest<ApiRosterSnapshot>('/api/integrations/roster-snapshot')
  }
}
