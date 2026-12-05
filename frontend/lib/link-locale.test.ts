import { describe, expect, it } from 'vitest'

import { AVAILABLE_LOCALES } from './i18n-catalogues'
import { COMPLETE_LOCALES, linkLocale } from './link-locale'

describe('the language a link may ask for', () => {
  it('is every language the picker offers, and no other', () => {
    // The middleware cannot import the catalogues, so the list is written out. When a
    // catalogue becomes complete (or stops being it), add or remove it in link-locale.ts.
    expect([...COMPLETE_LOCALES]).toEqual(AVAILABLE_LOCALES)
  })

  it('ignores a language without a complete catalogue, and anything else', () => {
    expect(linkLocale('fr')).toBe('fr')
    expect(linkLocale('it')).toBeNull()
    expect(linkLocale('FR')).toBeNull()
    expect(linkLocale(null)).toBeNull()
  })
})
