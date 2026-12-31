'use client'

import { formatTime } from '@/lib/format-time'
import { Suspense, useEffect, useState } from 'react'
import { skipToken, useQuery } from '@tanstack/react-query'
import { useSearchParams } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { useIntlLocale } from '@/lib/date-locale'
import {
  Plus,
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  Pencil,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { LocationInput } from '@/components/location/location-input'
import { asIncidentType, INCIDENT_TYPES } from '@/lib/types/incidents'
import { getIncidentTypeLabel } from '@/lib/incident-types'
import type { IncidentType, IncidentPriority } from '@/lib/types/incidents'
import { apiClient } from '@/lib/api-client'
import { REQUEST_TIMEOUT_MS } from '@/lib/api/http'
import { ApiError, isRefused } from '@/lib/api/types/common'
import { useHistoryLevel } from '@/lib/hooks/use-history-level'
import { useTabDraft } from '@/lib/hooks/use-tab-draft'
import { getApiUrl } from '@/lib/env'
import { queryKeys } from '@/lib/query/keys'
import { usePollOptions } from '@/lib/query/poll'
import { useReader } from '@/lib/query/reader'
import { addressAsTyped, draftNumber, draftText, keepTabDraft, readTabDraft } from '@/lib/utils/tab-draft'
import { cn, CONTACT_PHONE_MAX, sanitizePhoneInput } from '@/lib/utils'
import { ShellLoader, LoadingStatus } from '@/components/ui/shell-loader'
import { FormMessage, focusFirstBlockingField, formMessageId } from '@/components/ui/form-message'
import { LinkInvalidCard, LinkPageHeader, LinkUnreachableCard } from '@/components/link-page/link-page'
import { usePointerFine } from '@/lib/hooks/use-pointer-fine'
import { TrainingBadge } from '@/components/training-mode-chrome'

export default function AlarmPage() {
  return (
    <div className="min-h-dvh bg-background pb-[calc(env(safe-area-inset-bottom,0px)+6rem)]">
      <Suspense fallback={<AlarmBody><CenteredSpinner /></AlarmBody>}>
        <AlarmIntake />
      </Suspense>
    </div>
  )
}

/** The page column under the header — the same column /check-in, /feld and /reko use. */
function AlarmBody({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto max-w-md px-4 pt-4">{children}</div>
}

/**
 * The /alarm frame: the shared link-page header (solid, 61px, the same bar as /check-in, /feld
 * and /reko) with the Ereignis as its context line, then the column. The screens put their
 * title in the bar instead of a 24px heading of their own. In an Übung the ÜBUNGSMODUS badge
 * sits at the bar's right end, not in a row of its own above the form (owner, 24.11.2026).
 */
function AlarmFrame({ title, eventName, training = false, children }: {
  title: string
  eventName: string
  training?: boolean
  children: React.ReactNode
}) {
  const t = useTranslations('intake.alarm')
  return (
    <>
      <LinkPageHeader
        title={title}
        subtitle={eventName || undefined}
        trailing={training && <TrainingBadge label={t('trainingMode')} />}
      />
      <AlarmBody>{children}</AlarmBody>
    </>
  )
}


/** The fields «Weiter» can be refused on, in form order — the ids it focuses. */
const LOCATION_FIELD_ID = 'location_address'
const MESSAGE_FIELD_ID = 'title'

function CenteredSpinner() {
  const t = useTranslations('common')
  return (
    <div className="flex items-center justify-center py-24">
      <LoadingStatus size="surface" className="text-sm">{t('loading')}</LoadingStatus>
    </div>
  )
}

type Status = 'loading' | 'invalid' | 'unreachable' | 'ready' | 'success'

/** One row of the form, as the review step and the receipt both show it. */
interface AlarmRow {
  label: string
  value: string
  hint?: string
}

/** Everything the form collected, in the shape the form's own state holds it.
 *  Kept after sending so a correction starts from what was actually typed
 *  rather than from an empty form. */
interface AlarmDraft {
  message: string
  type: IncidentType
  address: string | null
  lat: number | null
  lng: number | null
  hints: string
  contact: string
  contactPhone: string
}

/** A new alarm's priority. The form does not ask for one: the KP sets it on the board (owner,
 *  24.11.2026). Low, like every other incident-creating form: most alarms are ordinary, and a
 *  board where every card claims «Mittel» has no way left to say "this one". */
const NEW_ALARM_PRIORITY: IncidentPriority = 'low'

const EMPTY_DRAFT: AlarmDraft = {
  message: '',
  type: 'elementarereignis',
  address: null,
  lat: null,
  lng: null,
  hints: '',
  contact: '',
  contactPhone: '',
}

/** The alarm kept for this tab under `key`, or an empty form. */
function readAlarmDraft(key: string): AlarmDraft {
  const kept = readTabDraft(key)
  if (!kept) return EMPTY_DRAFT
  return {
    message: draftText(kept.message),
    type: asIncidentType(draftText(kept.type)),
    address: draftText(kept.address) || null,
    lat: draftNumber(kept.lat),
    lng: draftNumber(kept.lng),
    hints: draftText(kept.hints),
    contact: draftText(kept.contact),
    contactPhone: draftText(kept.contactPhone),
  }
}

/** What the KP has done with it so far — the two questions a paper receipt
 *  cannot answer. Deliberately carries no content: what was reported is on
 *  this screen already, and echoing the columns back would echo whatever an
 *  operator has since typed into them. */
interface ReceiptState {
  status: string
  editable: boolean
  vehicles: string[]
}

/**
 * The body of a correction — `IntakeAlarmUpdate` on the server.
 *
 * For the text fields, `''` clears and an omitted key leaves it untouched. The
 * coordinates follow their own contract: **explicitly `null` clears the pin,
 * an omitted key leaves it unchanged.** This form always sends its current
 * pin state, which is exactly right — after a freetext address edit the
 * `LocationInput` has already nulled the stale pin (see `commitFreetext`), so
 * the PUT clears it on the server too instead of re-sending coordinates that
 * belong to the previous address.
 *
 * `internal_notes` is optional for a reason of its own: the server *appends*
 * it to «Notizen» rather than assigning it, because an operator writes into
 * that column too and the receipt is not allowed to read it back. So it is
 * sent only when the reporter changed their own Hinweis.
 *
 * No `priority`: the form does not ask for one, and the KP's choice on the board stays.
 */
interface IntakeCorrection {
  title: string
  type: IncidentType
  location_address: string
  location_lat: string | null
  location_lng: string | null
  description: string
  contact: string
  contact_phone: string
  internal_notes?: string
}

/**
 * What was sent, kept so it can be read back afterwards.
 *
 * The screen used to end at a green tick and «Weiteren Alarm erfassen», which
 * threw away the only copy of what had just been typed: whether it was
 * Hauptstrasse 12 or 21 could then only be answered by the KP, over the phone.
 * The rows are the same `reviewRows` the «Stimmt das so?» step showed two
 * seconds earlier — no second format, just the same list without a send button.
 *
 * `receiptToken` is what makes the live status and the correction window
 * possible at all: the intake link names an event and no incident, so it can
 * never stand for "this is the alarm I just reported". The token names exactly
 * one incident, is short-lived, and lives in memory only — closing the tab ends
 * the correction window, which is the right side to err on for a slip of paper
 * that anybody at the phone desk can pick up.
 */
interface AlarmReceipt {
  rows: AlarmRow[]
  at: Date
  incidentId: string
  receiptToken: string | null
  draft: AlarmDraft
}

/** How often the receipt asks whether the KP has picked the alarm up, while its
 *  tab is visible. Slow on purpose: the intake door is rate limited per IP and
 *  a station NATs every phone behind one address. */
const RECEIPT_POLL_MS = 20_000

/** The German `detail` a FastAPI error carries, when it carries one. */
async function readDetail(response: Response): Promise<string | null> {
  try {
    const body: unknown = await response.json()
    if (body && typeof body === 'object' && 'detail' in body) {
      const detail = body.detail
      if (typeof detail === 'string') return detail
    }
  } catch {
    // A body that is not JSON says nothing useful — fall through to the caller's
    // own wording.
  }
  return null
}

/** A receipt call the server answered with an error — carries the HTTP status
 *  so the poll can tell a terminal 401/403 (token expired, alarm archived)
 *  from an ordinary hiccup. A request that never reached the server throws a
 *  plain `TypeError` from `fetch` and has no status at all. */
class ReceiptRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'ReceiptRequestError'
  }
}

