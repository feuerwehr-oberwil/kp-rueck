"use client"

/**
 * NewEmergencyModal Component
 *
 * SYNC NOTE: This component uses the shared LocationInput component
 * (components/location/location-input.tsx) for location entry.
 * Any changes to location input behavior should be made in that component.
 *
 * LAYOUT: the same `DetailField` rows the incident detail is built from —
 * `Beschriftung │ Wert` on one line, a single column top to bottom. The stacked
 * original spent ~880px saying the same thing (a label above every control, a
 * sentence under every switch, a scrollbar for the trouble); a two-column pass
 * in between made the eye jump mid-form.
 *
 * Unlike the side panel, the controls here are BOXED. The panel's borderless
 * skin (`DENSE_CONTROL`) works because an existing incident fills every row
 * with a value; in a creation dialog every field is empty at open, and a
 * borderless empty input has no affordance at all — the Einsatzort row read as
 * three bare icons. Rows carry no hairlines anywhere since the «Nur Abstand»
 * pick — the boxes and the whitespace do the separating. Same grammar,
 * different skin.
 *
 * MESSAGES (#21): what is wrong is said UNDER the field, never in a toast and
 * never by greying the button out. Red blocks (no Einsatzort), amber advises (a
 * phone number with a digit count no Swiss number has) and lets the operator
 * create anyway. «Einsatz erstellen» stays pressable: a press with the Ort
 * missing shows the reason and puts the cursor into the field — the old
 * disabled button said nothing, and its error only appeared after the field had
 * been filled and emptied again.
 *
 * ON A PHONE the rows stack (DetailField does that by itself below 768px, see
 * `useStackedFields`): label above, control full width, the Merkmale chips
 * wrapping under their label — the grammar of every other phone form. The row's 120px
 * label column left a 390px phone ~200px of control and read as a table. A field's
 * message then sits full width under its control as well.
 *
 * DUPLICATES (R2): while the Einsatzort is typed the server is asked for open
 * cards of this Ereignis within 50 m or at the same street + number. A match is
 * said UNDER the Einsatzort, amber like every other advice: «Möglicherweise
 * dasselbe wie …» with «Zusammenführen» (the report becomes a Nachtrag on that
 * card, no new card, undo on the toast and in the card's Verlauf) and «Trotzdem
 * neu» (puts the hint away). It never blocks «Einsatz erstellen».
 *
 * TWO WAYS OUT (2026-10-20): «Einsatz erstellen» (↵) creates and closes, as
 * always. For the storm evening — twenty calls in a row — the arrow beside it
 * opens «Erstellen und nächsten erfassen» (Ctrl/⌘ ↵): the card is created, the
 * dialog stays open and empty, the cursor is back in the Einsatzort. A split
 * button rather than a second button, because one ink action per surface is
 * the rule and two buttons side by side were the thing to be confused; the
 * second path is for whoever looks for it. Einsatzart, Telefonisch/Vom Feld
 * and the Auftrag carry over into the next card — in a chain they are the same.
 *
 * WAITS FOR THE SERVER (hunt 2026-11-24): both ways out empty the form only once
 * the card exists. A refused or failed create keeps every field and the dialog
 * open, and says so above the buttons — the caller's address and number are
 * often the only copy. While a create (or a «Zusammenführen») is on its way the
 * form is locked: no second press, no Ctrl ↵, no edits the answer would wipe,
 * and the dialog does not close.
 */

