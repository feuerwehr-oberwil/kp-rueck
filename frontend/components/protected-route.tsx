'use client';

/**
 * Protected route wrapper
 * Redirects to login if user is not authenticated; the login then opens the page they wanted
 * (`lib/login-return.ts`), unless they signed out themselves
 *
 * **This redirect is the role gate for the whole interactive app** (`lib/role-home.ts`). A
 * `viewer` on a phone may open the phone shell – the board, the Lagekarte, «Alle Ereignisse»
 * (owner pick 4A, phone sweep 24.11.2026) – and is sent to the phone board from every other
 * page. A viewer on anything wider never reaches the interactive app: it is sent to
 * `/display/board`, the read-only wall view the shared/kiosk viewer account exists for
 * (`backend/app/seeds/boot.py`). The gate follows the viewport: a phone turned past `md` goes to
 * the wall board. An account that no administrator allowed yet (`pending`) gets `AccountPending`
 * instead of any page.
 *
 * Two consequences worth knowing before changing anything here:
 *
 * 1. On the desk, the ~69 `isEditor` checks in `app/page.tsx`, `app/map/page.tsx` and
 *    `app/settings/page.tsx` are **constant-true** – their false branch never runs there.
 *    On the phone they are live: the phone shell's write controls are gated on `isEditor`,
 *    and `tests/e2e/07-viewer-role/phone-shell.spec.ts` holds that no viewer reaches one and
 *    that no write request leaves a phone viewer's session.
 * 2. This is a convenience and UX guard, **not** the security boundary. The boundary is
 *    the backend: mutations require `CurrentEditor` and the admin surfaces require
 *    `CurrentAdmin`, so bypassing this redirect exposes no data — `GET /api/users` and
 *    `GET /api/audit` both refuse a viewer. Verified 2026-07-30.
 *
 * Before opening another page to a viewer, gate its writes on `isEditor` and extend that spec.
 */

import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useAuth } from '@/lib/contexts/auth-context';
import { checkBackendHealth } from '@/lib/auth-client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AccountPending } from '@/components/lazy-surfaces';
import { BootScreen } from '@/components/boot-screen';
import { SERVER_RETRY_MS, ServerUnreachable } from '@/components/server-unreachable';
import { useBootGate, useLaunchCoverUp } from '@/lib/boot-cover';
import { usePolling } from '@/lib/hooks/use-polling';
import { currentPath, loginHref } from '@/lib/login-return';
import { homeFor, mayOpen } from '@/lib/role-home';
import { isMobileViewport, useIsMobile } from '@/components/ui/use-mobile';

export function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const t = useTranslations('login.protectedRoute');
  const { user, loading, sessionUnknown, signedOut, recheckSession } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  // Render: may this user see this page? The redirect below asks the viewport itself –
  // the hydrating render answers «desktop» (`useIsMobile`), which must not bounce a phone.
  const isMobile = useIsMobile();
  const isPending = user?.role === 'pending';
  const mayEnter = !!user && mayOpen(user.role, pathname, isMobile);
  const [backendAvailable, setBackendAvailable] = useState(true);
  const [checkingBackend, setCheckingBackend] = useState(false);
  const coverUp = useLaunchCoverUp();
  // The address this page was opened with. The page's own effects run before the session has
  // answered and take spent parameters (`?highlight=`) off it.
  const [openedAt] = useState(() => (typeof window === 'undefined' ? null : currentPath()));
  const hadUser = useRef(false);
  if (user) hadUser.current = true;
  const toLogin = useCallback(() => {
    if (signedOut) router.push('/login');
    else router.push(loginHref(hadUser.current ? currentPath() : openedAt));
  }, [router, signedOut, openedAt]);

  useEffect(() => {
    let current = true;
    if (!loading && !user) {
      if (sessionUnknown) return; // no answer yet: the unreachable screen below asks again
      setCheckingBackend(true);
      void checkBackendHealth().then((isHealthy) => {
        setBackendAvailable(isHealthy);
        setCheckingBackend(false);

        if (isHealthy && current) toLogin();
      });
    } else if (!loading && user && user.role !== 'pending') {
      const phone = isMobileViewport();
      // A viewer off its pages: the phone board on a phone, the wall board anywhere wider
      if (!mayOpen(user.role, pathname, phone)) router.replace(homeFor(user.role, phone));
    }
    // `isMobile`: a phone turned past `md` (or a window widened) is asked again
    return () => {
      current = false; // signed out, or left, while the check ran
    };
  }, [user, loading, sessionUnknown, toLogin, router, pathname, isMobile]);

  const unreachable = !loading && !checkingBackend && !user && (sessionUnknown || !backendAvailable);
  const retry = useCallback(async () => {
    const found = await recheckSession();
    if (found === undefined) return;
    setBackendAvailable(true);
    // After `sessionUnknown` the effect above goes to the login form.
    if (found === null && !sessionUnknown) toLogin();
  }, [recheckSession, sessionUnknown, toLogin]);
  usePolling(retry, { intervalMs: SERVER_RETRY_MS, enabled: unreachable, immediate: false, pauseWhenHidden: false });

  // The launch cover (components/boot-cover.tsx) waits for the session before anything else:
  // decided means signed in on a page this role may open, or the server-unreachable screen.
  // Signed out and bounced viewers are on their way to another route, which lifts the cover.
  useBootGate(
    'session',
    !loading && !checkingBackend && (user ? mayEnter || isPending : unreachable),
    loading ? t('preparingLogin') : t('checkingServer'),
    0,
  );

  if (loading || checkingBackend) {
    // On a launch the cover already shows the snail and this phase, over everything.
    if (coverUp) return null;
    return (
      <BootScreen phase={loading ? t('preparingLogin') : t('checkingServer')} />
    );
  }

  // No answer from the server: say so, never a login form that cannot work
  if (unreachable) {
    return <ServerUnreachable />;
  }

  if (isPending) return <AccountPending />;

  // Signed out, or a viewer on its way home — don't flash the page it may not open
  if (!mayEnter) return null;

  return <>{children}</>;
}
