'use client'

/**
 * EventClock — the board's primary clock, with a labelled mode menu.
 *
 * The pill used to show the wall clock and nothing else, which answers "what
 * time is it" but not "how long have we been at this" — and on a long Lage the
 * second question is the one that gets asked. Three modes, one at a time:
 *
 *   Dauer  ⏳  how long since the Ereignis started
 *   Zeit   🕐  the wall clock (default — it is what the pill always was)
 *   Start  🚩  when the Ereignis started
 *
 * Modelled on KP Front's Einsatzuhr, and deliberately a LABELLED menu rather
 * than tap-to-cycle: each row names its mode AND shows its current value, so
 * the reading is never ambiguous at 3am. A distinct icon per mode means the
 * pill itself says which of the three you are looking at. The choice is
 * per-device (localStorage), like the other board view preferences.
 *
 * With no event selected there is nothing to measure from, so it falls back to
 * the plain wall clock and hides the menu.
 */

import { formatTime } from '@/lib/format-time'
import { useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { Clock, Hourglass, Flag, Check, ChevronDown } from 'lucide-react'

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useCurrentTime } from '@/lib/hooks/use-current-time'
import { useIntlLocale } from '@/lib/date-locale'
import { useEvent } from '@/lib/contexts/event-context'
import { readItem, writeItem } from '@/lib/utils/safe-storage'
import { cn } from '@/lib/utils'
import { formatDuration } from '@/lib/duration'

export type EventClockMode = 'duration' | 'time' | 'start'

const MODES: EventClockMode[] = ['duration', 'time', 'start']
const MODE_ICON = { duration: Hourglass, time: Clock, start: Flag } as const
const STORAGE_KEY = 'kp-board-clockMode'

function isMode(value: string | null): value is EventClockMode {
  return value === 'duration' || value === 'time' || value === 'start'
}


const PILL = 'flex items-center gap-2 rounded-lg bg-secondary/50 px-3 py-1.5'

/**
 * The plain wall-clock pill, ticking on its own. A page that shows a clock
 * must mount THIS rather than hold a 1 s timer in its own state: the map page
 * did, and re-rendered itself, the map and every marker once a second.
 */
export function WallClock({ className }: { className?: string }) {
  const { currentTime, isMounted } = useCurrentTime()
  const intlLocale = useIntlLocale()
  return (
    <div className={cn(PILL, className)}>
      <Clock className="h-4 w-4 text-muted-foreground" />
      <span className="font-mono text-base font-semibold tabular-nums">
        {isMounted && currentTime ? currentTime.toLocaleTimeString(intlLocale) : '--:--:--'}
      </span>
    </div>
  )
}

export function EventClock({ className }: { className?: string }) {
  const t = useTranslations('kanban.clock')
  const intlLocale = useIntlLocale()
  const { currentTime, isMounted } = useCurrentTime()
  const { selectedEvent, isEventLoaded } = useEvent()

  const [mode, setMode] = useState<EventClockMode>('time')
  useEffect(() => {
    const saved = readItem(STORAGE_KEY)
    if (isMode(saved)) setMode(saved)
  }, [])
  const pickMode = (next: EventClockMode) => {
    setMode(next)
    writeItem(STORAGE_KEY, next)
  }

  const startedAt = selectedEvent?.created_at ?? null
  const wallClock = isMounted && currentTime ? currentTime.toLocaleTimeString(intlLocale) : '--:--:--'

  const valueFor = (m: EventClockMode): string => {
    if (m === 'time') return wallClock
    if (!startedAt || !isMounted || !currentTime) return '--:--'
    if (m === 'start') return formatTime(startedAt, intlLocale)
    // "12'" / "1h 4'" / "1d 10h" — the board notation, like every other duration.
    return formatDuration(currentTime.getTime() - startedAt.getTime())
  }

  const ActiveIcon = MODE_ICON[mode]

  // No Ereignis, no reference point — degrade to exactly the old wall clock.
  // Not while the selection is still being restored: the pill then stands at its full width with
  // its menu, so the search beside it does not step aside when the Ereignis arrives.
  if (!startedAt && isEventLoaded) return <WallClock className={className} />

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn(PILL, 'transition-colors hover:bg-secondary', className)}
          title={t('menuLabel')}
          aria-label={`${t(`modes.${mode}`)}: ${valueFor(mode)}`}
        >
          <ActiveIcon className="h-4 w-4 text-muted-foreground" />
          {/* «59'» → «1h 0'» → «10h 12'»: the running duration keeps the room of its longest form,
              or the search beside the clock moves with it. */}
          <span className={cn('font-mono text-base font-semibold tabular-nums', mode === 'duration' && 'min-w-[7ch]')}>
            {valueFor(mode)}
          </span>
          <ChevronDown className="h-3 w-3 text-muted-foreground opacity-60" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {MODES.map((m) => {
          const Icon = MODE_ICON[m]
          return (
            <DropdownMenuItem key={m} onSelect={() => pickMode(m)} className="cursor-pointer gap-2">
              <Icon className="h-3.5 w-3.5 text-muted-foreground" />
              <span className="flex-1">{t(`modes.${m}`)}</span>
              <span className="font-mono text-xs tabular-nums text-muted-foreground">{valueFor(m)}</span>
              {mode === m && <Check className="h-3.5 w-3.5" />}
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