import { useState, useEffect, useRef, type KeyboardEvent } from "react"
import { flushSync } from "react-dom"
import { useTranslations } from "next-intl"
import { CONTACT_PHONE_MAX, sanitizePhoneInput } from "@/lib/utils"
import { ResponsiveDialog, ResponsiveDialogBody, ResponsiveDialogFooter } from "@/components/ui/responsive-dialog"
import { useIsMobile } from "@/components/ui/use-mobile"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { PrioritySelect } from "@/components/kanban/priority-select"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { DETAIL_CONTROL_INDENT, DETAIL_MESSAGE_INDENT, DetailField, DetailFlags } from "@/components/kanban/detail-field"
import { Axe, ChevronDown, Phone, Plus } from 'lucide-react'
import { type NewOperation, type Operation, type OperationStatus } from "@/lib/contexts/operations-context"
import { incidentTypeKeys, getIncidentTypeLabel } from "@/lib/incident-types"
import { LocationInput } from "@/components/location/location-input"
import {
  FIELD_ADVICE_CLASS,
  FormMessage,
  fieldMessageProps,
  focusFirstBlockingField,
  formMessageId,
} from "@/components/ui/form-message"
import { phoneAdvice } from "@/lib/phone-plausibility"
import { cn } from "@/lib/utils"
import { apiClient, type ApiDuplicateCandidate } from "@/lib/api-client"
import { useDuplicateCandidates } from "@/lib/hooks/use-duplicate-candidates"
import { DuplicateHint } from "@/components/duplicates/duplicate-hint"
import { useUnsavedChangesWarning } from "@/lib/hooks/use-unsaved-changes-warning"
import { UnsavedChangesDialog } from "@/components/ui/unsaved-changes-dialog"
import { Kbd } from "@/components/ui/kbd"
import { ShellLoader } from "@/components/ui/shell-loader"
import { useIsMac } from "@/lib/hooks/use-is-mac"
import { useAuth } from "@/lib/contexts/auth-context"
import { isPriority, type Priority } from "@/lib/priority"
import { isRecord } from "@/lib/utils/safe-storage"

/** LocationInput's own input id — the field a blocked submit focuses. */
const LOCATION_FIELD_ID = "location_address"
const PHONE_FIELD_ID = "contact-phone"

interface NewEmergencyModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Resolves true once the card exists; false keeps the form as typed (the store toasts why). */
  onCreateOperation: (operation: NewOperation) => Promise<boolean>
  /** When set, the created incident is attached to this Auftrag (streamlined "+ Stop"). */
  defaultGroupId?: string | null
  /** The Ereignis the card goes into — what the duplicate lookup is scoped to. */
  eventId?: string | null
  /** «Zusammenführen»: the typed report goes into that card instead of a new one.
   *  Absent (a viewer, or a test) = no duplicate lookup at all. */
  onMergeInto?: (operation: NewOperation, targetId: string) => Promise<boolean>
}

/** A blank card. A function, not a constant: the Maps must be fresh per form. */
const emptyForm = () => ({
    location: "",
    incidentType: "elementarereignis",
    priority: "low" as Priority,
    coordinates: null as Operation["coordinates"],
    status: "incoming" as OperationStatus,
    crew: [] as Operation["crew"],
    materials: [] as string[],
    notes: "",
    // "Telefonisch" / "Vom Feld" — off by default, because
    // typing a card on the board IS the operator case (plan 26 §6). One value,
    // two chips: a Meldung came over the phone OR from a Trupp, never both.
    source: "operator" as "operator" | "intake" | "feld",
    contact: "",
    contactPhone: "",
    internalNotes: "",
    nachbarhilfe: false,
    nachbarhilfeNote: "",
    amWarten: false,
    amWartenNote: "",
    zuFuss: false,
    abschnitt: null,
    statusChangedAt: null as Date | null,
    hasCompletedReko: false,
    rekoArrivedAt: null as Date | null,
    rekoSummary: null,
    assignedReko: null as { id: string; name: string } | null,
    leaderId: null,
    leaderName: null,
    materialAssignments: new Map<string, string>(),
    vehicles: [] as Operation["vehicles"],
    groupId: null as string | null,
    groupPosition: 0,
  })

type FormData = ReturnType<typeof emptyForm>

