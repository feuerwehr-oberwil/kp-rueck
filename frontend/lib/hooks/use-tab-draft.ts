import { useEffect } from 'react'

import { keepTabDraft } from '@/lib/utils/tab-draft'

/**
 * Keeps `draft` under `key` for this tab whenever a field changes, and drops it once the form is
 * `empty` again (sent, or emptied). A null key keeps nothing. The form reads it back itself when
 * it opens (`readTabDraft`), field by field.
 */
export function useTabDraft(key: string | null, draft: object, empty: boolean) {
  const kept = empty ? null : JSON.stringify(draft)
  useEffect(() => {
    if (key) keepTabDraft(key, kept)
  }, [key, kept])
}
