/**
 * Sperrungen on the Lagekarte (`/api/closures/`, block 31 C): list per Ereignis, set,
 * re-word, remove. Writes are editor-only; an archived Ereignis answers 409 `event_archived`.
 *
 * One slice of `apiClient` (`lib/api-client.ts`). Methods go through the shared transport in `../http`.
 */

import { request as httpRequest, requestVoid } from '../http'
import type { ApiClosure, ApiClosureCreate } from '../types'

export class ClosuresApi {
  async getClosures(eventId: string): Promise<ApiClosure[]> {
    return httpRequest<ApiClosure[]>(`/api/closures/?event_id=${encodeURIComponent(eventId)}`)
  }

  async createClosure(data: ApiClosureCreate): Promise<ApiClosure> {
    return httpRequest<ApiClosure>('/api/closures/', { method: 'POST', body: JSON.stringify(data) })
  }

  async updateClosureText(closureId: string, text: string): Promise<ApiClosure> {
    return httpRequest<ApiClosure>(`/api/closures/${closureId}`, { method: 'PATCH', body: JSON.stringify({ text }) })
  }

  async removeClosure(closureId: string): Promise<void> {
    return requestVoid(`/api/closures/${closureId}`, { method: 'DELETE' })
  }
}
