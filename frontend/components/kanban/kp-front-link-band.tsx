'use client'

/** The live link to KP Front on the board's card itself. Apart from the block of the open card
 *  (`kp-front-link`), which the first screen does not need. */

import type { MouseEventHandler } from 'react'
import { useTranslations } from 'next-intl'

import type { Operation } from '@/lib/contexts/operations-context'
import { useIntlLocale } from '@/lib/date-locale'
import { formatTime } from '@/lib/format-time'
import { cn } from '@/lib/utils'

/** The one line on the board's card while the live link waits for an answer. A tap opens the card;
 *  `onOpen` opens it where the answers are. */
export function KpFrontLinkBand({
  operation,
  onOpen,
  className,
}: {
  operation: Operation
  onOpen?: MouseEventHandler
  className?: string
}) {
  const t = useTranslations('kanban.kpFrontLink')
  const locale = useIntlLocale()
  const { kpFrontLink: link, kpFrontQuestion: question } = operation
  const [person] = link?.elsewhere ?? []
  const text = question
    ? t(question.status === 'which' ? 'whichTitle' : 'sameTitle')
    : person
      ? t('elsewhereTitle', { name: person.name })
      : link?.contact_question?.ask
        ? t('contactTitle')
    : link?.ask_end && link.closed_at
      ? t('endTitle', { time: formatTime(new Date(link.closed_at), locale) })
      : null
  if (!text) return null
  return (
    <p
      data-testid="kp-front-link-band"
      onClick={onOpen}
      className={cn(
        'rounded-md border border-warning/60 bg-warning/15 px-2.5 py-1.5 text-xs font-medium leading-snug text-warning',
        className,
      )}
    >
      {text}
    </p>
  )
}

/** What the card draws of the link, as one value for its memo comparison. */
export function linkMark({ kpFrontLink: link, kpFrontQuestion: question }: Operation): string {
  return [question?.status, question?.front_id, link?.ask_end, link?.closed_at, link?.rapport_in_front, link?.elsewhere.map((p) => p.personnel_id), link?.contact_question?.ask].join('|')
}
