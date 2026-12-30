"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { useEffectEvent } from "@/lib/hooks/use-effect-event"
import { useSettledAfter } from "@/lib/hooks/use-settled-after"
import { useShownKey } from "@/lib/hooks/use-shown-key"
import { useTranslations } from "next-intl"
import { Siren, Link2Off } from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { DetailField, DetailToggle } from "@/components/kanban/detail-field"
import { Checkbox } from "@/components/ui/checkbox"
import { Badge } from "@/components/ui/badge"
import { type Operation, type Material } from "@/lib/contexts/operations-context"
import { usePersonnel, type Person } from "@/lib/contexts/personnel-context"
import { useEvent } from "@/lib/contexts/event-context"
import { formatAlarmMessage, formatAlarmTitle } from "@/lib/divera-formatter"
import { sortCrewByLeader } from "@/lib/crew-order"
import { SubjectLine } from "@/components/ui/subject-line"
import { incidentSubject } from "@/lib/incident-types"
import { getMessageTemplates } from "@/lib/message-template"
import { apiClient } from "@/lib/api-client"
import { setAlarmProgress, useAlarmProgress } from "@/lib/alarm-progress"
import { isAlarmUnanswered } from "@/lib/api/resources/divera"
import { ApiError, type ApiAlarmTarget, type ApiDiveraAlarmResult } from "@/lib/api/types"
import { useDeploymentBlock } from "@/lib/hooks/use-deployment"
import { toast } from "sonner"
import { UnsavedChangesDialog } from "@/components/ui/unsaved-changes-dialog"
import { useUnsavedChangesWarning } from "@/lib/hooks/use-unsaved-changes-warning"
import { FormMessage, fieldMessageProps, focusFirstBlockingField, formMessageId } from "@/components/ui/form-message"
import { ShellLoader } from "@/components/ui/shell-loader"
import { PersonName, usePersonNaming } from "@/components/person-name"

interface DiveraSendDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  operation: Operation | null
  materials: Material[]
}

interface Recipient {
  person: Person
  isDriverRow: boolean
}

/** An answer normally comes long before this; from here on the operator reads what goes on. */
const SLOW_AFTER_MS = 5_000

/** Which sentence says how an order to KP Alarm went; never a plain «sent». */
function kpAlarmOutcome(result: ApiDiveraAlarmResult): "modeShadow" | "modeOff" | "sentNobody" | "sentBefore" | "sentPhones" {
  if (result.mode !== "live") return result.mode === "off" ? "modeOff" : "modeShadow"
  if (!result.phones) return "sentNobody"
  return result.repeated ? "sentBefore" : "sentPhones"
}

