'use client'

import { PhoneEventHead } from '@/components/mobile/phone-event-pill'
import { SearchEmptyState } from "@/components/ui/empty-state"
import { useState, useMemo, useEffect } from 'react'
import { useNow, useTranslations } from 'next-intl'
import { formatAgoSince } from '@/lib/duration'
import { useRouter, useSearchParams } from 'next/navigation'

import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { queryKeys } from '@/lib/query/keys'
import { useReader } from '@/lib/query/reader'
import { useEvent } from '@/lib/contexts/event-context'
import { useAuth } from '@/lib/contexts/auth-context'
import { useStandby } from '@/lib/contexts/standby-context'
import { apiClient } from '@/lib/api-client'
import { ApiError } from '@/lib/api/types/common'
import type { ApiEventRestliste } from '@/lib/api/types/feld'
import type { Event } from '@/lib/types/incidents'
import { Button } from '@/components/ui/button'
import { SearchInput } from '@/components/ui/search-input'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter
} from '@/components/ui/dialog'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { DetailField } from '@/components/kanban/detail-field'
import { Plus, Archive, Trash2, GraduationCap, Siren, FileText, FileSpreadsheet, ReceiptText, MoreHorizontal, ChevronRight, ArrowRight, FileWarning, Package, ChartColumn, Pencil } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu'
import { EventRestliste, restlisteRef } from '@/components/events/event-restliste'
import { RenameEventDialog } from '@/components/events/rename-event-dialog'
import { EventFiguresPanel } from '@/components/event-figures'
import { TrainingBadge } from '@/components/training-mode-chrome'
import { PageNavigation } from '@/components/page-navigation'
import { ProtectedRoute } from '@/components/protected-route'
import { MobileBottomNavigation } from "@/components/mobile-bottom-navigation"
import { useIsMobile } from '@/components/ui/use-mobile'
import { EventsNotLoaded } from '@/components/board-load-error'
import { LoadingStatus, ShellLoader } from '@/components/ui/shell-loader'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { DeleteConfirmDialog } from '@/components/ui/delete-confirm-dialog'
import { UnsavedChangesDialog } from '@/components/ui/unsaved-changes-dialog'
import { ConnectionNotice } from '@/components/connection-notice'
import { useBootGate } from '@/lib/boot-cover'
import { localDay } from '@/lib/local-day'
import { useUnsavedChangesWarning } from '@/lib/hooks/use-unsaved-changes-warning'
import { fieldMessageProps, focusFirstBlockingField } from '@/components/ui/form-message'
import { RetryNotice } from '@/components/ui/retry-notice'
import { slugifyEventName } from '@/components/print/event-export'
import { OPEN_JOURNAL_PARAM, OPEN_RAPPORTE_PARAM } from '@/components/board/use-board-sheets'

/**
 * The two open-work counts as quiet amber chips on a list row. The full
 * Restliste stays on the active-event banner, where it can be worked off —
 * every other row only needs to say whether something is still open there.
 * Renders nothing when nothing is.
 */
