'use client'

import { useEffect, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { Toaster } from '@/components/ui/sonner'
import { setToastDurationSetting } from '@/lib/toast-lifetime'
import { useNotifications } from '@/lib/contexts/notification-context'
import { useOperations } from '@/lib/contexts/operations-context'
import { useAuth } from '@/lib/contexts/auth-context'
import { isDisplayPath } from '@/lib/utils/display-retry'
import { useIsMobile } from '@/components/ui/use-mobile'
import { isStringArray, readJson, removeItem, writeJson } from '@/lib/utils/safe-storage'
import {
  isLongWait,
  longWaitCount,
  openLongWaitsOf,
  planToastBurst,
  supersededNewIncidentNotifications,
  TOAST_BURST_LIMIT,
} from '@/lib/notification-policy'
import { detailTabForNotification } from '@/lib/notification-detail-tab'
import { notificationDetail, notificationParts, type NotificationTranslator } from '@/lib/notification-format'
import { NOTIFICATION_SOURCE_ICON } from './notification-source-icon'

const TOAST_DATA_KEY = 'shownToastData'
const LEGACY_TOAST_IDS_KEY = 'shownToastIds'
/** One id for the merged long-wait message: a later warning updates it in place. */
const LONG_WAIT_TOAST_ID = 'notification-long-wait'

interface ShownToast {
  id: string
  timestamp: number
}

// Validating the SHAPE, not just that it parsed. A value written by an older
// build (or truncated by a full quota) can be perfectly valid JSON of the
// wrong type — `{}` here would sail through JSON.parse and then throw on the
// first `.filter`. This component renders in the root layout, above every
// error.tsx boundary, so that throw would white-screen the whole app on every
// load until the operator cleared site data.
function isShownToastArray(value: unknown): value is ShownToast[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item): item is ShownToast =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as ShownToast).id === 'string' &&
        typeof (item as ShownToast).timestamp === 'number'
    )
  )
}

// Helper to get stored toast IDs with timestamps
function getStoredToastData(): ShownToast[] {
  const stored = readJson(TOAST_DATA_KEY, isShownToastArray, null)
  if (stored) return stored

  // Migration: check for the old id-only format
  const oldIds = readJson(LEGACY_TOAST_IDS_KEY, isStringArray, null)
  if (oldIds) {
    const migrated = oldIds.map((id) => ({
      id,
      timestamp: Date.now() - 12 * 60 * 60 * 1000, // Set to 12 hours ago
    }))
    writeJson(TOAST_DATA_KEY, migrated)
    removeItem(LEGACY_TOAST_IDS_KEY) // Clean up old format
    return migrated
  }

  return []
}

// Helper to clean up old toast IDs (older than 24 hours)
function cleanupOldToastIds(): Set<string> {
  const now = Date.now()
  const oneDayMs = 24 * 60 * 60 * 1000

  const storedData = getStoredToastData()
  const validData = storedData.filter(item => now - item.timestamp < oneDayMs)

  if (validData.length !== storedData.length) {
    // Some items were cleaned up, update localStorage
    writeJson(TOAST_DATA_KEY, validData)
  }

  return new Set(validData.map(item => item.id))
}

