'use client'

import { useEffect, useState, useCallback, useRef } from 'react'
import { useTranslations } from 'next-intl'
import { usePathname } from 'next/navigation'
import { apiClient } from '@/lib/api-client'
import type { ApiDemoOn } from '@/lib/api/types'
import { useAuth } from '@/lib/contexts/auth-context'
import { useHiddenRelease } from '@/lib/hooks/use-hidden-release'
import { releaseTab } from '@/lib/tab-release'
import { Button } from '@/components/ui/button'
import { ShellLoader } from '@/components/ui/shell-loader'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Check, Info, Users } from 'lucide-react'

const DEMO_WELCOME_KEY = 'kp-rueck.demo-welcome.v1'
const WELCOME_EXCLUDED_ROUTES = ['/login', '/auth', '/reko', '/alarm', '/check-in', '/feld']
// The demo sleeps when nobody uses it (Railway Serverless, backend/app/demo_activity.py). A
// hidden tab's socket and polls would keep it awake as long as the browser keeps the tab, so
// after this long hidden the tab lets go of the server (lib/tab-release.ts). Back in front it
// reloads: the demo may have slept since, and every wake resets it.
const DEMO_HIDDEN_RELEASE_MS = 10 * 60_000


export function DemoBanner() {
  const t = useTranslations('common.demoBanner')
  const pathname = usePathname()
  const { isAuthenticated, loading: authLoading } = useAuth()
  const [demoStatus, setDemoStatus] = useState<ApiDemoOn | null>(null)
  const [showWelcome, setShowWelcome] = useState(false)
  const [showResetOverlay, setShowResetOverlay] = useState(false)
  const secondsLeftRef = useRef(0)
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const reloadTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // The reset time came while the tab was hidden: it loads the new demo when it is in front again.
  const resetPassedHiddenRef = useRef(false)
  const welcomeDismissedRef = useRef(false)

  // A new page, once: the release and a reset time that passed while hidden both ask for it
  // on the same return, and a second `reload()` cancels the first and loads the page twice.
  const reloadingRef = useRef(false)
  const reloadPage = useCallback(() => {
    if (reloadingRef.current) return
    reloadingRef.current = true
    window.location.reload()
  }, [])

  const fetchStatus = useCallback(async () => {
    const status = await apiClient.getDemoStatus()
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

  useHiddenRelease({
    enabled: demoStatus !== null,
    afterMs: DEMO_HIDDEN_RELEASE_MS,
    release: releaseTab,
    onReturn: reloadPage,
  })

  // Client-side countdown. At the reset time the page loads the new demo – but only a page
  // somebody looks at. A hidden tab's reload would wake a sleeping demo and hold a socket
  // again, so it waits: it loads the new demo the moment it is in front again.
  useEffect(() => {
    if (!demoStatus) return

    intervalRef.current = setInterval(() => {
      if (secondsLeftRef.current > 1) {
        secondsLeftRef.current -= 1
        return
      }
      if (intervalRef.current) clearInterval(intervalRef.current)
      secondsLeftRef.current = 0
      if (document.visibilityState === 'hidden') {
        resetPassedHiddenRef.current = true
        return
      }
      setShowResetOverlay(true)
      reloadTimeoutRef.current = setTimeout(reloadPage, 5000)
    }, 1000)
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && resetPassedHiddenRef.current) reloadPage()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      if (intervalRef.current) clearInterval(intervalRef.current)
      if (reloadTimeoutRef.current) clearTimeout(reloadTimeoutRef.current)
    }
  }, [demoStatus, reloadPage])

  // Greet authenticated demo visitors once per browser, after they leave login.
  useEffect(() => {
    if (!demoStatus || authLoading || !isAuthenticated || welcomeDismissedRef.current) return
    if (WELCOME_EXCLUDED_ROUTES.some((route) => pathname === route || pathname.startsWith(`${route}/`))) return

    try {
      if (localStorage.getItem(DEMO_WELCOME_KEY) !== '1') setShowWelcome(true)
    } catch {
      setShowWelcome(true)
    }
  }, [authLoading, demoStatus, isAuthenticated, pathname])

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
  if (!demoStatus) return null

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
        data-demo-ribbon
        className="pointer-events-none fixed top-[calc(15px+env(safe-area-inset-top))] -left-9 z-demo-ribbon w-[132px] -rotate-45 bg-warning py-[3px] text-center text-2xs font-extrabold tracking-[2px] text-warning-foreground shadow-[0_1px_5px_rgba(20,28,40,0.35)]"
        role="note"
        aria-label={t('ariaLabel')}
      >
        {t('ribbon')}
      </div>

      <Dialog open={showWelcome} onOpenChange={(open) => { if (!open) closeWelcome() }}>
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
            <DialogDescription className="pt-2 text-left leading-relaxed">
              {t('welcome.intro')}
            </DialogDescription>
          </DialogHeader>

          <div className="flex gap-3 rounded-lg border border-warning/40 bg-warning/10 p-4" role="note">
            <Users className="mt-0.5 h-5 w-5 shrink-0 text-warning-foreground" />
            <div className="space-y-1.5">
              <h3 className="text-sm font-semibold">{t('welcome.sharedTitle')}</h3>
              <p className="text-sm leading-relaxed text-muted-foreground">{t('welcome.sharedDescription')}</p>
              <p className="text-sm font-medium leading-relaxed">{t('welcome.resetDescription')}</p>
            </div>
          </div>

          <section className="space-y-2">
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              <Check className="h-4 w-4 text-success" />
              {t('welcome.canTitle')}
            </h3>
            <ul className="space-y-1.5 pl-6 text-sm leading-relaxed text-muted-foreground">
              <li className="list-disc">{t('welcome.canIncidents')}</li>
              <li className="list-disc">{t('welcome.canResources')}</li>
              <li className="list-disc">{t('welcome.canMap')}</li>
              <li className="list-disc">{t('welcome.canWorkflows')}</li>
            </ul>
          </section>

          <section className="space-y-2">
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              <Info className="h-4 w-4 text-muted-foreground" />
              {t('welcome.knowTitle')}
            </h3>
            <p className="pl-6 text-sm leading-relaxed text-muted-foreground">{t('welcome.knowDescription')}</p>
          </section>

          <DialogFooter>
            <Button className="w-full" onClick={closeWelcome}>{t('welcome.cta')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
