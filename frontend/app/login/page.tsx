'use client';

/**
 * Login page
 * Allows users to authenticate with username and password.
 * If Microsoft Entra ID is configured, shows "Login with Microsoft" as primary option.
 * In demo mode, shows quick-login buttons for demo accounts.
 */

import { useState, useEffect, useRef } from 'react';
import { useEffectEvent } from '@/lib/hooks/use-effect-event';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useAuth } from '@/lib/contexts/auth-context';
import { useEvent, apiEventToEvent } from '@/lib/contexts/event-context';
import { apiClient } from '@/lib/api-client';
import { ApiError } from '@/lib/api/types/common';
import { getMicrosoftAuthConfig, startMicrosoftLogin, type MicrosoftAuthConfig, type User } from '@/lib/auth-client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import { LogIn, Shield, Eye } from 'lucide-react';
import { BrandMark } from '@/components/brand-mark';
import { SERVER_RETRY_MS, ServerUnreachable } from '@/components/server-unreachable';
import { DemoSiteLink } from '@/components/demo-banner';
import {
  LOCALE_NAMES,
  availableLocales,
  getActiveLocale,
  setActiveLocale,
} from '@/lib/i18n-messages';
import { ShellLoader, LoadingStatus } from '@/components/ui/shell-loader';
import { launchCover, useBootGate } from '@/lib/boot-cover';
import { useStationName } from '@/lib/station-name';
import { useLastKnown } from '@/lib/hooks/use-last-known';
import { usePolling } from '@/lib/hooks/use-polling';
import { useSpentSearchParam } from '@/lib/hooks/use-spent-search-param';
import { isRecord } from '@/lib/utils/safe-storage';
import { eventOfLink } from '@/lib/linked-event';
import { keepLoginReturn, landingAfterLogin, wantedPage } from '@/lib/login-return';
import { homeFor } from '@/lib/role-home';
import { isMobileViewport } from '@/components/ui/use-mobile';

/** The ways in this device was last offered: they decide the height of the card. */
interface LoginOptions {
  demo: boolean;
  microsoft: boolean;
}

const isLoginOptions = (value: unknown): value is LoginOptions =>
  isRecord(value) && typeof value.demo === 'boolean' && typeof value.microsoft === 'boolean';

