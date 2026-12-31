import { afterEach, describe, expect, it } from 'vitest'

import { keepLoginReturn, landingAfterLogin, loginHref, takeLoginReturn } from '@/lib/login-return'

describe('landingAfterLogin', () => {
  it('opens the wanted page with its search', () => {
    expect(landingAfterLogin('editor', false, '/?highlight=abc&detail=1')).toBe('/?highlight=abc&detail=1')
    expect(landingAfterLogin('admin', false, '/settings?section=users')).toBe('/settings?section=users')
    expect(landingAfterLogin('viewer', true, '/map?highlight=abc')).toBe('/map?highlight=abc')
  })

  it.each([null, '', 'https://example.com/', '//example.com', '/\\example.com', '/a/..//example.com', 'javascript:alert(1)'])(
    'starts at home for %s',
    (wanted) => expect(landingAfterLogin('editor', false, wanted)).toBe('/'),
  )

  it.each(['/login', '/login?return_to=/map', '/auth/callback?code=x'])('does not go back to the login (%s)', (wanted) => {
    expect(landingAfterLogin('editor', false, wanted)).toBe('/')
  })

  it('sends a role home from a page it may not open', () => {
    expect(landingAfterLogin('viewer', true, '/settings')).toBe('/')
    expect(landingAfterLogin('viewer', false, '/map')).toBe('/display/board')
    expect(landingAfterLogin('pending', false, '/map')).toBe('/')
  })
})

describe('the way to Microsoft and back', () => {
  afterEach(() => sessionStorage.clear())

  it('keeps the wanted page for one login, and forgets an abandoned one', () => {
    keepLoginReturn('/map?highlight=abc')
    expect(takeLoginReturn()).toBe('/map?highlight=abc')
    expect(takeLoginReturn()).toBeNull()

    keepLoginReturn('/settings')
    keepLoginReturn(null)
    expect(takeLoginReturn()).toBeNull()
  })
})

it('loginHref names no return path for the board itself', () => {
  expect(loginHref('/')).toBe('/login')
  expect(loginHref('/?highlight=a')).toBe('/login?return_to=%2F%3Fhighlight%3Da')
})
