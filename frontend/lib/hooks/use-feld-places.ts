import { useCallback, useMemo, useRef, useState } from 'react'

import { ApiError } from '@/lib/api/types/common'
import type { ApiFieldReportState } from '@/lib/api/types'
import { deliveryReducer, IDLE, type DeliveryEvent, type DeliveryState, type FeldActionKind } from '@/lib/feld-delivery'
import { draftText, keepTabDraft, readTabDraft } from '@/lib/utils/tab-draft'

/**
 * Which follow-up panel of `FeldActions` is open. Exactly one at a time, so the phone never
 * shows two questions competing for the same thumb.
 *
 * `pickup-followup` is the one that opens by itself, right after *beendet*.
 */
export type FeldPanel =
  | 'none'
  | 'confirm-arrived'
  | 'confirm-complete'
  | 'pickup-followup'
  | 'pickup'
  | 'message'
  | 'request-material'
  | 'request-personnel'

/** What is typed at one Schadenplatz and not at the KP yet. */
export interface PlaceDraft {
  /** The Abholung's note; null while nobody changed the one the KP has. */
  note: string | null
  message: string
  /** The structured request being filled in: what, how many, a note – and which of the two. */
  askKind: 'material' | 'personnel'
  askItem: string
  askQuantity: number
  askNote: string
}

interface PlaceState {
  delivery: DeliveryState
  panel: FeldPanel
  draft: PlaceDraft
  /** Its address as of the last report – the name of a place that left the list meanwhile. */
  address: string
}

type Send = (
  which: FeldActionKind,
  label: string,
  address: string,
  action: (token: string) => Promise<ApiFieldReportState | void>,
  /** Runs once the KP has it – after the first send or after a retry alike. */
  onDelivered?: () => void,
) => Promise<void>

export interface FeldPlace extends Readonly<PlaceState> {
  /** The place as it is now, for code that runs after this render (a retry, a late answer). */
  now: () => PlaceState
  setPanel: (panel: FeldPanel) => void
  setDraft: (change: Partial<PlaceDraft>) => void
  /** Folds a delivery in: gets the place as it is by then. */
  update: (change: (place: PlaceState) => PlaceState) => void
  send: Send
  retry: () => void
  clearReceipt: () => void
}

/** A report that is out or that failed, for the list. */
export interface UnsentReport {
  incidentId: string
  address: string
  delivery: Extract<DeliveryState, { status: 'pending' | 'failed' }>
  retry: () => void
}

const EMPTY_DRAFT: PlaceDraft = {
  note: null,
  message: '',
  askKind: 'material',
  askItem: '',
  askQuantity: 1,
  askNote: '',
}

const draftKey = (place: string) => `feld-place-draft:${place}`

/** The panel whose text is still open – the one a Schadenplatz opens with. */
function panelOf(draft: PlaceDraft): FeldPanel {
  if (draft.askItem || draft.askNote) return `request-${draft.askKind}`
  if (draft.message) return 'message'
  return draft.note === null ? 'none' : 'pickup'
}

function openPlace(key: string): PlaceState {
  const kept = readTabDraft(draftKey(key))
  const draft: PlaceDraft = kept
    ? {
        note: typeof kept.note === 'string' ? kept.note : null,
        message: draftText(kept.message),
        askKind: kept.askKind === 'personnel' ? 'personnel' : 'material',
        askItem: draftText(kept.askItem),
        askQuantity: typeof kept.askQuantity === 'number' ? kept.askQuantity : 1,
        askNote: draftText(kept.askNote),
      }
    : EMPTY_DRAFT
  return { delivery: IDLE, panel: panelOf(draft), draft, address: '' }
}

/**
 * What one person has under way at each of their Schadenplätze: the report's delivery with its
 * retry, the open panel and the typed text. Called by the `/feld` page, not by `FeldActions`: a
 * crew that goes back to the list while «Einsatz beendet» is still out must see there that it
 * failed, and find the text again. The text also survives a reload (`tab-draft.ts`).
 *
 *   const places = useFeldPlaces({ personnelId, token, onReported, onMessageSent })
 *   <FeldActions place={places.at(incidentId)} … />
 *   places.unsent          // what the list says
 *   places.leave(id)       // back to the list: a question without an answer closes
 */