function RestlisteRowChips({ eventId }: { eventId: string }) {
  const t = useTranslations('events.page')
  const [counts, setCounts] = useState<{ rapport: number; pickups: number } | null>(null)

  useEffect(() => {
    let alive = true
    apiClient
      .getEventRestliste(eventId)
      .then((d) => {
        if (alive) setCounts({ rapport: d.missing_rapport.length, pickups: d.open_pickups.length })
      })
      // A missing chip is not an error state — same reasoning as EventRestliste.
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [eventId])

  if (!counts || (counts.rapport === 0 && counts.pickups === 0)) return null
  const chip =
    'inline-flex shrink-0 items-center gap-1 rounded-sm border border-warning/40 bg-warning/10 px-1.5 py-0.5 text-xs text-warning-foreground whitespace-nowrap'
  return (
    <div className="hidden shrink-0 items-center gap-1.5 lg:flex">
      {counts.rapport > 0 && (
        <span className={chip}>
          <FileWarning className="size-3" />
          {t('rowMissingRapport', { count: counts.rapport })}
        </span>
      )}
      {counts.pickups > 0 && (
        <span className={chip}>
          <Package className="size-3" />
          {t('rowOpenPickups', { count: counts.pickups })}
        </span>
      )}
    </div>
  )
}

/** A Restliste with every part the archive dialog reads. Railway rolls the frontend and the
 *  backend out one by one: the new page can meet an old backend, whose answer has no
 *  `open_pendenzen` or no `revision` yet (no recheck at the archive) – that check is not whole
 *  («Prüfung fehlgeschlagen»). */
function isWholeRestliste(restliste: ApiEventRestliste | null): restliste is ApiEventRestliste {
  return restliste !== null && Array.isArray(restliste.open_pendenzen) && Boolean(restliste.revision)
}

/** Hand a fetched blob to the browser as a download, then clean up the object URL. */
function downloadBlob(blob: Blob, filename: string) {
  const url = window.URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  window.URL.revokeObjectURL(url)
  document.body.removeChild(a)
}

export default function EventsPage() {
  const t = useTranslations('events')
  // Anchor for the relative ages («vor 3d 4h», the board notation of
  // `formatAgo`), refreshed each minute so an open tab does not quietly age.
  const now = useNow({ updateInterval: 60_000 })
  const tDuration = useTranslations('common.duration')
  // The board's own «Übung» wording, so one drill is not called two things.
  const tTraining = useTranslations('kanban')
  const router = useRouter()
  const searchParams = useSearchParams()
  const { events, eventsTotal, isLoading, isEventLoaded, error, selectedEvent, setSelectedEvent, createEvent, archiveEvent, unarchiveEvent, deleteEvent } = useEvent()
  // Until the first list is in, and which one is open: no «Keine Ereignisse», and no list that
  // the banner of the open one then pushes down.
  const listPending = !isEventLoaded || (isLoading && events.length === 0 && error === null)
  useBootGate('events', !listPending, t('emptyState.loading'))
  // Permanent delete is admin-only (DELETE /api/events/{id}); archiving stays with editors, and
  // so do the exports (CurrentEditor). A viewer reaches this page on a phone only, to switch.
  const { isAdmin, isViewer } = useAuth()
  const isMobile = useIsMobile()
  // On a standby mirror a new Ereignis is created OFFLINE: it lives on this box only (the
  // outage that starts before the hosted board had it). Editors and admins only.
  const standby = useStandby()
  const tStandby = useTranslations('standby')
  // The phone only SWITCHES the Ereignis (owner, 14.11.2026: the phone board is read-only):
  // creating, archiving, restoring and deleting one are the desk's. Kennzahlen and the exports
  // stay – they only read.
  const manages = !isMobile
  const canCreate = manages && (!standby.mirror || standby.canTakeOver)
  // A name changed beside the system that leads the Ereignis is refused, or lost in the sync.
  const canRename = (event: Event) =>
    manages && (standby.leads.get(event.id)?.holder ?? 'hosted') === (standby.mirror ? 'standby' : 'hosted')
  const newEventLabel = standby.mirror ? tStandby('newOffline.button') : t('page.newEvent')

  const [showCreateDialog, setShowCreateDialog] = useState(false)
  const [showArchiveDialog, setShowArchiveDialog] = useState(false)
  // Kennzahlen of any Ereignis, past ones included — after an Übung this is the
  // Übungsauswertung. Same view as the board's «Kennzahlen» sheet.
  const [figuresEvent, setFiguresEvent] = useState<Event | null>(null)
  const [renamingEvent, setRenamingEvent] = useState<Event | null>(null)
  const [showDeleteDialog, setShowDeleteDialog] = useState(false)
  const [targetEvent, setTargetEvent] = useState<Event | null>(null)

  const [newEventName, setNewEventName] = useState('')
  const [nameMissing, setNameMissing] = useState(false)
  const [newEventTraining, setNewEventTraining] = useState(false)
  // The dialog came from /training's «Neue Übung starten»: a new Übung opens the
  // Übungs-Steuerung there instead of the board.
  const [fromTraining, setFromTraining] = useState(false)
  const [newEventAutoAttachDivera, setNewEventAutoAttachDivera] = useState(true)
  const [isCreating, setIsCreating] = useState(false)
  // Fresh alarms on other Ereignisse that nobody has worked on: a new live one takes them along,
  // unless somebody unticks their row (`leftThere`, by Ereignis).
  const [leftThere, setLeftThere] = useState<string[]>([])
  // Read at every opening. «Erstellen» waits for the answer; without one the dialog says so, and the
  // button creates without the alarms.
  const reader = useReader()
  const offers = useQuery({
    queryKey: queryKeys.takeableAlarms.for(reader),
    queryFn: () => apiClient.getTakeableAlarms(),
    enabled: showCreateDialog && manages,
  })
  const offersFailed = offers.isError && !offers.isFetching
  const takeable = offersFailed ? [] : (offers.data ?? [])
  // Archive and delete run against the same button the operator just clicked, and
  // delete takes every incident under the event with it — so both get the same
  // in-flight guard the create button already has (disabled + spinner), and the
  // confirmation cannot be dismissed while the request is out.
  const [searchQuery, setSearchQuery] = useState('')
  // The archive is auskunft, not workspace: collapsed by default, and only
  // forced open while a search actually matches something in it.
  const [archiveOpen, setArchiveOpen] = useState(false)
  const [reportLoadingId, setReportLoadingId] = useState<string | null>(null)
  const [auditLoadingId, setAuditLoadingId] = useState<string | null>(null)
  const [einsaetzeLoadingId, setEinsaetzeLoadingId] = useState<string | null>(null)
  // One fetch for the whole page: every event card's Restliste asks the same
  // question (may I offer the Abholliste?), and the answer is a station setting.
  const [printerEnabled, setPrinterEnabled] = useState(false)

  useEffect(() => {
    apiClient.getPrinterStatus()
      .then((status) => setPrinterEnabled(status.enabled))
      // No printer API (Railway, agent-less deployment) is not an error here —
      // it is simply a board that does not print.
      .catch(() => setPrinterEnabled(false))
  }, [])

  // The archive dialog's open-items check (field test 07.09.): what would
  // closing this Ereignis cut off? Fetched when the dialog opens. While it loads,
  // «Archivieren» waits (hunt 2026-11-24: a quick click archived past warnings
  // not yet shown, and without the checkout). A failed check never blocks
  // archiving: it offers a retry, and the main answer says it skips the
  // check – the checkout is then the operator's explicit choice.
  const [archiveCheck, setArchiveCheck] = useState<
    { state: 'loading' } | { state: 'failed' | 'retrying'; eventId: string } | { state: 'done'; eventId: string; restliste: ApiEventRestliste }
  >({ state: 'loading' })
  const [archiveCheckAttempt, setArchiveCheckAttempt] = useState(0)
  const [archiveCheckout, setArchiveCheckout] = useState(true)
  // A result belongs to the Ereignis it was fetched for: reopened for another one, the
  // dialog shows «loading» from its first frame, not the previous answer.
  const archiveCheckState =
    archiveCheck.state !== 'loading' && archiveCheck.eventId === targetEvent?.id ? archiveCheck.state : 'loading'
  const archiveRestliste =
    archiveCheck.state === 'done' && archiveCheckState === 'done' ? archiveCheck.restliste : null
  const archiveOpenIncidents = archiveRestliste?.open_incidents.length ?? 0
  // An archived Ereignis rings for no Pendenz, and nobody chases a closed card's missing
  // Rapport after it: both count like open Einsätze here.
  const archiveOpenWork =
    archiveOpenIncidents +
    (archiveRestliste?.open_pendenzen.length ?? 0) +
    (archiveRestliste?.missing_rapport.filter((i) => i.status === 'complete').length ?? 0)
  // Enter archives only an Ereignis the check found without open Einsätze, Pendenzen or Rapporte. With
  // open ones the focus is on «Abbrechen» and the confirm is drawn as quiet as it. It also starts
  // on «Abbrechen» while the check loads and stays there when it failed: what is open is not known.
  const archiveOnEnter = archiveRestliste !== null && archiveOpenWork === 0

  useEffect(() => {
    if (!showArchiveDialog || !targetEvent) {
      // Closed during a retry: the next opening starts with its own loading line.
      setArchiveCheck((check) => (check.state === 'retrying' ? { state: 'loading' } : check))
      return
    }
    // An answer for a dialog closed meanwhile, or for the previous Ereignis, is dropped.
    let current = true
    setArchiveCheck((check) => (check.state === 'retrying' && check.eventId === targetEvent.id ? check : { state: 'loading' }))
    apiClient.getEventRestliste(targetEvent.id)
      .then((restliste) => {
        if (current) {
          setArchiveCheck(
            isWholeRestliste(restliste)
              ? { state: 'done', eventId: targetEvent.id, restliste }
              : { state: 'failed', eventId: targetEvent.id },
          )
        }
      })
      .catch(() => {
        if (current) setArchiveCheck({ state: 'failed', eventId: targetEvent.id })
      })
    return () => {
      current = false
    }
  }, [showArchiveDialog, targetEvent, archiveCheckAttempt])

  // Separate active and archived events
  const { activeEvents, archivedEvents } = useMemo(() => {
    const active = events.filter(e => !e.archived_at)
    const archived = events.filter(e => e.archived_at)
    return { activeEvents: active, archivedEvents: archived }
  }, [events])

  // Filter events based on search query
  const filteredActiveEvents = useMemo(() => {
    if (!searchQuery.trim()) return activeEvents
    const query = searchQuery.toLowerCase()
    return activeEvents.filter(event =>
      event.name.toLowerCase().includes(query)
    )
  }, [activeEvents, searchQuery])

  const filteredArchivedEvents = useMemo(() => {
    if (!searchQuery.trim()) return archivedEvents
    const query = searchQuery.toLowerCase()
    return archivedEvents.filter(event =>
      event.name.toLowerCase().includes(query)
    )
  }, [archivedEvents, searchQuery])

  // The selected event, as long as it is still active: it renders as the pinned
  // banner, and the row list carries everything else. Deliberately taken from
  // the unfiltered list — a search may narrow the rows, but never hides where
  // the board currently stands.
  const bannerEvent = useMemo(
    () => (selectedEvent ? activeEvents.find((e) => e.id === selectedEvent.id) : undefined),
    [activeEvents, selectedEvent]
  )
  const rowEvents = useMemo(
    () => filteredActiveEvents.filter((e) => e.id !== bannerEvent?.id),
    [filteredActiveEvents, bannerEvent]
  )
  const archiveListOpen = archiveOpen || (searchQuery.trim() !== '' && filteredArchivedEvents.length > 0)

  const handleCreateEvent = async () => {
    // A missing name is said under the field, and the cursor goes there — the
    // button used to just stay grey without a word (#21, like «Neuer Einsatz»).
    if (!newEventName.trim()) {
      setNameMissing(true)
      focusFirstBlockingField(['event-name'])
      return
    }

    setIsCreating(true)
    try {
      let offered = newEventTraining ? [] : takeable
      if (!newEventTraining && offers.isFetching) {
        const answer = await offers.refetch({ cancelRefetch: false }) // the read under way
        if (!answer.isSuccess) return
        offered = answer.data
      }
      const wanted = offered
        .filter((offer) => !leftThere.includes(offer.event_id))
        .map((offer) => ({ event_id: offer.event_id, alarm_ids: offer.alarms.map((alarm) => alarm.alarm_id) }))
      const event = await createEvent(newEventName, newEventTraining, newEventAutoAttachDivera, wanted)
      const stayed = wanted.reduce((sum, offer) => sum + offer.alarm_ids.length, 0) - event.alarm_count
      if (stayed > 0) toast.info(t('createDialog.takeStayed', { count: stayed }))
      setShowCreateDialog(false)
      setNewEventName('')
      setNewEventTraining(false)
      setNewEventAutoAttachDivera(true)
      setFromTraining(false)
      setLeftThere([])

      // Automatically select and navigate to new event
      setSelectedEvent(event)
      router.push(fromTraining && newEventTraining ? '/training' : '/')
    } catch (error) {
      console.error('Failed to create event:', error)
      // Same shape as the export failures below: German first, raw detail second.
      // The dialog stays open, so the name is not lost with the request.
      toast.error(t('page.createFailed'), {
        description: error instanceof Error ? error.message : undefined,
      })
    } finally {
      setIsCreating(false)
    }
  }

  const handleSelectEvent = (event: Event) => {
    setSelectedEvent(event)
    router.push('/')
  }

  /**
   * Restliste → the card itself (plan 25, §6). A count that cannot be opened is
   * a number to write down by hand, which is exactly the work this replaces —
   * so every row lands on the board with that Schadenplatz highlighted.
   */
  const handleOpenIncident = (event: Event, incidentId: string) => {
    setSelectedEvent(event)
    router.push(`/?highlight=${encodeURIComponent(incidentId)}`)
  }

  // The archive dialog's check-out tick, with what «Wiederherstellen» leaves as it is.
  const archiveCheckoutTick = (
    <label className="flex items-start gap-2.5 rounded-lg bg-muted/40 p-3 text-sm">
      <input
        type="checkbox"
        className="mt-0.5 accent-sel"
        checked={archiveCheckout}
        onChange={(e) => setArchiveCheckout(e.target.checked)}
      />
      <span>
        {t('archiveDialog.autoCheckout')}
        <span className="mt-0.5 block text-xs text-muted-foreground">{t('archiveDialog.checkoutStays')}</span>
      </span>
    </label>
  )

  // ConfirmDialog onConfirm: it shows the busy state and closes on success; a rethrow
  // keeps the question open after the toast.
  // The check is from when the dialog opened, and an archived Ereignis rings for no Pendenz
  // (notification_watch skips it). So the archive sends the check's `revision` and the server
  // compares it again (Astra hunt 2026-12-12, kp-rueck-13): changed since – a new card, a late
  // check-in – it archives nothing, the dialog shows the new check and the next press decides on
  // that. A failed reload does not block: the dialog then says the check failed.
  const handleArchive = async () => {
    if (!targetEvent) return
    const eventId = targetEvent.id
    try {
      await archiveEvent(eventId, {
        // Unknown attendance (failed check): the checkbox is the whole answer.
        checkoutAttendees:
          archiveCheckout && (archiveCheckState === 'failed' || (archiveRestliste?.attendees_present ?? 0) > 0),
        revision: archiveRestliste?.revision || undefined,
      })
      setTargetEvent(null)
    } catch (error) {
      if (ApiError.isConflictError(error) && error.code === 'event_archive_check_changed') {
        const now = await apiClient.getEventRestliste(eventId).catch(() => null)
        setArchiveCheck(isWholeRestliste(now) ? { state: 'done', eventId, restliste: now } : { state: 'failed', eventId })
        toast.warning(t('archiveDialog.changedSinceCheck'))
        throw error
      }
      console.error('Failed to archive event:', error)
      toast.error(t('page.archiveFailed'), {
        description: error instanceof Error ? error.message : undefined,
      })
      throw error
    }
  }

  const handleUnarchive = async (event: Event) => {
    try {
      await unarchiveEvent(event.id)
    } catch (error) {
      console.error('Failed to unarchive event:', error)
      toast.error(t('page.unarchiveFailed'), {
        description: error instanceof Error ? error.message : undefined,
      })
    }
  }

  // Same contract as handleArchive.
  const handleDelete = async () => {
    if (!targetEvent) return
    try {
      await deleteEvent(targetEvent.id)
      setTargetEvent(null)
    } catch (error) {
      console.error('Failed to delete event:', error)
      toast.error(t('page.deleteFailed'), {
        description: error instanceof Error ? error.message : undefined,
      })
      throw error
    }
  }

  const handleReportExport = async (event: Event) => {
    setReportLoadingId(event.id)
    try {
      const blob = await apiClient.exportEventReport(event.id)
      downloadBlob(blob, `einsatztagebuch-${slugifyEventName(event.name)}-${localDay()}.pdf`)
    } catch (err) {
      // German first, technical detail second. `apiClient` ALWAYS throws an Error, so the
      // old `err instanceof Error ? err.message : t(…)` never reached the translation — the
      // operator got the raw backend text ("Report export failed: Internal Server Error")
      // in an otherwise German interface, and the message below was dead copy.
      toast.error(t('page.reportExportFailed'), {
        description: err instanceof Error ? err.message : undefined,
      })
    } finally {
      setReportLoadingId(null)
    }
  }

  const handleAuditExport = async (event: Event) => {
    setAuditLoadingId(event.id)
    try {
      const blob = await apiClient.exportEventAudit(event.id)
      downloadBlob(blob, `audit-${slugifyEventName(event.name)}-${localDay()}.xlsx`)
    } catch (err) {
      // Same reasoning as the report export above.
      toast.error(t('page.auditExportFailed'), {
        description: err instanceof Error ? err.message : undefined,
      })
    } finally {
      setAuditLoadingId(null)
    }
  }

  /**
   * Einsätze (plan 25, §7): one wide row per Schadenplatz — including the ones
   * without a rapport, so the gaps stay visible. Somebody retypes it into the
   * billing system by hand; it just does not need that name on it.
   */
  const handleEinsaetzeExport = async (event: Event) => {
    setEinsaetzeLoadingId(event.id)
    try {
      const blob = await apiClient.exportEventEinsaetze(event.id)
      downloadBlob(blob, `einsaetze-${slugifyEventName(event.name)}-${localDay()}.xlsx`)
    } catch (err) {
      toast.error(t('page.einsaetzeExportFailed'), {
        description: err instanceof Error ? err.message : undefined,
      })
    } finally {
      setEinsaetzeLoadingId(null)
    }
  }

  // One quiet ⋯ per row: the three exports and «Umbenennen» for every event, plus the row's
  // one-way action — Archivieren, or Löschen once archived (admins only; an
  // editor's archived row has no one-way action left). The destructive item
  // lives only in here, so the list shows no standing red at rest.
  const renderRowMenu = (event: Event, archived: boolean) => {
    const busy =
      reportLoadingId === event.id || auditLoadingId === event.id || einsaetzeLoadingId === event.id
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('page.rowActions')}
            title={t('page.rowActions')}
            disabled={busy}
            onClick={(e) => e.stopPropagation()}
          >
            {busy ? <ShellLoader className="size-4" /> : <MoreHorizontal className="size-4" />}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
          <DropdownMenuItem onClick={() => setFiguresEvent(event)} className="cursor-pointer">
            <ChartColumn className="mr-2 h-4 w-4" />
            {t(event.training_flag ? 'figures.titleTraining' : 'figures.menuItem')}
          </DropdownMenuItem>
          {!isViewer && (
            <>
              <DropdownMenuItem onClick={() => void handleReportExport(event)} className="cursor-pointer">
                <FileText className="mr-2 h-4 w-4" />
                {t('page.exportReport')}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => void handleAuditExport(event)} className="cursor-pointer">
                <FileSpreadsheet className="mr-2 h-4 w-4" />
                {t('page.exportAudit')}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => void handleEinsaetzeExport(event)} className="cursor-pointer">
                <ReceiptText className="mr-2 h-4 w-4" />
                {t('page.exportEinsaetze')}
              </DropdownMenuItem>
            </>
          )}
          {(canRename(event) || (manages && (!archived || isAdmin))) && <DropdownMenuSeparator />}
          {canRename(event) && (
            <DropdownMenuItem onClick={() => setRenamingEvent(event)} className="cursor-pointer">
              <Pencil className="mr-2 h-4 w-4" />
              {t('page.rename')}
            </DropdownMenuItem>
          )}
          {!manages ? null : archived ? (
            isAdmin && (
              <DropdownMenuItem
                className="cursor-pointer text-destructive focus:text-destructive"
                onClick={() => {
                  setTargetEvent(event)
                  setShowDeleteDialog(true)
                }}
              >
                <Trash2 className="mr-2 h-4 w-4" />
                {t('page.delete')}
              </DropdownMenuItem>
            )
          ) : (
            <DropdownMenuItem
              className="cursor-pointer"
              onClick={() => {
                setTargetEvent(event)
                setArchiveCheckout(true)
                setShowArchiveDialog(true)
              }}
            >
              <Archive className="mr-2 h-4 w-4" />
              {t('page.archive')}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }

  const closeCreateDialog = () => {
    setShowCreateDialog(false)
    setNameMissing(false)
    setNewEventName('')
    setNewEventTraining(false)
    setNewEventAutoAttachDivera(true)
    setFromTraining(false)
    setLeftThere([])
  }
  // A typed name survives Esc, a click beside the dialog and «Abbrechen»: closing asks first.
  const createGuard = useUnsavedChangesWarning({
    isDirty: showCreateDialog && !isCreating && newEventName.trim() !== '',
    isOpen: showCreateDialog,
    onClose: closeCreateDialog,
  })

  // Esc leaves a field – the g-prefix shortcuts themselves are global
  // (GlobalShortcuts in the AppShell, see use-global-navigation).
  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        (e.target as HTMLElement).blur()
      }
    }
    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
  }, [])

  // Auto-open create dialog when action=create query param is present. `create-training`
  // comes from /training's «Neue Übung starten»: «Übung» is set already.
  useEffect(() => {
    const action = searchParams.get('action')
    if (action === 'create' || action === 'create-training') {
      setShowCreateDialog(true)
      if (action === 'create-training') {
        // Same as a click on «Übung»: a drill attaches no Divera alarms by itself.
        setNewEventTraining(true)
        setNewEventAutoAttachDivera(false)
        setFromTraining(true)
      }
      // Remove the query param after opening the dialog to prevent reopening on refresh
      router.replace('/events', { scroll: false })
    }
  }, [searchParams, router])

  return (
    <ProtectedRoute>
      <div className="flex h-full flex-col bg-background text-foreground">
        {/* Header */}
        <PhoneEventHead className="bg-header" />
        <header data-page-head="md" className="flex items-center justify-between gap-4 border-b border-border/50 bg-header px-4 md:px-6 md:demo:pl-16 py-1 min-h-12 md:py-2 md:min-h-14">
          <div className="flex items-center gap-3 min-w-0">
            <h1 className="text-xl md:text-2xl font-bold tracking-tight">{t('page.title')}</h1>
          </div>

          {/* On a phone it stands in the row above, beside the Ereignis pill. */}
          <ConnectionNotice className="max-md:hidden" />

          <div className="flex items-center gap-2 md:gap-4 flex-shrink-0">
            {canCreate && (
              <>
                {/* One ink button per page: with an Ereignis open that is «Zum Board». */}
                <Button variant={bannerEvent ? 'outline' : 'default'} onClick={() => setShowCreateDialog(true)} size="sm" className="hidden sm:flex">
                  <Plus className="size-3.5" />
                  {newEventLabel}
                </Button>
                {/* Phone (owner pick ENT-14 C): the header button keeps a WORD – «+ Neu», 44px –
                    instead of a bare «+»; the full label is its accessible name. */}
                <Button variant={bannerEvent ? 'outline' : 'default'} onClick={() => setShowCreateDialog(true)} className="sm:hidden" aria-label={newEventLabel}>
                  <Plus className="size-4" />
                  {t('page.newShort')}
                </Button>
              </>
            )}

            {/* Desktop Navigation */}
            {!isMobile && (
              <PageNavigation currentPage="events" hasSelectedEvent={!!selectedEvent} />
            )}

          </div>
        </header>

        {/* Content */}
        <main className="flex-1 overflow-auto p-4 pb-nav-reserve md:p-6">
          <div className="mx-auto max-w-[1100px]">

            {/* Search bar */}
            <div className="mb-6">
              <SearchInput
                placeholder={t('page.searchPlaceholder')}
                value={searchQuery}
                onValueChange={setSearchQuery}
              />
            </div>

            {/* The active event is not a row — it is a banner, pinned above the
                list, with an ink edge (where-you-are is ink, not red — red means
                danger) and the Restliste expanded here only. Search never hides
                "you are here". */}
            {bannerEvent && (
              <div
                data-testid="event-card"
                className="relative mb-6 overflow-hidden rounded-lg border border-border bg-muted/30 p-4 pl-5"
              >
                <span aria-hidden className="absolute inset-y-0 left-0 w-1 bg-foreground" />
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h2 className="truncate text-xl font-semibold">{bannerEvent.name}</h2>
                      {bannerEvent.training_flag && <TrainingBadge label={tTraining('dashboard.training')} />}
                    </div>
                    <p className="mt-0.5 text-sm text-muted-foreground">
                      {t('page.incidentCountShort', { count: bannerEvent.incident_count })}
                      {' · '}
                      {t('page.lastActivityRelative', { rel: formatAgoSince(new Date(bannerEvent.last_activity_at), tDuration, now.getTime()) })}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button onClick={() => router.push('/')}>
                      {t('page.toBoard')}
                      <ArrowRight className="size-4" />
                    </Button>
                    {renderRowMenu(bannerEvent, false)}
                  </div>
                </div>
                {/* The Restliste (plan 25, §6/V-8): what is still open, with a
                    way into each incident. Expanded only here — this is the one
                    event whose gaps are being worked. Renders nothing when
                    nothing is open. */}
                <EventRestliste
                  eventId={bannerEvent.id}
                  onOpenIncident={(incidentId) => handleOpenIncident(bannerEvent, incidentId)}
                  printerEnabled={printerEnabled}
                  canEdit={!isViewer}
                />
              </div>
            )}

            {/* The banner is search-immune by design, so a fruitless search
                still needs its answer below it, and so does a list that did not
                load — only the "one event, and it is selected" idle case renders
                nothing extra. */}
            {listPending ? (
              <div className="rounded-lg border border-border bg-card px-4 py-8 text-center text-sm">
                <LoadingStatus>{t('emptyState.loading')}</LoadingStatus>
              </div>
            ) : rowEvents.length === 0 && filteredArchivedEvents.length === 0 &&
            (!bannerEvent || searchQuery.trim() !== '' || (error !== null && events.length === 0)) ? (
              events.length > 0 && searchQuery.trim() ? (
                <SearchEmptyState
                  query={searchQuery}
                  onClear={() => setSearchQuery('')}
                  className="rounded-lg border border-border bg-card"
                />
              ) : error !== null && events.length === 0 ? (
                <div className="flex justify-center pt-6"><EventsNotLoaded /></div>
              ) : (
                <div className="rounded-lg border border-border bg-card px-4 py-8 text-center text-sm text-muted-foreground">
                  {t('page.emptyNone')}
                </div>
              )
            ) : (
              <div className="space-y-6">
                {/* Every other event is a row: name, count, open-work chips,
                    age — and its actions always visible, but quiet. */}
                {rowEvents.length > 0 && (
                  <div className="divide-y divide-border/60 overflow-hidden rounded-lg border border-border bg-card">
                    {rowEvents.map((event) => (
                      <div
                        key={event.id}
                        data-testid="event-card"
                        onClick={() => handleSelectEvent(event)}
                        className="flex min-h-[52px] cursor-pointer items-center gap-3 px-4 py-2 hover:bg-muted/50"
                      >
                        {/* On a phone the «Übung» chip goes under the name: beside it, «Auswählen»
                            and ⋯ squeezed «Übung 26.10.2025» onto two lines (phone sweep 14.11.). */}
                        <div className="flex min-w-0 flex-1 flex-col items-start gap-0.5 sm:flex-row sm:items-center sm:gap-2">
                          <span className="min-w-0 break-words text-[15px] font-medium">{event.name}</span>
                          {event.training_flag && <TrainingBadge label={tTraining('dashboard.training')} />}
                        </div>
                        {/* Not on the phone: the chips are desk-only (lg), and each one is a request. */}
                        {!isMobile && <RestlisteRowChips eventId={event.id} />}
                        <span className="hidden w-24 shrink-0 text-right text-sm tabular-nums text-muted-foreground sm:block">
                          {t('page.incidentCountShort', { count: event.incident_count })}
                        </span>
                        <span className="hidden w-28 shrink-0 text-right text-sm tabular-nums text-muted-foreground md:block">
                          {formatAgoSince(new Date(event.last_activity_at), tDuration, now.getTime())}
                        </span>
                        <button
                          type="button"
                          className="shrink-0 text-sm text-muted-foreground underline underline-offset-2 hover:text-foreground"
                          onClick={(e) => {
                            e.stopPropagation()
                            handleSelectEvent(event)
                          }}
                        >
                          {t('page.select')}
                        </button>
                        {renderRowMenu(event, false)}
                      </div>
                    ))}
                  </div>
                )}

                {/* Archive: collapsed auskunft at the foot of the list, not a
                    second grid. A matching search forces it open. */}
                {filteredArchivedEvents.length > 0 && (
                  <div>
                    <button
                      type="button"
                      onClick={() => setArchiveOpen((o) => !o)}
                      className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
                    >
                      <ChevronRight
                        className={`size-4 transition-transform ${archiveListOpen ? 'rotate-90' : ''}`}
                      />
                      {t('page.archiveDisclosure', { count: filteredArchivedEvents.length })}
                    </button>
                    {archiveListOpen && (
                      <div className="mt-3 divide-y divide-border/60 overflow-hidden rounded-lg border border-border bg-card">
                        {filteredArchivedEvents.map((event) => (
                          <div
                            key={event.id}
                            data-testid="event-card"
                            className="flex min-h-[52px] items-center gap-3 px-4 py-2"
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-2">
                              <span className="min-w-0 break-words text-[15px] font-medium text-muted-foreground">{event.name}</span>
                              {event.training_flag && <TrainingBadge label={tTraining('dashboard.training')} />}
                            </div>
                            <span className="hidden w-24 shrink-0 text-right text-sm tabular-nums text-muted-foreground sm:block">
                              {t('page.incidentCountShort', { count: event.incident_count })}
                            </span>
                            <span className="hidden w-28 shrink-0 text-right text-sm tabular-nums text-muted-foreground md:block">
                              {event.archived_at && formatAgoSince(new Date(event.archived_at), tDuration, now.getTime())}
                            </span>
                            {manages && (
                              <button
                                type="button"
                                className="shrink-0 text-sm text-muted-foreground underline underline-offset-2 hover:text-foreground"
                                onClick={() => void handleUnarchive(event)}
                              >
                                {t('page.restore')}
                              </button>
                            )}
                            {renderRowMenu(event, true)}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
            {/* The list asks for the server's maximum; older Ereignisse beyond it are not lost,
                only not listed – say so instead of hiding them. */}
            {eventsTotal > events.length && (
              <p data-testid="events-capped" className="mt-4 text-center text-sm text-muted-foreground">
                {t('page.cappedHint', { shown: events.length, total: eventsTotal })}
              </p>
            )}
          </div>
        </main>

        {/* Create Event Dialog */}
        <Dialog open={showCreateDialog && manages} onOpenChange={createGuard.handleOpenChange}>
          <DialogContent size="md" aria-describedby={undefined}>
            <DialogHeader>
              <DialogTitle>{standby.mirror ? tStandby('newOffline.title') : t('createDialog.title')}</DialogTitle>
            </DialogHeader>
            {standby.mirror && <p className="text-sm text-muted-foreground">{tStandby('newOffline.note')}</p>}
            {/* `DetailField` rows, boxed controls — the grammar of the new-Einsatz modal. */}
            <div className="space-y-1 py-2">
              <DetailField
                label={t('createDialog.nameLabel')}
                htmlFor="event-name"
                required
                error={nameMissing && !newEventName.trim() ? t('createDialog.nameRequired') : undefined}
              >
                <Input
                  id="event-name"
                  value={newEventName}
                  onChange={(e) => setNewEventName(e.target.value)}
                  placeholder={t('createDialog.namePlaceholder')}
                  autoFocus
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !isCreating) {
                      void handleCreateEvent()
                    }
                  }}
                  {...fieldMessageProps('event-name', nameMissing && !newEventName.trim() ? 'error' : null)}
                />
              </DetailField>
              <DetailField label={t('createDialog.modeLabel')} alignStart>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    aria-pressed={!newEventTraining}
                    onClick={() => {
                      setNewEventTraining(false)
                      setNewEventAutoAttachDivera(true)
                    }}
                    className={`flex items-center gap-2 rounded-lg border-2 p-3 text-left text-sm font-medium transition-colors ${
                      !newEventTraining
                        ? 'border-sel-line bg-sel-wash text-sel-foreground'
                        : 'border-muted hover:border-muted-foreground/25'
                    }`}
                  >
                    <Siren className="h-4 w-4 shrink-0" />
                    {t('createDialog.modeLive')}
                  </button>
                  <button
                    type="button"
                    aria-pressed={newEventTraining}
                    onClick={() => {
                      setNewEventTraining(true)
                      setNewEventAutoAttachDivera(false)
                    }}
                    className={`flex items-center gap-2 rounded-lg border-2 p-3 text-left text-sm font-medium transition-colors ${
                      newEventTraining
                        ? 'border-warning bg-warning/5 text-warning-foreground'
                        : 'border-muted hover:border-muted-foreground/25'
                    }`}
                  >
                    <GraduationCap className="h-4 w-4 shrink-0" />
                    {t('createDialog.modeTraining')}
                  </button>
                </div>
              </DetailField>
              {!newEventTraining && offersFailed && (
                <RetryNotice
                  title={t('createDialog.takeFailed')}
                  onRetry={() => offers.refetch()}
                />
              )}
              {!newEventTraining && offers.isLoading && (
                <DetailField label={t('createDialog.takeLabel')}>
                  <LoadingStatus className="text-sm">{t('createDialog.takeLoading')}</LoadingStatus>
                </DetailField>
              )}
              {!newEventTraining && takeable.length > 0 && (
                <DetailField label={t('createDialog.takeLabel')} alignStart>
                  <ul className="space-y-3">
                    {takeable.map((offer) => (
                      <li key={offer.event_id}>
                        <label className="flex cursor-pointer items-start gap-2.5 text-sm">
                          <Checkbox
                            className="mt-0.5"
                            checked={!leftThere.includes(offer.event_id)}
                            onCheckedChange={(checked) =>
                              setLeftThere((ids) =>
                                checked === true ? ids.filter((id) => id !== offer.event_id) : [...ids, offer.event_id],
                              )
                            }
                          />
                          <span className="min-w-0">
                            <span className="block font-medium">
                              {t('createDialog.takeAlarms', { count: offer.alarms.length, name: offer.event_name })}
                            </span>
                            {offer.alarms.map((alarm) => (
                              <span key={alarm.alarm_id} className="block break-words text-muted-foreground">
                                {alarm.address ? `${alarm.address} – ${alarm.title}` : alarm.title}
                              </span>
                            ))}
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </DetailField>
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={createGuard.requestClose}>
                {t('createDialog.cancel')}
              </Button>
              <Button onClick={() => void handleCreateEvent()} disabled={isCreating}>
                {isCreating && <ShellLoader className="size-4" />}
                {isCreating
                  ? t('createDialog.creating')
                  : t(!newEventTraining && offersFailed ? 'createDialog.createWithout' : 'createDialog.create')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        <UnsavedChangesDialog {...createGuard.dialogProps} />

      {/* Archive confirmation with the open-items check (field test 07.09.):
          what would closing this Ereignis cut off — Einsätze short of
          Abschluss, open Abholungen, material still out, people never checked
          out — each with the way to resolve it, before «Trotzdem archivieren». */}
      <ConfirmDialog
        open={showArchiveDialog}
        onOpenChange={setShowArchiveDialog}
        title={t('archiveDialog.title')}
        description={t('archiveDialog.question', { name: targetEvent?.name ?? '' })}
        cancelText={t('archiveDialog.cancel')}
        initialFocus={archiveOnEnter ? 'confirm' : 'cancel'}
        variant={archiveOpenWork > 0 ? 'outline' : 'default'}
        confirmDisabled={archiveCheckState === 'loading' || archiveCheckState === 'retrying' ? 'waiting' : false}
        confirmText={
          archiveCheckState === 'failed' || archiveCheckState === 'retrying'
            ? t('archiveDialog.confirmUnchecked')
            : archiveRestliste &&
          (archiveRestliste.open_incidents.length > 0 ||
            archiveRestliste.open_pickups.length > 0 ||
            archiveRestliste.material_on_site.length > 0 ||
            archiveRestliste.open_pendenzen.length > 0 ||
            archiveRestliste.missing_rapport.some((i) => i.status === 'complete') ||
            archiveRestliste.attendees_present > 0)
            ? t('archiveDialog.confirmAnyway')
            : t('archiveDialog.confirm')
        }
        onConfirm={handleArchive}
      >
        <div className="space-y-3">
          {archiveCheckState === 'loading' && (
            <p className="text-sm text-muted-foreground">{t('archiveDialog.checking')}</p>
          )}
          {(archiveCheckState === 'failed' || archiveCheckState === 'retrying') && (
            <>
              <RetryNotice
                tone="warning"
                title={t('archiveDialog.checkFailed')}
                busy={archiveCheckState === 'retrying'}
                onRetry={() => {
                  if (targetEvent) setArchiveCheck({ state: 'retrying', eventId: targetEvent.id })
                  setArchiveCheckAttempt((attempt) => attempt + 1)
                }}
              />
              {archiveCheckoutTick}
            </>
          )}
          {(() => {
            if (!archiveRestliste) return null
            const openIncidents = archiveRestliste.open_incidents
            const openPickups = archiveRestliste.open_pickups
            const materialOnSite = archiveRestliste.material_on_site
            const attendees = archiveRestliste.attendees_present
            // An archived Ereignis never rings for a due Pendenz (Fable hunt 11.12.2026, kp-rueck-2).
            const openPendenzen = archiveRestliste.open_pendenzen
            // Rapporte of closed cards only – the board's backlog rule (`isOpenRapport`): a running
            // Schadenplatz owes none yet (Astra hunt 2026-12-12, kp-rueck-14).
            const openRapporte = archiveRestliste.missing_rapport.filter((i) => i.status === 'complete')
            const rapportDrafts = openRapporte.filter((i) => i.rapport_state === 'draft').length
            const summarize = (names: string[]) =>
              names.slice(0, 3).join(', ') +
              (names.length > 3 ? ` ${t('archiveDialog.moreItems', { count: names.length - 3 })}` : '')
            const rows: { key: string; label: string; detail: string; action?: { label: string; onClick: () => void } }[] = []
            if (openIncidents.length > 0) {
              rows.push({
                key: 'incidents',
                label: t('archiveDialog.openIncidents', { count: openIncidents.length }),
                detail: summarize(openIncidents.map((i) => restlisteRef(i, i.title))),
                action: {
                  label: t('archiveDialog.showOnBoard'),
                  onClick: () => {
                    if (!targetEvent) return
                    setSelectedEvent(targetEvent)
                    setShowArchiveDialog(false)
                    router.push('/')
                  },
                },
              })
            }
            if (openPickups.length > 0) {
              rows.push({
                key: 'pickups',
                label: t('archiveDialog.openPickups', { count: openPickups.length }),
                detail: summarize(openPickups.map((i) => restlisteRef(i, i.title))),
              })
            }
            if (materialOnSite.length > 0) {
              rows.push({
                key: 'material',
                label: t('archiveDialog.materialOnSite', { count: materialOnSite.length }),
                detail: summarize(materialOnSite.map((u) => u.name)),
              })
            }
            if (openPendenzen.length > 0) {
              rows.push({
                key: 'pendenzen',
                label: t('archiveDialog.openPendenzen', { count: openPendenzen.length }),
                detail: summarize(openPendenzen.map((p) => p.text ?? '')),
                action: {
                  label: t('archiveDialog.showInJournal'),
                  onClick: () => {
                    if (!targetEvent) return
                    setSelectedEvent(targetEvent)
                    setShowArchiveDialog(false)
                    router.push(`/?${OPEN_JOURNAL_PARAM}=1`)
                  },
                },
              })
            }
            if (openRapporte.length > 0) {
              rows.push({
                key: 'rapporte',
                label:
                  t('archiveDialog.openRapporte', { count: openRapporte.length }) +
                  (rapportDrafts > 0 ? ` · ${t('archiveDialog.rapportDrafts', { count: rapportDrafts })}` : ''),
                detail: summarize(openRapporte.map((i) => restlisteRef(i, i.title))),
                action: {
                  label: t('archiveDialog.checkRapporte'),
                  onClick: () => {
                    if (!targetEvent) return
                    setSelectedEvent(targetEvent)
                    setShowArchiveDialog(false)
                    router.push(`/?${OPEN_RAPPORTE_PARAM}=1`)
                  },
                },
              })
            }
            if (attendees > 0) {
              rows.push({
                key: 'attendees',
                label: t('archiveDialog.attendeesPresent', { count: attendees }),
                detail: t('archiveDialog.attendeesDetail'),
              })
            }
            if (rows.length === 0) return null
            return (
              <>
                <div className="divide-y overflow-hidden rounded-lg border">
                  {rows.map((row) => (
                    <div key={row.key} className="flex items-baseline gap-2.5 bg-muted/40 p-3 text-sm">
                      <span className="size-2 shrink-0 self-center rounded-full bg-warning" aria-hidden />
                      <span className="min-w-0 flex-1">
                        <span className="font-semibold">{row.label}</span>
                        <span className="block truncate text-xs text-muted-foreground">{row.detail}</span>
                      </span>
                      {row.action && (
                        <button
                          type="button"
                          className="whitespace-nowrap text-xs underline underline-offset-2 hover:text-foreground/80"
                          onClick={row.action.onClick}
                        >
                          {row.action.label}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
                {attendees > 0 && archiveCheckoutTick}
              </>
            )
          })()}
          <p className="text-sm text-muted-foreground">
            {t('archiveDialog.note')}
          </p>
        </div>
      </ConfirmDialog>

      {renamingEvent && <RenameEventDialog event={renamingEvent} onClose={() => setRenamingEvent(null)} />}

      {/* Kennzahlen / Übungsauswertung of one Ereignis */}
      <Dialog open={!!figuresEvent} onOpenChange={(open) => { if (!open) setFiguresEvent(null) }}>
        <DialogContent size="md" className="modal-h-tall overflow-y-auto" aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>
              {t(figuresEvent?.training_flag ? 'figures.titleTraining' : 'figures.title')}
              {figuresEvent && <span className="font-normal text-muted-foreground"> · {figuresEvent.name}</span>}
            </DialogTitle>
          </DialogHeader>
          <EventFiguresPanel eventId={figuresEvent?.id} enabled={!!figuresEvent} />
        </DialogContent>
      </Dialog>

      <DeleteConfirmDialog
        open={showDeleteDialog}
        onOpenChange={setShowDeleteDialog}
        title={t('deleteDialog.title')}
        description={t('deleteDialog.description', {
          name: targetEvent?.name ?? '',
          count: targetEvent?.incident_count || 0,
        })}
        cancelText={t('deleteDialog.cancel')}
        confirmText={t('deleteDialog.confirm')}
        onConfirm={handleDelete}
      />
      </div>

      {/* Mobile Bottom Navigation */}

      <MobileBottomNavigation currentPage="events" hasSelectedEvent={!!selectedEvent} />

    </ProtectedRoute>
  )
}
