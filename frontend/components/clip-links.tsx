'use client'

import { CirclePlay, ExternalLink, Play } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { clipForHeading, clipSiteHref, formatClipLength, getClipsUrl } from '@/lib/help-clips'

/**
 * The «Video: …» line under a help heading that has a clip (lib/help-clips.ts). Renders
 * nothing for a heading without one, or when the deployment switched the clip site off.
 * Used by the `h2`/`h3` renderers of app/help/page.tsx.
 */
export function HelpClipLink({ headingId }: { headingId: string }) {
  const t = useTranslations('help.page')
  const base = getClipsUrl()
  const clip = clipForHeading(headingId)
  if (!base || !clip) return null
  return (
    <p className="mt-0 mb-3 text-sm">
      <a
        href={clipSiteHref(base, clip.clip)}
        target="_blank"
        rel="noopener"
        className="inline-flex items-center gap-1.5 font-medium text-foreground underline underline-offset-2 hover:decoration-2"
      >
        <Play className="size-3 fill-current" aria-hidden />
        {t('clipLink', { title: clip.title, length: formatClipLength(clip.seconds) })}
        <ExternalLink className="size-3.5 text-muted-foreground" aria-hidden />
      </a>
    </p>
  )
}

/**
 * The user menu's «Videoanleitungen» row: the clip site on KP Rück's catalogue, in a new tab.
 * Absent when the deployment switched the clip site off. Must sit inside a DropdownMenu.
 */
export function VideoGuidesMenuItem() {
  const t = useTranslations('nav.userMenu')
  const base = getClipsUrl()
  if (!base) return null
  return (
    <DropdownMenuItem asChild>
      <a href={clipSiteHref(base)} target="_blank" rel="noopener" className="cursor-pointer">
        <CirclePlay className="mr-2 h-4 w-4" />
        <span>{t('videoGuides')}</span>
        <ExternalLink className="ml-auto h-3.5 w-3.5" aria-hidden />
      </a>
    </DropdownMenuItem>
  )
}
