'use client'

import { useEffect } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { Bell, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ShortcutTooltip } from '@/components/ui/shortcut-tooltip'
import { useNotifications } from '@/lib/contexts/notification-context'
import { useAuth } from '@/lib/contexts/auth-context'
import { useIsMobile } from '@/components/ui/use-mobile'
import { NotificationCard } from '@/components/notifications/notification-card'
import { FieldRequestInbox } from '@/components/notifications/field-request-inbox'
import { useOpenFieldRequests } from '@/lib/hooks/use-field-requests'
import { requestIncidentHighlight } from '@/lib/notification-highlight'
import type { OperationDetailTab } from '@/lib/hooks/use-operation-detail-shortcuts'
import { SlideRail } from '@/components/ui/slide-rail'
import { useResizableWidth } from '@/lib/hooks/use-resizable-width'
import { useTodos } from '@/lib/hooks/use-todos'
import { useTodoAutoOpen } from '@/lib/hooks/use-todo-auto-open'
import { GPS_TODO_TYPES } from '@/lib/todos'
import { TodoSection } from '@/components/notifications/todo-section'

const WIDTH_VAR = '--notification-sidebar-width'
const publishWidth = (width: number) => document.documentElement.style.setProperty(WIDTH_VAR, `${width}px`)

/** On the board below `xl` (a tablet) the rail lies over the page. Over the footer too, but under
 *  a dialog, like the footer itself (`html[data-modal] footer`, globals.css). */
const OVER_THE_BOARD =
  'max-xl:absolute max-xl:inset-y-0 max-xl:right-0 max-xl:z-footer max-xl:shadow-xl max-xl:in-data-modal:z-page-chrome'

/**
 * The bell's rail («Meldungen») on the right of every desktop page (app-shell.tsx): a SlideRail
 * that pushes the page, its width the operator's – except over the board on a tablet
 * (`OVER_THE_BOARD`), where the push left one column. Phone: nothing (the bell opens a sheet).
 */
