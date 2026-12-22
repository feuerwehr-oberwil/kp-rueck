"use client"

import { StationSetupStrip } from '@/components/station-setup-strip'
import { useEffect, useMemo } from 'react'
import { Calendar, ChevronRight, Plus } from 'lucide-react'
import { useFormatter, useNow, useTranslations } from 'next-intl'
import { formatAgoSince } from '@/lib/duration'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Kbd } from '@/components/ui/kbd'
import { LoadingStatus } from '@/components/ui/shell-loader'
import { EventsNotLoaded } from '@/components/board-load-error'
import { TrainingBadge } from '@/components/training-mode-chrome'
import { apiEventToEvent, useEvent } from '@/lib/contexts/event-context'
import { apiClient } from '@/lib/api-client'
import { toast } from 'sonner'
import { useIsMobile } from '@/components/ui/use-mobile'
import { recentOpenEvents } from '@/lib/recent-events'
import type { Event } from '@/lib/types/incidents'
import { useAuth } from '@/lib/contexts/auth-context'
import { useWeather } from '@/lib/hooks/use-weather'
import { usePersistedState } from '@/lib/hooks/use-persisted-state'
import { declineWarning, isDeclinedWarningList, warningToOffer, type DeclinedWarning } from '@/lib/warning-offer'
import { WarningOfferCard } from './warning-offer-card'

/** The warnings this device answered «Nicht jetzt» to (`lib/warning-offer.ts`). */
const DECLINED_WARNINGS_KEY = 'kp-start-declinedWarnings'
const NO_DECLINED: DeclinedWarning[] = []

/**
 * The board's start screen when no Ereignis is chosen (fresh browser, after a logout).
 * An open Ereignis active in the last 24 h is a row to continue; the most recently active
 * one carries the ink «Öffnen» and ↵ (UX-DESKTOP-06 – at 3 am the loudest button must not
 * split the storm evening into two Ereignisse). None → the fallback card, where «Neues
 * Ereignis» is the main action. Rendered by `app/page.tsx` only.
 *
 * On a phone there is no «Neues Ereignis» (owner, 14.11.2026: the phone only switches the
 * Ereignis – it is opened on the desk), so the fallback card's main action is «Ereignisse
 * anzeigen» and its line says where a new one is opened.
 *
 * With no Ereignis open and a MeteoSchweiz warning of level 3 or higher in force, an editor's
 * desk gets the offer instead of the fallback card (`WarningOfferCard`, block 32 C); «Nicht
 * jetzt» brings the fallback card back for that warning.
 *
 * A list that was never read is no «no Ereignis open»: `EventsNotLoaded`, without a way to open a
 * second one.
 */
