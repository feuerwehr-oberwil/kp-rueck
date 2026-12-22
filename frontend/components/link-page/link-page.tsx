import type { ReactNode } from 'react'
import { RefreshCw, ShieldAlert, WifiOff } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

/**
 * The pages a phone opens from «Links & QR» — /feld, /check-in, /reko, /alarm — share one frame
 * so they feel like one app, installed or not (owner, 03.10.):
 *
 * - `LinkPageHeader`: ONE header — sticky, opaque (no frosted bar under the status bar), 61px,
 *   the column width of the page, a 44px leading control (back) and a title + context line.
 *   `FeldIdentityBar` is the same bar with the person in it. `BELOW_LINK_PAGE_HEADER_CLASS`
 *   sticks a block under it.
 */

/** The height and padding every link-page header shares — `FeldIdentityBar` included. */
export const LINK_PAGE_HEADER_CLASS = 'sticky top-0 z-sticky border-b border-border bg-background'
export const LINK_PAGE_HEADER_ROW_CLASS = 'mx-auto flex min-h-15 max-w-md items-center gap-2 px-3 py-2'
/** A block that sticks right under `LinkPageHeader` while the page scrolls under it – the /feld
 *  picker's intro and search (owner, 24.11.2026). The row is 60px (44px controls + `py-2`;
 *  `min-h-15` holds it before one of them is there) plus the 1px border; keep this offset in step with the row class. */
export const BELOW_LINK_PAGE_HEADER_CLASS = 'sticky top-[calc(3.75rem+1px)] z-sticky bg-background'

export function LinkPageHeader({
  title,
  subtitle,
  leading,
  trailing,
  className,
}: {
  title: ReactNode
  /** The context line: the Ereignis, «Übung», who is filing. Still on its way: pass a
   *  non-breaking space, so the title already stands where it will. */
  subtitle?: ReactNode
  /** A back button — give it `min-h-11`. */
  leading?: ReactNode
  trailing?: ReactNode
  className?: string
}) {
  return (
    <header data-slot="link-page-header" className={cn(LINK_PAGE_HEADER_CLASS, className)}>
      <div className={LINK_PAGE_HEADER_ROW_CLASS}>
        {leading}
        <div className="flex min-w-0 flex-1 flex-col justify-center">
          <h1 className="truncate text-base font-semibold leading-tight">{title}</h1>
          {subtitle && <div className="truncate text-xs text-muted-foreground">{subtitle}</div>}
        </div>
        {trailing}
      </div>
    </header>
  )
}

/**
 * «Link ungültig oder abgelaufen» — the one card a dead link gets, on every page a link opens
 * (/alarm, /reko, /feld, /check-in, /display): one message with the one next step (a new link from
 * the KP), no toast beside it, and no «Zurück» into a login screen. Only when the server refused
 * the link (`isRefused`) or the address carries none – then `description` says what to scan.
 */
export function LinkInvalidCard({ description }: { description?: ReactNode }) {
  const t = useTranslations('common.link')
  return (
    <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-6 text-center">
      <ShieldAlert className="mx-auto mb-3 h-10 w-10 text-destructive" aria-hidden />
      <h2 className="text-lg font-semibold">{t('invalidTitle')}</h2>
      <p className="mt-2 text-sm text-muted-foreground">{description ?? t('invalidHint')}</p>
    </div>
  )
}

/**
 * The link was not checked: no network, or a server fault. Neutral, not red – a new link would
 * not help. `onRetry` where the page does not ask again by itself.
 */
export function LinkUnreachableCard({ description, onRetry }: { description?: ReactNode; onRetry?: () => void }) {
  const t = useTranslations('common.link')
  return (
    <div role="status" className="rounded-lg border border-border bg-card p-6 text-center">
      <WifiOff className="mx-auto mb-3 h-10 w-10 text-muted-foreground" aria-hidden />
      <h2 className="text-lg font-semibold">{t('unreachableTitle')}</h2>
      <p className="mt-2 text-sm text-muted-foreground">{description ?? t('unreachableHint')}</p>
      {onRetry && (
        <Button size="lg" className="mt-6 w-full" onClick={onRetry}>
          <RefreshCw aria-hidden="true" />
          {t('retry')}
        </Button>
      )}
    </div>
  )
}