export function PersistentNotificationSidebar() {
  const t = useTranslations('notifications.sidebar')
  const tPanels = useTranslations('panels')
  const { notifications, isSidebarOpen, openSidebar, closeSidebar, dismissNotification, dismissAllNotifications, canNavigateToIncident } = useNotifications()
  const { isAuthenticated, isEditor } = useAuth()
  const isMobile = useIsMobile()
  const pathname = usePathname()
  const router = useRouter()
  const openRequests = useOpenFieldRequests()

  // On mobile, don't render: the phone opens the list as a sheet (PhoneNotificationSheet).
  // Never render when logged out — isSidebarOpen is persisted in localStorage,
  // so a session that opened it and then logged out would otherwise show an
  // empty sidebar shell over the login screen.
  const visible = !isMobile && isSidebarOpen && isAuthenticated
  const todos = useTodos()
  // Owner pick C (bell round 24.11.2026): a new to-do opens the rail; it closes again when the
  // list is empty, if it opened itself.
  useTodoAutoOpen(
    todos.open.map((todo) => todo.id).concat(openRequests.items.map(({ request }) => `field:${request.id}`)),
    !isMobile && isAuthenticated && isEditor,
    { open: openSidebar, close: closeSidebar },
  )
  // 320 = the w-80 it always had. The live width also goes to the root var on every drag step.
  const resize = useResizableWidth({
    storageKey: 'kp-notificationSidebarWidth',
    defaultWidth: 320,
    min: 280,
    max: 520,
    side: 'left',
    onLiveWidth: publishWidth,
  })

  // Publish the sidebar's width as a root CSS var while open – the LIVE width (the drag
  // writes it too, above). Fixed-position layers (the footer sheets, the Alarmeingang) live
  // outside the flex row that makes room for this panel, so they read the var to inset
  // their right edge instead of sliding underneath it.
  useEffect(() => {
    if (!visible) return
    publishWidth(resize.width)
    return () => {
      document.documentElement.style.removeProperty(WIDTH_VAR)
    }
  }, [visible, resize.width])

  // On the phone the rail does not exist at all (not even closed): the bell opens a sheet.
  if (isMobile || !isAuthenticated) return null

  // A bell entry whose field request is still open is shown AS that request
  // (R13), in the section above — one Meldung, one row.
  const activeNotifications = notifications.filter((n) => !n.dismissed && !openRequests.representedIds.has(n.id) && !GPS_TODO_TYPES.has(n.type))
  const owedCount = activeNotifications.length + openRequests.items.length
  const historicalNotifications = notifications
    .filter((n) => n.dismissed && !GPS_TODO_TYPES.has(n.type))
    .slice(0, 20) // Show last 20 dismissed notifications

  // Only the board registers a navigate handler. On every other page the rows
  // used to look clickable and do nothing — hand the card `undefined` there so
  // it renders as plain text instead.
  //
  // Clicking a row points at the card — scroll into view plus the brief accent
  // ring — AND opens its detail on the tab the notification is about (§18.27):
  // «Meldung vom Feld» is a sentence somebody wants read, and a ringed card left
  // the operator to open the detail and find the right tab themselves. On the
  // desktop the detail is the side panel, so the card it points at stays
  // visible; the modal-over-the-board problem (§19.1) was the small-screen one.
  // This sidebar stays open either way, and pointing is not resolving: the row
  // is not dismissed by the click, the ✕ still does that.
  // Away from the board there is no listener for the highlight event, so the
  // click navigates there instead — the board reads `?highlight` + `detail=1`
  // on arrival and performs the same scroll-ring-open.
  const handleClickIncident = canNavigateToIncident
    ? (incidentId: string, tab?: OperationDetailTab) => {
        if (pathname === '/') {
          requestIncidentHighlight(incidentId, { tab, allowModal: true })
        } else {
          router.push(
            `/?highlight=${encodeURIComponent(incidentId)}&detail=1${tab ? `&tab=${tab}` : ''}`,
          )
        }
      }
    : undefined

  return (
    <SlideRail
      open={visible}
      dock="right"
      resize={resize}
      gripLabel={tPanels('resize.notifications')}
      gripHint={tPanels('resizeHint')}
      className={pathname === '/' ? OVER_THE_BOARD : undefined}
    >
    <aside className="flex h-full w-full flex-col border-l border-border bg-card">
      {/* Header */}
      <header data-page-head className="flex items-center justify-between px-4 py-2 min-h-14 border-b border-border/50 bg-card/95 backdrop-blur-sm">
        <div className="flex items-center gap-2">
          <Bell className="h-5 w-5 text-muted-foreground" />
          <h2 className="text-base font-semibold">{t('title')}</h2>
          {owedCount > 0 && (
            <span className="inline-flex items-center justify-center h-5 min-w-5 px-1.5 rounded-full bg-muted text-muted-foreground text-xs font-medium">
              {owedCount}
            </span>
          )}
        </div>
        <ShortcutTooltip label={t('closePanel')} keys={['B']} side="bottom">
        <Button variant="ghost" size="icon" onClick={closeSidebar} className="h-8 w-8" aria-label={t('closePanel')}>
          <X className="size-4" />
        </Button>
        </ShortcutTooltip>
      </header>

      {/* Scrollable content */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* «Zu erledigen» first: what waits for an answer (owner rule 24.11.2026). */}
        <TodoSection state={todos} />
        {/* The field's open requests — they stay until handled (R13). */}
        <FieldRequestInbox
          items={openRequests.items}
          onOpenIncident={handleClickIncident ? (incidentId) => handleClickIncident(incidentId, 'rapport') : undefined}
        />

        {/* Active notifications section */}
        {activeNotifications.length > 0 && (
          <div>
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                {t('activeHeading')}
                <span className="inline-flex items-center justify-center h-5 min-w-5 px-1.5 rounded-full bg-foreground/10 text-foreground text-xs font-bold">
                  {activeNotifications.length}
                </span>
              </h3>
              <Button
                variant="ghost"
                size="xs"
                onClick={() => void dismissAllNotifications(openRequests.representedIds)}
                className="text-muted-foreground hover:text-foreground"
                aria-label={t('dismissAll')}
              >
                {t('dismissAll')}
              </Button>
            </div>
            <div className="space-y-2">
              {activeNotifications.map((notification) => (
                <NotificationCard
                  key={notification.id}
                  notification={notification}
                  onDismiss={(id) => void dismissNotification(id)}
                  onClickIncident={handleClickIncident}
                  variant="compact"
                  dismissOnClick={false}
                />
              ))}
            </div>
          </div>
        )}

        {/* Empty state */}
        {owedCount === 0 && todos.open.length === 0 && (
          <div className="text-center py-12 text-muted-foreground">
            <div className="inline-flex items-center justify-center h-16 w-16 rounded-full bg-muted mb-4">
              <Bell className="h-8 w-8 opacity-40" />
            </div>
            <p className="text-sm font-medium">{t('emptyTitle')}</p>
            <p className="text-xs mt-1">{t('emptySubtitle')}</p>
          </div>
        )}

        {/* Historical notifications */}
        {historicalNotifications.length > 0 && (
          <div>
            <h3 className="text-sm font-semibold text-muted-foreground mb-2">{t('historyHeading')}</h3>
            <div className="space-y-2">
              {historicalNotifications.map((notification) => (
                <NotificationCard
                  key={notification.id}
                  notification={notification}
                  onClickIncident={handleClickIncident}
                  variant="compact"
                />
              ))}
            </div>
          </div>
        )}
      </div>
    </aside>
    </SlideRail>
  )
}
