import { keepTabDraft, readTabDraft } from '@/lib/utils/tab-draft'
import { isRecord } from '@/lib/utils/safe-storage'
import { randomUuid } from '@/lib/utils/validation'

/** After this a send with the same words is meant as a new one. */
const SAME_SEND_MS = 10 * 60_000

/** What went out and was not answered yet: content → its id. */
type Unanswered = Record<string, { id: string; at: number }>

/**
 * The `client_request_id` of a form that writes something new. An answer can get lost after the
 * server took the write; a repeat with the same content then carries the same id, and the server
 * answers it with the first result (`backend/app/crud/repeats.py`). Changed content is a new send.
 *
 * One per `kind` of write, at module level. Then `sendId.for(payload)` per try and
 * `sendId.done(id)` once that one was answered. The payload says to whom. Other sends in between
 * change nothing, and like the form's draft an open send survives a reload of the tab.
 */
export function createSendId(kind: string) {
  const key = `kp-unanswered:${kind}`
  let open: Unanswered | null = null

  const load = (): Unanswered => {
    const live: Unanswered = {}
    for (const [content, sent] of Object.entries(open ?? readTabDraft(key) ?? {})) {
      if (!isRecord(sent) || typeof sent.id !== 'string' || typeof sent.at !== 'number') continue
      if (Date.now() - sent.at <= SAME_SEND_MS) live[content] = { id: sent.id, at: sent.at }
    }
    return live
  }
  const keep = (next: Unanswered) => {
    open = next
    keepTabDraft(key, Object.keys(next).length > 0 ? JSON.stringify(next) : null)
  }

  return {
    for(payload: unknown): string {
      const content = JSON.stringify(payload)
      const sent = load()
      const { id } = (sent[content] ??= { id: randomUuid(), at: Date.now() })
      keep(sent)
      return id
    },
    done(id: string) {
      keep(Object.fromEntries(Object.entries(load()).filter(([, sent]) => sent.id !== id)))
    },
  }
}
