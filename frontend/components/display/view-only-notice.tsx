'use client'

/**
 * A read-only account on a PC, before any Ereignis is on the screen: which account this is, that
 * it cannot lead, and the way to another one. Microsoft signs a PC in with the account it knows
 * without asking, so somebody who came to lead would otherwise stand in front of an empty wall.
 *
 * A wall screen with the same account starts with nobody in front of it: the page lets the wall
 * view through after 20 seconds by itself (`useViewOnlyNotice` also keeps it off a screen that has
 * shown an Ereignis). Phones and share links have no such page (`app/display/board/page.tsx`).
 */

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import { ShellLoader } from '@/components/ui/shell-loader'
import { getMicrosoftAuthConfig, logout as endSession, startMicrosoftLogin } from '@/lib/auth-client'
import { useAuth } from '@/lib/contexts/auth-context'
import { useCountdown } from '@/lib/hooks/use-view-only-notice'

const VIEW_ONLY_NOTICE_SECONDS = 20

/** Sign in with another account: Microsoft's list of accounts, or the login form without Microsoft. */
function useSwitchAccount() {
  const t = useTranslations('display.viewOnly')
  const { logout } = useAuth()
  const router = useRouter()
  const [switching, setSwitching] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const switchAccount = async () => {
    setSwitching(true)
    setError(null)
    try {
      if (await getMicrosoftAuthConfig()) {
        // The address first: without an answer the screen stays signed in and keeps its view.
        const address = await startMicrosoftLogin(true)
        // Not the context's logout: the page would leave for the login form on its own.
        await endSession()
        window.location.href = address
        return
      }
      await logout()
      router.push('/login')
    } catch {
      setError(t('switchFailed'))
      setSwitching(false)
    }
  }
  return { switchAccount, switching, error }
}

export function ViewOnlyNotice({ onDismiss }: { onDismiss: () => void }) {
  const t = useTranslations('display.viewOnly')
  const { user } = useAuth()
  const { switchAccount, switching, error } = useSwitchAccount()
  const left = useCountdown(VIEW_ONLY_NOTICE_SECONDS, switching, onDismiss)

  return (
    <div className="flex h-full items-center justify-center p-6">
      <section
        aria-labelledby="view-only-title"
        className="w-full max-w-[520px] rounded-lg border border-border bg-card px-8 py-8 text-center"
      >
        <h1 id="view-only-title" className="text-xl font-semibold">{t('title')}</h1>
        <p className="mt-3 break-words text-sm text-muted-foreground">
          {t.rich('signedInAs', {
            name: user?.display_name?.trim() || user?.username || '',
            strong: (name) => <strong className="font-semibold text-foreground">{name}</strong>,
          })}
        </p>
        {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <Button disabled={switching} onClick={() => void switchAccount()}>
            {switching && <ShellLoader className="size-4" />}
            {t('switchAccount')}
          </Button>
          <Button variant="outline" disabled={switching} onClick={onDismiss}>
            {t('justWatch')}
          </Button>
        </div>
        <p className="mt-4 text-xs tabular-nums text-muted-foreground">{t('goesOn', { seconds: left })}</p>
      </section>
    </div>
  )
}

/** The same way out, small, under the empty wall: for whoever comes after the notice went by itself. */
export function ViewOnlyLine() {
  const t = useTranslations('display.viewOnly')
  const { user } = useAuth()
  const { switchAccount, switching, error } = useSwitchAccount()
  return (
    <div className="mt-4 flex max-w-sm flex-col items-center gap-1 text-sm text-muted-foreground">
      <p className="break-words">{t('line', { name: user?.display_name?.trim() || user?.username || '' })}</p>
      <Button variant="link" disabled={switching} onClick={() => void switchAccount()}>
        {t('switchAccount')}
      </Button>
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </div>
  )
}
