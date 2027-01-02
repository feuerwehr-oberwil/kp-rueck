'use client'

/**
 * The time wheel – KP Front's 24 h picker (`WheelPicker.tsx` there), in Rück's components.
 *
 * `DateTimeField` is the field: a button that reads «01.01. 18:52» (or a word such as «ab Beginn»,
 * `token`) and opens the picker at itself. Inside: a bounded day column, hour and minute.
 *
 * - A finger gets the wheels; a tap on the time under the band swaps them for a typed field
 *   («23:39», the colon comes by itself). A mouse gets the typed field first.
 * - «Jetzt» stamps the clock, «OK» takes what the wheels show; both close. With a `preview`,
 *   «Jetzt» only puts the clock into the field: «OK» takes what the preview said. There is no save
 *   button beside the field: the commit is the change.
 * - `shortcut` and `clear` are answers that are no clock reading («ab Beginn 17:26», «noch da»):
 *   tabs above the wheels, pressed while they are the value.
 * - `note` says what is wrong with a time and keeps «OK» and «Jetzt» from taking it.
 * - `preview` says, above «OK», what the time on show will do («12 Personen erhalten Von 16:00.»).
 * - `trigger` is another button than the field's own, for a time that has no field to stand in.
 *
 * Always 24 h, on every device and in every language: a native picker shows AM/PM on an
 * English device.
 */

import { useId, useMemo, useState, type ReactElement, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useIntlLocale } from '@/lib/date-locale'
import { useWheelScroll, WHEEL_LOOPS } from '@/lib/hooks/use-wheel-scroll'
import { formatTime } from '@/lib/format-time'
import { cn } from '@/lib/utils'
import { autoColon, parseTypedTime, pickedIso, wallInstant, wheelValueOf, withDayOf, type WheelValue } from '@/lib/wheel-time'

/** One wheel row, px: a full touch target. The pads and the band use the same number. */
const ITEM_H = 44
const two = (value: number) => String(value).padStart(2, '0')
const HOURS = Array.from({ length: 24 }, (_, i) => two(i))
const MINUTES = Array.from({ length: 60 }, (_, i) => two(i))

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
const coarsePointer = () => typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches

/**
 * One scroll-snap column; the value is the row under the band. `loop` for a value without ends
 * (hour, minute): 23:59 to 00:05 is one flick. A bounded list (the days) never loops.
 */
function Wheel({
  items,
  index,
  onIndex,
  label,
  loop = false,
  wide = false,
  onTapSelected,
}: {
  items: readonly string[]
  index: number
  onIndex: (index: number) => void
  label: string
  loop?: boolean
  wide?: boolean
  /** A tap on the row already under the band. */
  onTapSelected?: () => void
}) {
  const count = items.length
  const { ref, base, onScroll } = useWheelScroll({ index, count, rowHeight: ITEM_H, loop, onIndex })
  const rows = loop ? Array.from({ length: count * WHEEL_LOOPS }, (_, i) => items[i % count]) : items
  const middle = base / Math.max(1, count)

  return (
    <div
      ref={ref}
      role="listbox"
      aria-label={label}
      tabIndex={0}
      onScroll={onScroll}
      style={{ height: ITEM_H * 5, scrollbarWidth: 'none' }}
      className={cn(
        'relative snap-y snap-proximity overflow-y-auto overscroll-contain rounded-md outline-none motion-reduce:snap-mandatory [&::-webkit-scrollbar]:hidden',
        'focus-visible:ring-2 focus-visible:ring-ring',
        wide ? 'min-w-24 flex-[2]' : 'min-w-14 flex-1',
      )}
    >
      <div aria-hidden style={{ height: ITEM_H * 2 }} />
      {rows.map((item, i) => {
        const value = loop ? i % count : i
        // One selected row, not one in every copy.
        const on = value === index && (!loop || Math.floor(i / count) === middle)
        return (
          <button
            // The rows never reorder: their place is their identity.
            key={i}
            type="button"
            role="option"
            aria-selected={on}
            tabIndex={-1}
            style={{ height: ITEM_H }}
            className={cn(
              'flex w-full snap-center items-center justify-center font-mono text-lg tabular-nums',
              on ? 'font-semibold text-foreground' : 'text-muted-foreground',
            )}
            onClick={() => {
              if (on && onTapSelected) return onTapSelected()
              onIndex(value)
              ref.current?.scrollTo({ top: i * ITEM_H, behavior: reducedMotion() ? 'auto' : 'smooth' })
            }}
          >
            {item}
          </button>
        )
      })}
      <div aria-hidden style={{ height: ITEM_H * 2 }} />
    </div>
  )
}

/** An answer that is no clock reading, as a tab above the wheels. */
export interface WheelTab {
  label: string
  /** The clock the answer stands for: «17:26» beside «ab Beginn». */
  value?: string
  /** It is the value now: drawn pressed. */
  active?: boolean
  /** False: the answer was not taken, and the wheel stays open. */
  onPick: () => boolean | void
}

