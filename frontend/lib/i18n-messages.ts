// The app's languages, and the page's texts for code outside React (toasts, error
// texts, labels built in helper functions).
//
// This file holds no catalogue and must not import one: about 45 client modules
// import it, so a catalogue here lands in the chunk every page loads. The
// catalogues are server-only (lib/i18n-catalogues.ts). A page arrives with the
// ONE catalogue of its language: the root layout gives it to next-intl's
// provider, and <MessagesOutsideReact> right under that provider hands the same
// object to `setPageLanguage` below while it renders.
//
// So nothing can translate while a module loads – the messages come with the
// first render. Call `translateOutsideReact` inside the function that needs the
// text (lint holds that); for a zod message: `{ error: () => translateOutsideReact(…) }`.
import { createTranslator } from 'next-intl'
import type de from '@/messages/de.json'

export const SUPPORTED_LOCALES = ['de', 'fr', 'it'] as const
export const DEFAULT_LOCALE = 'de'

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number]

/** A complete catalogue: German's shape. Every other language is merged over German on the server. */
export type Messages = typeof de

// Native names, deliberately untranslated – each language names itself.
export const LOCALE_NAMES: Record<SupportedLocale, string> = {
  de: 'Deutsch',
  fr: 'Français',
  it: 'Italiano',
}

export function isSupportedLocale(value: string | undefined): value is SupportedLocale {
  return value !== undefined && (SUPPORTED_LOCALES as readonly string[]).includes(value)
}

export function getActiveLocale(): SupportedLocale {
  if (typeof document !== 'undefined') {
    const match = document.cookie.match(/(?:^|;\s*)NEXT_LOCALE=([a-z-]+)/i)
    if (match && isSupportedLocale(match[1])) return match[1]
  }
  return DEFAULT_LOCALE
}

// Per-device choice, like the theme. Server (i18n/request.ts) and client
// (getActiveLocale) both read this cookie; callers reload after setting it, so
// the page comes back with the new language's messages for React and for
// `translateOutsideReact` alike.
export function setActiveLocale(locale: SupportedLocale) {
  document.cookie = `NEXT_LOCALE=${locale}; path=/; max-age=31536000; SameSite=Lax`
}

/** What the server rendered this page with. */
interface PageLanguage {
  locale: string
  messages: Messages
  /** The languages the picker may offer: `AVAILABLE_LOCALES` of lib/i18n-catalogues.ts. */
  availableLocales: readonly SupportedLocale[]
}

type Translate = (key: string, values?: Record<string, string | number | Date>) => string

let page: PageLanguage | undefined
// Built on the first text after the language changed, then kept: it caches the parsed messages.
let translate: Translate | undefined

/**
 * Gives the code outside React the language this page renders in. <MessagesOutsideReact>
 * calls it while it renders, so the first render and the first effect of everything under it
 * already translate; vitest.setup.ts calls it with German before each test.
 *
 * One value per JS context. In the browser that is the page. On the server it is the process,
 * not the request: a render that resumes after another request's render began reads that
 * request's language. So a text that goes into server-rendered HTML takes `useTranslations`.
 */
export function setPageLanguage(next: PageLanguage): void {
  if (next.messages !== page?.messages || next.locale !== page.locale) translate = undefined
  page = next
}

/** The page's catalogue, for a lookup `translateOutsideReact` cannot do (a whole table of labels). */
export function pageMessages(): Messages | undefined {
  return page?.messages
}

/** The languages the pickers offer: German alone until the page says otherwise. */
export function availableLocales(): readonly SupportedLocale[] {
  return page?.availableLocales ?? [DEFAULT_LOCALE]
}

/**
 * A text of the page's language, for code that runs outside React (toasts in contexts,
 * api-client errors). Before the page has its messages it answers like next-intl does for a
 * missing key: the key path, and an error on the console.
 */
export function translateOutsideReact(
  key: string,
  values?: Record<string, string | number | Date>
): string {
  translate ??= createTranslator({
    locale: page?.locale ?? DEFAULT_LOCALE,
    messages: page?.messages,
  }) as Translate
  return translate(key, values)
}