/**
 * What is typed, kept for this tab (hunt follow-up 25.11.): a reload, or a 401 that signs out and
 * unmounts the dialog, would take the caller's address and number with it. Written with every
 * edit, removed when the form is blank again (emptied, created, merged, discarded) in that
 * Ereignis; the next open there starts from it. One key per user and
 * Ereignis: whoever signs in next on this tab never gets another operator's caller and number.
 * sessionStorage: it never outlives the tab. The Auftrag is not kept: it comes from how the
 * dialog was opened («+ Stop» or not).
 */
const draftKey = (userId: string | null, eventId: string | null) =>
  `kp-new-incident-draft:${userId ?? "none"}:${eventId ?? "none"}`

/** The typed fields – a Date or Map would not survive JSON, and nothing else is typed. */
function pickDraft({ location, coordinates, notes, incidentType, priority, source, contact, contactPhone }: FormData) {
  return { location, coordinates, notes, incidentType, priority, source, contact, contactPhone }
}
type Draft = ReturnType<typeof pickDraft>

/** Something typed that a discard would lose. */
function hasTyped(form: Draft) {
  return [form.location, form.notes, form.contact, form.contactPhone].some((value) => value.trim() !== "")
}

function keepDraft(key: string, form: FormData) {
  try {
    const draft = JSON.stringify(pickDraft(form))
    if (draft === JSON.stringify(pickDraft(emptyForm()))) sessionStorage.removeItem(key)
    else sessionStorage.setItem(key, draft)
  } catch {
    // storage full or blocked: the open dialog still holds the form
  }
}

/** What is stored under `key`, parsed; null when nothing or unreadable. */
function parseDraft(key: string): unknown {
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(key) ?? "null")
    return stored
  } catch {
    return null
  }
}

/** The kept draft under `key`, or null (none, or unreadable). A missing field, or a
 *  choice of the wrong shape, is the blank form's; a text of the wrong shape drops it all. */
function readDraft(key: string): Draft | null {
  const stored = parseDraft(key)
  if (!isRecord(stored)) return null
  const draft = pickDraft(emptyForm())
  for (const key of ["location", "notes", "contact", "contactPhone"] as const) {
    const text = stored[key] ?? draft[key]
    if (typeof text !== "string") return null
    draft[key] = text
  }
  const { incidentType, priority, source, coordinates } = stored
  if (typeof incidentType === "string") draft.incidentType = incidentType
  if (typeof priority === "string" && isPriority(priority)) draft.priority = priority
  if (source === "operator" || source === "intake" || source === "feld") draft.source = source
  if (Array.isArray(coordinates)) {
    const [lat, lng]: unknown[] = coordinates
    if (coordinates.length === 2 && typeof lat === "number" && typeof lng === "number") draft.coordinates = [lat, lng]
  }
  return draft
}