interface WheelPanelProps {
  /** Where the wheels open. */
  initial: Date
  /** The days on offer, oldest first. The day of `initial` is always among them. */
  days: readonly Date[]
  onCommit: (value: Date) => void
  shortcut?: WheelTab
  clear?: WheelTab
  /** What is wrong with `at`, or null. While it says something, nothing is taken. */
  note?: (at: Date) => string | null
  /** What the time on show will do, above «OK». `at` is null while no time stands there. */
  preview?: (at: Date | null) => ReactNode
}

function WheelPanel({ initial, days, onCommit, shortcut, clear, note, preview }: WheelPanelProps) {
  const t = useTranslations('common.wheel')
  const locale = useIntlLocale()
  const errorId = useId()
  const [value, setValue] = useState<WheelValue>(() => wheelValueOf(initial))
  const [typing, setTyping] = useState(() => !coarsePointer())
  const [typed, setTyped] = useState(() => `${two(initial.getHours())}:${two(initial.getMinutes())}`)
  const [problem, setProblem] = useState<string | null>(null)

  const dayList = useMemo(() => withDayOf(days, initial), [days, initial])
  const dayIndex = Math.max(
    0,
    dayList.findIndex((day) => day.getFullYear() === value.y && day.getMonth() + 1 === value.mo && day.getDate() === value.d),
  )
  const dayLabel = (day: Date) => day.toLocaleDateString(locale, { weekday: 'short', day: '2-digit', month: '2-digit' })
  const setDay = (index: number) => {
    const day = dayList[index]
    if (day) setValue((previous) => ({ ...previous, y: day.getFullYear(), mo: day.getMonth() + 1, d: day.getDate() }))
    setProblem(null)
  }
  const setClock = (part: Partial<WheelValue>) => {
    setValue((previous) => ({ ...previous, ...part }))
    setProblem(null)
  }

  /** The time on show: what is typed, or what rests under the band. */
  const clock = typing ? parseTypedTime(typed) : ([value.h, value.mi] as const)
  const shown = clock ? wallInstant({ ...value, h: clock[0], mi: clock[1] }, initial) : null
  const commit = () => {
    if (!clock) return setProblem(t('invalidTime'))
    if (!shown) return setProblem(t('skippedTime'))
    take(shown)
  }
  /** «OK» and «Jetzt»: `note` refuses, in words, or the time is taken. */
  const take = (at: Date) => {
    const refused = note?.(at) ?? null
    if (refused) return setProblem(refused)
    onCommit(at)
  }

  const tab = (entry: WheelTab, key: string) => (
    <Button
      key={key}
      type="button"
      variant={entry.active ? 'selected' : 'outline'}
      aria-pressed={!!entry.active}
      className="h-11 min-w-0 flex-1 gap-2 px-3"
      onClick={entry.onPick}
    >
      <span className="truncate">{entry.label}</span>
      {entry.value && <span className="font-mono tabular-nums">{entry.value}</span>}
    </Button>
  )

  return (
    <div className="flex flex-col gap-2">
      {(shortcut || clear) && (
        <div className="flex gap-2">
          {shortcut && tab(shortcut, 'shortcut')}
          {clear && tab(clear, 'clear')}
        </div>
      )}
      {typing ? (
        // One line «Fr 01.01. – 23:39»: the day, then the time.
        <div className="flex items-center gap-2">
          <select
            aria-label={t('day')}
            value={dayIndex}
            onChange={(event) => setDay(Number(event.target.value))}
            className="h-11 min-w-0 shrink rounded-md border border-input bg-background px-2 text-base"
          >
            {dayList.map((day, i) => (
              <option key={day.getTime()} value={i}>
                {dayLabel(day)}
              </option>
            ))}
          </select>
          <span aria-hidden className="text-muted-foreground">
            –
          </span>
          <input
            data-testid="wheel-typed"
            value={typed}
            inputMode="numeric"
            enterKeyHint="done"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="--:--"
            aria-label={t('time')}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? errorId : undefined}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => {
              setTyped(autoColon(typed, event.target.value))
              setProblem(null)
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return
              event.preventDefault()
              commit()
            }}
            className="h-11 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-center font-mono text-lg font-semibold tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring aria-invalid:border-destructive"
          />
        </div>
      ) : (
        <div className="relative flex gap-1">
          {/* The band: what rests under it is the value. */}
          <div aria-hidden className="pointer-events-none absolute inset-x-0 rounded-md bg-foreground/[0.07]" style={{ top: ITEM_H * 2, height: ITEM_H }} />
          <Wheel wide label={t('day')} items={dayList.map(dayLabel)} index={dayIndex} onIndex={setDay} />
          <Wheel loop label={t('hour')} items={HOURS} index={value.h} onIndex={(h) => setClock({ h })} onTapSelected={() => startTyping()} />
          <Wheel loop label={t('minute')} items={MINUTES} index={value.mi} onIndex={(mi) => setClock({ mi })} onTapSelected={() => startTyping()} />
        </div>
      )}
      {preview?.(shown)}
      {problem && (
        <p id={errorId} role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" className="h-11 px-4" onClick={() => (preview ? showNow() : take(new Date()))}>
          {t('now')}
        </Button>
        <Button type="button" data-testid="wheel-ok" className="h-11 px-5" onClick={commit}>
          {t('ok')}
        </Button>
      </div>
    </div>
  )

  function showNow() {
    const now = new Date()
    setValue(wheelValueOf(now))
    setTyped(`${two(now.getHours())}:${two(now.getMinutes())}`)
    setProblem(null)
  }

  function startTyping() {
    setTyped(`${two(value.h)}:${two(value.mi)}`)
    setProblem(null)
    setTyping(true)
  }
}