/** The receipt token is dead – expired, or the alarm is archived. No later read
 *  can succeed, so the status poll ends on it. */
const isDeadReceipt = (error: unknown) =>
  error instanceof ReceiptRequestError && (error.status === 401 || error.status === 403)

/**
 * The two receipt calls.
 *
 * Plain `fetch` rather than the api-client: `/alarm` is a public page with no
 * session, no auth refresh, and no toast surface — the client's own intake
 * calls already opt out of its toasts for exactly that reason. Both tokens go
 * in the query string, and both are required server-side.
 */
async function intakeReceiptRequest(
  path: string,
  init?: RequestInit,
): Promise<ReceiptState> {
  const response = await fetch(`${getApiUrl()}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  })
  if (!response.ok) {
    throw new ReceiptRequestError(
      (await readDetail(response)) ?? `HTTP ${response.status}`,
      response.status,
    )
  }
  const receipt: unknown = await response.json()
  return receipt as ReceiptState
}

/**
 * One read of the receipt's status, for the poll. It is given up when the receipt leaves the
 * screen (`left`, the query's own signal), when the tab goes into the background or comes
 * back, and after the transport's 20 s. An answer that was out through one of these is older
 * than it looks, and a read that never answers would hold every later tick behind it. The
 * next read – back on the receipt, on the return to the tab, at the next tick – starts fresh.
 */
async function readReceiptStatus(path: string, left: AbortSignal): Promise<ReceiptState> {
  const read = new AbortController()
  const giveUp = () => read.abort()
  const untilDone = { signal: read.signal }
  left.addEventListener('abort', giveUp, untilDone)
  AbortSignal.timeout(REQUEST_TIMEOUT_MS).addEventListener('abort', giveUp, untilDone)
  document.addEventListener('visibilitychange', giveUp, untilDone)
  try {
    return await intakeReceiptRequest(path, { signal: read.signal })
  } finally {
    // Also after an answer: it takes the three listeners away.
    read.abort()
  }
}

/**
 * Why a send failed, as the reporter must hear it. Only a 4xx is the server saying no – its own
 * reason stands (a demo cap, an alarm the KP has taken over). Everything else is unclear: the
 * request may have created the Einsatz before the answer was lost, so the screen says the alarm
 * is not confirmed and to tell the KP by radio or phone, never that it was not sent.
 */
type SendFailure = { kind: 'refused'; message: string } | { kind: 'unconfirmed' }

function sendFailure(err: unknown): SendFailure {
  const status = err instanceof ApiError || err instanceof ReceiptRequestError ? err.status : null
  if (status !== null && status >= 400 && status < 500 && err instanceof Error && err.message) {
    return { kind: 'refused', message: err.message }
  }
  return { kind: 'unconfirmed' }
}

function receiptPath(token: string, incidentId: string, receiptToken: string): string {
  return (
    `/api/intake/alarm/${encodeURIComponent(incidentId)}` +
    `?token=${encodeURIComponent(token)}&receipt=${encodeURIComponent(receiptToken)}`
  )
}

function AlarmIntake() {
  const searchParams = useSearchParams()
  const token = searchParams.get('token') ?? ''

  const [status, setStatus] = useState<Status>('loading')
  const [eventName, setEventName] = useState('')
  const [trainingFlag, setTrainingFlag] = useState(false)
  const [receipt, setReceipt] = useState<AlarmReceipt | null>(null)
  /** The receipt's «Meldung korrigieren» is open. Separate from `status` so
   *  cancelling drops straight back onto the receipt it came from. */
  const [correcting, setCorrecting] = useState(false)
  /** «Erneut versuchen» asks for the link once more. */
  const [attempt, setAttempt] = useState(0)

  // Validate the token / load event context on mount.
  useEffect(() => {
    let cancelled = false
    if (!token) {
      setStatus('invalid')
      return
    }
    apiClient
      .getIntakeContext(token)
      .then((ctx) => {
        if (cancelled) return
        setEventName(ctx.event.name)
        setTrainingFlag(ctx.event.training_flag)
        setStatus('ready')
      })
      .catch((error: unknown) => {
        if (!cancelled) setStatus(isRefused(error) ? 'invalid' : 'unreachable')
      })
    return () => {
      cancelled = true
    }
  }, [token, attempt])

  if (status === 'loading') return <AlarmBody><CenteredSpinner /></AlarmBody>

  if (status === 'invalid') return <AlarmBody><LinkInvalidCard /></AlarmBody>

  if (status === 'unreachable') {
    const retry = () => {
      setStatus('loading')
      setAttempt((n) => n + 1)
    }
    return <AlarmBody><LinkUnreachableCard onRetry={retry} /></AlarmBody>
  }

  // The correction: the same form, prefilled, sending a PUT instead of a POST.
  // Keyed by incident so a second alarm never inherits the first one's text.
  if (status === 'success' && receipt && correcting && receipt.receiptToken) {
    return (
      <AlarmForm
        key={`correct-${receipt.incidentId}`}
        token={token}
        eventName={eventName}
        trainingFlag={trainingFlag}
        initial={receipt.draft}
        editing={{ incidentId: receipt.incidentId, receiptToken: receipt.receiptToken }}
        onCancel={() => setCorrecting(false)}
        onSuccess={corrected => {
          // The time stays the time it was reported — a correction does not make
          // the alarm newer, and the KP is working from the original.
          setReceipt(prev => (prev ? { ...prev, rows: corrected.rows, draft: corrected.draft } : prev))
          setCorrecting(false)
        }}
      />
    )
  }

  if (status === 'success' && receipt) {
    return (
      <ReceiptScreen
        token={token}
        eventName={eventName}
        receipt={receipt}
        onCorrect={() => setCorrecting(true)}
        onAnother={() => {
          setReceipt(null)
          setStatus('ready')
        }}
      />
    )
  }

  return (
    <AlarmForm
      key={token}
      token={token}
      eventName={eventName}
      trainingFlag={trainingFlag}
      onSuccess={sent => {
        setReceipt({
          rows: sent.rows,
          at: new Date(),
          incidentId: sent.incidentId,
          receiptToken: sent.receiptToken,
          draft: sent.draft,
        })
        setCorrecting(false)
        setStatus('success')
      }}
    />
  )
}

/** The quittung: what is now at the KP, in the words it was typed in. */
function ReceiptScreen({
  token,
  eventName,
  receipt,
  onCorrect,
  onAnother,
}: {
  token: string
  eventName: string
  receipt: AlarmReceipt
  onCorrect: () => void
  onAnother: () => void
}) {
  const t = useTranslations('intake.alarm')
  const intlLocale = useIntlLocale()
  // The three "the KP has it" sentences are `/feld`'s own, word for word — the
  // reporter is being told the same thing whichever door they came through, so
  // the strings are shared rather than copied.
  const tReports = useTranslations('feld.reports')
  const { incidentId, receiptToken } = receipt
  // What the KP has done with it: asked at once, then every 20 s while the tab
  // is visible, and again on the return to it. It keeps asking after «not
  // editable» – the vehicles and «Abgeschlossen» still come.
  const poll = usePollOptions(RECEIPT_POLL_MS)
  const reader = useReader()
  const statusQuery = useQuery({
    queryKey: queryKeys.alarmReceipt.of(reader, incidentId),
    queryFn: receiptToken
      ? ({ signal }) => readReceiptStatus(receiptPath(token, incidentId, receiptToken), signal)
      : skipToken,
    // 401/403 is not a hiccup: the token is dead and will stay dead, so the
    // poll ends for good.
    enabled: query => !isDeadReceipt(query.state.error),
    // Nothing is remembered past this screen: back from a correction, the
    // status is asked again before any promise is made.
    gcTime: 0,
    ...poll,
  })
  /** `null` until the first answer: an honest «wird geprüft» beats an
   *  optimistic «noch korrigierbar» that no poll has confirmed. A failed read
   *  keeps the last answer – a receipt that blanks its own status because a
   *  phone lost the signal for ten seconds is worse than one a poll behind. */
  const state = statusQuery.data ?? null
  /** Terminal: the correction offer goes away for good. Keeping the last known
   *  «noch korrigierbar» would send the reporter typing a correction into a
   *  link that can no longer take one. */
  const expired = isDeadReceipt(statusQuery.error)

  // `editable` is the server's own answer rather than the page re-deriving it
  // from a status vocabulary it should not have to know.
  const stateLabel = expired
    ? t('statusExpired')
    : state === null
      ? t('statusChecking')
      : state.editable
        ? t('statusOpen')
        : state.status === 'complete'
          ? tReports('stateDone')
          : state.vehicles.length > 0
            ? tReports('stateDispatchedWith', { vehicles: state.vehicles.join(', ') })
            : tReports('stateDispatched')

  return (
    <AlarmFrame title={t('title')} eventName={eventName}>
    <div className="space-y-4">
      <div className="rounded-lg border border-success/30 bg-success/5 p-4 text-center">
        <div className="mx-auto mb-2 flex h-10 w-10 items-center justify-center rounded-full bg-success/15">
          <Check className="h-6 w-6 text-success" />
        </div>
        <h1 className="text-lg font-semibold">{t('receiptTitle')}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {t('receiptMeta', {
            eventName,
            time: formatTime(receipt.at, intlLocale),
          })}
        </p>
      </div>

      {/* What became of it, and the one thing that can still be done about it.
          Without an older backend's receipt token there is no correction to
          offer and no status to poll, so the row stays out of the way. */}
      {receiptToken && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border px-3 py-2.5">
          <span className="text-sm">{stateLabel}</span>
          {/* Only while the server has SAID it is still the reporter's to
              change — once the KP has sent somebody, the vehicle name stands
              here instead and the correction goes over the radio; while the
              status is unknown or the link expired, no promise is made. */}
          {!expired && state?.editable && (
            <button
              type="button"
              onClick={onCorrect}
              className="text-xs underline underline-offset-2 hover:text-foreground"
            >
              {t('correct')}
            </button>
          )}
        </div>
      )}

      {/* The same rows the review step showed, minus the send button. */}
      <div className="overflow-hidden rounded-xl border border-border">
        {receipt.rows.map(row => (
          <div key={row.label} className="flex gap-3 border-b border-border/50 px-3 py-2.5 text-sm last:border-b-0">
            <span className="w-24 shrink-0 pt-px text-xs text-muted-foreground">{row.label}</span>
            <span className="min-w-0 flex-1 leading-snug">
              {row.value}
              {row.hint && <span className="block text-xs text-muted-foreground">{row.hint}</span>}
            </span>
          </div>
        ))}
      </div>

      {/* Below the receipt, not instead of it: a second alarm is the rarer of
          the two things somebody does here. */}
      <Button className="w-full" size="lg" onClick={onAnother}>
        <Plus className="h-5 w-5" />
        {t('another')}
      </Button>
    </div>
    </AlarmFrame>
  )
}

/** What a finished form hands back: the receipt's rows, the values behind them,
 *  and the identity of the alarm they belong to. */
interface AlarmSubmitted {
  rows: AlarmRow[]
  draft: AlarmDraft
  incidentId: string
  receiptToken: string | null
}

interface AlarmFormProps {
  token: string
  eventName: string
  trainingFlag: boolean
  /** Prefill, for a correction. Defaults to an empty form. */
  initial?: AlarmDraft
  /** Present while an alarm that is already at the KP is being corrected. */
  editing?: { incidentId: string; receiptToken: string } | null
  onCancel?: () => void
  onSuccess: (sent: AlarmSubmitted) => void
}

function AlarmForm({ token, eventName, trainingFlag, initial, editing, onCancel, onSuccess }: AlarmFormProps) {
  const t = useTranslations('intake.alarm')
  // Autofocus only with a mouse: on a touch screen it raised the keyboard over half the form
  // before anybody chose a field (phone sweep 14.11.2026).
  const pointerFine = usePointerFine()
  // A new alarm is kept for this tab, per link: a phone that drops the tab while somebody looks
  // up a number brings the caller's words back.
  const draftKey = editing ? null : `alarm-draft:${token}`
  const [start] = useState(() => initial ?? (draftKey ? readAlarmDraft(draftKey) : EMPTY_DRAFT))
  /** What the caller said the thing IS. Lands in the incident's `description`,
   *  which is the column the board labels «Meldung» — see the submit below. */
  const [message, setMessage] = useState(start.message)
  const [type, setType] = useState<IncidentType>(start.type)
  const [address, setAddress] = useState<string | null>(start.address)
  const [lat, setLat] = useState<number | null>(start.lat)
  const [lng, setLng] = useState<number | null>(start.lng)
  /** The extras that came with the call. Lands in `internal_notes` — the board's
   *  «Notizen» — so it sits beside the Meldung instead of overwriting it. On a
   *  correction that column belongs to the operator too, so what is typed here
   *  is *added* to it rather than replacing it — see the submit below. */
  const [hints, setHints] = useState(start.hints)
  const [contact, setContact] = useState(start.contact)
  const [contactPhone, setContactPhone] = useState(start.contactPhone)

  const [typeOpen, setTypeOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<SendFailure | null>(null)
  /** Erfassen, then read it back. Same two steps as `/feld`'s «Neue Meldung»,
   *  for the same reason: this form puts a Schadenplatz on the board, and a
   *  wrong house number sends a squad to the wrong street. A correction is read
   *  back too — it is the step that catches the second typo. */
  const [step, setStep] = useState<'form' | 'review'>('form')
  /** The review step is one history entry over the form: the phone's back gesture returns to the
   *  form with everything typed, instead of leaving /alarm (phone sweep 24.11.2026). */
  const backToForm = useHistoryLevel(step === 'review', () => setStep('form'))

  /** A Schadenplatz without a location is the one thing this form must not
   *  produce — the address input says «required», so the gate enforces it.
   *  A map pin counts: not every meadow has a street. */
  const hasLocation = Boolean(address?.trim()) || (lat !== null && lng !== null)
  const messageMissing = !message.trim()
  const incomplete = messageMissing || !hasLocation
  /** «Weiter» was pressed with something missing (the #120 rule: never greyed out). From then
   *  on each reason stands under its field, red, and the cursor went to the first one. */
  const [tried, setTried] = useState(false)
  const showLocationError = tried && !hasLocation
  const showMessageError = tried && messageMissing

  /** What the review step lists, in the order the form asked for it. Empty rows
   *  are dropped rather than shown blank — a dash next to «Melder» is a field
   *  somebody starts wondering whether they missed. The receipt after sending
   *  shows this same list, which is why it is worth building it once. */
  const reviewRows: AlarmRow[] = [
    {
      label: t('review.where'),
      value: address?.trim() || (lat !== null && lng !== null ? `${lat.toFixed(5)}, ${lng.toFixed(5)}` : ''),
      // Worth naming when there is also a street: the pin is what the map opens
      // on, and it is the half of the answer the operator did not type.
      hint: address?.trim() && lat !== null && lng !== null ? t('review.hasPin') : undefined,
    },
    { label: t('messageLabel'), value: message.trim() },
    { label: t('typeLabel'), value: getIncidentTypeLabel(type) },
    { label: t('hintsLabel'), value: hints.trim() },
    { label: t('contactLabel'), value: contact.trim() },
    { label: t('contactPhoneLabel'), value: contactPhone.trim() },
  ].filter(row => row.value)

  const draft: AlarmDraft = { message, type, address, lat, lng, hints, contact, contactPhone }
  /** The address as it stands in the field while somebody types, before it is taken. */
  const [typedAddress, setTypedAddress] = useState<string | null>(null)
  const kept = { ...draft, ...addressAsTyped(draft, typedAddress) }
  useTabDraft(
    draftKey,
    kept,
    kept.lat === null && [message, kept.address ?? '', hints, contact, contactPhone].every(text => !text.trim()),
  )

  const handleSubmit = async () => {
    if (incomplete || submitting) return
    setSubmitting(true)
    setError(null)
    // `title` is the board's address column in all but name: a card reads
    // `location_address || title`, and the board's own «Neuer Einsatz» puts the
    // address here too. The Meldung goes where the board reads it.
    const title = address?.trim() || message.trim()
    try {
      if (editing) {
        // A correction sends `''`, not `null`, for the TEXT fields it left
        // empty: the server reads `null` as «unverändert» there, so a Melder
        // typed in by mistake could otherwise never be taken back out again.
        // The coordinates are the other way round — `null` explicitly CLEARS
        // the pin (a freetext address edit nulls the local lat/lng, and the
        // stale pin must not survive on the server either); an omitted key
        // would leave it unchanged.
        //
        // «Notizen» is the exception, in both directions. The server APPENDS
        // what arrives there instead of assigning it, because that column is
        // shared with the operator and the receipt is not allowed to read it
        // back. So the hint only goes along when it actually changed — resending
        // the unchanged one would be asking for a Nachtrag of itself.
        const correction: IntakeCorrection = {
          title,
          type,
          location_address: address?.trim() ?? '',
          location_lat: lat !== null ? String(lat) : null,
          location_lng: lng !== null ? String(lng) : null,
          description: message.trim(),
          contact: contact.trim(),
          contact_phone: contactPhone.trim(),
        }
        if (hints.trim() !== start.hints.trim()) correction.internal_notes = hints.trim()
        await intakeReceiptRequest(receiptPath(token, editing.incidentId, editing.receiptToken), {
          method: 'PUT',
          body: JSON.stringify(correction),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        })
        onSuccess({ rows: reviewRows, draft, incidentId: editing.incidentId, receiptToken: editing.receiptToken })
        return
      }
      // The create path answers `{ id, receipt_token }`. `receipt_token` is
      // optional here so an older backend simply yields a receipt without the
      // live status and without the correction button.
      const created: { id: string; receipt_token?: string } = await apiClient.createIntakeAlarm(token, {
        title,
        type,
        priority: NEW_ALARM_PRIORITY,
        location_address: address,
        location_lat: lat !== null ? String(lat) : null,
        location_lng: lng !== null ? String(lng) : null,
        description: message.trim(),
        contact: contact.trim() || null,
        contact_phone: contactPhone.trim() || null,
        internal_notes: hints.trim() || null,
      })
      if (draftKey) keepTabDraft(draftKey, null)
      // The rows as they stood when the alarm left — the form is about to be
      // reset for the next one, and the receipt has to outlive it.
      onSuccess({
        rows: reviewRows,
        draft,
        incidentId: created.id,
        receiptToken: created.receipt_token ?? null,
      })
    } catch (err) {
      setError(sendFailure(err))
    } finally {
      setSubmitting(false)
    }
  }

  /** The send's outcome, on whichever step is showing: the back gesture can return to the form
   *  while the request is still out, and its failure must still be read there. */
  const errorBox = error && (
    <div role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
      {error.kind === 'refused' ? error.message : (
        <>
          <p className="font-medium">{editing ? t('correctError') : t('submitError')}</p>
          <p className="mt-1">{t('submitErrorHint')}</p>
        </>
      )}
    </div>
  )

  // ------------------------------------------------------------- review
  // What was typed, as a plain list. Nothing here is a control: the way to
  // change something is the one button that says so, because a review screen
  // with editable fields in it is the form again with a bolder heading.
  if (step === 'review') {
    return (
      <AlarmFrame title={t('review.title')} eventName={eventName} training={trainingFlag}>
      <div className="space-y-6">
        {/* Which board this is about to land on: the Ereignis rides in the header,
            the step that actually sends must not say less than the form. */}
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <span>{t('review.stepForm')}</span>
          <ChevronRight className="size-3" />
          <span className="font-medium text-foreground">{t('review.stepCheck')}</span>
        </p>

        <div className="overflow-hidden rounded-xl border border-border">
          {reviewRows.map(row => (
            <div key={row.label} className="flex gap-3 border-b border-border/50 px-3 py-2.5 text-sm last:border-b-0">
              <span className="w-24 shrink-0 pt-px text-xs text-muted-foreground">{row.label}</span>
              <span className="min-w-0 flex-1 leading-snug">
                {row.value}
                {row.hint && <span className="block text-xs text-muted-foreground">{row.hint}</span>}
              </span>
            </div>
          ))}
        </div>

        {errorBox}

        <div className="space-y-2">
          <Button size="lg" className="w-full text-base" onClick={() => void handleSubmit()} disabled={submitting}>
            {submitting ? (
              <>
                <ShellLoader className="h-5 w-5" />
                {t('submitting')}
              </>
            ) : editing ? (
              <>
                <Pencil className="h-5 w-5" />
                {t('correctSubmit')}
              </>
            ) : (
              <>
                <Plus className="h-5 w-5" />
                {t('submit')}
              </>
            )}
          </Button>
          {/* Back, not "Abbrechen": somebody who spotted a wrong house number
              wants the field it is in, not their alarm thrown away. */}
          <Button variant="ghost" size="lg" className="w-full" disabled={submitting} onClick={backToForm}>
            <ChevronLeft className="size-4" />
            {t('review.back')}
          </Button>
        </div>
      </div>
      </AlarmFrame>
    )
  }

  return (
    <AlarmFrame title={editing ? t('correct') : t('title')} eventName={eventName} training={trainingFlag}>
    <form
      noValidate
      onSubmit={e => {
        e.preventDefault()
        if (incomplete) {
          setTried(true)
          focusFirstBlockingField([!hasLocation && LOCATION_FIELD_ID, messageMissing && MESSAGE_FIELD_ID])
          return
        }
        setStep('review')
      }}
      className="space-y-6"
    >
      {/* Location — first, so the address isn't repeated in the message */}
      <LocationInput
        required
        address={address}
        latitude={lat}
        longitude={lng}
        onAddressChange={(next) => {
          setTypedAddress(null)
          setAddress(next)
        }}
        onTyping={setTypedAddress}
        onCoordinatesChange={(la, lo) => {
          setLat(la)
          setLng(lo)
        }}
        disabled={submitting}
        // The first thing a caller says is where. Autofocus used to sit on the
        // Meldung below, so the operator typed the address into the wrong field
        // or reached for the mouse before the sentence was finished. Desk only.
        autoFocus={pointerFine}
        error={showLocationError}
        describedBy={showLocationError ? formMessageId(LOCATION_FIELD_ID) : undefined}
      />
      {showLocationError && (
        <FormMessage id={formMessageId(LOCATION_FIELD_ID)} tone="error" className="-mt-4">
          {t('missingLocation')}
        </FormMessage>
      )}

      {/* Meldung — what was reported (not the address, that's the location above) */}
      <div>
        <Label htmlFor="title" className="text-sm font-semibold text-muted-foreground">
          {t('messageLabel')} <span className="text-muted-foreground" aria-hidden="true">*</span>
        </Label>
        {/* One line that grows: a caller's sentence cut mid-word at the field's edge read as
            broken (owner, 21.12.2026, pick 1C). Still one line of text – Enter (with or without
            Shift) sends the form as the input did, and a pasted line break becomes a space. No
            resize grip: it grows by itself. */}
        <Textarea
          id={MESSAGE_FIELD_ID}
          rows={1}
          value={message}
          onChange={(e) => setMessage(e.target.value.replace(/\s*\n\s*/g, ' '))}
          onKeyDown={(e) => {
            // keyCode 229: Safari confirms IME text with an Enter whose isComposing is false.
            if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
            e.preventDefault()
            e.currentTarget.form?.requestSubmit()
          }}
          placeholder={t('messagePlaceholder')}
          className="mt-2 min-h-12 resize-none py-3 text-base"
          aria-required="true"
          aria-invalid={showMessageError || undefined}
          aria-describedby={showMessageError ? formMessageId(MESSAGE_FIELD_ID) : undefined}
        />
        {showMessageError && (
          <FormMessage id={formMessageId(MESSAGE_FIELD_ID)} tone="error" className="mt-1">
            {t('missingMessage')}
          </FormMessage>
        )}
      </div>

      {/* Einsatzart and Hinweise: normal fields, no fold (owner, 24.11.2026). Priorität is not
          asked here – the KP sets it on the board. */}
      {/* Type */}
      <div>
        <Label className="text-sm font-semibold text-muted-foreground">{t('typeLabel')}</Label>
        <Popover open={typeOpen} onOpenChange={setTypeOpen}>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="outline"
              role="combobox"
              aria-expanded={typeOpen}
              size="lg"
              className="mt-2 w-full justify-between text-base font-normal"
            >
              {getIncidentTypeLabel(type)}
              <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-[--radix-popover-trigger-width] p-0" align="start">
            <Command>
              <CommandInput placeholder={t('typeSearchPlaceholder')} />
              <CommandList>
                <CommandEmpty>{t('typeNotFound')}</CommandEmpty>
                <CommandGroup>
                  {INCIDENT_TYPES.map((key) => (
                    <CommandItem
                      key={key}
                      value={getIncidentTypeLabel(key)}
                      onSelect={() => {
                        setType(key)
                        setTypeOpen(false)
                      }}
                    >
                      <Check className={cn('mr-2 h-4 w-4', type === key ? 'opacity-100' : 'opacity-0')} />
                      {getIncidentTypeLabel(key)}
                    </CommandItem>
                  ))}
                </CommandGroup>
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
      </div>

      {/* Weitere Hinweise — the board's «Notizen», beside the Meldung above */}
      <div>
        <Label htmlFor="hints" className="text-sm font-semibold text-muted-foreground">
          {t('hintsLabel')}
        </Label>
        <Textarea
          id="hints"
          value={hints}
          onChange={(e) => setHints(e.target.value)}
          placeholder={t('hintsPlaceholder')}
          className="mt-2 min-h-[100px] text-base"
        />
        {/* Only on a correction. By then the column is shared with the operator,
            so what is typed here is added to «Notizen» rather than swapped in —
            and a field that quietly behaves differently than it looks is worse
            than one that says so. */}
        {editing && <p className="mt-1.5 text-xs text-muted-foreground">{t('hintsCorrectionHelp')}</p>}
      </div>

      {/* Contact (Melder / Anrufer) */}
      <div>
        <Label htmlFor="contact" className="text-sm font-semibold text-muted-foreground">
          {t('contactLabel')}
        </Label>
        <Input
          id="contact"
          value={contact}
          onChange={(e) => setContact(e.target.value)}
          placeholder={t('contactPlaceholder')}
          className="mt-2 h-12 text-base"
        />
      </div>

      {/* Contact phone */}
      <div>
        <Label htmlFor="contact-phone" className="text-sm font-semibold text-muted-foreground">
          {t('contactPhoneLabel')}
        </Label>
        <Input
          id="contact-phone"
          type="tel"
          inputMode="tel"
          value={contactPhone}
          maxLength={CONTACT_PHONE_MAX}
          onChange={(e) => setContactPhone(sanitizePhoneInput(e.target.value))}
          placeholder={t('contactPhonePlaceholder')}
          className="mt-2 h-12 text-base"
        />
      </div>

      {/* Not "absenden": this button sends nothing, and a button that claims it
          does is the fat-finger the review step exists to catch. */}
      {/* Never greyed out (#120): a press with something missing says why under the
          field it is about and puts the cursor there — the reason no longer stands
          under the button, a whole form away from the field that fixes it. */}
      {submitting && <LoadingStatus className="text-sm">{t('submitting')}</LoadingStatus>}
      {errorBox}
      {/* Waits while a send is out: the back gesture can land here mid-send, and a second
          review of edited text would not be what the receipt then shows. */}
      <Button type="submit" size="lg" className="w-full text-base" disabled={submitting}>
        {t('review.next')}
        <ChevronRight className="size-4" />
      </Button>
      {/* Only on a correction: the way out of an edit nobody wanted after all.
          The alarm itself is already at the KP and stays there. */}
      {editing && onCancel && (
        <Button type="button" variant="ghost" size="lg" className="w-full" onClick={onCancel} disabled={submitting}>
          {t('correctCancel')}
        </Button>
      )}
    </form>
    </AlarmFrame>
  )
}
