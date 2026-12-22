'use client'

import { useEffect, useState, useCallback, useRef } from 'react'
import { useTranslations } from 'next-intl'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { apiClient } from '@/lib/api-client'
import type { ApiDemoOn } from '@/lib/api/types'
import { emitAppEvent } from '@/lib/app-events'
import { cn } from '@/lib/utils'
import { useAuth } from '@/lib/contexts/auth-context'
import { useEvent } from '@/lib/contexts/event-context'
import { useHiddenRelease } from '@/lib/hooks/use-hidden-release'
import { useLastKnown } from '@/lib/hooks/use-last-known'
import { isBoolean } from '@/lib/utils/safe-storage'
import { releaseTab, reloadWhenSeen } from '@/lib/tab-release'
import { Button } from '@/components/ui/button'
import { RootFlag } from '@/components/ui/root-flag'
import { ShellLoader } from '@/components/ui/shell-loader'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { ChevronRight, ExternalLink, MonitorPlay, QrCode, Sparkles, type LucideIcon } from 'lucide-react'

// v2 (04.12.2026): the rewritten welcome greets once more those who closed the old one.
const DEMO_WELCOME_KEY = 'kp-rueck.demo-welcome.v2'
// The demo sleeps when nobody uses it (Railway Serverless, backend/app/demo_activity.py). A
// hidden tab's socket and polls would keep it awake as long as the browser keeps the tab, so
// after this long hidden the tab lets go of the server (lib/tab-release.ts). Back in front it
// loads the page again: the demo may have slept since, and every wake resets it.
const DEMO_HIDDEN_RELEASE_MS = 10 * 60_000


/**
 * The public demo's chrome, on every page of the app shell: the DEMO corner ribbon, the
 * welcome dialog and the reset overlay. Renders nothing off the demo.
 */
