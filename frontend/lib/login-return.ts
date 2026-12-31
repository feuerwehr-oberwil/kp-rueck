import type { User } from '@/lib/auth-client'
import { ownPath, withReturnTo } from '@/lib/own-path'
import { homeFor, mayOpen } from '@/lib/role-home'

/**
 * The way back to the page somebody wanted when the session had ended.
 *
 * `ProtectedRoute` sends them to `loginHref(currentPath())`; the login page and the Microsoft
 * callback open `landingAfterLogin(…)` once they are signed in. Microsoft leaves the site in
 * between, so its path waits in this tab (`keepLoginReturn` → `takeLoginReturn`).
 */
const KEY = 'kp-login-return'

/** The page this tab shows, with its search and hash. */
export function currentPath(): string {
  return `${window.location.pathname}${window.location.search}${window.location.hash}`
}

/** The login page, remembering `wanted`. The board is where a login ends anyway. */
export function loginHref(wanted: string | null): string {
  return wanted && wanted !== '/' ? withReturnTo('/login', wanted) : '/login'
}

/** The page the login page was asked to return to, as it stands in the address bar. */
export function wantedPage(): string | null {
  return new URLSearchParams(window.location.search).get('return_to')
}

/** Where `role` goes after a login: the wanted page when it is a page of this site this role may
 *  open, else its home. `wanted` comes from a URL or from storage, so it is checked here. */
export function landingAfterLogin(role: User['role'], phone: boolean, wanted: string | null): string {
  const path = ownPath(wanted)
  if (!path) return homeFor(role, phone)
  const { pathname } = new URL(path, window.location.origin)
  // Signed in already: the login pages lead nowhere.
  if (/^\/(login|auth)(\/|$)/.test(pathname)) return homeFor(role, phone)
  return mayOpen(role, pathname, phone) ? path : homeFor(role, phone)
}

/** Before leaving for Microsoft. `null` clears what an abandoned login left behind. */
export function keepLoginReturn(wanted: string | null): void {
  try {
    if (wanted) sessionStorage.setItem(KEY, wanted)
    else sessionStorage.removeItem(KEY)
  } catch {
    // Storage switched off: the login ends on the role's home.
  }
}

/** Back from Microsoft: the wanted page, once. */
export function takeLoginReturn(): string | null {
  try {
    const wanted = sessionStorage.getItem(KEY)
    sessionStorage.removeItem(KEY)
    return wanted
  } catch {
    return null
  }
}
