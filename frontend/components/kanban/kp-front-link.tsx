'use client'

/**
 * «Aus KP Front»: what the connected Einsatz of KP Front says about this card, and the questions of
 * the live link (docs/LIVE-LINK.md). Values from there are read here, never typed.
 *
 * Nothing on the card changes before somebody answers, and the first answer counts: a later,
 * different one is refused by the server (`kp_front_link_changed`) and this board reads again.
 * Without a connection the last values stay, pale and with their time. Amber = «schau hin».
 */

import { useState, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'

import { AddressText } from '@/components/kanban/address-text'
import { DetailGroupHeading } from '@/components/kanban/detail-field'
import { Button } from '@/components/ui/button'
import { apiClient } from '@/lib/api-client'
import type { ApiKpFrontAnswer } from '@/lib/api/types/incidents'
import { useOperations, type Operation } from '@/lib/contexts/operations-context'
import { useIntlLocale } from '@/lib/date-locale'
import { formatTime } from '@/lib/format-time'
import { WALL_TEXT_WRAP } from '@/lib/kanban-utils'
import { rapportIsInFront } from '@/lib/rapport-visibility'
import { cn } from '@/lib/utils'

/** One answer at a time; the card is read again after it, also after a refusal. */
function useLinkAnswer(operationId: string) {
  const t = useTranslations('kanban.kpFrontLink')
  const { refreshOperations } = useOperations()
  const [busy, setBusy] = useState(false)
  const answer = async (reply: ApiKpFrontAnswer) => {
    setBusy(true)
    try {
      await apiClient.answerKpFrontLink(operationId, reply)
    } catch (error) {
      toast.error(t('failed'), { description: error instanceof Error ? error.message : undefined })
    }
    await refreshOperations().catch(() => {})
    setBusy(false)
  }
  return { busy, answer }
}

/** The amber box of a question: what differs, then the two answers. */
function Question({ title, children, actions }: { title: string; children: ReactNode; actions: ReactNode }) {
  return (
    <div data-testid="kp-front-question" className="rounded-lg border border-warning/60 bg-warning/15 px-3.5 py-3 text-sm">
      <p className="font-semibold text-warning">{title}</p>
      <div className={cn('mt-1 space-y-0.5', WALL_TEXT_WRAP)}>{children}</div>
      {actions && <div className="mt-2.5 flex flex-wrap gap-2">{actions}</div>}
    </div>
  )
}

const FILLED = 'bg-warning font-semibold text-on-warning hover:bg-warning/90'

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[8rem_minmax(0,1fr)] gap-x-3 text-sm leading-5">
      <dt className="text-xs leading-5 text-muted-foreground">{label}</dt>
      <dd className={WALL_TEXT_WRAP}>{children}</dd>
    </div>
  )
}

