'use client'

import { useTranslations } from 'next-intl'

import { LoadingStatus } from '@/components/ui/shell-loader'
import { RetryNotice } from '@/components/ui/retry-notice'
import type { UnsentReport } from '@/lib/hooks/use-feld-places'

/**
 * A report the crew left behind before the KP had it: under its row of the /feld list, or with
 * its `address` for a Schadenplatz that left the list. An archived Ereignis takes no report, so there is no retry for it.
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
    <RetryNotice
      className="mt-1"
      title={
        <>
          {address && <span className="block">{address}</span>}
          <span className="line-clamp-3 font-normal">
            {delivery.archived ? tPickup('archived') : t('failedTitle', { label: delivery.label })}
          </span>
        </>
      }
      label={t('retry')}
      onRetry={delivery.archived ? undefined : report.retry}
    />
  )
}
