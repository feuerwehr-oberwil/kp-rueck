"use client"

import { useState, useEffect, useCallback, useRef, useMemo } from "react"
import { apiClient } from "@/lib/api-client"
import { summarizeChecklist } from "@/lib/checklist-tasks"
import { useChecklistFacts } from "@/lib/hooks/use-checklist-facts"
import { useOperations } from "@/lib/contexts/operations-context"
import { isCall } from "@/lib/recent-events"
import { usePersistedState } from "@/lib/hooks/use-persisted-state"
import { isStringArray } from "@/lib/utils/safe-storage"
import { useAlarmInboxOpen } from "@/components/alarm-inbox/alarm-inbox-store"
import type { Event } from "@/lib/types/incidents"
import { useNow } from "next-intl"

/** Events whose Bereitschaft checklist the operator has closed — see the auto-open effect. */
const CHECKLIST_DISMISSED_KEY = "kp-board-checklistDismissedEvents"
const NOTHING_KNOWN = { completed: 0, total: 0, open: [] as string[] }
/** How many dismissals to keep; enough for a season of Einsätze, bounded on purpose. */
const CHECKLIST_DISMISSED_LIMIT = 30
/** A call without a new card for this long has time for the setup: the footer button names it. */
const CALM_AFTER_MS = 15 * 60_000

export interface UseBoardChecklistInput {
  selectedEvent: Event | null
  isMounted: boolean
  /** A footer sheet is open (the Verlauf from «Im Verlauf zeigen», say): no auto-open over it. */
  footerSheetOpen: boolean
}

/**
 * The Bereitschaft checklist popover: open state, live readiness progress and the
 * once-per-Ereignis auto-open that respects a persisted dismissal. Moved verbatim
 * out of app/page.tsx.
 */