export function useFeldPlaces({
  personnelId,
  token,
  onReported,
  onMessageSent,
}: {
  personnelId: string | undefined
  token: string | null
  onReported: (state: ApiFieldReportState) => void
  /** A Meldung or request is at the KP – reload, so «Angefordert» shows it. */
  onMessageSent: () => void
}) {
  // By person and Schadenplatz: the next person on this phone never sees the last one's.
  const [places, setPlaces] = useState<ReadonlyMap<string, PlaceState>>(new Map())
  const latest = useRef(places)
  const retries = useRef(new Map<string, () => void>())
  /** One counter for all places: `deliveryReducer` drops an answer that is not the newest try's. */
  const attempts = useRef(0)
  // A retry or a late answer meets the page as it is now: its token, its person, its handlers.
  const page = useRef({ token, personnelId, onReported, onMessageSent })
  page.current = { token, personnelId, onReported, onMessageSent }

  const update = useCallback((key: string, change: (place: PlaceState) => PlaceState) => {
    const before = latest.current.get(key) ?? openPlace(key)
    const after = change(before)
    if (after === before) return
    latest.current = new Map(latest.current).set(key, after)
    setPlaces(latest.current)
    if (after.draft !== before.draft) keepTabDraft(draftKey(key), panelOf(after.draft) === 'none' ? null : JSON.stringify(after.draft))
  }, [])

  const prefix = `${personnelId ?? ''}/`

  const at = useCallback((incidentId: string): FeldPlace => {
    const key = prefix + incidentId
    const dispatch = (event: DeliveryEvent) =>
      update(key, place => ({ ...place, delivery: deliveryReducer(place.delivery, event) }))
    const send: Send = async (which, label, address, action, onDelivered) => {
      // One report at a time per place: a second one would drop the first one's answer.
      if (latest.current.get(key)?.delivery.status === 'pending') return
      const attempt = ++attempts.current
      retries.current.set(key, () => void send(which, label, address, action, onDelivered))
      update(key, place => ({ ...place, address }))
      dispatch({ type: 'send', action: which, label, attempt })
      try {
        const state = await action(page.current.token ?? '')
        // The phone may belong to somebody else by now: their list is not this answer's.
        const stillTheirs = page.current.personnelId === personnelId
        if (state && stillTheirs) page.current.onReported(state)
        dispatch({ type: 'settled', ok: true, attempt })
        onDelivered?.()
        if (which === 'message' && stillTheirs) page.current.onMessageSent()
      } catch (err) {
        console.error('Field action failed:', err)
        dispatch({ type: 'settled', ok: false, attempt, archived: ApiError.archivedReason(err) !== undefined })
      }
    }
    return {
      ...(places.get(key) ?? openPlace(key)),
      now: () => latest.current.get(key) ?? openPlace(key),
      setPanel: panel => update(key, place => ({ ...place, panel })),
      setDraft: change => update(key, place => ({ ...place, draft: { ...place.draft, ...change } })),
      update: change => update(key, change),
      send,
      retry: () => retries.current.get(key)?.(),
      clearReceipt: () => dispatch({ type: 'clear' }),
    }
  }, [places, personnelId, prefix, update])

  const leave = useCallback(
    (incidentId: string) => update(prefix + incidentId, place => ({ ...place, panel: panelOf(place.draft) })),
    [prefix, update],
  )

  const unsent = useMemo(
    () =>
      [...places].flatMap(([key, { delivery, address }]): UnsentReport[] =>
        key.startsWith(prefix) && (delivery.status === 'pending' || delivery.status === 'failed')
          ? [{ incidentId: key.slice(prefix.length), address, delivery, retry: () => retries.current.get(key)?.() }]
          : [],
      ),
    [places, prefix],
  )

  return { at, leave, unsent }
}
