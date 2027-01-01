'use client'

/**
 * «Check-in-Aushang» (admin only): the one QR that hangs in the Magazin and always opens the
 * check-in of the open real Ereignis. Make it, print it on A4, replace it – replacing ends the
 * old one at once (`backend/app/services/checkin_poster.py`).
 */

import { useState } from 'react'
import { createPortal } from 'react-dom'
import { Printer, QrCode, RefreshCw } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { QRCodeSVG } from 'qrcode.react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { SettingCard } from '@/components/settings/setting-row'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { RetryNotice } from '@/components/ui/retry-notice'
import { LoadingStatus, ShellLoader } from '@/components/ui/shell-loader'
import { apiClient } from '@/lib/api-client'
import { useIntlLocale } from '@/lib/date-locale'
import { queryKeys } from '@/lib/query/keys'
import { useReader } from '@/lib/query/reader'

export function CheckInPosterCard() {
  const t = useTranslations('settings.checkInPoster')
  const intlLocale = useIntlLocale()
  const key = queryKeys.checkInPoster.for(useReader())
  const queryClient = useQueryClient()
  const poster = useQuery({ queryKey: key, queryFn: () => apiClient.getCheckInPoster() })
  const replace = useMutation({
    mutationFn: () => apiClient.replaceCheckInPoster(),
    onSuccess: (made) => queryClient.setQueryData(key, made),
  })
  const [asking, setAsking] = useState(false)

  const made = poster.data
  const url = made && `${window.location.origin}${made.link}`

  return (
    <SettingCard
      title={t('title')}
      subtitle={t('description')}
      action={made === null && (
        <Button onClick={() => replace.mutate()} disabled={replace.isPending}>
          {replace.isPending ? <ShellLoader className="size-4" /> : <QrCode className="size-4" />}
          {t('create')}
        </Button>
      )}
    >
      {replace.isError && !asking && <RetryNotice title={t('failed')} className="mb-3" />}
      {poster.isError && !poster.data ? (
        <RetryNotice title={t('loadFailed')} onRetry={poster.refetch} />
      ) : made === undefined ? (
        <LoadingStatus size="inline" className="text-sm">{t('loading')}</LoadingStatus>
      ) : made && url ? (
        <div className="flex flex-wrap items-center gap-5">
          <div className="rounded-md bg-white p-2">
            <QRCodeSVG value={url} size={112} level="M" title={t('qrTitle')} />
          </div>
          <div className="min-w-0 flex-1 basis-72 space-y-3">
            <p className="text-sm text-muted-foreground">
              {t('valid', {
                date: new Date(made.created_at).toLocaleDateString(intlLocale, { day: '2-digit', month: '2-digit', year: 'numeric' }),
              })}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => window.print()}>
                <Printer className="size-4" />
                {t('print')}
              </Button>
              <Button variant="outline" onClick={() => setAsking(true)}>
                <RefreshCw className="size-4" />
                {t('replace')}
              </Button>
            </div>
          </div>
          {createPortal(<PosterSheet url={url} />, document.body)}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{t('none')}</p>
      )}
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        variant="destructive"
        title={t('replaceTitle')}
        description={t('replaceDescription')}
        cancelText={t('cancel')}
        confirmText={t('replace')}
        onConfirm={async () => {
          await replace.mutateAsync()
        }}
      >
        {replace.isError && <RetryNotice title={t('failed')} />}
      </ConfirmDialog>
    </SettingCard>
  )
}

/** The A4 sheet. Off the screen; the browser's print shows it alone (`.print-alone` in globals.css). */
function PosterSheet({ url }: { url: string }) {
  const t = useTranslations('settings.checkInPoster.sheet')
  return (
    <div className="print-view print-only print-alone bg-white text-center text-black" aria-hidden>
      <div className="flex flex-col items-center gap-10 pt-16">
        <p className="text-[56pt] leading-none font-bold">{t('title')}</p>
        <QRCodeSVG value={url} size={460} level="M" />
        <p className="text-[22pt] leading-snug font-semibold">{t('how')}</p>
        <p className="text-[14pt] leading-snug">{t('hint')}</p>
      </div>
    </div>
  )
}
