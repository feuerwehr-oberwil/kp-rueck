/**
 * The language a link carries into the app: `/login?lang=fr`, the site's way in for a visitor
 * who reads French. `middleware.ts` reads it, so this file imports nothing – the catalogues
 * behind `lib/i18n-messages.ts` do not belong in the Edge bundle.
 */

/** The cookie the server (`i18n/request.ts`) and the client (`lib/i18n-messages.ts`) read. */
export const LOCALE_COOKIE = 'NEXT_LOCALE'

/**
 * The languages with a complete catalogue: what the language picker offers
 * (`AVAILABLE_LOCALES` – `lib/link-locale.test.ts` holds the two lists equal).
 */
export const COMPLETE_LOCALES = ['de', 'fr'] as const

/** The language a link's `lang` asks for, when its catalogue is complete. */
export function linkLocale(lang: string | null): (typeof COMPLETE_LOCALES)[number] | null {
  return COMPLETE_LOCALES.find((locale) => locale === lang) ?? null
}
