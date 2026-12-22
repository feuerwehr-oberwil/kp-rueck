import { AVAILABLE_LOCALES, loadMessages } from '@/lib/i18n-catalogues'
import { setPageLanguage, type SupportedLocale } from '@/lib/i18n-messages'

/**
 * Puts the page into `locale` for the code outside React, as <MessagesOutsideReact> does in the
 * app. vitest.setup.ts sets German before every test; a test about another language calls this.
 */
export function setTestLanguage(locale: SupportedLocale): void {
  setPageLanguage({ locale, messages: loadMessages(locale), availableLocales: AVAILABLE_LOCALES })
}