export function DemoBanner() {
  const t = useTranslations('common.demoBanner')
  const pathname = usePathname()
  const { isAuthenticated, isEditor, loading: authLoading } = useAuth()
  const hasEvent = useEvent().selectedEvent != null
  const [demoStatus, setDemoStatus] = useState<ApiDemoOn | null>(null)
  const [answered, setAnswered] = useState(false)
  // The heads make room for the ribbon (`demo:pl-…`): from the first frame on a device that
  // has seen this demo before, not once the status is in.
  const showRibbon = useLastKnown('kp-demo', answered ? demoStatus !== null : undefined, isBoolean)
  const [showWelcome, setShowWelcome] = useState(false)
  const [showResetOverlay, setShowResetOverlay] = useState(false)
  const secondsLeftRef = useRef(0)
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const reloadTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const welcomeDismissedRef = useRef(false)

  const fetchStatus = useCallback(async () => {
    const status = await apiClient.getDemoStatus()
    setAnswered(true)
    if (status) {
      setDemoStatus(status)
      secondsLeftRef.current = status.seconds_until_reset
    }
  }, [])

  // The status once at load, whatever the tab's state: a tab that was loaded in the background
  // must still learn that it is a demo, or it would hold its socket for good (`useHiddenRelease`
  // below is off until then). The periodic refresh runs only while the tab is being looked at.
  // A demo tab left open in the background used to poll every 30s indefinitely, which was
  // enough traffic on its own to stop the demo backend and its database from ever going to
  // sleep. On returning to the tab we fetch immediately, so the countdown is never stale.
  useEffect(() => {
    let statusInterval: ReturnType<typeof setInterval> | null = null

    const stop = () => {
      if (statusInterval) clearInterval(statusInterval)
      statusInterval = null
    }
    const start = () => {
      if (statusInterval) return
      statusInterval = setInterval(() => void fetchStatus(), 30000) // every 30s
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void fetchStatus()
        start()
      } else {
        stop()
      }
    }

    void fetchStatus()
    if (document.visibilityState === 'visible') start()
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      stop()
    }
  }, [fetchStatus])

  useHiddenRelease({ enabled: demoStatus !== null, afterMs: DEMO_HIDDEN_RELEASE_MS, release: releaseTab })

  // Client-side countdown. At the reset time the page loads the new demo – where somebody
  // looks at it (`reloadWhenSeen`): a hidden tab lets go instead, and loads the new demo the
  // moment it is in front.
  useEffect(() => {
    if (!demoStatus) return

    intervalRef.current = setInterval(() => {
      if (secondsLeftRef.current <= 1) {
        if (intervalRef.current) clearInterval(intervalRef.current)
        secondsLeftRef.current = 0
        setShowResetOverlay(true)
        reloadTimeoutRef.current = setTimeout(reloadWhenSeen, 5000)
        return
      }
      secondsLeftRef.current -= 1
    }, 1000)

    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current)
      if (reloadTimeoutRef.current) clearTimeout(reloadTimeoutRef.current)
    }
  }, [demoStatus])

  // Greet a Bearbeiter once per browser, on the board the login leads to. Never a Betrachter:
  // nothing opens over the wall, and the dialog's ways in are a Bearbeiter's. Only once the
  // board has an Ereignis: without one it shows the Ereignis choice, and «Links & QR» – the
  // first way in – has nothing to open.
  useEffect(() => {
    if (!demoStatus || authLoading || !isAuthenticated || !isEditor || welcomeDismissedRef.current) return
    if (pathname !== '/' || !hasEvent) return

    try {
      if (localStorage.getItem(DEMO_WELCOME_KEY) !== '1') setShowWelcome(true)
    } catch {
      setShowWelcome(true)
    }
  }, [authLoading, demoStatus, isAuthenticated, isEditor, pathname, hasEvent])

  const closeWelcome = () => {
    welcomeDismissedRef.current = true
    try {
      localStorage.setItem(DEMO_WELCOME_KEY, '1')
    } catch {
      // Storage can be unavailable in private browsing; closing still works for this mount.
    }
    setShowWelcome(false)
  }

  // Don't render if not in demo mode
  if (!showRibbon) return null

  // Reset overlay
  if (showResetOverlay) {
    return (
      <div className="fixed inset-0 z-demo-gate flex items-center justify-center bg-background/90 backdrop-blur-sm">
        <div role="status" className="flex flex-col items-center gap-4 text-center">
          <ShellLoader size="surface" className="text-foreground" />
          <div className="space-y-2">
            <h2 className="text-xl font-semibold text-foreground">{t('resettingTitle')}</h2>
            <p className="text-muted-foreground text-sm">{t('resettingDescription')}</p>
          </div>
        </div>
      </div>
    )
  }

  return (
    <>
      <div
        // site/capture.mjs hides it by this
        data-demo-ribbon
        // until the status is in, the ribbon only keeps its room in the heads
        className={cn(!demoStatus && 'invisible', "pointer-events-none fixed top-[15px] -left-9 z-demo-ribbon w-[132px] -rotate-45 bg-warning py-[3px] text-center text-2xs font-extrabold tracking-[2px] text-warning-foreground shadow-[0_1px_5px_rgba(20,28,40,0.35)]")}
        role="note"
        aria-label={t('ariaLabel')}
      >
        {t('ribbon')}
        <RootFlag name="data-demo" />
      </div>

      {/* Open only where it was asked for: the shell stays mounted, so Back to the login or a
          logout must not carry it along. */}
      <Dialog
        open={showWelcome && isAuthenticated && isEditor && pathname === '/' && hasEvent}
        onOpenChange={(open) => { if (!open) closeWelcome() }}
      >
        {/* The one dialog that leaves the overlay rung: it explains the ribbon above, so it
            has to cover it. Content AND overlay, or the ribbon shows through the scrim. */}
        <DialogContent
          className="z-demo-dialog modal-h-tall overflow-y-auto"
          overlayClassName="z-demo-dialog"
        >
          <DialogHeader className="pr-8">
            <div className="flex items-center gap-3">
              <span className="rounded-full bg-warning px-2.5 py-1 text-2xs font-extrabold tracking-[1.5px] text-warning-foreground">
                {t('ribbon')}
              </span>
              <DialogTitle>{t('welcome.title')}</DialogTitle>
            </div>
            <DialogDescription className="space-y-2 pt-2 text-left leading-relaxed">
              <span className="block">{t('welcome.own')}</span>
              <span className="block">{t('welcome.reset')}</span>
            </DialogDescription>
          </DialogHeader>

          <section className="space-y-1.5">
            <h3 className="text-2xs font-semibold uppercase tracking-wide text-muted-foreground">{t('welcome.tryTitle')}</h3>
            <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
              {/* «Links & QR» is the board's sheet (components/board/use-board-sheets.ts). Not on a
                  phone: there the visitor already holds the phone. */}
              <li className="hidden md:block">
                <WelcomeWay
                  icon={QrCode}
                  title={t('welcome.feldTitle')}
                  hint={t('welcome.feldHint')}
                  onClick={() => {
                    closeWelcome()
                    emitAppEvent('kp:open-links')
                  }}
                />
              </li>
              <li>
                <WelcomeWay icon={Sparkles} title={t('welcome.trainingTitle')} hint={t('welcome.trainingHint')} href="/training" onClick={closeWelcome} />
              </li>
              <li>
                <WelcomeWay icon={MonitorPlay} title={t('welcome.wallTitle')} hint={t('welcome.wallHint')} href="/display" onClick={closeWelcome} />
              </li>
            </ul>
          </section>

          <DialogFooter className="flex-col items-center gap-3 sm:flex-col">
            <Button className="w-full" onClick={closeWelcome}>{t('welcome.cta')}</Button>
            <DemoSiteLink />
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

/** One way in from the welcome: a row with an icon, what to do and how. A link when `href`
 *  is given, else a button. */
function WelcomeWay({
  icon: Icon,
  title,
  hint,
  href,
  onClick,
}: {
  icon: LucideIcon
  title: string
  hint: string
  href?: string
  onClick: () => void
}) {
  const body = (
    <>
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted">
        <Icon className="size-4 text-muted-foreground" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{title}</span>
        <span className="block text-xs text-muted-foreground">{hint}</span>
      </span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
    </>
  )
  const className = 'flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-muted/50'
  return href ? (
    <Link href={href} onClick={onClick} className={className}>
      {body}
    </Link>
  ) : (
    <button type="button" onClick={onClick} className={className}>
      {body}
    </button>
  )
}

/** «kp-rueck.ch – selbst betreiben»: the demo's way back to the site, in the visitor's
 *  language. Under the welcome's button and under the login's language switch. */
export function DemoSiteLink() {
  const t = useTranslations('common.demoBanner')
  return (
    <a
      href={t('siteUrl')}
      className="inline-flex items-center gap-1 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
    >
      {t('site')}
      <ExternalLink className="size-3" />
    </a>
  )
}
