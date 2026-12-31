'use client';

/**
 * Microsoft Entra ID OAuth callback page.
 *
 * Receives the authorization code from Microsoft's redirect,
 * exchanges it via the backend, and redirects to the app.
 *
 * Calls microsoftLogin from auth-client directly (not through AuthContext)
 * to avoid re-renders that could cause the single-use auth code to be
 * redeemed twice. Uses window.location.href for a full page load so
 * AuthProvider picks up the cookie-based session cleanly.
 */

import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { microsoftLogin } from '@/lib/auth-client';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { BootScreen } from '@/components/boot-screen';
import { handOverSnailClock } from '@/lib/snail-clock';
import { useBootGate, useLaunchCoverUp } from '@/lib/boot-cover';
import { AlertTriangle } from 'lucide-react';
import { rememberEvent } from '@/lib/contexts/event-context';
import { eventOfLink } from '@/lib/linked-event';
import { landingAfterLogin, loginHref, takeLoginReturn } from '@/lib/login-return';
import { isMobileViewport } from '@/components/ui/use-mobile';

export default function MicrosoftCallbackPage() {
  const t = useTranslations('login.callback');
  const searchParams = useSearchParams();
  const hasRun = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [backToLogin, setBackToLogin] = useState('/login');

  useEffect(() => {
    if (hasRun.current) return;
    hasRun.current = true;
    // A second try after an error still opens the page they came for.
    const wanted = takeLoginReturn();
    setBackToLogin(loginHref(wanted));

    const code = searchParams.get('code');
    const state = searchParams.get('state');
    const errorParam = searchParams.get('error');
    const errorDescription = searchParams.get('error_description');

    if (errorParam) {
      setError(errorDescription || t('microsoftError', { error: errorParam }));
      return;
    }

    if (!code) {
      setError(t('noAuthCode'));
      return;
    }

    if (!state) {
      setError(t('microsoftLoginFailed'));
      return;
    }

    // Remove credentials from the browser history before redeeming them.
    window.history.replaceState(null, '', window.location.pathname);
    microsoftLogin(code, state)
      .then(async (user) => {
        const path = landingAfterLogin(user.role, isMobileViewport(), wanted);
        const linked = await eventOfLink(path);
        if (linked) rememberEvent(linked.id);
        // The app's own start screen takes over in the next document; it continues this
        // snail instead of driving it in a second time (lib/snail-clock.ts).
        handOverSnailClock();
        window.location.href = path;
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : t('microsoftLoginFailed'));
      });
    // `hasRun` makes this once per page load, so `t` changing identity re-runs nothing.
  }, [searchParams, t]);

  // While the code is being redeemed this is the same start screen as every other one
  // (snail, «KP RÜCK», the phase). «Neu starten» goes back to the login rather than
  // reloading: the single-use code is already gone from the URL, a reload could only fail.
  // On a launch the cover already shows exactly this; it lifts only for the error below.
  useBootGate('callback', !!error, t('processing'));
  const coverUp = useLaunchCoverUp();
  if (!error) return coverUp ? null : <BootScreen phase={t('processing')} restartHref={backToLogin} />;

  return (
    <div className="flex min-h-svh items-center justify-center bg-background p-4">
      <div className="pointer-events-none fixed inset-0 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-primary/[0.03] via-transparent to-transparent" />
      <div className="relative w-full max-w-sm">
        <Card className="border border-border bg-card/80 backdrop-blur-sm overflow-hidden">
          <div className="p-8 text-center">
            <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-xl bg-destructive/10 border border-destructive/20">
              <AlertTriangle className="h-7 w-7 text-destructive" strokeWidth={1.5} />
            </div>
            <div className="mb-1 text-base font-semibold text-foreground">{t('loginFailed')}</div>
            <p className="mb-6 text-sm text-muted-foreground">{error}</p>
            <Button asChild variant="outline" className="w-full">
              <a href={backToLogin}>{t('backToLogin')}</a>
            </Button>
          </div>
        </Card>
      </div>
    </div>
  );
}