/** Shown instead of the time, because the value is not really a clock reading: «ab Beginn» for a
 *  start on the Ereignisbeginn, «noch da» for an end that has not come. */
export interface TimeToken {
  label: string
  /** The clock the word stands for, under it. */
  value?: string
}

/**
 * Date and time as one field (ISO in, ISO out). `value` null is an end that is open: the field
 * then reads its `token`. The trigger carries `label` before the time («Von 01.01. 18:52»), which
 * is also its accessible name.
 */
export function DateTimeField({
  label,
  subject,
  value,
  opensOn,
  onCommit,
  days,
  token,
  shortcut,
  clear,
  note,
  preview,
  trigger,
  heading,
  onOpen,
  disabled = false,
  className,
}: {
  /** «Von» / «Bis»: shown small above the time. */
  label: string
  /** Who or what the time belongs to, for the accessible name only. */
  subject: string
  value: string | null
  /** Where the wheels of an empty field open (ISO). Default: now. */
  opensOn?: string | null
  /** False: the time was not taken, and the wheel stays open. */
  onCommit: (iso: string) => boolean | void
  /** The wheel opens: the moment an edit captures what it is made on. */
  onOpen?: () => void
  days: readonly Date[]
  token?: TimeToken
  shortcut?: WheelTab
  clear?: WheelTab
  note?: (at: Date) => string | null
  preview?: (at: Date | null) => ReactNode
  /** Opens the picker instead of the field. `label` and `subject` still name the picker. */
  trigger?: ReactElement
  /** A line above the wheels: what the time is for, where no field says it. */
  heading?: string
  disabled?: boolean
  className?: string
}) {
  const locale = useIntlLocale()
  const [open, setOpen] = useState(false)
  const at = value ? new Date(value) : null
  const valid = !!at && !Number.isNaN(at.getTime())
  const initial = valid && at ? at : opensOn ? new Date(opensOn) : new Date()
  const closing = (tab: WheelTab | undefined): WheelTab | undefined =>
    tab && {
      ...tab,
      onPick: () => {
        if (tab.onPick() !== false) setOpen(false)
      },
    }

  let face: ReactNode
  if (token) {
    face = (
      <>
        <span className="truncate text-sm font-semibold">{token.label}</span>
        {token.value && <span className="font-mono text-xs tabular-nums text-muted-foreground">{token.value}</span>}
      </>
    )
  } else {
    face = (
      <>
        <span className="font-mono text-xs tabular-nums text-muted-foreground">
          {valid && at ? at.toLocaleDateString(locale, { day: '2-digit', month: '2-digit' }) : '--.--.'}
        </span>
        <span className="font-mono text-base font-semibold tabular-nums">{valid ? formatTime(at, locale) : '--:--'}</span>
      </>
    )
  }
  const spoken = token ? [token.label, token.value].filter(Boolean).join(' ') : valid && at ? `${at.toLocaleDateString(locale)} ${formatTime(at, locale)}` : ''

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) onOpen?.()
        setOpen(next)
      }}
      modal
    >
      <PopoverTrigger asChild>
        {trigger ?? (
        <button
          type="button"
          disabled={disabled}
          aria-label={`${label} – ${subject}${spoken ? `: ${spoken}` : ''}`}
          className={cn(
            'flex min-h-14 min-w-0 flex-1 flex-col items-start justify-center gap-0.5 rounded-md border border-input bg-background px-3 py-1.5 text-left transition-colors',
            'hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-70 disabled:hover:bg-background',
            open && 'border-ring',
            className,
          )}
        >
          <span className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">{label}</span>
          <span className="flex min-w-0 max-w-full items-baseline gap-1.5">{face}</span>
        </button>
        )}
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={8}
        className="w-[min(20rem,calc(100vw-1rem))] p-3"
        aria-label={`${label} – ${subject}`}
        // The typed time takes the keys, not the day before it. A finger gets the wheels and no keyboard.
        onOpenAutoFocus={(event) => {
          const typed = event.currentTarget instanceof HTMLElement ? event.currentTarget.querySelector<HTMLInputElement>('[data-testid="wheel-typed"]') : null
          if (!typed) return
          event.preventDefault()
          typed.focus()
        }}
      >
        {heading && <p className="mb-2 text-2xs font-medium uppercase tracking-wide text-muted-foreground">{heading}</p>}
        <WheelPanel
          initial={initial}
          days={days}
          shortcut={closing(shortcut)}
          clear={closing(clear)}
          note={note}
          preview={preview}
          onCommit={(picked) => {
            const iso = pickedIso(picked, value)
            if (iso === value || onCommit(iso) !== false) setOpen(false)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}
