import { isRecord } from '@/lib/utils/safe-storage'

/**
 * Text typed into a form, kept for this tab: a reload, or a phone that drops the tab in the
 * background, brings it back. sessionStorage, so it never outlives the tab. The caller makes the
 * key so that nobody else reads it (person and Ereignis) and checks each field it takes back.
 *
 *   keepTabDraft(key, JSON.stringify(draft))   // on every edit; null removes it (sent, emptied)
 *   readTabDraft(key)                          // when the form opens
 *
 * A form with plain state fields uses `useTabDraft`.
 */
export function keepTabDraft(key: string, draft: string | null): void {
  try {
    if (draft !== null) sessionStorage.setItem(key, draft)
    else sessionStorage.removeItem(key)
  } catch {
    // storage full or blocked: the open form still holds the text
  }
}

/** What is kept under `key`; null when there is nothing, or nothing readable. */
export function readTabDraft(key: string): Record<string, unknown> | null {
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(key) ?? 'null')
    return isRecord(stored) ? stored : null
  } catch {
    return null
  }
}

/** A kept text field, or '' when it is missing or not a text. */
export const draftText = (value: unknown): string => (typeof value === 'string' ? value : '')

/** A kept coordinate, or null. */
export const draftNumber = (value: unknown): number | null => (typeof value === 'number' ? value : null)

interface Where {
  address: string | null
  lat: number | null
  lng: number | null
}

/**
 * The address to keep while somebody still types in the `LocationInput` (its `onTyping`): the
 * typed text, without the pin of the address taken before. `typed` is null once it is taken.
 */
export function addressAsTyped(taken: Where, typed: string | null): Where {
  if (typed === null || typed.trim() === (taken.address ?? '').trim()) return taken
  return { address: typed, lat: null, lng: null }
}
