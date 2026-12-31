'use client'

import { useTranslations } from 'next-intl'

import { Button } from '@/components/ui/button'
import { LoadingStatus } from '@/components/ui/shell-loader'
import type { UnsentReport } from '@/lib/hooks/use-feld-places'

/**
 * A report the crew left behind before the KP had it: under its row of the /feld list, or with
 * its `address` for a Schadenplatz that left the list. Same look as the row's «Formular liess
 * sich nicht öffnen». An archived Ereignis takes no report, so there is no retry for it.
 */
export function FeldUnsentLine({ report, address }: { report: UnsentReport; address?: string }) {
  const t = useTranslations('feld.actions')
  const tPickup = useTranslations('feld.pickup')
  const { delivery } = report
  if (delivery.status === 'pending') {
    return (
      <div className="mt-1 px-3 py-2">
        <LoadingStatus className="min-w-0 text-sm [&>span]:min-w-0 [&>span]:break-words">{t('sending', { label: delivery.label })}</LoadingStatus>
      </div>
    )
  }
  return (
    <div role="alert" className="mt-1 flex items-center justify-between gap-3 rounded-lg bg-destructive/5 px-3 py-2 text-sm text-destructive">
      <span className="min-w-0">
        {address && <span className="block font-medium">{address}</span>}
        <span className="line-clamp-3 break-words">
          {delivery.archived ? tPickup('archived') : t('failedTitle', { label: delivery.label })}
        </span>
      </span>
      {!delivery.archived && (
        <Button size="sm" variant="outline" className="shrink-0" onClick={report.retry}>
          {t('retry')}
        </Button>
      )}
    </div>
  )
}
