"use client"

import { useCallback, useEffect, useState } from "react"
import { onAppEvent } from "@/lib/app-events"
import { requestNoteCompose } from "@/lib/note-compose"
import { useSpentSearchParam } from "@/lib/hooks/use-spent-search-param"
import type { FooterSheet } from "@/components/board/board-footer"
import type { JournalComposeRequest } from "@/components/journal/journal-sheet"

/** `/?verlauf=1` opens the board with the Verlauf open – the archive dialog's «Im Verlauf zeigen». */
export const OPEN_JOURNAL_PARAM = "verlauf"
/** `/?rapporte=1` opens the board with the Rapporte open – the archive dialog's «Rapporte prüfen». */
export const OPEN_RAPPORTE_PARAM = "rapporte"

/** The board's footer-sheet state – see `useBoardSheets`. */
export type BoardSheets = ReturnType<typeof useBoardSheets>

/**
 * Which footer sheet the board has open (one at a time), the Auftrag the Aufträge
 * sheet opens on, and the journal's compose request. The board page calls it once
 * and hands it to the hooks that open sheets.
 */
export function useBoardSheets() {
  // Single state for footer sheets - only one can be open at a time
  // `'print'` is the one print/export sheet: thermal slip, A4 status print and
  // per-event file export live in it together (`PrintHubSheet`).
  const [activeFooterSheet, setActiveFooterSheet] = useState<FooterSheet | null>(null)
  // Once acted on, off the address bar: a reload must not open it again.
  useSpentSearchParam(OPEN_JOURNAL_PARAM, () => setActiveFooterSheet("journal"))
  useSpentSearchParam(OPEN_RAPPORTE_PARAM, () => setActiveFooterSheet("rapporte"))
  // «Eintrag schreiben» (E). With an Einsatz selected it is a Notiz on that Einsatz: the small
  // list opens at its card (`lib/note-compose.ts`). With none – or a selected Einsatz that has
  // no card on screen – the Verlauf opens with the caret in its line. A fresh `at` per request.
  const [journalCompose, setJournalCompose] = useState<JournalComposeRequest | null>(null)
  const writeJournal = useCallback((incidentId: string | null) => {
    if (incidentId && requestNoteCompose(incidentId)) return
    setActiveFooterSheet('journal')
    setJournalCompose({ incidentId, at: Date.now() })
  }, [])
  // When the Aufträge sheet is opened from a board chip, expand/scroll to this group.
  const [auftraegeFocusGroupId, setAuftraegeFocusGroupId] = useState<string | null>(null)

  // Board Auftrag chips signal the page via a window event (no prop threading
  // through the column/side-panel trees) to open the Aufträge sheet on that route;
  // the demo's welcome does the same for «Links & QR».
  useEffect(() => {
    const offAuftraege = onAppEvent('kp:open-auftraege', ({ groupId }) => {
      setAuftraegeFocusGroupId(groupId)
      setActiveFooterSheet('auftraege')
    })
    const offLinks = onAppEvent('kp:open-links', () => setActiveFooterSheet('links'))
    return () => {
      offAuftraege()
      offLinks()
    }
  }, [])

  return {
    activeFooterSheet,
    setActiveFooterSheet,
    journalCompose,
    writeJournal,
    auftraegeFocusGroupId,
    setAuftraegeFocusGroupId,
  }
}
