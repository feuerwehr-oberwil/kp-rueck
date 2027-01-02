/**
 * Reko forms (token and editor doors), photos, summaries and Reko personnel.
 *
 * One slice of `apiClient` (`lib/api-client.ts` mixes every resource class into
 * the one client object). Methods go through the shared transport in `../http`.
 */

import { linkRequest, linkRequestVoid, request as httpRequest, requestVoid } from '../http'
import type {
  ApiAssignment,
  ApiRekoReportUpdate,
  ApiRekoArrivedState,
  ApiRekoReportResponse,
  ApiRekoFormResponse,
  ApiEventRekoSummariesResponse,
  ApiAvailableRekoPersonnelResponse,
  ApiShareLink,
  ApiRekoPhotoUploaded,
  ApiRekoTransferResult,
} from '../types'
import { uploadPhotoFile, type PhotoUploadProgress } from './upload'

/** What a Reko pick does besides its own write, in the same server step. */
export type RekoPickAlso = { markAsReko?: boolean; checkIn?: boolean }

export class RekoApi {
  // Reko Forms
  //
  // Editor-only since plan 26: the field phone mints its own form token through
  // `mintFeldRekoLink`, which runs the /feld two-step first, so neither door had
  // to learn about the other.
  async generateRekoLink(incidentId: string, personnelId?: string): Promise<ApiShareLink> {
    let url = `/api/reko/generate-link?incident_id=${encodeURIComponent(incidentId)}`
    if (personnelId) {
      url += `&personnel_id=${encodeURIComponent(personnelId)}`
    }
    return httpRequest<ApiShareLink>(
      url, {
        method: 'POST',
      }
    )
  }

  async getRekoForm(incidentId: string, token: string, personnelId?: string | null): Promise<ApiRekoFormResponse> {
    const params = new URLSearchParams()
    params.append('incident_id', incidentId)
    params.append('token', token)
    if (personnelId) {
      params.append('personnel_id', personnelId)
    }

    // No toast: the form says it itself, once (a dead link gets the /alarm card).
    return linkRequest<ApiRekoFormResponse>(`/api/reko/form?${params.toString()}`, { skipToast: true })
  }

  async saveRekoDraft(incidentId: string, token: string, data: ApiRekoReportUpdate): Promise<ApiRekoReportResponse> {
    return linkRequest<ApiRekoReportResponse>(`/api/reko/?submit=false`, {
      method: 'POST',
      body: JSON.stringify({ ...data, incident_id: incidentId, token }),
    })
  }

  async submitRekoReport(incidentId: string, token: string, data: ApiRekoReportUpdate): Promise<ApiRekoReportResponse> {
    return linkRequest<ApiRekoReportResponse>(`/api/reko/?submit=true`, {
      method: 'POST',
      body: JSON.stringify({ ...data, incident_id: incidentId, token }),
    })
  }

  /** The board's door onto the same route (plan 26 §5.1) – no token, the session
   *  identifies the operator. The report lands in the same table and the same
   *  list as a crew-filed one; only its provenance columns differ. */
  async createRekoReportAsEditor(
    incidentId: string,
    data: ApiRekoReportUpdate,
    submit = true,
  ): Promise<ApiRekoReportResponse> {
    return httpRequest<ApiRekoReportResponse>(`/api/reko/?submit=${submit ? 'true' : 'false'}`, {
      method: 'POST',
      body: JSON.stringify({ ...data, incident_id: incidentId }),
    })
  }

  /** Amend an existing report – a crew's included, without filing a second one.
   *  The endpoint has accepted a session since it was written; it simply never
   *  had a caller. Without `token` this is the KP door and stamps the operator. */
  async updateRekoReport(
    reportId: string,
    data: ApiRekoReportUpdate,
    options?: { submit?: boolean; token?: string },
  ): Promise<ApiRekoReportResponse> {
    return httpRequest<ApiRekoReportResponse>(
      `/api/reko/${reportId}?submit=${options?.submit ? 'true' : 'false'}`,
      {
        method: 'PATCH',
        body: JSON.stringify(data),
        auth: options?.token ? 'link' : 'session',
        headers: options?.token ? { 'X-Reko-Token': options.token } : undefined,
      },
    )
  }

  /** "Reko meldet: vor Ort" as the KP hears it. Omit `arrivedAt` for "now",
   *  pass a time for a message logged late, pass `null` to clear a mis-hear. */
  async setRekoArrived(incidentId: string, arrivedAt?: string | null): Promise<ApiRekoArrivedState> {
    return httpRequest<ApiRekoArrivedState>(`/api/incidents/${incidentId}/reko-arrived`, {
      method: 'POST',
      body: JSON.stringify(arrivedAt === undefined ? {} : { arrived_at: arrivedAt }),
    })
  }