export function useBoardChecklist(input: UseBoardChecklistInput) {
  const {
    selectedEvent,
    isMounted,
    footerSheetOpen,
  } = input

  // Checklist popover state and live readiness progress (persistent reference)
  const [checklistPopoverOpen, setChecklistPopoverOpen] = useState(false)
  // Bumped when the popover ticks or un-ticks a row: those overrides live in
  // localStorage, which no snapshot or socket event will ever report.
  const [checklistOverridesVersion, setChecklistOverridesVersion] = useState(0)
  const autoOpenedEventRef = useRef<string | null>(null)
  /** It stands open and nobody asked for it. */
  const [openedByItself, setOpenedByItself] = useState(false)
  // What is remembered is the DISMISSAL, per event — not whether the popover
  // happened to be open. A checklist the operator closed stays closed for that
  // Einsatz across navigation and reload; a genuinely new event may still
  // auto-open once. The popover itself always starts closed, since restoring an
  // open overlay on load is not what «bleibt zu» means.
  const [dismissedChecklistEvents, setDismissedChecklistEvents] = usePersistedState<string[]>(
    CHECKLIST_DISMISSED_KEY,
    [],
    isStringArray,
  )

  const handleChecklistOpenChange = useCallback(
    (open: boolean) => {
      setOpenedByItself(false)
      setChecklistPopoverOpen(open)
      if (open || !selectedEvent) return
      setDismissedChecklistEvents((previous) =>
        previous.includes(selectedEvent.id)
          ? previous
          : [...previous, selectedEvent.id].slice(-CHECKLIST_DISMISSED_LIMIT),
      )
    },
    [selectedEvent, setDismissedChecklistEvents],
  )

  // The setup checklist is an operational aid for real callouts (printer, real
  // check-in workflow, offline maps). It's noise in the public demo, so hide it
  // there entirely. Fetched once — demo mode never changes mid-session.
  const [isDemo, setIsDemo] = useState(false)
  useEffect(() => {
    apiClient.getDemoStatus().then((s) => setIsDemo(!!s?.demo)).catch(() => {})
  }, [])

  // Readiness progress for the persistent "Bereitschaft" badge, live even while
  // the popover is closed. Rare users forget the steps, not the app — keeping
  // "what still needs doing" visible at a glance, every callout. Derived from
  // the board's snapshot (see useChecklistFacts) rather than polled per badge.
  const checklistEnabled = !!selectedEvent && isMounted && !isDemo
  const checklistFacts = useChecklistFacts({ enabled: checklistEnabled })
  const checklistProgress = useMemo(() => {
    // Disabled in the demo — keep progress empty so the badge/popover never show.
    // Until the facts arrive: nothing yet, same as before the first poll landed.
    if (!checklistEnabled || !selectedEvent || !checklistFacts) return NOTHING_KNOWN
    return summarizeChecklist(selectedEvent.id, checklistFacts)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- checklistOverridesVersion: the summary reads the overrides from localStorage
  }, [checklistEnabled, selectedEvent, checklistFacts, checklistOverridesVersion])

  // Auto-open the checklist once per event while setup is still incomplete and the
  // Ereignis has no Einsatz yet, then hand off to the persistent button so it
  // never re-nags after the user has dismissed it — not this session (the ref)
  // and not on the next reload either (the persisted dismissal). The dismissal
  // list is read from localStorage on mount, well before `checklistProgress`
  // arrives from the API, so it always gets the first word.
  // An operator who came for the Alarmeingang (its icon, or a /divera-pool link) or for a footer
  // sheet (the archive dialog's «Im Verlauf zeigen» opens the Verlauf) is not interrupted: the
  // checklist then skips its one auto-open for this event and stays on the footer button.
  // A board with an Einsatz on it is past its setup: the ticks live in this browser only, so a
  // second operator's device would show «Standby-Nachricht senden» unticked over a running
  // board – and one paste sends the crew the message again (Fable hunt 11.12.2026,
  // kp-rueck-5). The footer's «Checkliste n/m» stays. The facts – and so the progress – come
  // from the same board load as the Einsätze; a failed first load also flips `isLoaded` with an
  // empty list, and right after a switch the previous Ereignis's board is still in state – so
  // nothing is decided until a load of THIS Ereignis got through (`paintedEventId`).
  // An Übung never opens it by itself: the list is for a real callout (Standby message, printer),
  // and over an empty Übung board it hid the hint on where the Einsätze come from (Fable hunt,
  // kp-rueck-4). The footer button stays. Nor in a call (`isCall`, or opened by an alarm): that one
  // has the start panel.
  const alarmInboxOpen = useAlarmInboxOpen()
  const { operations, paintedEventId } = useOperations()
  const hasIncidents = operations.length > 0
  const inCall = !!selectedEvent && (isCall(selectedEvent) || selectedEvent.opened_by_alarm)
  useEffect(() => {
    if (!selectedEvent || !isMounted || paintedEventId !== selectedEvent.id) return
    if (checklistProgress.total === 0) return
    if (checklistProgress.completed >= checklistProgress.total) return
    if (autoOpenedEventRef.current === selectedEvent.id) return
    if (dismissedChecklistEvents.includes(selectedEvent.id)) return
    autoOpenedEventRef.current = selectedEvent.id
    if (alarmInboxOpen || hasIncidents || footerSheetOpen || selectedEvent.training_flag || inCall) return
    setOpenedByItself(true)
    setChecklistPopoverOpen(true)
  }, [selectedEvent, isMounted, paintedEventId, checklistProgress, dismissedChecklistEvents, alarmInboxOpen, hasIncidents, footerSheetOpen, inCall])
  // The first Einsatz lands while the list that opened by itself still covers the board: it steps aside.
  if (hasIncidents && openedByItself) {
    setOpenedByItself(false)
    setChecklistPopoverOpen(false)
  }

  const now = useNow({ updateInterval: 60_000 })
  // A card taken along from another Ereignis keeps its time and arrived here when this one was opened.
  const newestCard = Math.max(selectedEvent?.created_at.getTime() ?? 0, ...operations.map((operation) => operation.dispatchTime.getTime()))
  const calm = inCall && hasIncidents && now.getTime() - newestCard >= CALM_AFTER_MS

  return {
    checklistPopoverOpen,
    setChecklistOverridesVersion,
    handleChecklistOpenChange,
    checklistProgress,
    /** In a call with no new card for a while: the footer button says what is still open. */
    checklistReminds: calm,
    /** The printer's last answer: null = none, undefined = not asked yet. */
    printerStatus: checklistFacts?.printerStatus,
    /** The progress is an answer – not the «0/0» of before the first read. */
    checklistKnown: isDemo || !!checklistFacts,
  }
}
