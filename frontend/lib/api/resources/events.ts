/**
 * Ereignisse: CRUD, archive, special functions, Restliste, stats and Kennzahlen.
 *
 * One slice of `apiClient` (`lib/api-client.ts` mixes every resource class into
 * the one client object). Methods go through the shared transport in `../http`.
 */

import { request as httpRequest, requestVoid } from '../http'
import type {
  ApiEvent,
  ApiEventCreate,
  ApiEventUpdate,
  ApiTakeableAlarms,
  ApiEventListResponse,
  ApiEventSpecialFunctionCreate,
  ApiEventSpecialFunctionDelete,
  ApiEventSpecialFunctionResponse,
  ApiEventFigures,
  ApiPersonnelActivity,
  ApiEventRestliste,
} from '../types'

/** The most Ereignisse one list request asks for: the server's maximum, the same in every
 *  release since the list had `limit`, so a new frontend never gets a 422 from an old backend. */
const EVENTS_LIMIT = 500

export class EventsApi {
  /** The `EVENTS_LIMIT` most recently active Ereignisse, in one request (the server's default
   *  page is 100). `total` counts all of them: the list says when it shows fewer. */
  async getEvents(includeArchived: boolean = false, options?: { skipToast?: boolean }): Promise<ApiEventListResponse> {
    const params = new URLSearchParams({ limit: String(EVENTS_LIMIT) })
    if (includeArchived) {
      params.append('include_archived', 'true')
    }
    return httpRequest<ApiEventListResponse>(`/api/events/?${params.toString()}`, options)
  }

  async getEvent(eventId: string, options?: { skipToast?: boolean }): Promise<ApiEvent> {
    return httpRequest<ApiEvent>(`/api/events/${eventId}`, options)
  }

  /**
   * The Restliste (§6, V-8): what is still open in this Ereignis.
   *
   * Three counts, each carrying the incidents behind it – the count is only the
   * way in, because nobody clicks twenty-three cards individually.
   */
  async getEventRestliste(eventId: string): Promise<ApiEventRestliste> {
    return httpRequest<ApiEventRestliste>(`/api/events/${eventId}/restliste`)
  }

  async createEvent(data: ApiEventCreate): Promise<ApiEvent> {
    return httpRequest<ApiEvent>('/api/events/', {
      method: 'POST',
      body: JSON.stringify(data),
    })
  }

  async updateEvent(eventId: string, data: ApiEventUpdate): Promise<ApiEvent> {
    return httpRequest<ApiEvent>(`/api/events/${eventId}`, { method: 'PUT', body: JSON.stringify(data) })
  }

  /** The fresh alarms a new Ereignis may take along (`take_alarms` of the create). «Erstellen»
   *  waits for the answer, so it gives up after seconds. */
  async getTakeableAlarms(): Promise<ApiTakeableAlarms[]> {
    return httpRequest<ApiTakeableAlarms[]>('/api/events/takeable-alarms', {
      skipToast: true,
      maxRetries: 1,
      reportsOutage: false,
      signal: AbortSignal.timeout(5_000),
    })
  }

  async archiveEvent(eventId: string, options?: { checkoutAttendees?: boolean; revision?: string }): Promise<ApiEvent> {
    // The archive dialog's «automatisch abmelden»: everyone still checked in
    // gets Abmeldezeit = Ereignisende, server-side in the same request. `revision`
    // is the Restliste the dialog showed: changed since, the server answers 409
    // `event_archive_check_changed` and archives nothing.
    const params = new URLSearchParams()
    if (options?.checkoutAttendees) params.append('checkout_attendees', 'true')
    if (options?.revision) params.append('revision', options.revision)
    const query = params.size ? `?${params.toString()}` : ''
    return httpRequest<ApiEvent>(`/api/events/${eventId}/archive${query}`, {
      method: 'POST',
    })
  }

  async unarchiveEvent(eventId: string): Promise<ApiEvent> {
    return httpRequest<ApiEvent>(`/api/events/${eventId}/unarchive`, {
      method: 'POST',
    })
  }

  async deleteEvent(eventId: string): Promise<void> {
    return requestVoid(`/api/events/${eventId}`, {
      method: 'DELETE',
    })
  }

  // Special Functions (event-scoped)
  async getEventSpecialFunctions(eventId: string): Promise<ApiEventSpecialFunctionResponse[]> {
    return httpRequest<ApiEventSpecialFunctionResponse[]>(`/api/events/${eventId}/special-functions/`)
  }

  async assignSpecialFunction(eventId: string, data: ApiEventSpecialFunctionCreate): Promise<ApiEventSpecialFunctionResponse> {
    return httpRequest<ApiEventSpecialFunctionResponse>(`/api/events/${eventId}/special-functions/`, {
      method: 'POST',
      body: JSON.stringify(data),
    })
  }

  async unassignSpecialFunction(eventId: string, data: ApiEventSpecialFunctionDelete): Promise<void> {
    return requestVoid(`/api/events/${eventId}/special-functions/`, {
      method: 'DELETE',
      body: JSON.stringify(data),
    })
  }

  /** Kennzahlen: Lage counts + Reaktionszeiten per priority (the PDF's stage times). */
  async getEventFigures(eventId: string): Promise<ApiEventFigures> {
    return httpRequest<ApiEventFigures>(`/api/events/${eventId}/figures`)
  }

  /** Time on duty of everybody checked in (the Dienstzeiten overview), longest first. */
  async getEventPersonnelActivity(eventId: string): Promise<ApiPersonnelActivity[]> {
    return httpRequest<ApiPersonnelActivity[]>(`/api/events/${eventId}/personnel-activity`)
  }
}
