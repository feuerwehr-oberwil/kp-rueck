'use client'

import { Fragment, useState, useEffect, useCallback } from 'react'
import { useEffectEvent } from '@/lib/hooks/use-effect-event'
import { useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { LoadingStatus } from '@/components/ui/shell-loader'
import { X, Check, MessageCircle, Send, Binoculars } from 'lucide-react'
import { SURFACE_ICONS } from '@/components/ui/surface-icons'
import { toast } from 'sonner'
import { apiClient, type ApiShareLink } from '@/lib/api-client'
import { FeldAccessCard } from '@/components/feld/feld-access-card'
import { queueLinkQrPrint, type LinkKind } from '@/lib/link-qr-print'
import { REKO_PICK_MESSAGE_ID, useRekoCandidatePicker } from '@/components/incidents/assign-reko-dialog'
import { PickerDialog } from '@/components/ui/picker-dialog'
import { FormMessage } from '@/components/ui/form-message'
import { ShellLoader } from '@/components/ui/shell-loader'
import { useOperations } from '@/lib/contexts/operations-context'
import { usePrintJobToast } from '@/lib/hooks/use-print-job-toast'
import { useChecklistFacts } from '@/lib/hooks/use-checklist-facts'
import {
  generateChecklistTasks,
  applyChecklistSettings,
  checklistCounts,
  ChecklistTaskState,
  isTaskComplete,
  checklistOverridesKey,
  resolveWhatsAppMessage,
  WHATSAPP_MESSAGE_1_KEY,
  WHATSAPP_MESSAGE_2_KEY,
  DEFAULT_WHATSAPP_MESSAGE_1,
  DEFAULT_WHATSAPP_MESSAGE_2,
} from '@/lib/checklist-tasks'
import { cn, copyToClipboard } from '@/lib/utils'
import { isBooleanRecord, readJson, writeJson } from '@/lib/utils/safe-storage'

interface EventSetupChecklistProps {
  eventId: string
  eventName: string
  onDismiss: () => void
  onAllTasksComplete?: () => void
  onChecklistLoaded?: () => void
  /** Opens the Fahrzeuge sheet — the one place a driver is assigned per vehicle. */
  onOpenVehicles?: () => void
  /** Opens the Appell — where the count on the check-in row is actually made. */
  onOpenAttendance?: () => void
  /** Opens the Divera-Mitteilung confirmation with this text. Owned by the page:
   *  a dialog rendered in here would be unmounted the moment its own opening
   *  closed the sheet it lives in (same reason as the driver prompt). */
  onSendDiveraMessage?: (text: string) => void
  /** Opens the Reko picker (`RekoPickerDialog`). Owned by the page for the same
   *  unmount reason as the Divera dialog above. */
  onOpenRekoPicker?: () => void
  /** A row was ticked or un-ticked by hand. Those overrides live in localStorage,
   *  so the page's badge has no other way to hear about them. */
  onOverridesChange?: () => void
}

export function EventSetupChecklist({
  eventId,
  onDismiss,
  onAllTasksComplete,
  onChecklistLoaded,
  onOpenVehicles,
  onOpenAttendance,
  onSendDiveraMessage,
  onOpenRekoPicker,
  onOverridesChange,
}: EventSetupChecklistProps) {
  const t = useTranslations('checklist.setup')
  const tPrint = useTranslations('print.toasts')
  const trackPrint = usePrintJobToast()
  const [tasks, setTasks] = useState<ChecklistTaskState[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [overrides, setOverrides] = useState<Record<string, boolean>>({})
  const [whatsappMessages, setWhatsappMessages] = useState({
    m1: DEFAULT_WHATSAPP_MESSAGE_1,
    m2: DEFAULT_WHATSAPP_MESSAGE_2,
  })
  // The same text, sent as a Divera Mitteilung instead of pasted into WhatsApp.
  // Offered only where it can actually work — Divera is configured (KP Alarm
  // takes no Mitteilung) AND Ausalarmierung is switched on — because a button that always 403s is
  // worse than no button. Nothing is sent from here: the page opens a
  // confirmation sheet where the groups are picked.
  const [diveraConfigured, setDiveraConfigured] = useState(false)
  const [alertingEnabled, setAlertingEnabled] = useState(false)
  const diveraMessageAvailable = diveraConfigured && alertingEnabled

  // Which provider this station has, if any — configuration, not state, so it is
  // asked once rather than on every refresh of the rows.
  useEffect(() => {
    let cancelled = false
    apiClient
      .getIntegrations()
      .then((integrations) => {
        if (!cancelled) setDiveraConfigured(integrations.alerting.provider === "divera")
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  // --- Link helpers: generate the public link, then copy it or print its QR ---
  const toFullUrl = (link: string) => `${window.location.origin}${link}`

  const shareLink = useCallback(
    async (
      kind: LinkKind,
      generate: () => Promise<Pick<ApiShareLink, 'link' | 'valid_until'>>,
      mode: 'copy' | 'print',
      meta: { title: string; subtitle: string; copyLabel: string }
    ) => {
      try {
        const { link, valid_until } = await generate()
        const url = toFullUrl(link)
        if (mode === 'copy') {
          await copyToClipboard(url)
          toast.success(t('linkCopied', { label: meta.copyLabel }), {
            description: t('linkCopiedDescription'),
          })
        } else {
          await queueLinkQrPrint(kind, eventId, {
            url,
            title: meta.title,
            subtitle: meta.subtitle,
            validUntil: valid_until,
          })
          toast.info(t('qrPrinting'), {
            description: t('qrPrintingDescription'),
          })
        }
      } catch (error) {
        console.error('Link share failed:', error)
        toast.error(mode === 'copy' ? t('copyFailed') : t('printFailed'))
      }
    },
    [eventId, t]
  )

  const checkInMeta = {
    title: t('checkInTitle'),
    subtitle: t('checkInSubtitle'),
    copyLabel: t('checkInCopyLabel'),
  }
  const alarmMeta = {
    title: t('alarmTitle'),
    subtitle: t('alarmSubtitle'),
    copyLabel: t('alarmCopyLabel'),
  }
  const feldMeta = {
    title: t('feldTitle'),
    subtitle: t('feldSubtitle'),
    copyLabel: t('feldCopyLabel'),
  }

  const handleCopyCheckInLink = () => void shareLink('checkin', () => apiClient.generateCheckInLink(eventId), 'copy', checkInMeta)
  const handlePrintCheckInLink = () => void shareLink('checkin', () => apiClient.generateCheckInLink(eventId), 'print', checkInMeta)
  const handleCopyAlarmLink = () => void shareLink('alarm', () => apiClient.generateAlarmLink(eventId), 'copy', alarmMeta)
  const handlePrintAlarmLink = () => void shareLink('alarm', () => apiClient.generateAlarmLink(eventId), 'print', alarmMeta)
  const handleCopyFeldLink = () => void shareLink('feld', () => apiClient.generateFeldLink(eventId), 'copy', feldMeta)
  const handlePrintFeldLink = () => void shareLink('feld', () => apiClient.generateFeldLink(eventId), 'print', feldMeta)

  const handleTestPrint = async () => {
    try {
      const job = await apiClient.queueTestPrint()
      // "Der Drucker-Status wird automatisch aktualisiert" only became true here:
      // the toast is now followed to completed/failed instead of ending at "queued".
      trackPrint(job.id, {
        sentTitle: t('testPrintQueued'),
        sentDescription: t('testPrintQueuedDescription'),
        subject: tPrint('subjectTest'),
      })
    } catch (error) {
      console.error('Failed to queue test print:', error)
      toast.error(t('testPrintFailed'))
    }
  }

  const handleSendWhatsApp = (which: 1 | 2) => {
    // Copy only — never auto-tick, so the operator can re-copy and checks it off
    // manually once it's actually sent.
    const message = which === 1 ? whatsappMessages.m1 : whatsappMessages.m2
    copyToClipboard(message)
      .then(() =>
        toast.success(t('whatsappCopied', { number: which }), {
          description: t('whatsappCopiedDescription'),
        })
      )
      .catch(() => toast.error(t('copyError')))
  }

  // Checklist state, derived from the board's snapshot (see useChecklistFacts).
  // It used to fetch five endpoints every 5 s for as long as the popover was
  // open, next to a board that had all of it already.
  const facts = useChecklistFacts()
  // Rebuilt when the facts (or the Ereignis) change. The tasks carry this render's handlers and
  // props, read through an effect event so a new handler identity alone rebuilds nothing.
  const buildTasks = useEffectEvent((facts: NonNullable<ReturnType<typeof useChecklistFacts>>) => {
    const { settings } = facts
    try {
      setWhatsappMessages({
        m1: resolveWhatsAppMessage(settings, WHATSAPP_MESSAGE_1_KEY, DEFAULT_WHATSAPP_MESSAGE_1),
        m2: resolveWhatsAppMessage(settings, WHATSAPP_MESSAGE_2_KEY, DEFAULT_WHATSAPP_MESSAGE_2),
      })

      // Read with the rest of the settings, which the board's snapshot refreshes
      // anyway — the provider half is fetched once on mount (see the effect above).
      setAlertingEnabled(settings["alerting.enabled"] === "true")

      const updatedTasks = generateChecklistTasks({
        eventId,
        ...checklistCounts(facts),
        onCopyCheckInLink: handleCopyCheckInLink,
        onPrintCheckInLink: handlePrintCheckInLink,
        onCopyAlarmLink: handleCopyAlarmLink,
        onPrintAlarmLink: handlePrintAlarmLink,
        onCopyFeldLink: handleCopyFeldLink,
        onPrintFeldLink: handlePrintFeldLink,
        onTestPrint: () => void handleTestPrint(),
        onOpenFallbackSettings: () => {
          window.location.href = '/settings?section=fallback'
        },
        // A step that names a modal should open it. Closing the checklist sheet
        // first: one footer sheet at a time, and a modal opened over it would sit
        // above a sheet nobody is looking at.
        onOpenVehicles: () => {
          onDismiss()
          onOpenVehicles?.()
        },
        onOpenAttendance: () => {
          onDismiss()
          onOpenAttendance?.()
        },
        // Same closing dance as the Divera dialog: the picker is a page-owned
        // modal, and a dialog mounted in this sheet dies with it.
        onOpenRekoPicker: () => {
          onDismiss()
          onOpenRekoPicker?.()
        },
      })

      // Hidden steps out, station notes in — before anything counts them.
      setTasks(applyChecklistSettings(updatedTasks, settings))
      onChecklistLoaded?.()
    } catch (error) {
      console.error('Failed to load checklist state:', error)
      toast.error(t('loadFailed'))
    } finally {
      setIsLoading(false)
    }
  })
  useEffect(() => {
    if (facts) buildTasks(facts)
  }, [eventId, facts])

  // Load tick/un-tick overrides from localStorage
  useEffect(() => {
    if (!eventId) return
    setOverrides(readJson(checklistOverridesKey(eventId), isBooleanRecord, {}))
  }, [eventId])

  const toggleTask = (task: ChecklistTaskState) => {
    const next = { ...overrides, [task.id]: !isTaskComplete(task, overrides) }
    setOverrides(next)
    // Guarded: an unguarded setItem throws once localStorage is full, and this
    // runs in a click handler where the throw escapes React entirely.
    writeJson(checklistOverridesKey(eventId), next)
    onOverridesChange?.()
  }

  // Derived progress (effective completion = override ?? auto-detected)
  const completedTasks = tasks.filter((t) => isTaskComplete(t, overrides)).length
  const allComplete = tasks.length > 0 && completedTasks === tasks.length
  const progressPercent = tasks.length > 0 ? (completedTasks / tasks.length) * 100 : 0

  // Keep tasks in their natural order — don't float completed ones to the bottom.
  // Reordering on tick makes un-ticking harder (the row jumps away).
  const sortedTasks = tasks

  useEffect(() => {
    if (tasks.length === 0) return
    if (allComplete) onAllTasksComplete?.()
  }, [allComplete, tasks.length, onAllTasksComplete])

  if (isLoading && tasks.length === 0) {
    return (
      <div className="p-4">
        <LoadingStatus>{t('loading')}</LoadingStatus>
      </div>
    )
  }

  return (
    <div className="p-4">
        {/* Header */}
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2.5">
            <SURFACE_ICONS.checkliste className="h-5 w-5 text-muted-foreground" />
            <h3 className="text-base font-semibold">{t('title')}</h3>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-sm tabular-nums text-muted-foreground">
              {completedTasks}/{tasks.length}
            </span>
            <Progress value={progressPercent} className="h-2 w-20" />
            <Button variant="ghost" size="icon-xs" onClick={onDismiss} aria-label={t('dismiss')}>
              <X className="size-3.5" />
            </Button>
          </div>
        </div>

        {/* Task list */}
        <div className="space-y-1">
          {sortedTasks.map((task) => {
            const isCompleted = isTaskComplete(task, overrides)
            // Every button, not just the first — a row that offers two ways in (share
            // the link *or* tick the names yourself) silently lost the second one here.
            const actions = task.actionButtons ?? []
            // Read out as a const so the narrowing survives into the click handler.
            const whatsappMessage = task.whatsappMessage

            return (
              <Fragment key={task.id}>
              <div
                role="button"
                tabIndex={0}
                onClick={() => toggleTask(task)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    toggleTask(task)
                  }
                }}
                aria-pressed={isCompleted}
                // Wraps: where title and buttons do not fit side by side (a narrow window,
                // «Standby-Nachricht senden» beside two buttons) the buttons go under the
                // title instead of the title ending in «sen…».
                className={cn(
                  'flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2 rounded-lg text-sm cursor-pointer transition-colors',
                  isCompleted ? 'bg-muted/30 hover:bg-muted/50' : 'bg-muted/50 hover:bg-muted/70'
                )}
              >
                {/* Checkbox — whole row toggles, this is just the indicator */}
                <div className="flex-shrink-0">
                  {isCompleted ? (
                    <div className="h-[18px] w-[18px] rounded-full bg-success flex items-center justify-center">
                      <Check className="h-3 w-3 text-card" />
                    </div>
                  ) : (
                    <div className="h-[18px] w-[18px] rounded-full border-2 border-muted-foreground/50" />
                  )}
                </div>

                {/* Title + status detail – both wrap, never cut. 12rem before the buttons
                    give way and drop to their own line. */}
                <div className="min-w-0 flex-1 basis-48">
                  <span className={cn('block break-words', isCompleted && 'text-muted-foreground line-through')}>
                    {task.title}
                  </span>
                  {task.metadata?.details && !isCompleted && (
                    <span className="block break-words text-xs text-muted-foreground">
                      {task.metadata.details}
                    </span>
                  )}
                  {/* Who the link/QR is for, and how many copies to print. The
                      action button says "QR drucken" but not «wie viele, für
                      wen» — which is the part a rare operator has to guess. */}
                  {/* Wraps rather than truncating: on a row with two buttons the
                      note is the first thing to lose width, and «…1 Ausdruck pro
                      F…» answers nothing. No line cap either – a clamped note
                      ends in «…» with nothing to read the rest in. */}
                  {task.note && !isCompleted && (
                    <span className="block text-xs leading-snug text-muted-foreground">
                      {task.note}
                    </span>
                  )}
                </div>

                {/* Actions — clicks here must NOT toggle the row */}
                <div
                  className="ml-auto flex flex-shrink-0 flex-wrap items-center justify-end gap-1.5"
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => e.stopPropagation()}
                >
                  {!isCompleted && whatsappMessage ? (
                    // One button per row: the picker this replaced could only ever
                    // be ticked once, while the two messages go out at different
                    // moments. Divera sits next to WhatsApp rather than replacing
                    // it — the same text, pushed instead of pasted, and only where
                    // a provider is actually set up.
                    <>
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-8 px-3 text-xs"
                        onClick={() => handleSendWhatsApp(whatsappMessage)}
                        title={whatsappMessage === 1 ? whatsappMessages.m1 : whatsappMessages.m2}
                      >
                        <MessageCircle className="size-3.5" />
                        {t('whatsappSend')}
                      </Button>
                      {diveraMessageAvailable && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-8 px-3 text-xs"
                          onClick={() => {
                            onDismiss()
                            onSendDiveraMessage?.(
                              whatsappMessage === 1 ? whatsappMessages.m1 : whatsappMessages.m2,
                            )
                          }}
                        >
                          <Send className="size-3.5" />
                          {t('diveraSend')}
                        </Button>
                      )}
                    </>
                  ) : !isCompleted ? (
                    actions.map((action) => {
                      const ActionIcon = action.icon
                      if (!ActionIcon) return null
                      return (
                        <Button
                          key={action.label}
                          // Deliberately not action.variant: the renderer has always drawn
                          // these outline, and honouring the field would restyle every row.
                          variant="outline"
                          size="sm"
                          className="h-8 px-3 text-xs"
                          onClick={action.onClick || undefined}
                          asChild={!!action.href}
                        >
                          {action.href ? (
                            <a href={action.href}>
                              <ActionIcon className="size-3.5" />
                              {action.label}
                            </a>
                          ) : (
                            <>
                              <ActionIcon className="size-3.5" />
                              {action.label}
                            </>
                          )}
                        </Button>
                      )
                    })
                  ) : null}
                </div>
              </div>
              {/* The Feld-Code, directly under the row that produces the poster.
                  Not a step to tick off — a fact the KP reads out, and since
                  plan 26 the QR alone gets nobody in, so code and link have to
                  live (and print) together. Indented to read as the row's own
                  appendix, not another task. */}
              {task.id === 'share-feld-link' && (
                <div className="ml-8 mb-1">
                  <FeldAccessCard eventId={eventId} />
                </div>
              )}
              </Fragment>
            )
          })}
        </div>
    </div>
  )
}

/**
 * The «Reko-Personen wählen» picker behind the checklist row of the same name.
 *
 * Mounted by the page, not by the checklist: the checklist lives in a footer sheet,
 * and a modal opened from inside one is unmounted the moment the sheet closes
 * under it (same reason the Divera confirmation is page-owned).
 *
 * Marks people via the SAME call every other surface uses
 * (`assignSpecialFunction(…, 'reko')` — the context menu, the map's Reko-Editor,
 * the assign dialog), so the checklist's auto-tick sees it on the next poll.
 * Stays open after each mark: a station usually names two or three Reko at
 * once, and a marked person drops out of the candidate list by itself. The
 * pickers' shape (ENT-10 A): tick a person tile, «Person als Reko markieren».
 */
export function RekoPickerDialog({
  open,
  onOpenChange,
  eventId,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  eventId: string | null
}) {
  const t = useTranslations('checklist.rekoPicker')
  const tAssign = useTranslations('incidents.assignReko')
  const tPick = useTranslations('common.personPick')
  const { personnel, operations, refreshOperations } = useOperations()
  const [marking, setMarking] = useState(false)
  const [pickMessage, setPickMessage] = useState<string | null>(null)
  const mark = useRekoCandidatePicker({ personnel, operations, disabled: marking })

  const handleMark = async () => {
    const person = mark.chosen
    if (!person) {
      setPickMessage(tPick('noneChosen'))
      return
    }
    if (!eventId) return
    setPickMessage(null)
    setMarking(true)
    try {
      await apiClient.assignSpecialFunction(eventId, {
        personnel_id: person.id,
        function_type: 'reko',
        vehicle_id: null,
      })
      toast.success(t('marked', { name: person.name }))
      await refreshOperations()
      mark.reset()
    } catch (error) {
      console.error('Failed to mark Reko personnel:', error)
      toast.error(t('failed'))
    } finally {
      setMarking(false)
    }
  }

  return (
    <PickerDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('title')}
      description={t('description')}
      radioGroupLabel={t('title')}
      toolbar={
        <>
          {mark.searchField}
          <FormMessage id={REKO_PICK_MESSAGE_ID}>{pickMessage}</FormMessage>
        </>
      }
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('done')}
          </Button>
          <Button onClick={() => void handleMark()} disabled={marking}>
            {marking ? <ShellLoader className="size-4" /> : <Binoculars className="size-4" />}
            {tAssign('markExisting')}
          </Button>
        </>
      }
    >
      {mark.list}
    </PickerDialog>
  )
}