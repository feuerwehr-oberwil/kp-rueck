import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'

import { renderWithIntl } from '@/test-utils/render-with-intl'

const params = vi.hoisted(() => ({ current: new URLSearchParams() }))
vi.mock('next/navigation', () => ({ useSearchParams: () => params.current }))
const microsoftLogin = vi.hoisted(() => vi.fn())
vi.mock('@/lib/auth-client', () => ({ microsoftLogin }))
const eventOfLink = vi.hoisted(() => vi.fn())
vi.mock('@/lib/linked-event', () => ({ eventOfLink }))

import { keepLoginReturn } from '@/lib/login-return'
import MicrosoftCallbackPage from './page'

describe('MicrosoftCallbackPage', () => {
  const location = window.location
  const left = { href: '' }
  beforeEach(() => {
    vi.clearAllMocks()
    eventOfLink.mockResolvedValue(null)
    left.href = ''
    params.current = new URLSearchParams('code=c&state=s')
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { pathname: '/auth/callback', origin: location.origin, set href(to: string) { left.href = to } },
    })
  })
  afterEach(() => {
    Object.defineProperty(window, 'location', { configurable: true, value: location })
    sessionStorage.clear()
  })

  it.each([
    ['/settings?section=users', '/settings?section=users'],
    ['//example.com', '/'],
    [null, '/'],
  ])('kept %s → opens %s', async (kept, opened) => {
    keepLoginReturn(kept)
    microsoftLogin.mockResolvedValue({ role: 'editor' })
    renderWithIntl(<MicrosoftCallbackPage />)
    await waitFor(() => expect(left.href).toBe(opened))
  })

  it('remembers the Ereignis of the linked Einsatz for the page it opens', async () => {
    keepLoginReturn('/?highlight=a&detail=1')
    eventOfLink.mockResolvedValue({ id: 'event-1' })
    microsoftLogin.mockResolvedValue({ role: 'editor' })
    renderWithIntl(<MicrosoftCallbackPage />)
    await waitFor(() => expect(left.href).toBe('/?highlight=a&detail=1'))
    expect(localStorage.getItem('kp-rueck-selected-event')).toBe('event-1')
    localStorage.clear()
  })

  it('keeps the wanted page for a second try after an error', async () => {
    keepLoginReturn('/map?highlight=a')
    params.current = new URLSearchParams('error=access_denied')
    renderWithIntl(<MicrosoftCallbackPage />)
    expect(await screen.findByRole('link', { name: 'Zurück zur Anmeldung' })).toHaveAttribute(
      'href',
      '/login?return_to=%2Fmap%3Fhighlight%3Da',
    )
  })
})
