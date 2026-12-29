'use client'

import { useQuery } from '@tanstack/react-query'
import { Archive, RefreshCw } from 'lucide-react'
import { useTranslations } from 'next-intl'

import { Button } from '@/components/ui/button'
import { OLD_REKO_DRAFT_KEY, RAPPORT_DRAFT_KEY, RAPPORT_LEFT_OUT_KEY, REKO_DRAFT_KEY } from '@/lib/draft-keys'
import { queryKeys } from '@/lib/query/keys'
import { countKeptPhotos } from '@/lib/waiting-photos'

interface Unsent {
  rapports: number
  rekos: number
  /** Null: this device's photo storage did not answer. */
  photos: number | null
}

/** What this phone holds that the KP has not got, whoever wrote it. */
async function readUnsent(): Promise<Unsent> {
  const keys: string[] = []
  try {
    for (let i = 0; i < localStorage.length; i++) keys.push(localStorage.key(i) ?? '')
  } catch {
    // A browser that keeps nothing holds nothing.
  }
  // A Reko report can have several stored revisions, one per tab: `<key><report>@<owner>/<revision>`.
  const rekos = new Set(keys.filter(key => key.startsWith(REKO_DRAFT_KEY) || key.startsWith(OLD_REKO_DRAFT_KEY)).map(key => key.split('/')[0]))
  return {
    rapports: keys.filter(key => key.startsWith(RAPPORT_DRAFT_KEY) && !key.startsWith(RAPPORT_LEFT_OUT_KEY)).length,
    rekos: rekos.size,
    photos: await countKeptPhotos(),
  }
}

/**
 * The phones and Reko links of an Ereignis end 48 hours after its archiving (`/feld`, `/reko`):
 * why, whom to call (`reason`, the server's sentence), and what is still on this phone. It stays
 * there: the page keeps its token and its drafts. `onRetry` where the page does not ask again by
 * itself.
 */
export function FieldAccessEnded({ reason, onRetry }: { reason: string; onRetry?: () => void }) {
  const t = useTranslations('common.link.ended')
  const tLink = useTranslations('common.link')
  // Read from this phone, not from the server: also without a connection, and fresh each time.
  const { data: unsent } = useQuery({
    queryKey: queryKeys.unsentOnDevice,
    queryFn: readUnsent,
    networkMode: 'always',
    staleTime: 0,
  })
  const waiting = unsent && [
    unsent.rapports > 0 && t('rapports', { count: unsent.rapports }),
    unsent.rekos > 0 && t('rekos', { count: unsent.rekos }),
    unsent.photos === null ? t('photosUnknown') : unsent.photos > 0 && t('photos', { count: unsent.photos }),
  ].filter(Boolean)
  return (
    <div role="status" className="rounded-lg border border-border bg-card p-6 text-center">
      <Archive className="mx-auto mb-3 h-10 w-10 text-muted-foreground" aria-hidden />
      <h2 className="text-lg font-semibold">{t('title')}</h2>
      <p className="mt-2 text-sm text-muted-foreground">{reason}</p>
      {waiting && waiting.length > 0 && (
        <div className="mt-4 rounded-md border border-warning/40 bg-warning/10 p-3 text-left text-sm text-warning-foreground">
          <p className="font-medium">{t('unsentTitle')}</p>
          <ul className="mt-1 list-disc pl-5">
            {waiting.map(line => <li key={String(line)}>{line}</li>)}
          </ul>
          <p className="mt-2">{t('unsentHint')}</p>
        </div>
      )}
      {onRetry && (
        <Button size="lg" variant="outline" className="mt-6 w-full" onClick={onRetry}>
          <RefreshCw aria-hidden="true" />
          {tLink('retry')}
        </Button>
      )}
    </div>
  )
}
