'use client'

/**
 * One notification row — the bell's sheet and the persistent sidebar render the
 * SAME component now. They were two copies of eighty identical lines, which is
 * how one of them ends up with an action the other does not have.
 *
 * A field report («angekommen», «Einsatz beendet») carries that action: the
 * board asks the same question on the card itself (see `FieldStatusNudge`), and
 * answering it used to mean finding the card first. The button here is the same
 * answer, given from the list — and deliberately still an answer, not an
 * automatic move: the crew reports a fact, the column is the KP's decision, and
 * it runs through the same gates a drag does.
 *
 * A due Pendenz from the Verlauf (`journal_due`, block 27) carries «Erledigt»: the same tick
 * as in the Verlauf's block of open Pendenzen – a new Verlauf row – and it closes the card.
 */

import { useTranslations } from 'next-intl'
import { formatAgoSince } from '@/lib/duration'
import { AlertTriangle, ArrowRight, Check, Info, AlertCircle, X } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { ShellLoader } from '@/components/ui/shell-loader'
import { apiClient } from '@/lib/api-client'
import { newClientId } from '@/lib/journal'
import { ShortcutTooltip } from '@/components/ui/shortcut-tooltip'
import { useAuth } from '@/lib/contexts/auth-context'
import { useNotifications } from '@/lib/contexts/notification-context'
import { useOperations } from '@/lib/contexts/operations-context'
import { fieldNudgeForNotification } from '@/lib/notification-field-action'
import { detailTabForNotification } from '@/lib/notification-detail-tab'
import { notificationDetail, notificationParts, type NotificationTranslator } from '@/lib/notification-format'
import { NOTIFICATION_SOURCE_ICON } from './notification-source-icon'
import type { Notification, NotificationSeverity } from '@/lib/types/notification'
import type { OperationDetailTab } from '@/lib/hooks/use-operation-detail-shortcuts'
import { cn } from '@/lib/utils'

type SeverityStyle = {
  border: string
  bg: string
  icon: React.ReactNode
  /** The severity's colour and size, for a source glyph drawn instead of `icon`. */
  iconClass: string
  badge: string
}

/** A dismissed card, whatever it was: the grey stripe and plain grey words say «done». Never
 *  `opacity` – it takes the grey under 4.5:1 (sweep 22.12.2026). */
const DISMISSED_CLASS = 'border-l-2 border-l-muted-foreground/40'

/** `compact` is the persistent sidebar (narrow column), `default` the sheet. */
function severityStyles(severity: NotificationSeverity, compact: boolean): SeverityStyle {
  const iconSize = compact ? 'h-4 w-4' : 'h-5 w-5'
  switch (severity) {
    case 'critical':
      return {
        border: 'border-l-2 border-l-destructive/40',
        bg: 'bg-destructive/5',
        icon: <AlertCircle className={cn(iconSize, 'text-destructive/50')} />,
        iconClass: cn(iconSize, 'text-destructive/50'),
        badge: 'bg-destructive/10 text-destructive/80',
      }
    case 'warning':
      return {
        border: 'border-l-2 border-l-warning/50',
        bg: 'bg-warning/10',
        icon: <AlertTriangle className={cn(iconSize, 'text-warning-foreground')} />,
        iconClass: cn(iconSize, 'text-warning-foreground'),
        badge: 'bg-warning/10 text-warning-foreground',
      }
    case 'info':
      return {
        border: 'border-l-2 border-l-muted-foreground/40',
        bg: 'bg-muted/30',
        icon: <Info className={cn(iconSize, 'text-muted-foreground/70')} />,
        iconClass: cn(iconSize, 'text-muted-foreground/70'),
        badge: 'bg-muted text-muted-foreground',
      }
  }
}

export interface NotificationCardProps {
  notification: Notification
  onDismiss?: (id: string) => void
  onClickIncident?: (incidentId: string, tab?: OperationDetailTab) => void
  variant?: 'default' | 'compact'
  /**
   * Whether clicking the row also dismisses the notification. True where the
   * click ACTS on it (the sheet navigates away); false where it only points —
   * the persistent sidebar highlights the board card and stays open, and a
   * pointer must not clear the alert for every other board.
   */
  dismissOnClick?: boolean
  /** No status move on the card – the phone's Meldungen sheet: the phone board is read-only
   *  (owner, 14.11.2026). Closing the notification stays. */
  readOnly?: boolean
}

