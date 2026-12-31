'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import type { ComponentProps } from 'react'

import { afterLevelClosed } from '@/lib/hooks/use-history-level'

interface LevelLinkProps extends Omit<ComponentProps<typeof Link>, 'href' | 'onNavigate'> {
  href: string
  /** Close the sheet or detail the link is in. */
  onLeave: () => void
}

/**
 * A link to another page, inside something that stands on its own history entry
 * (`useHistoryLevel`): the tap closes that first, and the page follows once its entry is gone.
 * A modified click (a new tab) closes nothing.
 */
export function LevelLink({ href, onLeave, ...props }: LevelLinkProps) {
  const router = useRouter()
  return (
    <Link
      href={href}
      onNavigate={(event) => {
        event.preventDefault()
        onLeave()
        afterLevelClosed(() => router.push(href))
      }}
      {...props}
    />
  )
}
