import { randomUuid } from '@/lib/utils/validation'

/** After this a send with the same words is meant as a new one. */
const SAME_SEND_MS = 10 * 60_000

/**
 * The `client_request_id` of a form that writes something new. An answer can get lost after the
 * server took the write; a repeat with the same content then carries the same id, and the server
 * answers it with the first result (`backend/app/crud/repeats.py`). Changed content is a new send.
 *
 * One per kind of write, at module level: a sheet that closed and came back keeps the id. Then
 * `sendId.for(payload)` per try, `sendId.done()` once one was answered. The payload says to whom.
 */
export function createSendId() {
  let last: { content: string; id: string; at: number } | null = null
  return {
    for(payload: unknown): string {
      const content = JSON.stringify(payload)
      if (last?.content !== content || Date.now() - last.at > SAME_SEND_MS) {
        last = { content, id: randomUuid(), at: Date.now() }
      }
      return last.id
    },
    done() {
      last = null
    },
  }
}
