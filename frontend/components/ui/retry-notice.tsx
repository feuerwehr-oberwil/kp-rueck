'use client'

import * as React from 'react'
import { AlertCircle } from 'lucide-react'
import { useTranslations } from 'next-intl'

import { Button } from '@/components/ui/button'
import { ShellLoader } from '@/components/ui/shell-loader'
import { cn } from '@/lib/utils'

/**
 * RetryNotice – one box for a load, save or send that failed: what did not work, and its retry
 * at the right end. Where there is no room beside the text, the button goes under it, still in the box.
 *
 * `title` is short, says what did not work and no cause that nobody knows («Fahrer nicht geladen»).
 * `onRetry` may return its promise: until that settles the button shows it works and takes no
 * second tap. Without `onRetry` the box only reports.
 *
 * Not for a whole page that failed (one message, one button in the middle), nor for a toast.
 */
export function RetryNotice({
  title,
  detail,
  onRetry,
  label,
  disabled = false,
  busy = false,
  tone = 'error',
  className,
  children,
}: {
  title: React.ReactNode
  /** A fact the title cannot carry: what stays, what the server said. */
  detail?: React.ReactNode
  onRetry?: () => unknown
  /** The act, where it is not a load: «Erneut senden». Default «Erneut versuchen». */
  label?: string
  disabled?: boolean
  /** The retry runs in the host (an effect reads again): the button works until it is false. */
  busy?: boolean
  /** `warning` = not a fault, but look. */
  tone?: 'error' | 'warning'
  className?: string
  /** A second way out, beside the retry. */
  children?: React.ReactNode
}) {
  const t = useTranslations('common')
  const [settling, setSettling] = React.useState(false)
  const running = busy || settling

  const retry = async () => {
    setSettling(true)
    try {
      await onRetry?.()
    } catch {
      // The caller keeps the failure on screen: this box.
    } finally {
      setSettling(false)
    }
  }

  return (
    <div
      role="alert"
      data-slot="retry-notice"
      className={cn(
        'flex w-full flex-wrap items-center gap-x-3 gap-y-2 rounded-lg px-3 py-2 text-left text-sm',
        tone === 'error' ? 'bg-destructive/5 text-destructive' : 'border border-warning/40 bg-warning/10 text-foreground',
        className,
      )}
    >
      <div className={cn('flex min-w-0 items-start gap-2', detail ? 'flex-auto' : 'flex-1 basis-36')}>
        <AlertCircle className={cn('mt-0.5 size-4 shrink-0', tone === 'warning' && 'text-warning-foreground')} aria-hidden="true" />
        <div className="min-w-0 break-words">
          <p className="font-medium">{title}</p>
          {detail && <div className="text-xs">{detail}</div>}
        </div>
      </div>
      {(onRetry || children) && (
        <div className="flex flex-wrap gap-2">
          {onRetry && (
            <Button type="button" variant="outline" size="sm" disabled={disabled || running} aria-busy={running} onClick={() => void retry()}>
              {running && <ShellLoader className="size-4" />}
              {label ?? t('retry')}
            </Button>
          )}
          {children}
        </div>
      )}
    </div>
  )
}
