'use client'

/**
 * Everything that opens over a first screen and is not on it, each in a chunk of its own
 * (`lib/lazy-surface.tsx`). Mounted closed, a surface is fetched once the first screen stands;
 * `closed` says when that wait is right – a deep link that opens one gets it at once – and `close`
 * lets the operator dismiss one that opened before its code is there. Import these, never the
 * component's own module: one static import from a page or the shell puts the code back in front
 * of the first paint.
 *
 * Not in here, on purpose: whatever listens for live events (the bell's rail, the toasts, the
 * pickup prompt). An event that arrives before its chunk would be lost.
 */

import { lazySurface, severalDialogs, type AskedDialog } from '@/lib/lazy-surface'
import { closeNoteCompose } from '@/lib/note-compose'

/** ⌘K (app-shell.tsx). Opened from elsewhere by `openCommandPalette()` (lib/app-events.ts). */
export const CommandPalette = lazySurface(
  () => import('@/components/ui/command-palette').then((m) => m.CommandPalette),
  { closed: (props) => !props.open, close: (props) => props.onOpenChange(false) },
)

/** The root layout's questions and the Alarmeingang, on every page. Mounted by `AppPromptsHost`. */
export const AppPrompts = lazySurface<{ asked: AskedDialog[] }>(
  () => import('@/components/app-prompts').then((m) => m.AppPrompts),
  severalDialogs((props) => props.asked),
)

/** The board's own dialogs and footer sheets. */
export const BoardDialogs = lazySurface(
  () => import('@/components/board/board-dialogs').then((m) => m.BoardDialogs),
  severalDialogs((props) => [
    [props.closedStopGuard.prompt, props.closedStopGuard.dismiss],
    [props.newEmergencyModalOpen, () => { props.setNewEmergencyModalOpen(false); props.setNewEmergencyGroupId(null) }],
    [props.stopPickerGroupId, () => props.setStopPickerGroupId(null)],
    [props.routenEditorGroupId, () => { props.setRoutenEditorGroupId(null); props.setRoutenEditorFocusIncidentId(null) }],
    [props.rekoAssignDialogOpen, () => props.setRekoAssignDialogOpen(false)],
    [props.rekoPickerOpen, () => props.setRekoPickerOpen(false)],
    [props.attendanceOpen, () => props.setAttendanceOpen(false)],
    [props.diveraMessageText !== null, () => props.setDiveraMessageText(null)],
    [props.detailModalOpen, () => props.setDetailModalOpen(false)],
    [props.activeFooterSheet, () => props.setActiveFooterSheet(null)],
  ]),
)

/** The Auftrags-Editor and the stop picker, both with a map: MapLibre is the biggest chunk of the
 *  app, and most shifts never open either. */
export const RoutenEditorModal = lazySurface(
  () => import('@/components/kanban/routen-editor-modal').then((m) => m.RoutenEditorModal),
  { closed: (props) => !props.open, close: (props) => props.onOpenChange(false) },
)
export const IncidentPickerDialog = lazySurface(
  () => import('@/components/kanban/incident-picker-dialog').then((m) => m.IncidentPickerDialog),
  { closed: (props) => !props.open, close: (props) => props.onOpenChange(false) },
)

/** The dialogs an Einsatz opens over the board and the Lagekarte (`useIncidentDialogs`). */
export const IncidentDialogs = lazySurface(
  () => import('@/components/kanban/incident-dialogs').then((m) => m.IncidentDialogs),
  severalDialogs((props) => props.dialogs.asked),
)

/** The Einsatz detail: the board's side panel, the Lagekarte's modal, the phone's sheet. */
export const OperationDetailContent = lazySurface(
  () => import('@/components/kanban/operation-detail-content').then((m) => m.OperationDetailContent),
  { controls: (props) => props.headerActions },
)
export const OperationDetailModal = lazySurface(
  () => import('@/components/kanban/operation-detail-modal').then((m) => m.OperationDetailModal),
  { closed: (props) => !props.open, close: (props) => props.onOpenChange(false) },
)
export const MobileIncidentDetailSheet = lazySurface(
  () => import('@/components/mobile/mobile-incident-detail-sheet').then((m) => m.MobileIncidentDetailSheet),
  { closed: (props) => !props.open, close: (props) => props.onOpenChange(false) },
)

/** The phone nav's sheets (Personal, Mehr → Schnellzugriff). A desktop never fetches them. */
export const PhoneQuickSheets = lazySurface(
  () => import('@/components/mobile/phone-quick-sheets').then((m) => m.PhoneQuickSheets),
  { closed: (props) => props.open === null, close: (props) => props.onOpenChange(null) },
)

/** The wall displays' read-only Einsatz detail. */
export const IncidentDetailModal = lazySurface(
  () => import('@/components/display/incident-detail-modal').then((m) => m.IncidentDetailModal),
  { closed: (props) => !props.open, close: (props) => props.onOpenChange(false) },
)

/** Instead of any page, for an account that no administrator allowed yet (`ProtectedRoute`). */
export const AccountPending = lazySurface(
  () => import('@/components/auth/account-pending').then((m) => m.AccountPending),
)

/** /feld and /reko: the card of an Ereignis whose phones have ended. */
export const FieldAccessEnded = lazySurface(
  () => import('@/components/link-page/field-access-ended').then((m) => m.FieldAccessEnded),
)

/** /feld: «＋ Neuer Schadenplatz» and its correction. */
export const FeldMeldenSheet = lazySurface(
  () => import('@/components/feld/feld-melden-sheet').then((m) => m.FeldMeldenSheet),
  { closed: (props) => !props.open, close: (props) => props.onOpenChange(false) },
)

/** The address search of the station setup's dialog. */
export const LocationInput = lazySurface(() => import('@/components/location/location-input').then((m) => m.LocationInput))

/** The Lagekarte's map, MapLibre again: the page loads it, and the links to the page ask for it on
 *  hover. */
export const loadMapView = () => import('@/components/map/map-view')
export const prefetchMapView = () => {
  loadMapView().catch(() => { /* the page asks again */ })
}

/** The one small list that writes a Notiz, mounted by `NoteHost`. Its chunk comes once the first
 *  screen stands; a key `E` before that gets the loading window, which holds the keyboard. */
export const NoteComposer = lazySurface(
  () => import('@/components/notes/note-composer').then((m) => m.NoteComposer),
  { closed: ({ request }) => !request, close: closeNoteCompose },
)