export function NotificationCard({
  notification,
  onDismiss,
  onClickIncident,
  variant = 'default',
  dismissOnClick = true,
  readOnly = false,
}: NotificationCardProps) {
  const t = useTranslations('notifications.card')
  const tSidebar = useTranslations('notifications.sidebar')
  const tDuration = useTranslations('common.duration')
  const tJournal = useTranslations('journal.pendenzen')
  const tAll = useTranslations()
  const compact = variant === 'compact'
  const styles = severityStyles(notification.severity, compact)
  const { isEditor } = useAuth()
  const { fieldAction } = useNotifications()
  const { operations } = useOperations()

  const severityLabel =
    notification.severity === 'critical'
      ? t('severityCritical')
      : notification.severity === 'warning'
        ? t('severityWarning')
        : t('severityInfo')

  const incidentId = notification.incident_id
  const isClickable = !!incidentId && !!onClickIncident

  // Same reading as the toast: what is asked, then where · who (lib/notification-format.ts).
  // Said in the operator's language from type + params; the German sentence is the fallback.
  const parts = notificationParts(notification, tAll as NotificationTranslator)
  const detail = notificationDetail(parts)
  // the source glyph (Feld, Reko, …) in the severity's colour — the same one the toast drew
  const SourceIcon = NOTIFICATION_SOURCE_ICON[parts.source]

  // The move this notification is asking for, if it is still open. Nothing is
  // offered for a card that has already been moved — by a drag, by the nudge on
  // the card, or by this button a moment ago.
  const operation = incidentId ? operations.find((op) => op.id === incidentId) : undefined
  const nudge = operation ? fieldNudgeForNotification(notification.type, operation) : null
  const showAction = !!incidentId && !!nudge && !!fieldAction && isEditor && !readOnly && !notification.dismissed

  // A due Pendenz: «Erledigt» ticks it off in the Verlauf; the server closes this card with it
  // and tells every board – no dismiss of our own, which a reworded card would refuse.
  const pendenzId = notification.type === 'journal_due' ? notification.params?.entry_id : undefined
  const eventId = notification.event_id
  const canTick =
    typeof pendenzId === 'string' && !!eventId && isEditor && !readOnly && !notification.dismissed
  const [ticking, setTicking] = useState(false)
  const tick = async (entryId: string, event: string) => {
    setTicking(true)
    try {
      await apiClient.tickOffPendenz(event, entryId, newClientId())
    } catch (e) {
      console.error('pendenz tick failed', e)
      toast.error(tJournal('doneFailed'))
    } finally {
      setTicking(false)
    }
  }

  return (
    <div
      className={cn(
        // No all-round `border`: it paints four grey sides, and the severity's
        // `border-l-2` then recolours only the left — so at the rounded corners the
        // grey hooked over the coloured stripe. The stripe is the whole signal; the
        // background carries the rest.
        'rounded-lg p-3 transition-all duration-200',
        notification.dismissed ? DISMISSED_CLASS : cn(styles.border, styles.bg),
        isClickable && 'cursor-pointer hover:ring-1 hover:ring-ring/30',
      )}
      role="article"
      aria-label={t('ariaLabel', { severity: severityLabel })}
      onClick={() => {
        if (!isClickable) return
        if (dismissOnClick && !notification.dismissed && onDismiss) onDismiss(notification.id)
        // The bell is a pointer: open the tab the notification is ABOUT, not
        // the one the operator happens to have remembered (§18.27).
        onClickIncident(incidentId, detailTabForNotification(notification.type))
      }}
    >
      <div className="flex items-start gap-2.5">
        <div className="mt-0.5 flex-shrink-0">
          {SourceIcon ? (
            <SourceIcon className={cn(styles.iconClass, notification.dismissed && 'text-muted-foreground')} aria-hidden="true" />
          ) : (
            styles.icon
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="mb-1 flex items-center gap-2">
            <span className={cn('rounded-md px-2 py-0.5 text-xs font-semibold', notification.dismissed ? 'bg-muted text-muted-foreground' : styles.badge)}>
              {severityLabel}
            </span>
            <span className="text-xs font-medium text-muted-foreground">
              {formatAgoSince(notification.created_at, tDuration)}
            </span>
          </div>

          <p className={cn('text-sm leading-snug break-words', notification.dismissed ? 'text-muted-foreground' : 'font-medium text-foreground')}>{parts.what}</p>
          {detail && <p className="mt-0.5 text-xs leading-snug break-words text-muted-foreground">{detail}</p>}

          {showAction && (
            <Button
              size="xs"
              variant="outline"
              className="mt-2"
              // The row itself opens the incident; this button answers instead.
              onClick={(event) => {
                event.stopPropagation()
                // The dismissal is for every desk, so it waits: a move that was not saved
                // leaves the entry, and the question in it.
                void fieldAction(incidentId, nudge.kind).then((moved) => {
                  if (moved && onDismiss) onDismiss(notification.id)
                })
              }}
            >
              <ArrowRight className="size-3.5" />
              {t(nudge.kind === 'complete' ? 'moveToComplete' : 'moveToActive')}
            </Button>
          )}

          {canTick && (
            <Button
              size="xs"
              variant="outline"
              className="mt-2"
              disabled={ticking}
              onClick={(event) => {
                event.stopPropagation()
                void tick(pendenzId, eventId)
              }}
            >
              {ticking ? <ShellLoader /> : <Check className="size-3.5" />}
              {tJournal('done')}
            </Button>
          )}
        </div>

        {!notification.dismissed && onDismiss && (
          <ShortcutTooltip label={tSidebar('dismissAria')}>
            <Button
              variant="ghost"
              size="icon-xs"
              className="flex-shrink-0 hover:bg-background/80"
              onClick={(event) => {
                event.stopPropagation()
                onDismiss(notification.id)
              }}
              aria-label={tSidebar('dismissAria')}
            >
              <X className="size-3.5" />
            </Button>
          </ShortcutTooltip>
        )}
      </div>
    </div>
  )
}