export function EventSelectionEmptyState() {
  const t = useTranslations('events')
  const tTraining = useTranslations('kanban')
  const format = useFormatter()
  const now = useNow({ updateInterval: 60_000 })
  const tDuration = useTranslations('common.duration')
  const router = useRouter()
  const { events, isLoading, error, setSelectedEvent, createEvent, refreshEvents } = useEvent()
  const canCreate = !useIsMobile()
  const { isEditor } = useAuth()

  const recent = useMemo(() => recentOpenEvents(events, now), [events, now])
  const first = recent[0]

  // The storm-warning offer: only where the fallback card would stand, for an editor at a desk –
  // and only on a list that was read: a failed read is no proof that nothing is open.
  const offerPossible = canCreate && isEditor && !isLoading && !error && !first
  const { weather, now: weatherNow } = useWeather({ active: offerPossible })
  const [declined, setDeclined] = usePersistedState(DECLINED_WARNINGS_KEY, NO_DECLINED, isDeclinedWarningList)
  const offer = offerPossible ? warningToOffer(weather, weatherNow, declined) : null

  const open = (event: Event) => {
    setSelectedEvent(event)
    router.push('/')
  }

  // ↵ opens the first row – only while nothing else has focus, so Enter on a focused
  // «Neues Ereignis» (or anywhere in an open dialog/palette) stays that control's own.
  useEffect(() => {
    if (!first) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.defaultPrevented || e.isComposing || e.repeat) return
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
      if (e.target !== document.body) return
      e.preventDefault()
      setSelectedEvent(first)
      router.push('/')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [first, setSelectedEvent, router])

  const opened = (event: Event) => {
    const at = new Date(event.created_at)
    const time = format.dateTime(at, { hour: '2-digit', minute: '2-digit' })
    const yesterday = new Date(now)
    yesterday.setDate(now.getDate() - 1)
    if (at.toDateString() === now.toDateString()) return t('emptyState.openedToday', { time })
    if (at.toDateString() === yesterday.toDateString()) return t('emptyState.openedYesterday', { time })
    return t('emptyState.openedOn', { date: format.dateTime(at, { day: '2-digit', month: '2-digit' }), time })
  }

  return (
    // `min-h-full` of the shell's <main>, never `h-screen`: the shell is `h-dvh`, and on iOS
    // Safari 100vh is the LARGE viewport (toolbar collapsed) — taller than the dvh <main> it sits
    // in while the toolbar shows, so a screen that fits scrolled by the difference (owner,
    // iPhone, 02.10.2026). `min-` so a short landscape phone can still scroll to the buttons.
    <div className="flex min-h-full flex-col items-center justify-center gap-4 bg-background p-4">
      {/* A freshly claimed board lands here: what the station still has to set up (admin only). */}
      <StationSetupStrip className="w-full max-w-2xl" />
      {error !== null && events.length === 0 ? (
        <EventsNotLoaded />
      ) : isLoading && events.length === 0 ? (
        <LoadingStatus size="surface" className="text-sm">{t('emptyState.loading')}</LoadingStatus>
      ) : offer ? (
        <WarningOfferCard
          warning={offer}
          now={weatherNow}
          onPrepare={async (name) => {
            // The list is from when this card came up; another desk may have opened one since.
            // Then that one opens – one storm, one Ereignis.
            const fresh = recentOpenEvents((await apiClient.getEvents(true)).events.map(apiEventToEvent), new Date())
            if (fresh[0]) {
              toast.info(t('emptyState.offer.alreadyOpen', { name: fresh[0].name }))
              void refreshEvents()
              open(fresh[0])
              return
            }
            // Opened like «Neues Ereignis» does: real, Divera alarms attached. The board then
            // opens the new Ereignis's Setup-Checkliste by itself, the Standby-Nachricht first.
            open(await createEvent(name, false, true))
          }}
          onDecline={() => setDeclined((list) => declineWarning(list, offer, weatherNow))}
          onCreateByHand={() => router.push('/events?action=create')}
          onShowEvents={() => router.push('/events')}
        />
      ) : first ? (
        <Card className="w-full max-w-2xl animate-fade-in-up" data-testid="event-start-recent">
          <CardContent className="space-y-5 p-6 md:p-10">
            <div className="space-y-2">
              <h1 className="text-2xl font-bold tracking-tight md:text-3xl">{t('emptyState.title')}</h1>
              <p className="text-base text-muted-foreground">{t('emptyState.recentDescription')}</p>
            </div>

            <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
              {recent.map((event) => (
                <li key={event.id} className="flex items-center gap-4 px-4 py-3.5">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="min-w-0 break-words text-[15px] font-semibold">{event.name}</span>
                      {event.training_flag && <TrainingBadge label={tTraining('dashboard.training')} />}
                    </div>
                    <p className="mt-0.5 text-sm tabular-nums text-muted-foreground">
                      {t('page.incidentCountShort', { count: event.incident_count })}
                      {' · '}
                      {opened(event)}
                      {' · '}
                      {t('emptyState.lastActive', { rel: formatAgoSince(new Date(event.last_activity_at), tDuration, now.getTime()) })}
                    </p>
                  </div>
                  <Button
                    variant={event === first ? 'default' : 'outline'}
                    className="shrink-0"
                    onClick={() => open(event)}
                    aria-keyshortcuts={event === first ? 'Enter' : undefined}
                    aria-label={`${event.name}: ${t('emptyState.open')}`}
                  >
                    {t('emptyState.open')}
                    {event === first && (
                      <Kbd aria-hidden className="bg-action-foreground/15 text-current">↵</Kbd>
                    )}
                  </Button>
                </li>
              ))}
            </ul>

            <div className="flex flex-wrap items-center gap-2">
              {canCreate && (
                <Button variant="outline" onClick={() => router.push('/events?action=create')}>
                  <Plus className="size-4" />
                  {t('emptyState.createButton')}
                </Button>
              )}
              <Button variant="ghost" className="ml-auto" onClick={() => router.push('/events')}>
                {t('emptyState.allEvents')}
                <ChevronRight className="size-4" />
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <Card className="w-full max-w-2xl animate-fade-in-up" data-testid="event-start-fallback">
          <CardContent className="space-y-5 p-6 text-center md:p-12">
            {/* A neutral tile, standing still: red means priority and danger here, and a pulse
                says «something is happening» — neither is true of an empty start screen. */}
            <div className="flex justify-center">
              <div className="rounded-full bg-muted p-4 md:p-5">
                <Calendar className="h-10 w-10 text-muted-foreground md:h-12 md:w-12" aria-hidden="true" />
              </div>
            </div>

            <div className="space-y-3">
              <h1 className="text-2xl font-bold tracking-tight md:text-3xl">{t('emptyState.title')}</h1>
              <p className="mx-auto max-w-md text-base text-muted-foreground">
                {t(canCreate ? 'emptyState.description' : 'emptyState.descriptionPhone')}
              </p>
            </div>

            <div className="flex flex-col justify-center gap-3 pt-2 sm:flex-row">
              {canCreate && (
                <Button size="lg" className="min-h-[52px] hover-delight" onClick={() => router.push('/events?action=create')}>
                  <Plus className="size-4" />
                  {t('emptyState.createButton')}
                </Button>
              )}
              <Button
                size="lg"
                variant={canCreate ? 'outline' : 'default'}
                className="min-h-[52px] hover-delight"
                onClick={() => router.push('/events')}
              >
                {t('emptyState.viewButton')}
                <ChevronRight className="size-4" />
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  )
}