export default function LoginPage() {
  const t = useTranslations('login.page');
  const tLoading = useTranslations('common');
  const stationName = useStationName();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  // Which way in is running. The busy button shows the shell trail and «Wird angemeldet …»;
  // the others are disabled. This replaced a progress bar above the card that crept up by
  // Math.random() to 85 % – a number that measured nothing (the request has no progress).
  const [pending, setPending] = useState<'form' | 'editor' | 'viewer' | 'microsoft' | null>(null);
  const loading = pending !== null;
  const [isDemo, setIsDemo] = useState<boolean | null>(null);
  const [msConfig, setMsConfig] = useState<MicrosoftAuthConfig | null>(null);
  const [configLoading, setConfigLoading] = useState(true);
  // Until the options are known the card already has the size of the ones it will show, with the
  // loader in their place: the last visit's, or the plain password form on a first one.
  const options = useLastKnown(
    'kp-login-options',
    configLoading ? undefined : { demo: isDemo ?? false, microsoft: msConfig !== null },
    isLoginOptions,
  ) ?? { demo: false, microsoft: false };
  // On a launch onto /login the boot cover stays up until the sign-in options are known, so
  // the form appears complete instead of behind a loader of its own.
  useBootGate('login', !configLoading);
  // The locale lives in a cookie the server never sees on this route, so the
  // switcher can only be rendered after mount – otherwise the server marks DE
  // active and the client disagrees.
  const [mounted, setMounted] = useState(false);
  const { login, logout, user, loading: authLoading, sessionUnknown, recheckSession } = useAuth();
  const { setSelectedEvent } = useEvent();
  const router = useRouter();

  /** Where a login goes: the page they came for (lib/login-return.ts), its Ereignis chosen. */
  const landing = async (role: User['role']) => {
    const path = landingAfterLogin(role, isMobileViewport(), wantedPage());
    const linked = await eventOfLink(path);
    if (linked) setSelectedEvent(apiEventToEvent(linked));
    return path;
  };

  useEffect(() => setMounted(true), []);

  // A link from the site names the language (`/login?lang=fr`, middleware.ts). It has done its
  // work once this page runs; left on the URL, the language switcher's reload would be
  // answered in the link's language again.
  useSpentSearchParam('lang');

  // Decided once, the first time the session probe settles – after that this page belongs to
  // whoever is typing in it.
  const sessionAnswered = useRef(false);
  const openForSession = useEffectEvent(async (role: User['role']) => router.replace(await landing(role)));
  useEffect(() => {
    if (authLoading || sessionUnknown || sessionAnswered.current) return;
    sessionAnswered.current = true;
    // There was already a session when this page opened: on the station machine that is the
    // silent passwordless local login having answered (lib/auth-client.localLogin), anywhere
    // else it is a bookmark opened with a live session. A password form would be wrong in
    // both cases. `replace`, not `push`: /login must not sit in the back history of a board
    // nobody asked to leave.
    if (!user) return;
    launchCover.arm(window.location.pathname);
    void openForSession(user.role);
  }, [authLoading, sessionUnknown, user, router]);
  usePolling(recheckSession, { intervalMs: SERVER_RETRY_MS, enabled: sessionUnknown, immediate: false, pauseWhenHidden: false });

  // Both reads below run again once a server that gave no answer is back.
  useEffect(() => {
    if (sessionUnknown) return;
    // An unclaimed board has no accounts to log into — the first visit belongs
    // to the setup wizard. Checked only when this page mounts (not on every app
    // boot), and failing open: an unreachable backend keeps this a login page.
    void apiClient.getSetupStatus().then((status) => {
      if (status && !status.claimed) {
        router.replace('/setup');
      }
    });
  }, [router, sessionUnknown]);

  useEffect(() => {
    if (sessionUnknown) return;
    // The first read goes out beside the session check; its late failure must not overrule this one.
    let current = true;
    void Promise.all([
      apiClient.getDemoStatus(),
      getMicrosoftAuthConfig().catch(() => null),
    ]).then(([status, microsoft]) => {
      if (!current) return;
      setIsDemo(status?.demo ?? false);
      setMsConfig(microsoft);
      setConfigLoading(false);
    });
    return () => {
      current = false;
    };
  }, [sessionUnknown]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    // A refusal stays until the next answer: taken away on the press, the form jumped up and
    // back down with the second one.
    setPending('form');

    try {
      const loggedInUser = await login(username, password);
      // Signed in: what follows is a launch — the snail covers until the workspace is usable.
      launchCover.arm(window.location.pathname);
      router.push(await landing(loggedInUser.role));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('loginFailed'));
    } finally {
      setPending(null);
    }
  };

  const handleDemoLogin = async (role: 'editor' | 'viewer') => {
    setPending(role);
    const demoUsername = role === 'editor' ? 'demo-editor' : 'demo-viewer';

    try {
      await login(demoUsername, 'demo123');

      // Every demo visitor — editor and viewer — gets their own sandbox event
      // so simultaneous visitors don't share a board and nobody lands on a
      // generic base event. Best-effort: any other failure falls back to the
      // normal post-login flow.
      try {
        const sandbox = await apiClient.createDemoSandbox();
        const apiEvent = await apiClient.getEvent(sandbox.event_id, { skipToast: true });
        setSelectedEvent(apiEventToEvent(apiEvent));
      } catch (sandboxErr) {
        // The demo is full: no Demo-Lage, so the board would be empty. The visitor stays
        // here and reads why – signed out again, so a reload does not land there either.
        if (sandboxErr instanceof ApiError && sandboxErr.code === 'demo_full') {
          await logout().catch(() => undefined);
          throw sandboxErr;
        }
        console.warn('Demo-Sandbox konnte nicht erstellt werden:', sandboxErr);
      }

      // Only now: the cover waits for the workspace the app moves on to.
      launchCover.arm(window.location.pathname);
      // A demo visitor starts in the Lage just made for them, whatever link they came by.
      router.push(homeFor(role, isMobileViewport()));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('demoLoginFailed'));
    } finally {
      setPending(null);
    }
  };

  const handleMicrosoftLogin = async () => {
    if (!msConfig) return;
    setPending('microsoft');
    try {
      const authorize = await startMicrosoftLogin();
      keepLoginReturn(wantedPage());
      window.location.href = authorize;
    } catch (err) {
      setError(err instanceof Error ? err.message : t('loginFailed'));
      setPending(null);
    }
  };

  if (sessionUnknown) return <ServerUnreachable />;

  return (
    <div className="flex min-h-svh items-center justify-center bg-background p-4 [@media(max-height:420px)]:py-1">
      {/* Subtle background pattern */}
      <div className="pointer-events-none fixed inset-0 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-primary/[0.03] via-transparent to-transparent" />

      <div className="relative w-full max-w-sm">
        <Card className="border border-border bg-card/80 backdrop-blur-sm overflow-hidden">
          <div className="p-8 [@media(max-height:600px)]:p-5 [@media(max-height:420px)]:py-3">
            {/* Header */}
            <div className="mb-8 text-center [@media(max-height:600px)]:mb-4 [@media(max-height:420px)]:mb-3 [@media(max-height:420px)]:flex [@media(max-height:420px)]:flex-wrap [@media(max-height:420px)]:items-center [@media(max-height:420px)]:justify-center [@media(max-height:420px)]:gap-x-3">
              <BrandMark className="mx-auto mb-4 [@media(max-height:420px)]:mx-0 [@media(max-height:420px)]:mb-0 [@media(max-height:420px)]:size-9" />
              <h1 className="text-2xl font-bold tracking-tight text-foreground">
                KP Rück
              </h1>
              {/* Which station this board is, when the device knows it (XAPP-15 B, like the
                  boot screen) – not a product slogan. */}
              {stationName && (
                <p className="mt-1.5 min-w-0 wrap-anywhere text-sm text-muted-foreground">{stationName}</p>
              )}
              {options.demo && (
                <span className={cn('mt-2 inline-block rounded-full bg-warning/10 px-3 py-1 text-xs font-semibold text-warning-foreground border border-warning/30', configLoading && 'invisible')}>
                  {t('demoBadge')}
                </span>
              )}
            </div>

            {/* Error */}
            {error && (
              <div className="mb-6 rounded-lg border border-destructive/30 bg-destructive/5 p-3">
                <p className="text-sm text-destructive">{error}</p>
              </div>
            )}

            {/* Keyed by the answer, so the field takes the focus when it becomes one to type in. */}
            <div className="relative" key={configLoading ? 'loading' : 'ready'}>
              {configLoading && (
                <div className="absolute inset-0 flex items-center justify-center">
                  <LoadingStatus className="text-sm">{tLoading('loading')}</LoadingStatus>
                </div>
              )}
              <div className={cn(configLoading && 'invisible')} aria-hidden={configLoading || undefined}>
                {/* Demo mode */}
                {options.demo && (
                  <div className="space-y-3">
                    <Button
                      className="w-full"
                      onClick={() => void handleDemoLogin('editor')}
                      disabled={loading}
                    >
                      {pending === 'editor' ? (
                        <ShellLoader className="size-4" />
                      ) : (
                        <Shield className="size-4" />
                      )}
                      {pending === 'editor' ? t('loggingIn') : t('loginAsEditor')}
                    </Button>
                    <Button
                      className="w-full"
                      variant="outline"
                      onClick={() => void handleDemoLogin('viewer')}
                      disabled={loading}
                    >
                      {pending === 'viewer' ? (
                        <ShellLoader className="size-4" />
                      ) : (
                        <Eye className="size-4" />
                      )}
                      {pending === 'viewer' ? t('loggingIn') : t('loginAsViewer')}
                    </Button>
                    {/* What the two roles get (`homeFor`): a Betrachter lands on the wall, on a
                        phone on the phone board, read-only. */}
                    <p className="pt-1 text-center text-xs text-muted-foreground">
                      <span className="hidden md:inline">{t('demoRoles')}</span>
                      <span className="md:hidden">{t('demoRolesPhone')}</span>
                    </p>
                  </div>
                )}

                {/* Normal mode */}
                {!options.demo && (
                  <div className="space-y-6">
                    {/* Microsoft Login */}
                    {options.microsoft && (
                      <Button
                        className="w-full"
                        onClick={() => void handleMicrosoftLogin()}
                        disabled={loading}
                      >
                        {pending === 'microsoft' ? (
                          <ShellLoader className="size-4" />
                        ) : (
                          <svg className="size-4" viewBox="0 0 21 21" fill="none" xmlns="http://www.w3.org/2000/svg">
                            <rect x="1" y="1" width="9" height="9" fill="#F25022"/>
                            <rect x="11" y="1" width="9" height="9" fill="#7FBA00"/>
                            <rect x="1" y="11" width="9" height="9" fill="#00A4EF"/>
                            <rect x="11" y="11" width="9" height="9" fill="#FFB900"/>
                          </svg>
                        )}
                        {pending === 'microsoft' ? t('loggingIn') : t('loginWithMicrosoft')}
                      </Button>
                    )}

                    {/* Both ways in, always both visible. The password form used to hide
                        behind a «Mit Passwort anmelden» link, which cost a click on every
                        single login for the accounts that have no Entra ID — the Magazin
                        display, the shared editor account, anyone during an outage of the
                        identity provider. A login screen is not the place to save two rows
                        of height at the cost of a step. */}
                    <form onSubmit={(e) => void handleSubmit(e)} className="space-y-5 [@media(max-height:420px)]:space-y-3">
                        {options.microsoft && (
                          <div className="relative">
                            <div className="absolute inset-0 flex items-center">
                              <span className="w-full border-t" />
                            </div>
                            <div className="relative flex justify-center text-xs uppercase">
                              <span className="bg-card px-2 text-muted-foreground">{t('or')}</span>
                            </div>
                          </div>
                        )}

                        <div className="space-y-4">
                          <div className="space-y-2">
                            <Label htmlFor="username" className="text-sm font-semibold text-muted-foreground">
                              {t('usernameLabel')}
                            </Label>
                            <Input
                              id="username"
                              type="text"
                              placeholder={t('usernamePlaceholder')}
                              value={username}
                              onChange={(e) => setUsername(e.target.value)}
                              required
                              autoComplete="username"
                              autoFocus={!options.microsoft}
                              disabled={loading}
                            />
                          </div>

                          <div className="space-y-2">
                            <Label htmlFor="password" className="text-sm font-semibold text-muted-foreground">
                              {t('passwordLabel')}
                            </Label>
                            <Input
                              id="password"
                              type="password"
                              placeholder={t('passwordPlaceholder')}
                              value={password}
                              onChange={(e) => setPassword(e.target.value)}
                              required
                              autoComplete="current-password"
                              disabled={loading}
                            />
                          </div>
                        </div>

                        <Button
                          type="submit"
                          className="w-full"
                          variant={options.microsoft ? 'outline' : 'default'}
                          disabled={loading}
                        >
                          {pending === 'form' ? (
                            <ShellLoader className="size-4" />
                          ) : (
                            <LogIn className="size-4" />
                          )}
                          {pending === 'form' ? t('loggingIn') : t('submit')}
                        </Button>
                      </form>
                  </div>
                )}
              </div>
            </div>
          </div>
        </Card>

        {/* Language switcher. It belongs BEFORE the login, not only in Settings:
            a reader from the Romandie meets this page first, and a picker that
            sits behind a login they cannot read is no picker at all. Same rule
            as Settings – it appears only once a second locale is complete. */}
        {mounted && availableLocales().length > 1 && (
          <div className="mt-6 flex items-center justify-center gap-1">
            {availableLocales().map((locale) => {
              const active = locale === getActiveLocale();
              return (
                <button
                  key={locale}
                  type="button"
                  lang={locale}
                  aria-current={active ? 'true' : undefined}
                  onClick={() => {
                    if (active) return;
                    setActiveLocale(locale);
                    // Full reload, like Settings: the page comes back with the new
                    // language's messages, for React and for the text outside React.
                    window.location.reload();
                  }}
                  className={cn(
                    'rounded-md px-3 py-2 text-xs font-medium uppercase tracking-wider transition-colors',
                    active
                      ? 'text-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  {LOCALE_NAMES[locale]}
                </button>
              );
            })}
          </div>
        )}

        {options.demo && (
          <div className={cn('mt-2 flex justify-center', configLoading && 'invisible')}>
            <DemoSiteLink />
          </div>
        )}

      </div>
    </div>
  );
}