export function NewEmergencyModal({
  open,
  onOpenChange,
  onCreateOperation,
  defaultGroupId = null,
  eventId = null,
  onMergeInto,
}: NewEmergencyModalProps) {
  const t = useTranslations('kanban')
  const isMobile = useIsMobile()
  const isMac = useIsMac()
  const userId = useAuth().user?.id ?? null
  const [formData, setFormData] = useState(emptyForm)
  // The form as of the last edit, ahead of the render that shows it. Ctrl ↵ in the
  // Einsatzort creates in the same key event the field commits the typed address in;
  // reading `formData` there sent the address committed before (hunt follow-up 25.11.).
  // Every edit goes through `updateForm`, which keeps the draft too, and create / merge read this.
  const latestForm = useRef(formData)
  const showForm = (form: FormData) => {
    latestForm.current = form
    setFormData(form)
  }
  // The form belongs to one Ereignis – the one it was last opened in, and so does its draft.
  const formEventId = useRef(eventId)
  const updateForm = (change: (prev: FormData) => FormData) => {
    showForm(change(latestForm.current))
    keepDraft(draftKey(userId, formEventId.current), latestForm.current)
  }

  // The Einsatzort hands an address over only once it is taken (Enter, a hit, leaving the field);
  // the draft has it from the first letter. The pin belongs to the address taken before.
  const keepTypedLocation = (text: string) => {
    const form = latestForm.current
    keepDraft(
      draftKey(userId, formEventId.current),
      text.trim() === form.location.trim() ? form : { ...form, location: text, coordinates: null },
    )
  }

  // Form validation state
  const [touched, setTouched] = useState<Record<string, boolean>>({})
  const [showValidationErrors, setShowValidationErrors] = useState(false)

  // When opened as an Auftrag "+ Stop", stamp the preset group so the created
  // incident is attached at creation. Cleared again by the reset on submit/close.
  // An empty form starts from a draft a sign-out took away (`readDraft`) – on the first open
  // for this user and Ereignis only: a reopen keeps the form as it was left, emptied too.
  // Opened in another Ereignis, what was typed for the first waits as ITS draft and the form
  // starts from the new one's (never creates there).
  const draftLoadedFor = useRef<string | null>(null)
  useEffect(() => {
    if (!open) return
    const switched = formEventId.current !== eventId
    formEventId.current = eventId
    const key = draftKey(userId, eventId)
    const draft = draftLoadedFor.current === key ? null : readDraft(key)
    draftLoadedFor.current = key
    const current = switched ? emptyForm() : latestForm.current
    showForm({ ...(draft && !hasTyped(current) ? { ...current, ...draft } : current), groupId: defaultGroupId })
  }, [open, defaultGroupId, eventId, userId])

  // Validation rules
  const isLocationValid = formData.location.trim().length > 0
  const showLocationError = (touched.location || showValidationErrors) && !isLocationValid
  // Advice only once the operator has left the field (or tried to create) —
  // «079 1» is not a wrong number, it is a number being typed.
  const phone = phoneAdvice(formData.contactPhone)
  const showPhoneAdvice = !!phone && (touched.contactPhone || showValidationErrors)

  // Every message is shown, then only the blocking one refuses — the phone
  // advice is said, never waited on. Both ways out start here.
  const validateForSubmit = () => {
    setShowValidationErrors(true)
    if (!latestForm.current.location.trim()) {
      focusFirstBlockingField([LOCATION_FIELD_ID])
      return false
    }
    return true
  }

  // WAITS FOR THE SERVER (header): one write at a time – create or merge. The ref
  // guards a second press before React has re-rendered the locked form;
  // `createFailed` is the line above the buttons.
  const inFlight = useRef(false)
  const [submitting, setSubmitting] = useState(false)
  const [createFailed, setCreateFailed] = useState(false)
  // The locked fieldset takes the focus away (a disabled control cannot hold it):
  // unlock synchronously, then hand it back – Ctrl ↵ again after a failure works.
  // From the menu the item is gone by then: the Einsatzort takes it instead.
  const whileLocked = async <T,>(write: () => Promise<T>): Promise<T> => {
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null
    inFlight.current = true
    setSubmitting(true)
    try {
      return await write()
    } finally {
      inFlight.current = false
      flushSync(() => setSubmitting(false))
      if (focused?.isConnected) focused.focus()
      else focusFirstBlockingField([LOCATION_FIELD_ID])
    }
  }
  const create = async (): Promise<boolean> => {
    if (inFlight.current || !validateForSubmit()) return false
    setCreateFailed(false)
    const data = latestForm.current
    const created = await whileLocked(() => onCreateOperation(data))
    setCreateFailed(!created)
    return created
  }

  const handleSubmit = async () => {
    if (!(await create())) return
    resetForm()
    onOpenChange(false)
  }

  // «Erstellen und nächsten erfassen» — see TWO WAYS OUT in the header. The
  // dialog stays open; what a chain of calls shares carries over.
  // Chosen from the menu, the cursor can only move once the menu has let go
  // of focus — so the item sets this and `onCloseAutoFocus` does the moving.
  const focusOrtAfterMenu = useRef(false)
  const handleCreateAndNext = async () => {
    focusOrtAfterMenu.current = true
    if (!(await create())) return
    const { incidentType, source, groupId } = latestForm.current
    resetForm({ incidentType, source, groupId })
    focusFirstBlockingField([LOCATION_FIELD_ID])
  }

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      void handleCreateAndNext()
    }
  }

  const resetForm = (keep: Partial<Pick<FormData, "incidentType" | "source" | "groupId">> = {}) => {
    updateForm(() => ({ ...emptyForm(), ...keep }))
    setTouched({})
    setShowValidationErrors(false)
    setDismissedKey(null)
    setCreateFailed(false)
  }

  const resetAndClose = () => {
    resetForm()
    onOpenChange(false)
  }

  // PHONE: a swipe, the backdrop or ✕ close the sheet through `onOpenChange`, and on a phone a
  // stray swipe is common — so with something typed it asks first. «Verwerfen» really discards;
  // a clean close keeps the form as it is for the next open (Einsatzart, Merkmale), as before.
  const hasTypedInput = hasTyped(formData)
  const closeGuard = useUnsavedChangesWarning({
    isDirty: hasTypedInput,
    isOpen: open && isMobile,
    onClose: hasTypedInput ? resetAndClose : () => onOpenChange(false),
  })
  // ✕, Esc, the backdrop and a swipe wait while a write is on its way (header).
  const unlessLocked = (handle: (open: boolean) => void) => (next: boolean) => {
    if (!next && inFlight.current) return
    handle(next)
  }

  // «Möglicherweise dasselbe wie …» — see the header. Asked only for an editor
  // with an Ereignis, and only once there is something to compare.
  const lookup = open && eventId && onMergeInto
    ? {
        eventId,
        lat: formData.coordinates?.[0] ?? null,
        lng: formData.coordinates?.[1] ?? null,
        address: formData.location,
      }
    : null
  const { candidates, key: duplicateKey } = useDuplicateCandidates(lookup, (q) =>
    apiClient.getDuplicateCandidates({ eventId: q.eventId, lat: q.lat, lng: q.lng, address: q.address }),
  )
  // «Trotzdem neu» answers for THIS address; typing another one asks again.
  const [dismissedKey, setDismissedKey] = useState<string | null>(null)
  const [mergingId, setMergingId] = useState<string | null>(null)
  const shownCandidates = duplicateKey !== null && duplicateKey !== dismissedKey ? candidates : []

  const handleMerge = async (candidate: ApiDuplicateCandidate) => {
    if (!onMergeInto || inFlight.current) return
    setMergingId(candidate.id)
    try {
      const data = latestForm.current
      if (await whileLocked(() => onMergeInto(data, candidate.id))) resetAndClose()
    } finally {
      setMergingId(null)
    }
  }


  // The form itself — the same rows in both shapes below.
  const fields = (
    <>
        {/* ONE column: the rows fit a laptop's height with room to spare,
            and a single reading direction beats filling width for its own sake —
            a second column made the eye jump mid-form. Was ist passiert first,
            wer hat gemeldet after, the Merkmale chips last — the SAME order as
            the Übersicht tab, so the modal and the detail read as one form seen
            twice (UX-DESKTOP-14). Phone: no extra space between the stacked fields
            — their own 12px padding + the label's tight line box make the 16px
            group gap (hill climb r7), so the Merkmale chips reach the screen. */}
        {/* Locked while a write is on its way (WAITS FOR THE SERVER in the header);
            `contents`, so the fieldset adds no box of its own. */}
        <fieldset disabled={submitting} className="contents">
        <div className={isMobile ? undefined : "space-y-1 py-2"}>
            {/* Location carries its own label and its own map/coordinate buttons,
                so it lays itself out as a row rather than being wrapped in one.
                On the phone it takes the stacked DetailField's 6px padding below, so
                the gap to «Meldung» is the gap between every other two fields. */}
            {/* An Einsatzort emptied by the operator is no address and no pin, at once: the
                field commits no empty text (leaving it, or Ctrl ↵ there), so its last
                address came back on a click on «Einsatz erstellen» or a Tab + Ctrl ↵. */}
            <div
              className={isMobile ? "pb-1.5" : "space-y-1"}
              onChange={(event) => {
                const field = event.target
                if (field instanceof HTMLInputElement && field.id === LOCATION_FIELD_ID && !field.value.trim()) {
                  updateForm((prev) => ({ ...prev, location: "", coordinates: null }))
                }
              }}
            >
              <LocationInput
                address={formData.location}
                latitude={formData.coordinates?.[0] ?? null}
                longitude={formData.coordinates?.[1] ?? null}
                // phone: LocationInput's own stacked layout (label above), the /feld one
                dense={!isMobile}
                boxed
                required
                // «Hier» on a phone or touch device: the operator may be standing at the place.
                locateHere
                onAddressChange={(address) => {
                  updateForm(prev => ({ ...prev, location: address || "" }))
                  setTouched(prev => ({ ...prev, location: true }))
                }}
                onCoordinatesChange={(lat, lon) =>
                  updateForm(prev => ({
                    ...prev,
                    coordinates: lat !== null && lon !== null ? [lat, lon] : null
                  }))
                }
                onTyping={keepTypedLocation}
                // Desktop: straight into the Einsatzort. Phone: no keyboard until a field is
                // tapped — the sheet itself does not focus a field either (ui/sheet.tsx).
                autoFocus={open && !isMobile}
                error={showLocationError}
                describedBy={showLocationError ? formMessageId(LOCATION_FIELD_ID) : undefined}
              />
              {showLocationError && (
                <FormMessage
                  id={formMessageId(LOCATION_FIELD_ID)}
                  tone="error"
                  className={isMobile ? "mt-1" : cn("mb-1", DETAIL_MESSAGE_INDENT)}
                >
                  {t('newEmergency.locationError')}
                </FormMessage>
              )}
              <DuplicateHint
                candidates={shownCandidates}
                origin={formData.coordinates ? { lat: formData.coordinates[0], lng: formData.coordinates[1] } : null}
                onMerge={(candidate) => void handleMerge(candidate)}
                onDismiss={() => setDismissedKey(duplicateKey)}
                mergingId={mergingId}
                showSketch={!isMobile}
                density={isMobile ? "touch" : "dense"}
                // The value column, not the label column: margin, so the amber box
                // starts where the fields start (DETAIL_MESSAGE_INDENT is padding).
                className={isMobile ? "my-2" : "my-2 sm:ml-[128px]"}
              />
            </div>

            <DetailField label={t('common.meldung')} htmlFor="notes" alignStart>
              <Textarea
                id="notes"
                placeholder={t('common.meldungPlaceholder')}
                value={formData.notes}
                onChange={(e) => updateForm((prev) => ({ ...prev, notes: e.target.value }))}
                // Free text about the incident: no contact card, no address book.
                autoComplete="off"
                // Grows with what is in it, like the detail's Meldung.
                className="min-h-[5rem] max-h-[16rem]"
              />
            </DetailField>

            {/* One per line, Einsatzart and Priorität included: two half-width
                controls sharing a row is how «Mittel» gets read as the Einsatzart. */}
            <DetailField label={t('common.einsatzart')} htmlFor="incidentType">
              <Select
                value={formData.incidentType}
                onValueChange={(value) => updateForm((prev) => ({ ...prev, incidentType: value }))}
              >
                <SelectTrigger id="incidentType" className="w-full">
                  <SelectValue placeholder={t('common.einsatzartPlaceholder')} />
                </SelectTrigger>
                <SelectContent>
                  {incidentTypeKeys.map((typeKey) => (
                    <SelectItem key={typeKey} value={typeKey}>
                      {getIncidentTypeLabel(typeKey)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </DetailField>

            <DetailField label={t('common.priority')} htmlFor="priority">
              <PrioritySelect
                id="priority"
                className="w-full"
                value={formData.priority}
                onValueChange={(priority) => updateForm((prev) => ({ ...prev, priority }))}
              />
            </DetailField>

            {/* Wer hat gemeldet: who, then the number. How it came in
                (Telefonisch / Vom Feld) is a «Merkmal» at the bottom. */}
            <DetailField label={t('common.contact')} htmlFor="contact">
              <Input
                id="contact"
                placeholder={t('common.contactPlaceholder')}
                value={formData.contact}
                onChange={(e) => updateForm((prev) => ({ ...prev, contact: e.target.value }))}
                // The Melder is somebody else: never offer the operator's own contact card.
                autoComplete="off"
                enterKeyHint="next"
              />
            </DetailField>

            <DetailField
              label={t('common.contactPhone')}
              htmlFor={PHONE_FIELD_ID}
             
              advice={
                showPhoneAdvice && phone
                  ? t(phone.kind === 'short' ? 'newEmergency.phoneShort' : 'newEmergency.phoneLong', { digits: phone.digits })
                  : undefined
              }
            >
              <Input
                id={PHONE_FIELD_ID}
                type="tel"
                inputMode="tel"
                // the Melder's number, not the operator's own
                autoComplete="off"
                enterKeyHint="done"
                placeholder={t('common.contactPhonePlaceholder')}
                value={formData.contactPhone}
                maxLength={CONTACT_PHONE_MAX}
                onChange={(e) => updateForm((prev) => ({ ...prev, contactPhone: sanitizePhoneInput(e.target.value) }))}
                onBlur={() => setTouched((prev) => ({ ...prev, contactPhone: true }))}
                className={cn(showPhoneAdvice && FIELD_ADVICE_CLASS)}
                {...fieldMessageProps(PHONE_FIELD_ID, showPhoneAdvice ? 'advice' : null)}
              />
            </DetailField>

            {/* The flags last, as one row of chips — the same `DetailFlags`
                the Übersicht ends with (owner pick UX-DESKTOP-14 B). Two chips
                over ONE source value: a Meldung came over the phone OR from a
                Trupp, never both, so turning one on turns the other off. */}
            <DetailFlags
              label={t('common.merkmale')}
              flags={[
                {
                  key: 'intake',
                  label: t('common.phoneReported'),
                  description: t('common.phoneReportedDescription'),
                  icon: <Phone className="h-3.5 w-3.5 shrink-0" />,
                  checked: formData.source === 'intake',
                  onToggle: (checked) =>
                    updateForm((prev) => ({ ...prev, source: checked ? 'intake' : 'operator' })),
                },
                {
                  key: 'feld',
                  label: t('common.feldReported'),
                  description: t('common.feldReportedDescription'),
                  icon: <Axe className="h-3.5 w-3.5 shrink-0" />,
                  checked: formData.source === 'feld',
                  onToggle: (checked) =>
                    updateForm((prev) => ({ ...prev, source: checked ? 'feld' : 'operator' })),
                },
              ]}
            />

            {/* The phone has no drag & drop and its detail sheet does not assign — the hint
                would send the editor looking for something that is not there. It starts in
                the CONTROL column like every field above it (not at the labels' edge), 12/16
                muted, 8px under the Merkmale chips (the row's own 4px + 4px). */}
            {!isMobile && (
              <p className={cn("pt-1 text-xs text-muted-foreground", DETAIL_CONTROL_INDENT)}>
                {t('newEmergency.infoDragDrop')}
              </p>
            )}
        </div>
        </fieldset>

    </>
  )

  // «Abbrechen» throws the call away: the next «Neuer Einsatz» opens empty. (✕, Esc and the
  // phone's swipe only close — what was typed stays for the next open, see PHONE below.)
  // WAITS FOR THE SERVER (header): said above the buttons, where the press was.
  const createFailedMessage = createFailed && (
    <FormMessage className={isMobile ? "px-6 pt-3" : undefined}>{t('newEmergency.createFailed')}</FormMessage>
  )

  const cancelButton = (
    <Button variant="outline" onClick={resetAndClose} disabled={submitting}>
      {t('common.cancel')}
    </Button>
  )
  // Never disabled for a missing Ort: the press is how the operator finds out
  // what is missing (see the header). A split button: the ink action, and the
  // arrow that holds the second way out (TWO WAYS OUT in the header).
  const createButton = (
    <div className="flex" data-slot="create-split">
      <Button
        onClick={() => void handleSubmit()}
        disabled={submitting}
        aria-busy={submitting}
        className="hover-delight flex-1 rounded-r-none"
      >
        {/* The busy button's sign, beside its label (docs/DESIGN.md): the write is on its way. */}
        {submitting ? <ShellLoader className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
        {t('newEmergency.create')}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            aria-label={t('newEmergency.moreActions')}
            disabled={submitting}
            className="rounded-l-none border-l border-action-foreground/25 px-2.5 has-[>svg]:px-2.5"
          >
            <ChevronDown className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        {/* After «nächsten erfassen» the cursor belongs in the Einsatzort, not
            back on the arrow; a menu merely dismissed keeps Radix's default. */}
        <DropdownMenuContent
          align="end"
          onCloseAutoFocus={(event) => {
            if (!focusOrtAfterMenu.current) return
            focusOrtAfterMenu.current = false
            event.preventDefault()
            focusFirstBlockingField([LOCATION_FIELD_ID])
          }}
        >
          {/* The one place the shortcut is named (U13 C): Enter in the Meldung is
              a newline, so a ↵ on the main button would tell half the truth. Same
              keycap as the footer's «Ctrl K»; ⌘ on a Mac, where the key is ⌘. */}
          <DropdownMenuItem onSelect={() => void handleCreateAndNext()}>
            <Plus className="h-4 w-4" />
            {t('newEmergency.createAndNext')}
            <DropdownMenuShortcut className="pl-4 tracking-normal">
              <Kbd className="h-5 px-1.5 text-2xs">{isMac ? '⌘ ↵' : 'Ctrl ↵'}</Kbd>
            </DropdownMenuShortcut>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )

  // PHONE: a bottom sheet standing on the keyboard's edge (ui/sheet.tsx → `--kb-inset`), the
  // rows in their own scroll area and «Abbrechen» / «Einsatz erstellen» in a footer that stays
  // above the keys – not at the foot of the whole screen under the keyboard. Swiping it down
  // closes it like the ✕ does – and, with something typed, asks first (`closeGuard`).
  // DESK: an M window, a form (dialog-frame.ts). On both the map picker of the Einsatzort
  // opens inside it as a step (`surface`, owner pick 5A), not as a second window on top.
  return (
    <>
    <ResponsiveDialog
      open={open}
      onOpenChange={unlessLocked(isMobile ? closeGuard.handleOpenChange : onOpenChange)}
      title={t('common.newIncident')}
      // It only restated the title, so it is for screen readers alone.
      description={t('newEmergency.description')}
      hideDescription
      size="md"
      surface={t('common.newIncident')}
      onKeyDown={onKeyDown}
    >
      {/* Phone: 16px to the first field; while typing 4px – the band above the keys is ~350px –
          so the body moves up under the head's 12px foot (`-mt-2`) instead of the head losing
          its frame. Desk: `contents`, the grid's gap-4 is the 16px to the first field. */}
      <ResponsiveDialogBody
        className="contents"
        sheetClassName="pt-1 [:root[data-kb]_&]:-mt-2 [:root[data-kb]_&]:pt-0"
      >
        {fields}
      </ResponsiveDialogBody>
      {createFailedMessage}
      {/* Abbrechen left, primary right, like every other dialog. */}
      <ResponsiveDialogFooter className="pt-1">
        {cancelButton}
        {createButton}
      </ResponsiveDialogFooter>
    </ResponsiveDialog>
    {isMobile && <UnsavedChangesDialog {...closeGuard.dialogProps} />}
    </>
  )
}