export function NotificationToasts() {
  const {
    notifications,
    dismissNotification,
    isSidebarOpen,
    settings,
    openSidebar,
    navigateToIncident,
    canNavigateToIncident,
  } = useNotifications()
  const isMobile = useIsMobile()
  // `/feld` is the crew's surface, and it is quiet for the same reason the phone
  // is — but on ITS OWN account rather than on the viewport's. An officer who
  // opens `/feld` on a laptop is still logged in to the board, so the board's
  // notifications followed them in: a crew standing in the rain got «Einsatz
  // überfällig» about a Schadenplatz that is none of their business, on a page
  // whose whole design is four buttons and nothing else. The board's traffic is
  // for the KP. The wall displays (`/display/*`) are quiet too: nobody stands at
  // them to read or close a toast, and the viewer role that lands there may not
  // dismiss anything.
  const pathname = usePathname()
  const isDisplay = isDisplayPath(pathname)
  const isQuietSurface = isMobile || isDisplay || (pathname?.startsWith('/feld') ?? false)
  // Dismissing is an editor's act (POST /notifications/{id}/dismiss) – a viewer
  // closing a toast only closes it on their own screen.
  const { isEditor } = useAuth()
  // «Anzeigedauer» scales every toast's length-based lifetime (lib/toast-lifetime.ts).
  const toastDurationSetting = settings.toast_duration_seconds
  useEffect(() => {
    setToastDurationSetting(toastDurationSetting)
  }, [toastDurationSetting])
  const tToasts = useTranslations('notifications.toasts')
  const tAll = useTranslations()

  // Initialize with previously shown notification IDs from localStorage,
  // dropping IDs older than 24 hours. A lazy initialiser, because a `useRef(expr)`
  // argument is evaluated on EVERY render — passing the call directly re-read,
  // re-parsed and sometimes re-WROTE localStorage synchronously on each render
  // of this root-layout component. Mutated in place: a shown id needs no render.
  const [shownToastIds] = useState(cleanupOldToastIds)

  // Silence "new emergency" notifications the board has overtaken: once the
  // incident has a Reko assigned or moved past the column it was announced in,
  // the KP has plainly seen it. Dismissed server-side (the bell quiets on every
  // board, and the row lands in the history) and the on-screen toast goes with
  // it. The ref keeps one in-flight dismiss from being re-fired on every poll
  // until the server echoes it back as dismissed. Only an editor's board does
  // this, and never a wall display: it is a write on everybody's behalf.
  const { operations } = useOperations()
  const silencedIds = useRef<Set<string>>(new Set())
  // A single long-wait toast that gives way to the merged one: gone from the screen, but nobody
  // dismissed the warning, so it stays open in the bell.
  const mergedIds = useRef<Set<string>>(new Set())
  // The count the merged message says while it is on screen, else null.
  const longWaitShown = useRef<number | null>(null)
  const autoDismiss = isEditor && !isDisplay
  useEffect(() => {
    if (!autoDismiss) return
    for (const id of supersededNewIncidentNotifications(notifications, operations)) {
      if (silencedIds.current.has(id)) continue
      silencedIds.current.add(id)
      toast.dismiss(id)
      void dismissNotification(id)
    }
  }, [notifications, operations, dismissNotification, autoDismiss])

  // Mobile is a viewing-first surface (an editor also spawns training incidents
  // there), `/feld` belongs to a crew and `/display/*` is a wall, so all three
  // stay quiet: suppress non-critical
  // toasts app-wide there. Genuine action failures (`toast.error`) still
  // surface — a Meldung that did not go through has to say so — and the
  // notification→toast mapping below is skipped entirely.
  useEffect(() => {
    if (!isQuietSurface) return
    const t = toast as unknown as Record<string, (...args: unknown[]) => unknown>
    const noop = () => ''
    const originals: Record<string, (...args: unknown[]) => unknown> = {}
    for (const key of ['success', 'info', 'warning', 'loading', 'message']) {
      originals[key] = t[key]
      t[key] = noop
    }
    return () => {
      for (const key of Object.keys(originals)) t[key] = originals[key]
    }
  }, [isQuietSurface])

  useEffect(() => {
    // Don't show toasts when sidebar is open - notifications are visible there.
    // On mobile, /feld and /display, don't surface incident/notification toasts at all.
    if (isSidebarOpen || isQuietSurface) {
      return
    }

    // Show new undismissed notifications as toasts
    const newNotifications = notifications.filter(
      (n) => !n.dismissed && !shownToastIds.has(n.id)
    )

    const openLongWaits = openLongWaitsOf(notifications, operations)
    const longWaitsNow = longWaitCount(openLongWaits)
    // Closing it closes the message only: the warnings stay in the list it leads to.
    const showLongWaits = () => {
      const Timer = NOTIFICATION_SOURCE_ICON.time
      const gone = () => {
        longWaitShown.current = null
      }
      longWaitShown.current = longWaitsNow
      toast.warning(tToasts('longWait', { count: longWaitsNow }), {
        id: LONG_WAIT_TOAST_ID,
        icon: Timer ? <Timer aria-hidden="true" /> : undefined,
        onDismiss: gone,
        onAutoClose: gone,
        action: {
          label: tToasts('longWaitAction'),
          onClick: () => {
            toast.dismiss(LONG_WAIT_TOAST_ID)
            openSidebar()
          },
        },
      })
    }

    // Guarded rather than early-returned: the dismissal sweep at the bottom has
    // to run on every pass, new notifications or not.
    if (newNotifications.length > 0) {
      // A burst is the normal case, not the exception: one board load with
      // twenty stale incidents produces twenty `time_overdue` warnings at once.
      // Decide the whole batch up front — ordered oldest-first, capped, urgent
      // ones exempt from the cap — instead of firing one toast per array entry
      // in whatever order the API happened to return.
      // From TOAST_STORM_THRESHOLD on (opening a busy Ereignis, a reconnect) nothing toasts on
      // its own: one summary with the whole count.
      // A long wait whose card has moved on is not said any more; the bell keeps it.
      const { toast: toBeToasted, overflow, longWaits, storm } = planToastBurst(
        newNotifications.filter((n) => !isLongWait(n) || openLongWaits.includes(n)),
        TOAST_BURST_LIMIT,
        longWaitsNow,
      )

      // Everything in the batch counts as seen, including the quiet and the
      // summarised ones: they are in the bell, and re-toasting them on the next
      // poll is how a burst becomes a permanent storm.
      const now = Date.now()
      const storedData = getStoredToastData()
      for (const notification of newNotifications) {
        shownToastIds.add(notification.id)
        storedData.push({ id: notification.id, timestamp: now })
      }
      // One write for the whole batch. The old code re-read AND re-wrote the
      // full list once per notification — quadratic synchronous storage work in
      // exactly the moment the UI was already busy.
      writeJson(TOAST_DATA_KEY, storedData)

      // Before the others: the stack shows the three newest, and an urgent one must be among them.
      if (longWaits.length > 0) {
        for (const { id } of openLongWaits) {
          mergedIds.current.add(id)
          toast.dismiss(id)
        }
        showLongWaits()
      }

      toBeToasted.forEach((notification) => {
        // Line 1 = what is asked, line 2 = where · who (lib/notification-format.ts).
        // The whole sentence used to be one bold, dotted-underlined block — the
        // thing to act on came last, behind channel, person and address (owner,
        // 02.10.2026). The channel is the glyph now, and the screen-reader prefix.
        const parts = notificationParts(notification, tAll as NotificationTranslator)
        const Icon = NOTIFICATION_SOURCE_ICON[parts.source]
        const spoken = [
          notification.severity === 'critical' ? tToasts('critical') : null,
          parts.source === 'system' ? null : tToasts(`source.${parts.source}`),
        ]
          .filter(Boolean)
          .join(' · ')
        const what = (
          <>
            {/* the space outside the span: inside it, accessible-name computation drops it */}
            {spoken && <span className="sr-only">{spoken}:</span>}
            {spoken && ' '}
            {parts.what}
          </>
        )

        // A notification about a Schadenplatz opens it, on the tab it is about —
        // the same path the bell takes (§18.27). It was the dotted text that
        // opened it; now the whole toast is the target (a stretched button: its
        // ::after covers the toast, the ✕ and any button sit above it), so there
        // is nothing to aim at and nothing underlined.
        //
        // Only when there is somewhere to go: the notification has to carry an
        // incident, and a page has to be listening (the board registers the
        // handler, the map does not).
        const target = canNavigateToIncident ? notification.incident_id : undefined
        const title = target ? (
          <button
            type="button"
            title={tToasts('openIncident')}
            data-toast-open=""
            className={
              'cursor-pointer text-left font-semibold outline-none ' +
              "after:absolute after:inset-0 after:rounded-lg after:content-[''] " +
              'hover:after:bg-foreground/[0.04] active:after:bg-foreground/[0.08] ' +
              'focus-visible:after:ring-2 focus-visible:after:ring-ring'
            }
            onClick={() => {
              // Dismissing the toast runs `onDismiss` below, which clears the
              // notification too — reading it and acting on it is the same act.
              toast.dismiss(notification.id)
              navigateToIncident(target, detailTabForNotification(notification.type))
            }}
          >
            {what}
          </button>
        ) : (
          what
        )

        const toastOptions = {
          id: notification.id,
          description: notificationDetail(parts),
          icon: Icon ? <Icon aria-hidden="true" /> : undefined,
          // Dismiss notification when toast is closed by any means (editors only)
          onDismiss: () => {
            if (isEditor && !mergedIds.current.has(notification.id)) void dismissNotification(notification.id)
          },
        }

        // Critical ones stay red and stay up until somebody closes them (their
        // ✕). The others get their lifetime from their length (lib/toast-lifetime.ts).
        if (notification.severity === 'critical') {
          toast.error(title, { ...toastOptions, duration: Infinity })
        } else if (notification.severity === 'warning') {
          toast.warning(title, toastOptions)
        } else {
          toast.info(title, toastOptions)
        }
      })

      // The rest is one line, not fifteen toasts. Fixed id so a second burst
      // replaces the summary instead of stacking another one behind it.
      if (overflow.length > 0) {
        toast.info(tToasts(storm ? 'stormTitle' : 'overflowTitle', { count: overflow.length }), {
          id: 'notification-overflow',
          description: tToasts('overflowDescription'),
          action: {
            label: tToasts('overflowAction'),
            onClick: () => {
              toast.dismiss('notification-overflow')
              openSidebar()
            },
          },
        })
      }
    }

    // A card moved on or a warning was closed: the message on screen follows, without a new warning.
    if (longWaitShown.current !== null && longWaitShown.current !== longWaitsNow) {
      if (longWaitsNow === 0) toast.dismiss(LONG_WAIT_TOAST_ID)
      else showLongWaits()
    }

    // Dismiss toasts for notifications that have been dismissed elsewhere (e.g., in sidebar)
    const dismissedNotifications = notifications.filter(
      (n) => n.dismissed && shownToastIds.has(n.id)
    )

    dismissedNotifications.forEach((notification) => {
      // Remove the toast from the screen
      toast.dismiss(notification.id)
      // Keep in shownToastIds to prevent re-showing
    })
  }, [
    operations,
    notifications,
    shownToastIds,
    dismissNotification,
    isSidebarOpen,
    isQuietSurface,
    isEditor,
    openSidebar,
    navigateToIncident,
    canNavigateToIncident,
    tAll,
    tToasts,
  ])

  return (
    // Matches the burst budget (the "+N weitere" summary is counted inside it),
    // so a planned burst lands at once instead of trickling in as timers expire.
    // Look and placement: components/ui/sonner.tsx.
    <Toaster visibleToasts={TOAST_BURST_LIMIT} />
  )
}