  async uploadRekoPhoto(
    incidentId: string,
    token: string,
    file: File,
    photoId: string,
    onProgress?: PhotoUploadProgress,
  ): Promise<ApiRekoPhotoUploaded> {
    return uploadPhotoFile<ApiRekoPhotoUploaded>(
      `/api/reko/${incidentId}/photos`,
      file,
      photoId,
      { 'X-Reko-Token': token },
      onProgress,
    )
  }

  /** The board's door onto the same upload – the WhatsApp-photo case. No token:
   *  the session identifies the operator. The photo lands on the Einsatz's one
   *  report (created as a draft when there is none yet). */
  async uploadRekoPhotoAsEditor(incidentId: string, file: File, photoId: string): Promise<ApiRekoPhotoUploaded> {
    return uploadPhotoFile<ApiRekoPhotoUploaded>(`/api/reko/${incidentId}/photos`, file, photoId)
  }

  async deleteRekoPhoto(incidentId: string, token: string, filename: string): Promise<void> {
    await linkRequestVoid(`/api/reko/${incidentId}/photos/${filename}`, {
      method: 'DELETE',
      headers: { 'X-Reko-Token': token },
    })
  }

  /** Board door, see `uploadRekoPhotoAsEditor`. */
  async deleteRekoPhotoAsEditor(incidentId: string, filename: string): Promise<void> {
    await requestVoid(`/api/reko/${incidentId}/photos/${filename}`, { method: 'DELETE' })
  }

  /** The Einsatz's Reko report as a list: empty, or THE one (one per Einsatz since 23.11.2026). */
  async getIncidentRekoReports(incidentId: string): Promise<ApiRekoReportResponse[]> {
    return httpRequest<ApiRekoReportResponse[]>(`/api/reko/incident/${incidentId}/reports`)
  }

  async markRekoArrived(incidentId: string, token: string): Promise<ApiRekoReportResponse> {
    return httpRequest<ApiRekoReportResponse>(
      `/api/reko/${incidentId}/arrived?token=${encodeURIComponent(token)}`,
      {
        method: 'POST',
      }
    )
  }

  /**
   * Get reko summaries for all incidents in an event (bulk load).
   * This eliminates N+1 queries when loading the kanban board.
   */
  async getEventRekoSummaries(eventId: string): Promise<ApiEventRekoSummariesResponse> {
    return httpRequest<ApiEventRekoSummariesResponse>(`/api/reko/event/${eventId}/summaries`)
  }

  async getAvailableRekoPersonnel(incidentId: string): Promise<ApiAvailableRekoPersonnelResponse> {
    return httpRequest<ApiAvailableRekoPersonnelResponse>(
      `/api/reko/incidents/${incidentId}/available-reko`
    )
  }

  /**
   * `also`: in the same server step the person gets the Reko function (`markAsReko`) and is
   * checked in at the Ereignis (`checkIn`) – a refusal leaves neither behind.
   */
  async assignRekoPersonnel(incidentId: string, personnelId: string, also: RekoPickAlso = {}): Promise<ApiAssignment> {
    return httpRequest<ApiAssignment>(
      `/api/reko/incidents/${incidentId}/assign-reko`,
      {
        method: 'POST',
        body: JSON.stringify({
          personnel_id: personnelId,
          ...(also.markAsReko && { mark_as_reko: true }),
          ...(also.checkIn && { check_in: true }),
        }),
      }
    )
  }

  /**
   * Put a Reko person's Rekos (Einsatz ids, all they hold) in order. With `expectedIds` the
   * server applies it only while the person still holds exactly those Rekos, else 409
   * (`ApiError.isConflict`) and nothing changes.
   */
  async reorderRekoAssignments(personnelId: string, eventId: string, orderedIds: string[], expectedIds?: string[]): Promise<void> {
    await requestVoid(`/api/reko/personnel/${personnelId}/order`, {
      method: 'POST',
      body: JSON.stringify({ event_id: eventId, ordered_ids: orderedIds, expected_ids: expectedIds ?? null }),
    })
  }

  /** `assignmentId`: release exactly the row the board shows (404 when it is gone). */
  async unassignRekoPersonnel(incidentId: string, personnelId: string, assignmentId: string): Promise<void> {
    return requestVoid(
      `/api/reko/incidents/${incidentId}/unassign-reko/${personnelId}?assignment_id=${encodeURIComponent(assignmentId)}`,
      {
        method: 'DELETE',
      }
    )
  }

  async transferRekoAssignments(
    fromPersonnelId: string,
    toPersonnelId: string,
    eventId: string,
    also: RekoPickAlso = {},
  ): Promise<ApiRekoTransferResult> {
    const query = new URLSearchParams({
      from_personnel_id: fromPersonnelId,
      to_personnel_id: toPersonnelId,
      event_id: eventId,
      ...(also.markAsReko && { mark_as_reko: 'true' }),
      ...(also.checkIn && { check_in: 'true' }),
    })
    return httpRequest<ApiRekoTransferResult>(
      `/api/reko/transfer-rekos?${query}`,
      {
        method: 'POST',
      }
    )
  }
}
