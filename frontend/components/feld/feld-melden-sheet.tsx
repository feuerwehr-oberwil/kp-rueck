'use client'

/**
 * «Neue Meldung» / «Anruf erfassen» — one sheet, two jobs (plan 26, decision 14).
 *
 * The difference from the phone desk's `/alarm` form is who is filling it in:
 * a **known person standing in front of the thing**. That is why there are no
 * Melder fields (they are the Melder), why the location offers their own GPS,
 * and why there is a switch the phone desk could never have.
 *
 * **Two shapes, on purpose.** Somebody on the Telefondienst is sitting at a
 * desk taking a call, so their form is `/alarm`: Meldung, Priorität, all
 * thirteen Einsatzarten, Melder and Telefon. A crew reporting a tree is
 * one-handed in the rain, so theirs stays four pills and an address — the KP
 * re-types a wrong guess in two seconds, and a seven-field form is the reason
 * nothing gets reported at all. Keeping them the same would mean picking which
 * of the two to make worse.
 *
 * **"Wir übernehmen das gleich"** is not a transfer. If the crew is working an
 * Auftrag, this becomes another stop on it and the route's resources already
 * cover it; if they are on a single job, that job and this one become a route.
 * The server decides which, and says so — the confirmation is specific because
 * "gespeichert" tells a crew nothing about whether the KP now expects them
 * there.
 *
 * **Two steps: erfassen, dann lesen.** This is the only entry on `/feld` that
 * creates a Schadenplatz on the board — a wrong house number here sends a squad
 * to the wrong street, and the crew cannot take it back from a phone. So the
 * form hands over to a plain list of what was typed before anything is sent.
 * The same argument the four field actions already make with their one-line
 * "Stimmt das?" panel; this one has five answers to show instead of one, so it
 * gets the step rather than a line.
 *
 * **«Möglicherweise dasselbe wie …» (R2).** The review step also asks the board
 * whether an open card of this Ereignis already stands within 50 m or at the same
 * address. If so the crew can «Zusammenführen» — the Meldung goes into that card
 * as a Nachtrag, no second card, no take-over — or send it «Trotzdem neu».
 */

import { useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { ChevronLeft, ChevronRight, LocateFixed } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { LocationInput } from '@/components/location/location-input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { FooterSheet } from '@/components/ui/footer-sheet'
import { SheetBody, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { FormMessage, focusFirstBlockingField, formMessageId } from '@/components/ui/form-message'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { apiClient, type ApiFeldIncidentCreate, type ApiFeldIncidentCreated, type ApiFeldOwnReport } from '@/lib/api-client'
import { ApiError } from '@/lib/api/types'
import { reverseGeocode } from '@/lib/geocoding'
import { getDevicePosition } from '@/lib/device-position'
import { PRIORITIES, isPriority } from '@/lib/priority'
import { asIncidentType, INCIDENT_TYPES } from '@/lib/types/incidents'
import { getIncidentTypeLabel } from '@/lib/incident-types'
import type { IncidentPriority, IncidentType } from '@/lib/types/incidents'
import { CONTACT_PHONE_MAX, sanitizePhoneInput } from '@/lib/utils'
import { UnsavedChangesDialog } from '@/components/ui/unsaved-changes-dialog'
import { useTabDraft } from '@/lib/hooks/use-tab-draft'
import { useUnsavedChangesWarning } from '@/lib/hooks/use-unsaved-changes-warning'
import { decodeJwtPayload } from '@/lib/jwt-payload'
import { addressAsTyped, draftNumber, draftText, keepTabDraft, readTabDraft } from '@/lib/utils/tab-draft'
import { isUnanswered } from '@/lib/api/types/common'
import { createSendId } from '@/lib/send-id'
import { ShellLoader } from '@/components/ui/shell-loader'
import { DuplicateHint } from '@/components/duplicates/duplicate-hint'
import { useDuplicateCandidates } from '@/lib/hooks/use-duplicate-candidates'
import type { ApiFeldDuplicateCandidate } from '@/lib/api-client'

/** The one label style the whole sheet uses — the same one `/alarm` uses, which
 *  is what stopped the location field (its own component) looking like a
 *  different form bolted into the middle of this one. */
const LABEL = 'text-sm font-semibold text-muted-foreground'

/** The two fields «Weiter» can be refused on — the ids it focuses. */
const LOCATION_FIELD_ID = 'location_address'
const MESSAGE_FIELD_ID = 'feld-melden-title'

/**
 * The sheet's shape on a phone: head, a body that scrolls, a footer with the one action that
 * is always on screen — and, with the keyboard up, the whole visible band (ui/sheet.tsx +
 * globals.css). It was one tall column: 847px on a 659px screen, title cut off at the top and
 * «Weiter» below the bottom edge. `max-w-md mx-auto` keeps it a column on a wide screen.
 */
const SHEET_CLASS = 'mx-auto max-w-md modal-h-tall gap-0 rounded-t-2xl p-0'
const HEAD_CLASS = 'px-4 pt-5 pb-2 pr-12'
const FOOT_CLASS = 'mt-0 gap-2 border-t px-4 pt-3 pb-sheet-safe'

/**
 * The four a storm night is actually made of, in the order they come up.
 *
 * The full list is thirteen and lives on the board — a phone in the rain gets
 * the ones a crew reports, and "Diverse Einsätze" catches the rest. The KP can
 * re-type it in two seconds if the guess was wrong.
 */
const FIELD_TYPES: IncidentType[] = [
  'elementarereignis',
  'technische_hilfeleistung',
  'oelwehr',
  'diverse_einsaetze',
]

interface FeldMeldenSheetBase {
  open: boolean
  onOpenChange: (open: boolean) => void
  personnelId: string
  token: string
  /** True when this person holds the Telefondienst role — the phone desk is a
   *  role rather than a page since plan 26 (decision 6), so the same sheet
   *  writes down a call when the person taking it is the one on the phone. */
  isPhoneDesk?: boolean
}

interface FeldMeldenCreateProps extends FeldMeldenSheetBase {
  editing?: never
  /** False for a Reko trupp with no crew work of their own: they were sent to
   *  LOOK and report back, so «wir übernehmen das gleich» is not theirs to say.
   *  Somebody who is reko AND on a crew still gets the switch — see the page. */
  canTakeOver?: boolean
  /** Refresh the list: a taken-over Meldung appears on it immediately. */
  onReported: (result: ApiFeldIncidentCreated) => void
}

interface FeldMeldenEditProps extends FeldMeldenSheetBase {
  /** The Meldung being corrected. Its presence is what puts the sheet in edit
   *  mode — the form is the same one, prefilled, minus the two things that only
   *  make sense once: «wir übernehmen das gleich» (taking a Schadenplatz on
   *  happens at the moment of reporting, and re-running it on an edit would
   *  rebuild an Auftrag around a crew that has moved on). */
  editing: ApiFeldOwnReport
  canTakeOver?: never
  onReported: (result: ApiFeldOwnReport) => void
}

/** Two modes, one form. The union keeps `onReported` honest: a create hands back
 *  what became of the Meldung, a correction hands back the corrected row. */
export type FeldMeldenSheetProps = FeldMeldenCreateProps | FeldMeldenEditProps

const sendId = createSendId('feld-melden')

/** Low, in every form that creates an incident. Most Meldungen are ordinary —
 *  a board where every new card claims «Mittel» has nothing left to say "this
 *  one" with, and the card tables already read `low` as the quiet default. */
const DEFAULT_PRIORITY: IncidentPriority = 'low'

/** Same narrowing as `asIncidentType`, for the priority union. Local because
 *  this is the only surface that reads a priority back off the wire. */
function asPriority(value: string | undefined): IncidentPriority {
  return value && isPriority(value) ? value : DEFAULT_PRIORITY
}

export function FeldMeldenSheet(props: FeldMeldenSheetProps) {
  const { open, onOpenChange, personnelId, token, isPhoneDesk } = props
  const editing = props.editing ?? null
  const canTakeOver = props.editing ? false : (props.canTakeOver ?? true)
  const t = useTranslations('feld.melden')
  const tPriority = useTranslations('incidents.priority')
  const tDuplicates = useTranslations('duplicates')
  // A new Meldung is kept for this tab, per Ereignis and person: a phone that drops the tab, or
  // the switch between list and detail, brings it back. A correction is not: it asks on closing.
  const draftKey = editing ? null : `feld-melden-draft:${String(decodeJwtPayload(token)?.event_id)}:${personnelId}`
  const [kept] = useState(() => (draftKey ? readTabDraft(draftKey) : null))
  // Prefilled from the Meldung in edit mode. The page keys this component by
  // incident id, so opening a different one remounts rather than carrying the
  // last one's text across.
  const [type, setType] = useState<IncidentType>(asIncidentType(editing?.type ?? draftText(kept?.type)))
  const [title, setTitle] = useState(editing?.title ?? draftText(kept?.title))
  const [priority, setPriority] = useState<IncidentPriority>(asPriority(editing?.priority ?? draftText(kept?.priority)))
  const [address, setAddress] = useState<string | null>(editing?.location_address ?? (draftText(kept?.address) || null))
  /** The address as it stands in the field while somebody types, before it is taken. */
  const [typedAddress, setTypedAddress] = useState<string | null>(null)
  const [lat, setLat] = useState<number | null>(editing?.location_lat ? Number(editing.location_lat) : draftNumber(kept?.lat))
  const [lng, setLng] = useState<number | null>(editing?.location_lng ? Number(editing.location_lng) : draftNumber(kept?.lng))
  const [description, setDescription] = useState(editing?.description ?? draftText(kept?.description))
  /** «Weitere Hinweise» — the board's Notizen, separate from the Meldung it is
   *  notes about. Offered to a crew as well as the phone desk: somebody
   *  standing in front of the thing often has the caretaker's number in their
   *  hand, and the alternative was radioing it in. */
  const [notes, setNotes] = useState(editing?.internal_notes ?? draftText(kept?.notes))
  const [takeOver, setTakeOver] = useState(kept?.takeOver === true)
  const [contact, setContact] = useState(editing?.contact ?? draftText(kept?.contact))
  const [contactPhone, setContactPhone] = useState(editing?.contact_phone ?? draftText(kept?.contactPhone))
  const [locating, setLocating] = useState(false)
  const [sending, setSending] = useState(false)
  /** Which half of the sheet is on screen. `review` is never reachable with an
   *  incomplete form — the step button carries the same rule the send button
   *  used to. */
  const [step, setStep] = useState<'form' | 'review'>('form')
  /** «Weiter» was pressed with something missing: from then on the reasons stand under their
   *  fields. Not before — a red field before anybody typed is a complaint about nothing. */
  const [tried, setTried] = useState(false)

  const where = addressAsTyped({ address, lat, lng }, typedAddress)
  const fields = { type, title, priority, ...where, description, notes, takeOver, contact, contactPhone }
  const nothingTyped =
    where.lat === null && [where.address ?? '', title, description, notes, contact, contactPhone].every(text => !text.trim())
  useTabDraft(draftKey, fields, nothingTyped)

  const latestFields = useRef('')
  latestFields.current = JSON.stringify(fields)
  const [opened] = useState(latestFields.current)
  const closeToForm = () => {
    setStep('form')
    onOpenChange(false)
  }
  /** A correction is not kept: a swipe on one with changes asks first. */
  const guard = useUnsavedChangesWarning({
    isDirty: editing !== null && latestFields.current !== opened,
    isOpen: open,
    onClose: closeToForm,
  })

  // The phone desk never gets the switch either: they are sitting at a phone,
  // not standing in front of the thing.
  const offerTakeOver = canTakeOver && !isPhoneDesk

  const reset = () => {
    setType('elementarereignis')
    setTitle('')
    setPriority(DEFAULT_PRIORITY)
    setAddress(null)
    setTypedAddress(null)
    setLat(null)
    setLng(null)
    setDescription('')
    setNotes('')
    setTakeOver(false)
    setContact('')
    setContactPhone('')
    setStep('form')
    setTried(false)
  }

  /** Closing the sheet always comes back to the form. The typed text survives —
   *  a crew that swiped it away to read the address off a house wall must not
   *  lose it — but coming back to a review screen for a Meldung they were in the
   *  middle of writing reads as "this was already sent". */
  const handleOpenChange = (next: boolean) => {
    if (next) onOpenChange(true)
    else guard.requestClose()
  }
  const discardQuestion = <UnsavedChangesDialog {...guard.dialogProps} />

  /** What the review step lists, in the order the form asked for it. Rows with
   *  nothing in them are dropped rather than shown empty: a dash next to
   *  "Beschreibung" is a field somebody starts wondering whether they missed. */
  const reviewRows: { label: string; value: string; hint?: string }[] = [
    ...(isPhoneDesk ? [{ label: t('message'), value: title.trim() }] : []),
    { label: t('what'), value: getIncidentTypeLabel(type) },
    ...(isPhoneDesk ? [{ label: t('priority'), value: tPriority(priority) }] : []),
    {
      label: t('review.where'),
      value: address?.trim() || (lat !== null && lng !== null ? `${lat.toFixed(5)}, ${lng.toFixed(5)}` : ''),
      // The pin is worth naming when there is also a street: it is what the map
      // opens on, and a crew that tapped "Standort übernehmen" should see that
      // it took.
      hint: address?.trim() && lat !== null && lng !== null ? t('review.hasPin') : undefined,
    },
    ...(isPhoneDesk ? [] : [{ label: t('description'), value: description.trim() }]),
    { label: t('notes'), value: notes.trim() },
    { label: t('caller'), value: contact.trim() },
    { label: t('callerPhone'), value: contactPhone.trim() },
    // Only when the switch was actually offered — "Übernahme: nein" for
    // somebody who was never asked is an answer to a question they did not get.
    ...(offerTakeOver
      ? [{ label: t('review.takeOverLabel'), value: takeOver ? t('review.takeOverYes') : t('review.takeOverNo') }]
      : []),
  ].filter(row => row.value)

  /** Not enough to send: the KP dispatches against a street, so one of address
   *  or pin must exist, and the phone desk always writes down what was said. */
  const locationMissing = !address?.trim() && lat === null
  const messageMissing = Boolean(isPhoneDesk) && !title.trim()
  const incomplete = locationMissing || messageMissing
  /**
   * «Weiter» is never greyed out (the #120 rule). A press with something missing says why
   * UNDER the field it is about and puts the cursor there: a grey button with a red sentence
   * under it named the reason a whole form away from the field that fixes it. The sentence
   * still names the CONSEQUENCE — the KP cannot send anybody — not the rule.
   */
  const showLocationError = tried && locationMissing
  const showMessageError = tried && messageMissing
  const next = () => {
    if (incomplete) {
      setTried(true)
      focusFirstBlockingField([locationMissing && LOCATION_FIELD_ID, messageMissing && MESSAGE_FIELD_ID])
      return
    }
    setStep('review')
  }

  /** The reporter is standing there, so their own position is the best address
   *  they have — and typing a street name one-handed in the rain is the worst. */
  const locate = async () => {
    if (!navigator.geolocation) return
    setLocating(true)
    // A fresh fix (`maximumAge: 0`): the crew may have just driven up, and a 30-second-old
    // position is somewhere back along the road.
    const fix = await getDevicePosition({ maximumAge: 0 })
    if (!fix.ok) {
      console.error('Geolocation failed:', fix.reason)
      setLocating(false)
      toast.error(t('locateFailed'))
      return
    }
    // The found place replaces what was typed and emptied before it.
    setTypedAddress(null)
    setLat(fix.lat)
    setLng(fix.lon)
    // A coordinate is not an address: the KP dispatches against a street and
    // reads it out over the radio. So the pin is turned into words, and the
    // crew can correct them — «Standort erfasst» with an empty field was a
    // button that looked like it had done something and had not.
    try {
      const label = await reverseGeocode(fix.lat, fix.lon)
      if (label) setAddress(current => current?.trim() || label)
    } catch (error) {
      console.error('Reverse geocoding failed:', error)
    }
    setLocating(false)
  }

  // Asked on the review step only — the form is still being typed before it,
  // and a new Meldung only (a correction is about a card that already exists).
  // Only with a pin: `/feld` may only ask about the spot the reporter is at, never
  // about an address (the server refuses that). Without one, the KP sees the
  // possible duplicate flagged on the board instead.
  const duplicateLookup =
    open && step === 'review' && !editing && lat !== null && lng !== null
      ? { lat, lng, address: address?.trim() || null }
      : null
  const { candidates: duplicateCandidates, key: duplicateKey } = useDuplicateCandidates(duplicateLookup, (q) =>
    apiClient.getFeldDuplicateCandidates(personnelId, token, { lat: q.lat, lng: q.lng, address: q.address }),
  )
  const [dismissedDuplicateKey, setDismissedDuplicateKey] = useState<string | null>(null)
  const [mergingId, setMergingId] = useState<string | null>(null)
  const shownDuplicates =
    duplicateKey !== null && duplicateKey !== dismissedDuplicateKey ? duplicateCandidates : []

  const mergeInto = async (candidate: ApiFeldDuplicateCandidate) => {
    setMergingId(candidate.id)
    try {
      await submit(candidate.id)
    } finally {
      setMergingId(null)
    }
  }

  const submit = async (mergeIntoIncidentId?: string) => {
    // The address is what the KP dispatches against; coordinates alone are a
    // dot nobody can read out over the radio, so one of the two must exist.
    const street = address?.trim() ?? ''
    // The phone desk types what was reported; a crew in the field does not, and
    // the address is the most useful title they always have.
    const meldung = isPhoneDesk ? title.trim() : ''
    if (!street && lat === null) return
    if (isPhoneDesk && !meldung) return
    setSending(true)
    try {
      if (props.editing) {
        const corrected = await apiClient.updateFeldReport(props.editing.incident_id, personnelId, token, {
          // No title: the server keeps it following the address, which is what
          // the card's heading is. Sending one here would freeze a heading that
          // no longer matches the street the correction just changed.
          title: null,
          type,
          priority,
          location_address: street || null,
          location_lat: lat === null ? null : lat.toFixed(6),
          location_lng: lng === null ? null : lng.toFixed(6),
          description: isPhoneDesk ? meldung : description.trim(),
          internal_notes: notes.trim(),
          contact: contact.trim(),
          contact_phone: contactPhone.trim(),
        })
        toast.success(t('editSaved'))
        props.onReported(corrected)
        onOpenChange(false)
        return
      }
      const report: ApiFeldIncidentCreate = {
        // The card's heading is the ADDRESS — the same choice the board's own
        // «Neuer Einsatz» makes (`title: operation.location`), falling back to
        // what was reported when there is no street.
        title: street || meldung || getIncidentTypeLabel(type),
        type,
        priority,
        location_address: street || null,
        location_lat: lat === null ? null : lat.toFixed(6),
        location_lng: lng === null ? null : lng.toFixed(6),
        // The phone desk types the Meldung and, separately, further notes: the
        // Meldung is what the board prints on the card and reads out, the notes
        // are «Notizen». A crew has no second field — what they saw IS the
        // Meldung — so theirs stays the description and adds no notes. Before
        // this, the desk's Meldung went into `title` (invisible the moment
        // there was an address) and the notes overwrote the Meldung.
        description: (isPhoneDesk ? meldung : description.trim()) || null,
        internal_notes: notes.trim() || null,
        // A merged Meldung is a Nachtrag, not a job somebody takes on.
        take_over: mergeIntoIncidentId ? false : takeOver,
        as_phone_call: Boolean(isPhoneDesk),
        contact: contact.trim() || null,
        contact_phone: contactPhone.trim() || null,
        merge_into_incident_id: mergeIntoIncidentId ?? null,
      }
      const requestId = sendId.for({ eventId: decodeJwtPayload(token)?.event_id, personnelId, report })
      const result = await apiClient.createFeldIncident(personnelId, token, { ...report, client_request_id: requestId })
      sendId.done(requestId)
      toast.success(result.merged_into ? tDuplicates('feldMerged') : t(`confirm.${result.takeover}`))
      setDismissedDuplicateKey(null)
      props.onReported(result)
      // The sheet can be closed, taken down or opened again while this was out. A text changed
      // since then is a new Meldung and stays, in the form and in the draft.
      const sent = JSON.stringify(fields)
      if (draftKey && JSON.stringify(readTabDraft(draftKey)) === sent) keepTabDraft(draftKey, null)
      if (latestFields.current !== sent) return
      reset()
      onOpenChange(false)
    } catch (error) {
      console.error('Field report failed:', error)
      // A correction refused because the KP got there first is not a failure of
      // the phone — it is the answer, and the crew has to hear which one it was.
      // Read the status/code, never the message: the message is localized (and
      // never contained «409» to begin with, so this branch used to be dead).
      const tooLate =
        error instanceof ApiError && (error.code === 'feld_report_taken_over' || error.isConflict)
      // An archived Ereignis takes nothing new: a retry fails the same way, so say why.
      toast.error(ApiError.archivedReason(error) ?? (props.editing ? t(tooLate ? 'editTooLate' : 'failed') : t(isUnanswered(error) ? 'unanswered' : 'failed')))
    } finally {
      setSending(false)
    }
  }

  // ------------------------------------------------------------- review
  // The same sheet, one step on: the form is gone and what was typed is a list.
  // Nothing here is a control — the way to change something is the one button
  // that says so, because a review screen with editable fields in it is just
  // the form again with a more confident heading.
  if (step === 'review') {
    return (
      <FooterSheet open={open} onOpenChange={handleOpenChange} className={SHEET_CLASS}>
        <SheetHeader className={HEAD_CLASS}>
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span>{t('review.stepForm')}</span>
            <ChevronRight className="size-3" />
            <span className="font-medium text-foreground">{t('review.stepCheck')}</span>
          </p>
          <SheetTitle className="text-lg">{editing ? t('review.editTitle') : t('review.title')}</SheetTitle>
        </SheetHeader>

        <SheetBody className="px-4 pb-3">
          <DuplicateHint
            candidates={shownDuplicates}
            onMerge={(candidate) => void mergeInto(candidate)}
            onDismiss={() => setDismissedDuplicateKey(duplicateKey)}
            mergingId={mergingId}
            showSketch={false}
            density="touch"
            className="mb-3"
          />
          <div className="overflow-hidden rounded-xl border border-border">
            {reviewRows.map(row => (
              <div
                key={row.label}
                className="flex gap-3 border-b border-border/50 px-3 py-2.5 text-sm last:border-b-0"
              >
                <span className="w-24 shrink-0 pt-px text-xs text-muted-foreground">{row.label}</span>
                <span className="min-w-0 flex-1 leading-snug">
                  {row.value}
                  {row.hint && <span className="block text-xs text-muted-foreground">{row.hint}</span>}
                </span>
              </div>
            ))}
          </div>
        </SheetBody>

        <SheetFooter className={FOOT_CLASS}>
          <Button size="lg" className="w-full" onClick={() => void submit()} disabled={sending}>
            {sending && <ShellLoader className="size-4" />}
            {editing ? t('editSubmit') : t('submit')}
          </Button>
          {/* Back, not "Abbrechen": the way out of the sheet is the sheet's own
              swipe, and a crew that spotted a wrong house number wants the field
              it is in — not their Meldung thrown away. */}
          <Button variant="ghost" size="lg" className="w-full" disabled={sending} onClick={() => setStep('form')}>
            <ChevronLeft className="size-4" />
            {t('review.back')}
          </Button>
        </SheetFooter>
        {discardQuestion}
      </FooterSheet>
    )
  }

  return (
    <FooterSheet open={open} onOpenChange={handleOpenChange} className={SHEET_CLASS}>
      <SheetHeader className={HEAD_CLASS}>
        <SheetTitle className="text-lg">
          {editing ? t('editTitle') : isPhoneDesk ? t('titlePhone') : t('title')}
        </SheetTitle>
        {/* When it was sent, and that it can still be changed. The window closes
            the moment the KP disponiert — saying so here is what stops a crew
            discovering it at the "zu spät" toast. */}
        {editing && <p className="text-xs text-muted-foreground">{t('editHint')}</p>}
      </SheetHeader>

      <SheetBody className="space-y-4 px-4 pt-1 pb-4">
        {/* Four options in the rain, all thirteen at the desk. A Select rather
            than the old pill row: four pills wrapped onto two ragged lines on a
            phone, and «Elementarereignis» is the right default on a storm night
            anyway — the other three are one tap into the dropdown. The KP
            re-types a wrong guess in two seconds. */}
        {!isPhoneDesk && (
          <div>
            <Label className={LABEL}>{t('what')}</Label>
            <Select value={type} onValueChange={value => setType(value as IncidentType)}>
              <SelectTrigger className="mt-2 w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {/* A correction can carry a type the KP set that is not one of
                    the field four — keep it selectable instead of blanking the
                    trigger. */}
                {(FIELD_TYPES.includes(type) ? FIELD_TYPES : [type, ...FIELD_TYPES]).map(option => (
                  <SelectItem key={option} value={option}>
                    {getIncidentTypeLabel(option)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        {/* The same control the phone desk gets on /alarm: type-ahead against
            the geocoder, a map to tap, coordinates to paste. A crew reporting a
            tree on a road it cannot name needs the map more than the KP does. */}
        <LocationInput
          required
          address={address}
          latitude={lat}
          longitude={lng}
          onAddressChange={next => {
            setTypedAddress(null)
            setAddress(next)
          }}
          onTyping={setTypedAddress}
          onCoordinatesChange={(nextLat, nextLng) => {
            setLat(nextLat)
            setLng(nextLng)
          }}
          disabled={sending}
          // Map + coordinates INSIDE the field's right edge, like the board's own
          // «Neuer Einsatz»: three square buttons beside it left a 360px phone
          // ~170px of address.
          boxed
          // Red only once «Weiter» was refused for it, with the reason under it.
          error={showLocationError}
          describedBy={showLocationError ? formMessageId(LOCATION_FIELD_ID) : undefined}
        />
        {showLocationError && (
          <FormMessage id={formMessageId(LOCATION_FIELD_ID)} tone="error" className="-mt-3">
            {t('needLocation')}
          </FormMessage>
        )}
        {/* «Standort übernehmen» as words under the field, not a third icon beside
            it: the GPS button's label was a tooltip nobody sees on a phone, and it
            is the crew's best address. Only for somebody standing in front of the
            thing — the phone desk's own position is the fire station. */}
        {!isPhoneDesk && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="-mt-2 min-h-10 phone:min-h-11"
            onClick={() => void locate()}
            disabled={locating || sending}
          >
            {locating ? <ShellLoader className="size-4" /> : <LocateFixed className="size-4" />}
            {t('useLocation')}
          </Button>
        )}
        {/* The ways in, named once — only while the field is empty and nothing
            was refused yet: then the red sentence is the one to read. */}
        {locationMissing && !showLocationError && (
          <p className="-mt-2 text-xs text-muted-foreground">
            {isPhoneDesk ? t('locationHintPhone') : t('locationHint')}
          </p>
        )}

        {/* Meldung, Priorität, Einsatzart — the three `/alarm` has and a crew
            in the field does not need. Somebody taking a call has both hands
            and the caller on the line; they are the ones who can answer them. */}
        {isPhoneDesk && (
          <>
            <div>
              <Label htmlFor={MESSAGE_FIELD_ID} className={LABEL}>
                {t('message')} <span className="text-muted-foreground" aria-hidden="true">*</span>
              </Label>
              <Input
                id={MESSAGE_FIELD_ID}
                value={title}
                onChange={event => setTitle(event.target.value)}
                placeholder={t('messagePlaceholder')}
                className="mt-2"
                autoComplete="off"
                enterKeyHint="next"
                aria-invalid={showMessageError || undefined}
                aria-describedby={showMessageError ? formMessageId(MESSAGE_FIELD_ID) : undefined}
              />
              {showMessageError && (
                <FormMessage id={formMessageId(MESSAGE_FIELD_ID)} tone="error" className="mt-1">
                  {t('needMessage')}
                </FormMessage>
              )}
            </div>

            <div>
              <Label className={LABEL}>
                {t('priority')} <span className="text-muted-foreground" aria-hidden="true">*</span>
              </Label>
              <div className="mt-2 grid grid-cols-3 gap-2">
                {PRIORITIES.map((key) => (
                  <Button
                    key={key}
                    type="button"
                    variant={priority === key ? 'selected' : 'outline'}
                    aria-pressed={priority === key}
                    onClick={() => setPriority(key)}
                  >
                    {tPriority(key)}
                  </Button>
                ))}
              </div>
            </div>

            <div>
              <Label className={LABEL}>
                {t('what')} <span className="text-muted-foreground" aria-hidden="true">*</span>
              </Label>
              {/* A plain Select, like the board's own «Neuer Einsatz» modal.
                  The searchable Popover `/alarm` uses is right on a full page
                  and wrong inside a bottom sheet: it portals to the body and
                  collision-detects against the viewport, so on a phone it landed
                  across the sheet's own header. Thirteen items scroll fine. */}
              <Select value={type} onValueChange={value => setType(value as IncidentType)}>
                <SelectTrigger className="mt-2 w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {INCIDENT_TYPES.map((key) => (
                    <SelectItem key={key} value={key}>
                      {getIncidentTypeLabel(key)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </>
        )}

        {/* What was seen. For the phone desk this is «Meldung» above — they
            are writing down somebody else's words — so they do not get a second
            field for the same thing. */}
        {!isPhoneDesk && (
          <div>
            <Label htmlFor="feld-melden-description" className={LABEL}>
              {t('description')}
            </Label>
            <Textarea
              id="feld-melden-description"
              value={description}
              onChange={event => setDescription(event.target.value)}
              placeholder={t('descriptionPlaceholder')}
              className="mt-2 min-h-20"
              autoComplete="off"
            />
          </div>
        )}

        {/* Notizen, not Meldung: anything that is useful on site but is not
            what happened — the Zufahrt, who has the key, that the dog bites. */}
        <div>
          <Label htmlFor="feld-melden-notes" className={LABEL}>
            {t('notes')}
          </Label>
          <Textarea
            id="feld-melden-notes"
            value={notes}
            onChange={event => setNotes(event.target.value)}
            placeholder={t('notesPlaceholder')}
            className="mt-2 min-h-16"
            autoComplete="off"
          />
        </div>

        {/* The Melder, for everybody. It used to be the phone desk's alone, on
            the argument that a firefighter standing in front of the thing IS
            the Melder — true, and beside the point: the person who flagged them
            down, the caretaker with the key, the owner of the flooded cellar all
            have a number the KP will otherwise ask for over the radio. Empty is
            the normal case and costs two blank fields.

            Two rows, not two columns: half a phone width holds neither a name
            nor a Swiss number without scrolling the text out of sight. */}
        <>
            <div>
              <Label htmlFor="feld-melden-contact" className={LABEL}>
                {t('caller')}
              </Label>
              <Input
                id="feld-melden-contact"
                value={contact}
                onChange={event => setContact(event.target.value)}
                className="mt-2"
                // somebody else's name: no «AutoFill Contact» with the crew's own card
                autoComplete="off"
                enterKeyHint="next"
              />
            </div>
            <div>
              <Label htmlFor="feld-melden-phone" className={LABEL}>
                {t('callerPhone')}
              </Label>
              {/* `type="tel"` is what puts the number pad up; `inputMode` alone
                  left it a text field on the phone this form is used on. */}
              <Input
                id="feld-melden-phone"
                type="tel"
                inputMode="tel"
                value={contactPhone}
                maxLength={CONTACT_PHONE_MAX}
                onChange={event => setContactPhone(sanitizePhoneInput(event.target.value))}
                className="mt-2"
                autoComplete="off"
                enterKeyHint="done"
              />
            </div>
        </>

        {/* The switch the phone desk could never have: the person reporting is
            the person who can do it. What it does depends on what they are
            already working — the server decides and the confirmation says so. */}
        {offerTakeOver && (
          // A plain switch row, label left / switch right like every phone switch. It
          // sat in a red-tinted box: red is priority and danger, and taking a job on
          // is neither.
          <label className="flex min-h-11 cursor-pointer items-center gap-3">
            {/* No explanatory line under it: what it does depends on what the
                crew is already working, the confirmation says which, and a
                sentence that has to hedge is worse than the four words. */}
            <div className="min-w-0 flex-1 text-sm font-semibold text-muted-foreground">{t('takeOver')}</div>
            <Switch checked={takeOver} onCheckedChange={setTakeOver} className="shrink-0" />
          </label>
        )}

      </SheetBody>

      {/* Not "absetzen": this button does not send anything, and a button that
          claims it does is the fat-finger this step exists to catch. In the
          footer, so it is on screen however long the form — and on the keys. */}
      <SheetFooter className={FOOT_CLASS}>
        <Button size="lg" className="w-full" onClick={next} disabled={sending}>
          {t('review.next')}
          <ChevronRight className="size-4" />
        </Button>
      </SheetFooter>
      {discardQuestion}
    </FooterSheet>
  )
}
