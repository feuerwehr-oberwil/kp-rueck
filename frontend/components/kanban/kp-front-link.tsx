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
import Image from 'next/image'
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
import { usePhotoViewer, useRegisterPhotos } from '@/lib/hooks/use-photo-viewer'
import { WALL_TEXT_WRAP } from '@/lib/kanban-utils'
import { rapportIsInFront } from '@/lib/rapport-visibility'
import { rekoPhotoUrl } from '@/lib/reko-photos'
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
          {link.present.length > 0 && (
            <Row label={t('present', { count: link.present.length })}>
              {link.present.map((person) => (person.leads ? t('presentLeads', { name: person.name }) : person.name)).join(', ')}
            </Row>
          )}
          {link.leader_name && !link.present.some((person) => person.leads) && <Row label={t('leader')}>{link.leader_name}</Row>}
          {link.on_site_since && <Row label={t('onSite')}>{time(link.on_site_since)}</Row>}
          {link.address_differs && (
            <Row label={t('addressDiffers')}>
              <AddressText text={link.address_differs} />
            </Row>
          )}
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
          {link.photos.length > 0 && <FrontPhotos photos={link.photos} />}
          {heard && !link.rapport_in_front && link.present.length === 0 && !link.summary && !link.leader_name && (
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

      {linked &&
        link.elsewhere.map((person) => {
          const reply = { front_id: link.front_id, action: 'person', personnel_id: person.personnel_id, holder_id: person.holder_id } as const
          return (
            <Question
              key={person.personnel_id}
              title={t('elsewhereTitle', { name: person.name })}
              actions={
                canEdit && (
                  <>
                    <Button size="sm" className={FILLED} disabled={busy} onClick={() => void answer({ ...reply, take: true })}>
                      {t('elsewhereMove')}
                    </Button>
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => void answer({ ...reply, take: false })}>
                      {t('elsewhereStay', { holder: person.holder })}
                    </Button>
                  </>
                )
              }
            >
              <p>{person.since ? t('elsewhereFront', { time: time(person.since) }) : t('elsewhereFrontNow')}</p>
              <p>{t('elsewhereHere', { holder: person.holder })}</p>
            </Question>
          )
        })}

      {linked && link.contact_question && (
        <ContactQuestion operation={operation} canEdit={canEdit} busy={busy} answer={answer} link={link} theirs={link.contact_question} />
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

      {busy && (
        <p role="status" className="text-xs text-muted-foreground">
          {t('saving')}
        </p>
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

type LinkView = NonNullable<Operation['kpFrontLink']>

/** The contact was changed in both apps: both values, and one tap for one of them. */
function ContactQuestion({
  operation,
  canEdit,
  busy,
  answer,
  link,
  theirs,
}: {
  operation: Operation
  canEdit: boolean
  busy: boolean
  answer: (reply: ApiKpFrontAnswer) => Promise<void>
  link: LinkView
  theirs: NonNullable<LinkView['contact_question']>
}) {
  const t = useTranslations('kanban.kpFrontLink')
  const words = (name: string, phone: string) => [name, phone].map((part) => part.trim()).filter(Boolean).join(' · ') || t('contactEmpty')
  const reply = { front_id: link.front_id, action: 'contact', contact: theirs } as const
  return (
    <Question
      title={t('contactTitle')}
      actions={
        canEdit && (
          <>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void answer({ ...reply, take: true })}>
              {t('contactTake')}
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void answer({ ...reply, take: false })}>
              {t('contactKeep')}
            </Button>
          </>
        )
      }
    >
      <p>{`${t('contactHere')}: ${words(operation.contact, operation.contactPhone)}`}</p>
      <p>{`${t('inFront')}: ${words(theirs.name, theirs.phone)}`}</p>
    </Question>
  )
}

/** The photos KP Front took; a tap opens the card's photo viewer. */
function FrontPhotos({ photos }: { photos: LinkView['photos'] }) {
  const t = useTranslations('kanban.kpFrontLink')
  const open = usePhotoViewer()
  useRegisterPhotos(
    'front',
    photos.map(({ incident_id, filename }) => ({
      group: 'front' as const,
      filename,
      src: rekoPhotoUrl(incident_id, filename),
      by: null,
      at: null,
    })),
  )
  return (
    <Row label={t('photos', { count: photos.length })}>
      <span className="flex flex-wrap gap-1.5">
        {photos.map(({ incident_id, filename }, index) => (
          <button
            key={filename}
            type="button"
            disabled={!open}
            onClick={() => open?.('front', filename)}
            className="relative size-14 overflow-hidden rounded-md hover:opacity-80"
          >
            {/* unoptimized: the backend's origin is not known at build time */}
            <Image src={rekoPhotoUrl(incident_id, filename)} alt={t('photoAlt', { number: index + 1 })} fill sizes="56px" unoptimized className="object-cover" />
          </button>
        ))}
      </span>
    </Row>
  )
}

/** «aus KP Front · 19:20» under the contact while the card holds the one from there. */
export function ContactFromFront({ operation }: { operation: Operation }) {
  const t = useTranslations('kanban.kpFrontLink')
  const locale = useIntlLocale()
  const at = operation.kpFrontLink?.contact_from_front_at
  if (!at) return null
  return <p className="text-xs text-muted-foreground">{t('contactFrom', { time: formatTime(new Date(at), locale) })}</p>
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
