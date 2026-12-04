"use client"

import { useState } from 'react'
import { ArrowRight, ChevronRight, CloudRain, Plus } from 'lucide-react'
import { useLocale, useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { LevelDot } from '@/components/map/weather-warning-chip'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { ShellLoader } from '@/components/ui/shell-loader'
import { useIntlLocale } from '@/lib/date-locale'
import { preparedEventName } from '@/lib/warning-offer'
import { formatWeatherTime, warningText, type WeatherWarning } from '@/lib/weather'

/**
 * The no-Ereignis start card while a MeteoSchweiz warning of level 3 or higher is in force
 * (block 32 C, owner pick 04.12.2026). The card makes the offer itself: the warning in the map
 * chip's form, its level, validity and source, and «Ereignis vorbereiten» as the card's one ink
 * button – it creates the Ereignis (`onPrepare`, the name from `preparedEventName`) and the board
 * opens its Setup-Checkliste, the Standby-Nachricht first. Nothing is sent. «Nicht jetzt»
 * (`onDecline`) brings back today's card for this warning. Today's two actions stay, quiet.
 * Rendered by `EventSelectionEmptyState` only.
 */
export function WarningOfferCard({
  warning,
  now,
  onPrepare,
  onDecline,
  onCreateByHand,
  onShowEvents,
}: {
  warning: WeatherWarning
  now: number
  onPrepare: (name: string) => Promise<void>
  onDecline: () => void
  onCreateByHand: () => void
  onShowEvents: () => void
}) {
  const t = useTranslations('events.emptyState')
  const tWeather = useTranslations('map.weather')
  const locale = useLocale()
  const intlLocale = useIntlLocale()
  const [preparing, setPreparing] = useState(false)
  const text = warningText(warning, locale)
  const name = preparedEventName(warning, new Date(now))
  const at = (iso: string) => formatWeatherTime(iso, intlLocale, now)
  const valid = warning.onset
    ? warning.expires
      ? t('offer.validFromTo', { from: at(warning.onset), to: at(warning.expires) })
      : t('offer.validFrom', { from: at(warning.onset) })
    : null

  const prepare = async () => {
    setPreparing(true)
    try {
      await onPrepare(name)
    } catch (error) {
      toast.error(t('offer.failed'), { description: error instanceof Error ? error.message : undefined })
      setPreparing(false)
    }
  }

  return (
    <Card className="w-full max-w-2xl animate-fade-in-up" data-testid="event-start-warning-offer">
      <CardContent className="space-y-5 p-6 text-center md:p-12">
        <div className="flex justify-center">
          <div className="rounded-full bg-muted p-4 md:p-5">
            <CloudRain className="h-10 w-10 text-muted-foreground md:h-12 md:w-12" aria-hidden="true" />
          </div>
        </div>

        <div className="space-y-3">
          <h1 className="text-2xl font-bold tracking-tight md:text-3xl">{t('offer.title')}</h1>
          {/* The warning in the map chip's form: dot and the source's own word. Its validity
              stands once, in full, on the line below. */}
          <p className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1 text-xs font-medium">
            <LevelDot level={warning.level} />
            <span className="min-w-0 truncate">{text.event || text.headline}</span>
          </p>
          <p className="text-sm text-muted-foreground">
            {[warning.level >= 4 ? tWeather('level4') : tWeather('level3'), valid, tWeather('sourceMeteoswiss')]
              .filter(Boolean)
              .join(' · ')}
          </p>
          <p className="mx-auto max-w-lg text-base text-muted-foreground">
            {t.rich('offer.body', {
              name,
              // The name never breaks inside its date.
              b: (chunks) => <span className="whitespace-nowrap font-semibold text-foreground">{chunks}</span>,
            })}
          </p>
        </div>

        <div className="flex flex-col justify-center gap-3 pt-2 sm:flex-row">
          <Button size="lg" className="min-h-[52px]" onClick={() => void prepare()} disabled={preparing}>
            {preparing && <ShellLoader className="size-4" />}
            {t('offer.prepare')}
            {!preparing && <ArrowRight className="size-4" />}
          </Button>
          <Button size="lg" variant="outline" className="min-h-[52px]" onClick={onDecline} disabled={preparing}>
            {t('offer.notNow')}
          </Button>
        </div>

        {/* Today's two actions, quiet: the loudest button must not open a second Ereignis by hand.
            They wait while the preparation runs – it ends by opening the board. */}
        <div className="flex flex-wrap justify-center gap-2">
          <Button variant="ghost" onClick={onCreateByHand} disabled={preparing}>
            <Plus className="size-4" />
            {t('createButton')}
          </Button>
          <Button variant="ghost" onClick={onShowEvents} disabled={preparing}>
            {t('viewButton')}
            <ChevronRight className="size-4" />
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}
