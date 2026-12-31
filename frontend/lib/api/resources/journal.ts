/**
 * Verlauf, KP→Trupp field messages and field requests.
 *
 * One slice of `apiClient` (`lib/api-client.ts` mixes every resource class into
 * the one client object). Methods go through the shared transport in `../http`.
 */

import { request as httpRequest } from '../http'
import type { In } from '../wire'
import type {
  ApiJournalEntry,
  ApiJournalPage,
  ApiKpFieldMessage,
  ApiFieldRequest,
  ApiFieldRequestStatus,
} from '../types'

export class JournalApi {
  /** The Ereignis' Verlauf; `sinceSeq` = the `latest_seq` last seen (0 = all). */
  async getJournal(eventId: string, sinceSeq = 0): Promise<ApiJournalPage> {
    return httpRequest<ApiJournalPage>(`/api/events/${eventId}/journal?since_seq=${sinceSeq}`)
  }

  /** The Pendenzen nobody has ticked off, soonest due first, in their newest wording. */
  async getOpenPendenzen(eventId: string): Promise<ApiJournalEntry[]> {
    return httpRequest<ApiJournalEntry[]>(`/api/events/${eventId}/journal/pendenzen`)
  }

  /** A manual Verlauf line. `clientId` makes a retry after a lost answer harmless; `due_at`
   *  makes it a Pendenz. */
  async appendJournal(eventId: string, body: In<'JournalEntryCreate'>): Promise<ApiJournalEntry> {
    return httpRequest<ApiJournalEntry>(`/api/events/${eventId}/journal`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
  }

  /** Correct a manual line — appended, the original stays. */
  async correctJournal(
    eventId: string,
    entryId: string,
    body: { client_id: string; text: string },
  ): Promise<ApiJournalEntry> {
    return httpRequest<ApiJournalEntry>(`/api/events/${eventId}/journal/${entryId}/corrections`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
  }

  /** «Erledigt» on a Pendenz – a new row; a second tick answers with the first one's row. */
  async tickOffPendenz(eventId: string, entryId: string, clientId: string): Promise<ApiJournalEntry> {
    return httpRequest<ApiJournalEntry>(`/api/events/${eventId}/journal/${entryId}/done`, {
      method: 'POST',
      body: JSON.stringify({ client_id: clientId } satisfies In<'JournalDoneCreate'>),
    })
  }

  /** «Meldung an den Trupp» — the KP's half of the field message loop (§P3.2). */
  async sendKpFieldMessage(incidentId: string, message: string, clientRequestId: string): Promise<ApiKpFieldMessage> {
    return httpRequest<ApiKpFieldMessage>(`/api/incidents/${incidentId}/field-messages`, {
      method: 'POST',
      body: JSON.stringify({ message, client_request_id: clientRequestId }),
    })
  }

  /** Every request the field made of this Schadenplatz, any state (R13). */
  async getFieldRequests(incidentId: string): Promise<ApiFieldRequest[]> {
    return httpRequest<ApiFieldRequest[]>(`/api/incidents/${incidentId}/field-requests`)
  }

  /** Work a request: offen → in Arbeit → erledigt, or back to offen. */
  async setFieldRequestStatus(
    incidentId: string,
    requestId: string,
    status: ApiFieldRequestStatus,
    /** The state the operator's screen showed — a request another board moved
     *  on meanwhile answers 409 instead of being overwritten. */
    expectedStatus?: ApiFieldRequestStatus,
  ): Promise<ApiFieldRequest> {
    return httpRequest<ApiFieldRequest>(`/api/incidents/${incidentId}/field-requests/${requestId}`, {
      method: 'PATCH',
      body: JSON.stringify({ status, expected_status: expectedStatus }),
    })
  }
}