export function KpFrontLinkBlock({
  operation,
  canEdit,
  onRequestComplete,
}: {
  operation: Operation
  canEdit: boolean
  /** The board's own way to close a card, with its questions about crew and material. */
  onRequestComplete?: (operationId: string) => void
}) {
  const t = useTranslations('kanban.kpFrontLink')
  const locale = useIntlLocale()
  const { busy, answer } = useLinkAnswer(operation.id)
  const link = operation.kpFrontLink
  const question = operation.kpFrontQuestion
  if (!link && !question) return null

  const time = (iso: string) => formatTime(new Date(iso), locale)
  const linked = link?.status === 'linked'
  // Nothing was heard yet: the connection stands, and there is nothing to show of it.
  const heard = linked && link.as_of
  const bound = [
    ...(operation.crew.length > 0 ? [t('crew')] : []),
    ...operation.vehicles.map((vehicle) => vehicle.name),
  ]

  return (
    <section data-testid="kp-front-link" className="mt-5 space-y-3 border-t border-border pt-4">
      <DetailGroupHeading
        action={
          heard && (
            <span className={cn('text-xs tabular-nums', link.silent ? 'text-warning' : 'text-muted-foreground')}>
              {t(link.silent ? 'silent' : 'asOf', { time: time(heard) })}
            </span>
          )
        }
      >
        {t('title')}
      </DetailGroupHeading>

      {linked && (
        <dl className={cn('space-y-2', link.silent && 'opacity-60')}>
          {link.leader_name && <Row label={t('leader')}>{link.leader_name}</Row>}
          {link.on_site_since && <Row label={t('onSite')}>{time(link.on_site_since)}</Row>}
          {link.summary && (
            <Row label={t('summary')}>
              <span className="whitespace-pre-wrap">{link.summary}</span>
            </Row>
          )}
          {link.rapport_in_front && (
            <Row label={t('rapport')}>
              {link.rapport_done
                ? t('rapportDone')
                : link.rapport_open == null
                  ? t('rapportOpen')
                  : t('rapportMissing', { count: link.rapport_open })}
              {rapportIsInFront(operation) && (
                <span className="block text-xs text-muted-foreground">{t('noRapportHere')}</span>
              )}
            </Row>
          )}
          {heard && !link.rapport_in_front && !link.summary && !link.leader_name && (
            <p className="text-sm text-muted-foreground">{t('nothingYet')}</p>
          )}
        </dl>
      )}
      {linked && !heard && <p className="text-sm text-muted-foreground">{t('nothingYet')}</p>}
      {linked && link.silent && <p className="text-xs text-muted-foreground">{t('silentHint')}</p>}
      {linked && link.offer_own_rapport && canEdit && (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void answer({ front_id: link.front_id, action: 'own_rapport' })}
        >
          {t('ownRapport')}
        </Button>
      )}

      {linked && link.ask_end && link.closed_at && (
        <Question
          title={t('endTitle', { time: time(link.closed_at) })}
          actions={
            canEdit && (
              <>
                {onRequestComplete && (
                  <Button size="sm" className={FILLED} disabled={busy} onClick={() => onRequestComplete(operation.id)}>
                    {t('endClose')}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    void answer({ front_id: link.front_id, action: 'keep_open', closed_at: link.closed_at })
                  }
                >
                  {t('endKeep')}
                </Button>
              </>
            )
          }
        >
          <p>{bound.length > 0 ? t('endBound', { what: new Intl.ListFormat(locale).format(bound), count: bound.length }) : t('endOpen')}</p>
        </Question>
      )}

      {question && (
        <Question
          title={t(question.status === 'which' ? 'whichTitle' : 'sameTitle')}
          actions={
            canEdit &&
            (question.status === 'which' && link ? (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void answer({ front_id: link.front_id, action: 'count' })}
                >
                  {t('whichThis')}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void answer({ front_id: question.front_id, action: 'count' })}
                >
                  {t('whichOther')}
                </Button>
              </>
            ) : (
              <>
                <Button
                  size="sm"
                  className={FILLED}
                  disabled={busy}
                  onClick={() => void answer({ front_id: question.front_id, action: 'connect' })}
                >
                  {t('sameConnect')}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void answer({ front_id: question.front_id, action: 'decline' })}
                >
                  {t('sameOwn')}
                </Button>
              </>
            ))
          }
        >
          {question.status === 'which' && link && (
            <FrontEinsatz label={t('whichThis')} view={link} time={time} />
          )}
          <FrontEinsatz label={t(question.status === 'which' ? 'whichOther' : 'inFront')} view={question} time={time} />
        </Question>
      )}

      {canEdit && link?.status === 'released' && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          {t('released')}
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void answer({ front_id: link.front_id, action: 'reconnect' })}
          >
            {t('reconnect')}
          </Button>
        </div>
      )}
      {canEdit && linked && (
        <Button
          size="sm"
          variant="ghost"
          className="-ml-2.5 text-xs font-normal text-muted-foreground"
          disabled={busy}
          title={t('releaseHint')}
          onClick={() => void answer({ front_id: link.front_id, action: 'release' })}
        >
          {t('release')}
        </Button>
      )}
    </section>
  )
}

/** How a question names an Einsatz of KP Front: its time, title and address. */
function FrontEinsatz({
  label,
  view,
  time,
}: {
  label: string
  view: NonNullable<Operation['kpFrontQuestion']>
  time: (iso: string) => string
}) {
  const what = [view.title, view.address !== view.title ? view.address : null].filter(Boolean).join(' · ')
  return (
    <p>
      {label}
      {': '}
      {view.started_at && `${time(view.started_at)} · `}
      <AddressText text={what} />
    </p>
  )
}

/** The one line on the board's card while the live link waits for an answer; the card opens on a tap. */
export function KpFrontLinkBand({ operation, className }: { operation: Operation; className?: string }) {
  const t = useTranslations('kanban.kpFrontLink')
  const locale = useIntlLocale()
  const { kpFrontLink: link, kpFrontQuestion: question } = operation
  const text = question
    ? t(question.status === 'which' ? 'whichTitle' : 'sameTitle')
    : link?.ask_end && link.closed_at
      ? t('endTitle', { time: formatTime(new Date(link.closed_at), locale) })
      : null
  if (!text) return null
  return (
    <p
      data-testid="kp-front-link-band"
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
  return [question?.status, question?.front_id, link?.ask_end, link?.closed_at, link?.rapport_in_front].join('|')
}
