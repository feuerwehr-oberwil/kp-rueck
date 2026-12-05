'use client'

import type { ReactNode } from 'react'
import { useLocale, useMessages } from 'next-intl'
import { setPageLanguage, type Messages, type SupportedLocale } from '@/lib/i18n-messages'

/**
 * Hands the messages of next-intl's provider to the code outside React (`translateOutsideReact`,
 * lib/i18n-messages.ts), so the browser gets its catalogue once – with the page – and no chunk
 * carries one. The root layout puts it right under the provider, around everything else.
 *
 * It sets them WHILE IT RENDERS, not in an effect: effects run children first, so a child's
 * first effect (the session check, a failed read's toast) would translate before this one ran.
 * Setting the same messages again is free, which is all a re-render does.
 */
export function MessagesOutsideReact({
  availableLocales,
  children,
}: {
  /** `AVAILABLE_LOCALES`: the catalogues that decide it stay on the server. */
  availableLocales: readonly SupportedLocale[]
  children: ReactNode
}) {
  setPageLanguage({
    locale: useLocale(),
    // What `loadMessages` built on the server; next-intl types it as any catalogue.
    messages: useMessages() as Messages,
    availableLocales,
  })
  return children
}
