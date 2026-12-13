import { NextRequest } from 'next/server'
import { describe, expect, it } from 'vitest'

import { middleware } from './middleware'

/** What a visit gets: the language cookie its own render reads, and the one the browser stores. */
function visit(path: string, cookie?: string) {
  const request = new NextRequest(new URL(path, 'https://demo.example'), { headers: cookie ? { cookie } : {} })
  const response = middleware(request)
  return {
    // How Next hands a changed request header on to the render.
    rendered: response.headers.get('x-middleware-request-cookie'),
    stored: response.cookies.get('NEXT_LOCALE'),
    csp: response.headers.get('Content-Security-Policy'),
  }
}

describe('/login?lang=', () => {
  it('renders this request in the language of the link and stores it', () => {
    const { rendered, stored, csp } = visit('/login?lang=fr')

    expect(rendered).toBe('NEXT_LOCALE=fr')
    expect(stored).toMatchObject({ value: 'fr', path: '/', maxAge: 31536000, sameSite: 'lax' })
    // Readable by the page's own scripts (`getActiveLocale`), like the switcher's cookie.
    expect(stored?.httpOnly).toBeFalsy()
    expect(csp).toContain("default-src 'self'")
  })

  it('wins over the language cookie the browser sent, and keeps the other cookies', () => {
    const { rendered, stored } = visit('/login?lang=fr', 'NEXT_LOCALE=de; access_token=abc')

    expect(rendered).toBe('NEXT_LOCALE=fr; access_token=abc')
    expect(stored?.value).toBe('fr')
  })

  it.each(['/login?lang=it', '/login?lang=xx', '/login', '/settings?lang=fr'])(
    'leaves %s alone: no complete catalogue, no language, or not the login page',
    (path) => {
      const { rendered, stored, csp } = visit(path, 'NEXT_LOCALE=de')

      expect(rendered).toBeNull()
      expect(stored).toBeUndefined()
      expect(csp).toContain("default-src 'self'")
    },
  )
})

describe('a trailing slash on a page', () => {
  // The redirect Next did itself before `skipTrailingSlashRedirect` (kept off for the API proxy).
  it('goes to the page without it, query and all', () => {
    const response = middleware(new NextRequest(new URL('/map/?lang=fr', 'https://demo.example')))
    expect(response.status).toBe(308)
    expect(response.headers.get('location')).toBe('https://demo.example/map?lang=fr')
    expect(middleware(new NextRequest(new URL('/', 'https://demo.example'))).status).toBe(200)
  })
})
