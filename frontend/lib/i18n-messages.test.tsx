import { useEffect } from 'react'
import { render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { AVAILABLE_LOCALES, loadMessages } from './i18n-catalogues'
import type { SupportedLocale } from './i18n-messages'

// The text outside React has no catalogue of its own: it gets the messages of next-intl's
// provider from <MessagesOutsideReact>. These tests hold the two things that can break: the
// moment (a child's first render and first effect already translate) and the language (it
// follows the provider's).
const de = loadMessages('de')
const fr = loadMessages('fr')

// A page that has not rendered yet: fresh copies of the module and of the component that feeds
// it (vitest.setup.ts gave German to the copy every other test uses).
async function freshPage() {
  vi.resetModules()
  const { NextIntlClientProvider } = await import('next-intl')
  const { MessagesOutsideReact } = await import('@/components/messages-outside-react')
  const page = await import('./i18n-messages')

  /** What a component under the provider gets outside React: while it renders, then in its effect. */
  const seen: string[] = []
  function Child() {
    seen.push(`render: ${page.translateOutsideReact('common.loading')}`)
    useEffect(() => {
      seen.push(`effect: ${page.translateOutsideReact('common.loading')}`)
    }, [])
    return null
  }
  const app = (locale: SupportedLocale) => (
    <NextIntlClientProvider locale={locale} messages={loadMessages(locale)}>
      <MessagesOutsideReact availableLocales={AVAILABLE_LOCALES}>
        <Child />
      </MessagesOutsideReact>
    </NextIntlClientProvider>
  )
  return { ...page, seen, app }
}

describe('text outside React', () => {
  it('before the page has rendered: the key path and a console error, like a missing key – no throw', async () => {
    const page = await freshPage()
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})

    expect(page.translateOutsideReact('common.loading')).toBe('common.loading')
    expect(logged).toHaveBeenCalled()
    expect(page.pageMessages()).toBeUndefined()
    // The pickers stay hidden: German is the only language they know of.
    expect(page.availableLocales()).toEqual(['de'])
  })

  // After a reload – also the one a language switch makes – the page comes back with its
  // messages, and nothing under the provider may translate before they are set.
  it.each(['de', 'fr'] as const)('a %s page translates in its first render and its first effect', async (locale) => {
    const page = await freshPage()
    const { loading } = loadMessages(locale).common

    render(page.app(locale))

    // An effect of the feeding component would come too late: effects run children first.
    expect(page.seen).toEqual([`render: ${loading}`, `effect: ${loading}`])
    expect(page.pageMessages()).toEqual(loadMessages(locale))
    expect(page.availableLocales()).toEqual(AVAILABLE_LOCALES)
  })

  it('follows the provider when its language changes without a reload', async () => {
    const page = await freshPage()
    const { rerender } = render(page.app('de'))
    expect(page.translateOutsideReact('common.loading')).toBe(de.common.loading)

    rerender(page.app('fr'))

    expect(page.seen.at(-1)).toBe(`render: ${fr.common.loading}`)
    expect(page.translateOutsideReact('common.loading')).toBe(fr.common.loading)
  })
})