export function DiveraSendDialog({ open, onOpenChange, operation, materials }: DiveraSendDialogProps) {
  const t = useTranslations("divera.sendDialog")
  const tBlocked = useTranslations("common.deploymentBlocked")
  const { personnel } = usePersonnel()
  const { text: personText } = usePersonNaming()
  const { selectedEvent } = useEvent()
  // A deployment role can refuse to alert at all (staging runs on a copy of the production
  // database, so the settings toggle says nothing). Show the lock rather than a button that
  // silently 403s.
  const alerting = useDeploymentBlock("alerting")
  const blockedReason = alerting.blocked ? tBlocked("alerting", { label: alerting.label ?? "" }) : null

  // Recipients = the incident's assigned crew (pre-selected) plus the drivers of
  // its assigned vehicles (listed, but NOT pre-selected).
  const recipients = useMemo<Recipient[]>(() => {
    if (!operation) return []
    // EL first (decision 23). This is not a roster picker — it is exactly this
    // incident's crew — so the person who leads heads the recipient list. Only
    // the crew block is sorted; the driver rows stay below it, unticked.
    const crew = sortCrewByLeader(operation.crew, operation.leaderId)
      .map((member) => personnel.find((p) => p.id === member.personnelId))
      .filter((p): p is Person => Boolean(p))
    const crewIds = new Set(crew.map((p) => p.id))
    const vehicleIds = new Set(operation.vehicles.map((v) => v.vehicleId))
    const drivers = personnel.filter(
      (p) =>
        p.isDriver &&
        p.driverVehicleId &&
        vehicleIds.has(p.driverVehicleId) &&
        !crewIds.has(p.id),
    )
    return [
      ...crew.map((person) => ({ person, isDriverRow: false })),
      ...drivers.map((person) => ({ person, isDriverRow: true })),
    ]
  }, [operation, personnel])

  // Asked when the window opens. Null = not known yet, or no answer: then the board's own Divera
  // links decide, and the server refuses an order that would not ring as this window says.
  const [target, setTarget] = useState<ApiAlarmTarget | null>(null)
  // It answered or failed: before that, no order leaves this window.
  const [targetAsked, setTargetAsked] = useState(false)
  const viaKpAlarm = target?.provider === "kp-alarm"
  const silent = viaKpAlarm && target.mode !== "live" ? t(target.mode === "shadow" ? "modeShadow" : target.mode === "off" ? "modeOff" : "modeUnknown") : null
  const isLinked = (person: Person) => (target ? target.linked_personnel_ids.includes(person.id) : Boolean(person.diveraLinked))

  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [title, setTitle] = useState("")
  const [text, setText] = useState("")
  const [priority, setPriority] = useState(false)
  // Per Einsatz: a slow alarm takes up to a minute, and the window can be closed meanwhile and
  // opened for another one.
  const { sending: isSending, unanswered: noAnswer } = useAlarmProgress(operation?.id)
  // The Einsatz whose window is open now, for an answer that comes later.
  const shownId = useShownKey(open ? (operation?.id ?? null) : null)
  const slow = useSettledAfter(open && isSending, SLOW_AFTER_MS)
  // Set by a send without a recipient: from then on the list says so.
  const [tried, setTried] = useState(false)
  // An alarm of this Einsatz went out through KP Alarm, or perhaps did: Divera only on the operator's word.
  const [heldBack, setHeldBack] = useState<"rangBefore" | "perhapsSent" | null>(null)
  const ringsTwice = heldBack ?? (noAnswer === "kp-alarm" && target?.provider === "divera" ? "perhapsSent" : null)
  // Whom the operator ticked or unticked by hand: a late answer about the links leaves them alone.
  const byHand = useRef(new Set<string>())
  // True once the async template fetch has populated title/text. Guards against
  // sending while the editable fields are still empty (the fetch hadn't resolved).
  const [templatesReady, setTemplatesReady] = useState(false)
  // What the templates prefilled – an edit beyond it is worth a question before it is thrown away.
  const [prefilled, setPrefilled] = useState({ title: "", text: "" })
  const guard = useUnsavedChangesWarning({
    isDirty: open && templatesReady && !isSending && (title !== prefilled.title || text !== prefilled.text),
    isOpen: open,
    onClose: () => onOpenChange(false),
  })

  // Re-prefill every time the dialog opens, so it reflects the current
  // assignments (changing the crew while closed and reopening shows the new set).
  // Pre-select all linked crew; leave drivers unticked. Keyed on open + Einsatz id: the
  // recipients, materials and event are read as they are at that moment, so a board update
  // while the dialog is open does not overwrite what the operator is editing.
  const prefill = useEffectEvent(() => {
    if (!operation) return
    byHand.current.clear()
    const preselect = (linked: (person: Person) => boolean) =>
      setSelected((now) => new Set(
        recipients
          .filter((r) => (byHand.current.has(r.person.id) ? now.has(r.person.id) : !r.isDriverRow && linked(r.person)))
          .map((r) => r.person.id),
      ))
    preselect((person) => Boolean(person.diveraLinked))
    setTarget(null)
    setTargetAsked(false)
    setPriority(false)
    setTried(false)
    setHeldBack(null)
    setTemplatesReady(false)
    // Prefill title/text from the editable templates (fetched async). Until this
    // resolves, the fields stay empty and the send button is disabled, so we can
    // never POST a blank message just because the fetch hadn't finished.
    let cancelled = false
    void apiClient.getAlarmTarget().catch(() => null).then((now) => {
      if (cancelled) return
      setTarget(now)
      if (now?.provider === "kp-alarm") preselect((person) => now.linked_personnel_ids.includes(person.id))
      setTargetAsked(true)
    })
    void getMessageTemplates().then(({ alarmTitle, alarmText }) => {
      if (cancelled) return
      const isTraining = selectedEvent?.training_flag ?? false
      const baseTitle = formatAlarmTitle(operation, alarmTitle)
      const body = formatAlarmMessage({ operation, materials, template: alarmText, personText })
      // In a training event no real alarm is sent (the backend simulates it). Make
      // that unmistakable in the message itself so nobody mistakes it for a callout.
      const initial = {
        title: (isTraining ? `ÜBUNG: ${baseTitle}` : baseTitle).slice(0, 50),
        text: isTraining ? `🔶 ÜBUNG – PROBEALARM, es wird NICHT real alarmiert.\n\n${body}` : body,
      }
      setTitle(initial.title)
      setText(initial.text)
      setPrefilled(initial)
      setTemplatesReady(true)
    })
    return () => {
      cancelled = true
    }
  })
  useEffect(() => {
    if (!open) return
    return prefill()
  }, [open, operation?.id])

  if (!operation) return null

  const toggle = (id: string) => {
    byHand.current.add(id)
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const selectedLinkedCount = recipients.filter(
    (r) => selected.has(r.person.id) && isLinked(r.person),
  ).length
  const recipientsError = tried && selectedLinkedCount === 0 ? t("noRecipientsError") : undefined
  // The first tickable row – where the cursor goes when nobody is ticked.
  const firstLinkedId = recipients.find((r) => isLinked(r.person))?.person.id

  const handleSend = async () => {
    const personnelIds = recipients
      .filter((r) => selected.has(r.person.id) && isLinked(r.person))
      .map((r) => r.person.id)
    if (personnelIds.length === 0) {
      // Said under the list, not as a toast; the button stays live.
      setTried(true)
      focusFirstBlockingField(["divera-recipients"])
      return
    }
    const { id } = operation
    const subject = incidentSubject(operation)
    // Outside its own window an answer names the Einsatz.
    const elsewhere = () =>
      shownId.current === id ? undefined : subject.number != null ? `${subject.number} · ${subject.place}` : subject.place
    const noAnswerToast = `alarm-no-answer:${id}`
    setAlarmProgress(id, { sending: true })
    try {
      const result = await apiClient.sendIncidentDiveraAlarm(id, {
        personnel_ids: personnelIds,
        title,
        text,
        priority,
        send_push: true, // push only — no SMS/call/mail
        ...(target?.provider ? { expected_provider: target.provider, expected_mode: target.mode } : {}),
        despite_earlier: ringsTwice !== null,
      })
      if (result.success) {
        setAlarmProgress(id, { unanswered: null })
        toast.dismiss(noAnswerToast)
        if (result.simulated) {
          toast.success(t("simulatedTitle"), {
            description: t("simulatedDescription"),
          })
        } else if (result.provider === "kp-alarm") {
          const said = kpAlarmOutcome(result)
          const missed = [
            result.without_phone > 0 && t("withoutPhone", { count: result.without_phone }),
            result.skipped.length > 0 && t("skipped", { count: result.skipped.length }),
          ].filter(Boolean).join(", ")
          const note = [elsewhere(), missed].filter(Boolean).join(". ") || undefined
          const say = said === "sentPhones" && !missed ? toast.success : toast.warning
          say(t(said, { count: result.phones ?? 0 }), { description: note })
        } else {
          toast.success(
            result.skipped.length > 0
              ? t("sentWithSkipped", { count: result.sent.length, skipped: result.skipped.length })
              : t("sent", { count: result.sent.length }),
            { description: elsewhere() },
          )
        }
        if (shownId.current === id) onOpenChange(false)
      } else {
        toast.error(result.error || t("sendError"), { description: elsewhere() })
      }
    } catch (error) {
      if (isAlarmUnanswered(error)) {
        setAlarmProgress(id, { unanswered: viaKpAlarm ? "kp-alarm" : "divera" })
        const place = elsewhere()
        if (place) {
          toast.warning(t("noAnswerTitle"), { id: noAnswerToast, description: `${place}. ${t(viaKpAlarm ? "noAnswerKpAlarm" : "noAnswer")}`, duration: Infinity })
        }
      } else if (error instanceof ApiError && error.code === "alerting_changed") {
        // This press sent nothing. The window shows the present state; the next press confirms it.
        toast.warning(t("changed"), { description: elsewhere() })
        const now = await apiClient.getAlarmTarget().catch(() => null)
        if (shownId.current === id) {
          setTarget(now)
          setHeldBack(null)
        }
      } else if (error instanceof ApiError && (error.code === "alerting_unanswered" || error.code === "alerting_rang")) {
        // Nothing went out. The window says why, and its button now names the way.
        const why = error.code === "alerting_rang" ? "rangBefore" : "perhapsSent"
        if (shownId.current === id) setHeldBack(why)
        else toast.warning(t(why), { description: elsewhere() })
      } else if (error instanceof ApiError && error.status !== 401) {
        // 401: the session's own notice says it.
        toast.error(t("sendError"), { description: [elsewhere(), error.message].filter(Boolean).join(". ") })
      }
    } finally {
      setAlarmProgress(id, { sending: false })
    }
  }

  return (
    <>
      <Dialog open={open} onOpenChange={guard.handleOpenChange}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Siren className="h-5 w-5 text-muted-foreground" />
              {t("title")}
            </DialogTitle>
            <SubjectLine subject={incidentSubject(operation)} />
            <DialogDescription>{t("description")}</DialogDescription>
          </DialogHeader>

          {/* `DetailField` rows, boxed controls — the grammar of the new-Einsatz modal:
              the count rides on the label, the character budget on the row's action, and
              the priority switch is a `DetailToggle` instead of a label pushed to one edge
              of the dialog with its switch at the other. */}
          <div className="space-y-1 py-2">
            {blockedReason && (
              <p
                role="note"
                className="mb-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm leading-relaxed"
              >
                {blockedReason}
              </p>
            )}

            {silent && !blockedReason && (
              <p
                role="note"
                className="mb-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm leading-relaxed"
              >
                {silent}
              </p>
            )}

            <DetailField label={t("recipients", { count: selectedLinkedCount })} alignStart>
              {recipients.length === 0 ? (
                <p className="py-1 text-sm text-muted-foreground">{t("noAssigned")}</p>
              ) : (
                <div className="max-h-48 overflow-y-auto rounded-lg border border-border">
                  {recipients.map((r) => {
                    const linked = isLinked(r.person)
                    return (
                      <label
                        key={r.person.id}
                        className={`flex items-center gap-2.5 px-3 py-2 text-sm ${
                          linked ? "cursor-pointer hover:bg-muted/50" : "cursor-not-allowed opacity-60"
                        }`}
                      >
                        <Checkbox
                          id={r.person.id === firstLinkedId ? "divera-recipients" : undefined}
                          {...(r.person.id === firstLinkedId
                            ? fieldMessageProps("divera-recipients", recipientsError ? "error" : null)
                            : {})}
                          checked={selected.has(r.person.id)}
                          onCheckedChange={() => linked && toggle(r.person.id)}
                          disabled={!linked}
                        />
                        <span className="flex-1 truncate"><PersonName name={r.person.name} kennung={r.person.kennung ?? null} /></span>
                        {r.isDriverRow && (
                          <Badge variant="outline" className="text-2xs text-muted-foreground">
                            {t("driverBadge")}
                          </Badge>
                        )}
                        {linked ? (
                          <Badge variant="secondary" className="text-2xs">
                            {t("linked")}
                          </Badge>
                        ) : (
                          <Badge variant="outline" className="gap-1 text-2xs text-muted-foreground">
                            <Link2Off className="h-3 w-3" />
                            {t("notLinked")}
                          </Badge>
                        )}
                      </label>
                    )
                  })}
                </div>
              )}
              {/* By hand, not DetailField's `error`: that needs `htmlFor`, and a label
                  pointing at the first checkbox would tick it. */}
              <FormMessage id={formMessageId("divera-recipients")} className="mt-1">
                {recipientsError}
              </FormMessage>
            </DetailField>

            <DetailField label={t("titleLabel")} htmlFor="divera-title">
              <Input
                id="divera-title"
                value={title}
                maxLength={50}
                onChange={(e) => setTitle(e.target.value)}
              />
            </DetailField>

            <DetailField
              label={t("textLabel")}
              htmlFor="divera-text"
              alignStart
              action={
                <span
                  className={`pt-1.5 text-2xs ${text.length > 1000 ? "text-destructive" : "text-muted-foreground"}`}
                >
                  {text.length > 1000 ? t("charCountTruncated", { count: text.length }) : t("charCount", { count: text.length })}
                </span>
              }
            >
              <Textarea
                id="divera-text"
                value={text}
                rows={8}
                className="text-xs"
                onChange={(e) => setText(e.target.value)}
              />
            </DetailField>

            <DetailToggle
              label={t("priorityLabel")}
              icon={<Siren className="h-3.5 w-3.5" />}
              checked={priority}
              onToggle={setPriority}
            />

            <FormMessage tone="advice">
              {ringsTwice && !isSending ? t(ringsTwice) : slow ? t(viaKpAlarm ? "stillSendingKpAlarm" : "stillSending") : noAnswer && !isSending ? `${t("noAnswerTitle")}. ${t(noAnswer === "kp-alarm" ? "noAnswerKpAlarm" : "noAnswer")}` : null}
            </FormMessage>

            {/* Actions. A send cannot be taken back, so its window has no «Abbrechen». */}
            <DialogFooter className="pt-3">
              <Button variant="outline" onClick={guard.requestClose}>
                {isSending ? t("close") : t("cancel")}
              </Button>
              <Button
                onClick={() => void handleSend()}
                title={blockedReason ?? undefined}
                disabled={Boolean(blockedReason) || isSending || !templatesReady || !targetAsked}
              >
                {isSending ? (
                  <ShellLoader className="size-4" />
                ) : (
                  <Siren className="size-4" />
                )}
                {isSending
                  ? t("sending")
                  : t(ringsTwice ? "sendAnyway" : noAnswer ? "sendAgain" : "send", { count: selectedLinkedCount })}
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>
      <UnsavedChangesDialog {...guard.dialogProps} />
    </>
  )
}
