'use client'

import { Suspense, useLayoutEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import RekoForm from '@/components/reko/reko-form'
import { Button } from '@/components/ui/button'
import { FeldIdentityBar, readFeldName } from '@/components/feld/feld-identity-bar'
import { LinkPageHeader } from '@/components/link-page/link-page'
import { ArrowLeft } from 'lucide-react'
import { LoadingStatus } from '@/components/ui/shell-loader'

export default function RekoPage() {
  const router = useRouter()
  const t = useTranslations('reko.common')
  // Who is filing. Read from the cookie rather than the URL: the name belongs
  // to the device, and a URL gets pasted, shared and logged.
  const [name, setName] = useState<string | null>(null)
  // «Zurück» only where there is somewhere to go back to. A Reko link opened
  // straight from an alarm or a QR code has no history, and the old fallback
  // `/` sent an unauthenticated phone to the login screen.
  const [canGoBack, setCanGoBack] = useState(false)
  // Both are facts of this device, so the served page has neither: its header stays an empty bar
  // until they are read – a title drawn before that would step aside for «Zurück».
  const [read, setRead] = useState(false)
  useLayoutEffect(() => {
    setName(readFeldName())
    setCanGoBack(window.history.length > 1)
    setRead(true)
  }, [])

  const back = canGoBack ? (
    <Button variant="ghost" size="sm" onClick={() => router.back()} className="min-h-11 shrink-0 -ml-1">
      <ArrowLeft className="size-3.5" />
      {t('back')}
    </Button>
  ) : null

  return (
    // `pb-nav-reserve`: the form's fixed footer (status + «übermitteln») publishes its height.
    <div className="min-h-dvh bg-background pb-nav-reserve">
      {/* A Reko auftrag opened from `/feld` navigates out of it, and the form
          used to arrive with nothing but a back button — a different app as far
          as the crew could tell. The same bar rides along when the device knows
          who it is; a Reko opened from the board's own link still gets the bare
          back button, because there nobody has named themselves. */}
      {/* Opened from the board's own link (nobody named on this device): the shared
          link-page header with the back button, not a bare button over the form. */}
      {name ? (
        <FeldIdentityBar name={name} subtitle={t('title')}>
          {back}
        </FeldIdentityBar>
      ) : (
        <LinkPageHeader leading={back} title={read && t('title')} />
      )}

      <div className="max-w-md mx-auto px-4 pt-4">

        <Suspense fallback={<RekoFormSkeleton />}>
          <RekoFormContent />
        </Suspense>
      </div>
    </div>
  )
}

function RekoFormContent() {
  return <RekoForm />
}

function RekoFormSkeleton() {
  const tLoading = useTranslations('common')
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-center py-12">
        <LoadingStatus size="surface" className="text-sm">{tLoading('loading')}</LoadingStatus>
      </div>
    </div>
  )
}
