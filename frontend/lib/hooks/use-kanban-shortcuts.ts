"use client"

import { useEffect } from "react"
import { toast } from "sonner"
import { directionFromKey, type BoardDirection } from "@/lib/board-keyboard-nav"

import { translateOutsideReact } from "@/lib/i18n-messages"
import { openCommandPalette } from "@/lib/app-events"
import type { Operation } from "@/lib/contexts/operations-context"
import type { UseGPrefixNavigation } from "./use-g-prefix-navigation"
import { noteComposeHoldsKey } from "@/lib/note-compose"
import { isTypingTarget } from "@/lib/typing-target"

interface VehicleType {
  /** Number key the user presses to toggle this vehicle (e.g. "1"). */
  key: string
  id: string
  name: string
}

export interface KanbanShortcutsState {
  /** True when any modal/dialog/sheet is open — disables every shortcut. */
  modalOpen: boolean
  /** A viewer's board (a phone, lib/role-home.ts): no board key at all – they write or open
   *  a writing sheet («N» Neuer Einsatz, «T» Links & QR, digits, Delete). The role, not
   *  `isEditor`: a standby-led Ereignis keeps an editor's «N» (`canAddNew`). */
  readOnly: boolean
  /**
   * Currently-hovered operation. READING shortcuts target it — Enter and Space
   * open a detail, which costs nothing if the pointer was somewhere unintended.
   */
  hoveredOperationId: string | null
  /**
   * The card the operator CLICKED, which every mutating shortcut targets.
   *
   * The pointer wanders across the board while somebody reads it; a selected
   * card does not. Digits, Shift+digits, `<` / `>` and Delete used to fire at
   * whatever the pointer happened to rest on, so a mistyped key changed a card
   * nobody had chosen. With no selection they now do nothing at all.
   */
  selectedOperationId: string | null
  operations: Operation[]
  vehicleTypes: VehicleType[]
  /** g-prefix hook output; we forward keys to its state machine. */
  gPrefix: UseGPrefixNavigation
}

export interface KanbanShortcutsActions {
  /** Toggle a vehicle assignment on the selected operation. Toasts — see the
   *  board's own handler; nothing a single keystroke changes stays silent. */
  onToggleVehicle: (vehicle: VehicleType, operationId: string, isAssigned: boolean) => void
  /** Apply an arbitrary update to the selected operation. */
  onUpdateOperation: (operationId: string, updates: Partial<Operation>) => void
  /** Move the selected operation one column right (status forward). */
  onMoveRight: (operationId: string) => void
  /** Move the selection one card in `direction`. */
  onMoveSelection: (direction: BoardDirection) => void
  /** Move the selected operation one column left (status backward). */
  onMoveLeft: (operationId: string) => void
  /** Toggle zu_fuss flag on the selected operation. */
  onToggleZuFuss: (operationId: string) => void
  /** Refresh all operations (toast-wrapped). */
  /** Resolves false when the reload failed – then no «Aktualisiert». */
  onRefresh: () => Promise<boolean>
  /** Open the detail modal for the hovered operation (a read, so hover is fine). */
  onOpenDetail: (operation: Operation) => void
  /** Stage an operation for delete confirmation. */
  onRequestDelete: (operation: Operation) => void
  /** Open the new-emergency modal. */
  onOpenNewEmergency: () => void
  /** Focus the global incident search input. */
  onFocusSearch: () => void
  /** Open + focus the personnel sidebar. */
  onFocusPersonnel: () => void
  /** Open + focus the material sidebar. */
  onFocusMaterial: () => void
  /** Toggle the vehicle status footer sheet. */
  onToggleVehicleFooter: () => void
  /** Toggle the Aufträge (routes) footer sheet. */
  onToggleAuftraege: () => void
  /** Toggle the personnel (left) sidebar visibility. */
  onToggleLeftSidebar: () => void
  /** Toggle the material (right) sidebar visibility. */
  onToggleRightSidebar: () => void
  /** Toggle the side panel collapsed/detail. */
  onToggleSidePanel: () => void
  /** Switch side panel to Detail view. No key binds to it — `d` used to, and
   *  now opens the Drucken-Sheet; it is reachable from the command palette
   *  only, which is why that entry advertises no shortcut. */
  onSidePanelDetail: () => void
  /** Opens/closes the one Drucken-Sheet (Thermodruck, Status drucken, Export). */
  onTogglePrint: () => void
  /** Opens/closes the Links & QR sheet (Check-In, Feld, Alarm, Anzeige). */
  onToggleLinks: () => void
  /** Opens/closes the Schadenplatz-Rapporte backlog sheet. */
  onToggleRapporte: () => void
  /** Opens/closes the Verlauf (idea R8). */
  onToggleJournal: () => void
  /** `E` («Eintrag schreiben», KP Front's key) — a new journal line: the journal
   *  opens with the caret in it, linked to the selected card when there is one.
   *  Editors only; absent for a viewer. */
  onWriteJournal?: () => void
  /** Opens/closes the Kennzahlen dialog. */
  onToggleFigures: () => void
  /** Switch side panel to Map view (no-op if collapsed). */
  onSidePanelMap: () => void
  /** Toggle the notification sidebar. */
  onToggleNotifications: () => void
}

/**
 * Elements for which Enter (or Space) is already the activation key. A
 * page-level Enter shortcut must stand down for these, or focusing a button
 * and pressing Enter does nothing.
 */
const ACTIVATABLE_SELECTOR = [
  "a[href]",
  "button",
  "summary",
  '[role="button"]',
  '[role="link"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="tab"]',
  '[role="switch"]',
  '[role="checkbox"]',
  '[role="radio"]',
].join(", ")

/** True when Enter on this target already means "activate me". */
export function isActivationTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return !!target.closest(ACTIVATABLE_SELECTOR)
}

/**
 * True while a Radix dropdown/context menu is open. An open menu owns the
 * keyboard — it has its own typeahead, arrows and Enter — so a page shortcut
 * firing underneath makes one keystroke do two things.
 */
export function isMenuOpen(): boolean {
  return !!document.querySelector('[role="menu"][data-state="open"]')
}

/**
 * `isMenuOpen` plus dialogs. For surfaces whose overlays are all modal; the
 * board deliberately does NOT use this, because its footer sheets are
 * non-modal dialogs whose own toggle key must stay live (see `modalOpen`).
 */
export function isOverlayOpen(): boolean {
  return (
    isMenuOpen() ||
    !!document.querySelector(
      '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]',
    )
  )
}

// Matched by physical key position (e.Code), so Shift+1/2/3 works on every
// layout — on Swiss/German keyboards Shift+1 yields "+", not "!", so matching
// the printed character (e.key) would silently fail. e.code is layout-agnostic.
const SHIFT_PRIORITY_BY_CODE: Record<string, Operation["priority"]> = {
  Digit1: "low",
  Digit2: "medium",
  Digit3: "high",
}

// US-layout fallback (kept so the shifted symbols still work if e.code is
// ever unavailable, e.g. synthetic events in tests).
const SHIFT_PRIORITY_KEYS: Record<string, Operation["priority"]> = {
  "1": "low",
  "!": "low",
  "2": "medium",
  "@": "medium",
  "3": "high",
  "#": "high",
}

/** The three panel keys sit behind AltGr (Windows: Ctrl+Alt) or Option on a Swiss keyboard. */
const PANEL_CHARACTERS = new Set(["[", "]", "\\"])

/**
 * True for a key held with Ctrl, Cmd or Alt: that is the browser's or the system's (Ctrl+0 resets
 * the zoom, Ctrl+Backspace deletes a word), never a board key. Shift alone stays ours – Shift+1–3
 * set the priority.
 */
export function isBrowserCombo(e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey">): boolean {
  if (e.altKey && !e.metaKey && PANEL_CHARACTERS.has(e.key)) return false
  return e.ctrlKey || e.metaKey || e.altKey
}

/**
 * Wires every keyboard shortcut on the main kanban page. Each shortcut
 * dispatches into a named callback in `actions` rather than mutating
 * state directly — that makes the hook unit-testable without mounting
 * the entire dashboard.
 *
 * The full key map is rendered by the command palette (Cmd/Ctrl+K or `?`,
 * `components/ui/command-palette.tsx`) — keep its hints in sync.
 *
 * Two targets, deliberately: a key that only SHOWS something follows the
 * pointer (`hoveredOperationId`), a key that CHANGES something follows the
 * click (`selectedOperationId`). See the state doc above.
 */
export function useKanbanShortcuts(
  state: KanbanShortcutsState,
  actions: KanbanShortcutsActions,
): void {
  const {
    modalOpen,
    readOnly,
    hoveredOperationId,
    selectedOperationId,
    operations,
    vehicleTypes,
    gPrefix,
  } = state

  useEffect(() => {
    const handleKeyPress = (e: KeyboardEvent) => {
      // A Notiz is being written: no key is the board's, from the `E` that asked for the list.
      if (noteComposeHoldsKey(e)) return
      // Esc: cancel g-prefix first, then optionally blur input.
      if (e.key === "Escape") {
        if (gPrefix.cancel()) return
        if (
          e.target instanceof HTMLInputElement ||
          e.target instanceof HTMLTextAreaElement
        ) {
          ;(e.target as HTMLElement).blur()
          return
        }
      }

      if (readOnly) return
      if (isTypingTarget(e.target)) return
      if (modalOpen) return
      // An open menu (UserMenu, a card's context menu) is not covered by
      // `modalOpen` — it is unmanaged Radix state — and it owns the keyboard
      // while it is up.
      if (isMenuOpen()) return
      if (isBrowserCombo(e)) return

      // g-prefix navigation owns its own state machine.
      if (gPrefix.handleKey(e)) return

      // Open the command palette (? = Shift+/), the single home for shortcuts.
      if (e.key === "?") {
        e.preventDefault()
        openCommandPalette()
        return
      }

      // Arrows move the SELECTION between cards — the keyboard's way into the
      // board. Everything below acts on `selectedOperationId`, which until now
      // only a click or a drop could set, so the whole shortcut set was gated
      // behind one mouse action. Order and skipping come from the rendered DOM
      // (lib/board-keyboard-nav.ts), so a folded column or an active filter
      // behaves the way it looks.
      //
      // A BARE arrow only. `defaultPrevented` leaves an arrow that a widget
      // below already used (the side panel's tabs are nonmodal, so they are not
      // covered by `modalOpen`) with that widget.
      const direction: BoardDirection | null = directionFromKey(e.key)
      if (direction && !e.defaultPrevented && !e.shiftKey) {
        e.preventDefault()
        actions.onMoveSelection(direction)
        return
      }

      // Zu Fuss on the SELECTED op — mutating, so never on hover alone.
      if (e.key === "0" && selectedOperationId && !e.shiftKey) {
        e.preventDefault()
        actions.onToggleZuFuss(selectedOperationId)
        return
      }

      // Vehicle quick-assign (1..N)
      const vehicleShortcut = vehicleTypes.find((vt) => vt.key === e.key)
      if (vehicleShortcut && selectedOperationId) {
        const operation = operations.find((op) => op.id === selectedOperationId)
        if (operation) {
          const isAssigned = operation.vehicles.some((v) => v.vehicleId === vehicleShortcut.id)
          actions.onToggleVehicle(vehicleShortcut, selectedOperationId, isAssigned)
        }
        return
      }

      // Priority (Shift + 1/2/3) — match physical key first (layout-agnostic),
      // fall back to the printed character for US layout / synthetic events.
      if (e.shiftKey && selectedOperationId) {
        const priority = SHIFT_PRIORITY_BY_CODE[e.code] ?? SHIFT_PRIORITY_KEYS[e.key]
        if (priority) {
          e.preventDefault()
          actions.onUpdateOperation(selectedOperationId, { priority })
          return
        }
      }

      // Status forward/backward
      if (e.key === ">" || e.key === ".") {
        e.preventDefault()
        if (selectedOperationId) actions.onMoveRight(selectedOperationId)
        return
      }
      if (e.key === "<" || e.key === ",") {
        e.preventDefault()
        if (selectedOperationId) actions.onMoveLeft(selectedOperationId)
        return
      }

      // Search
      if (
        e.key === "/" ||
        e.key === "s" ||
        e.key === "S"
      ) {
        e.preventDefault()
        actions.onFocusSearch()
        return
      }
      if (e.key === "p" || e.key === "P") {
        e.preventDefault()
        actions.onFocusPersonnel()
        return
      }
      if (e.key === "m" || e.key === "M") {
        e.preventDefault()
        actions.onFocusMaterial()
        return
      }

      // Sheets / modals
      if (e.key === "f" || e.key === "F") {
        e.preventDefault()
        actions.onToggleVehicleFooter()
        return
      }
      if (e.key === "n" || e.key === "N") {
        e.preventDefault()
        actions.onOpenNewEmergency()
        return
      }
      if (e.key === "a" || e.key === "A") {
        e.preventDefault()
        actions.onToggleAuftraege()
        return
      }
      if (e.key === "d" || e.key === "D") {
        e.preventDefault()
        actions.onTogglePrint()
        return
      }
      // «Teilen» — the Links & QR sheet, everything the board hands out.
      if (e.key === "t" || e.key === "T") {
        e.preventDefault()
        actions.onToggleLinks()
        return
      }
      // «Offene Rapporte» — the Schadenplatz-Rapporte backlog. `o` because `r`
      // is refresh; letter-matched like its siblings (a letter key prints the
      // same character on QWERTZ and QWERTY, so e.key is safe here — only the
      // Shift+digit bindings above need e.code).
      if (e.key === "o" || e.key === "O") {
        e.preventDefault()
        actions.onToggleRapporte()
        return
      }
      // «Zahlen» — the Kennzahlen sheet. `k` is the map, `a` Aufträge.
      if (e.key === "z" || e.key === "Z") {
        e.preventDefault()
        actions.onToggleFigures()
        return
      }

      // `E` — «Eintrag schreiben»: the Verlauf opens with the caret in
      // its line. The same key as in KP Front, so the habit carries over. It
      // used to open the card detail, which Enter and Space do now.
      if (e.key === "e" || e.key === "E") {
        if (actions.onWriteJournal) {
          e.preventDefault()
          actions.onWriteJournal()
        }
        return
      }
      // «Journal» — the Verlauf. `j` was free; letter-matched like `o`.
      if (e.key === "j" || e.key === "J") {
        e.preventDefault()
        actions.onToggleJournal()
        return
      }

      // Sidebars
      if (e.key === "[" || e.key === "q" || e.key === "Q") {
        e.preventDefault()
        actions.onToggleLeftSidebar()
        return
      }
      if (e.key === "]" || e.key === "w" || e.key === "W") {
        e.preventDefault()
        actions.onToggleRightSidebar()
        return
      }
      if (e.key === "\\" || e.key === "i" || e.key === "I") {
        e.preventDefault()
        actions.onToggleSidePanel()
        return
      }
      // `d` used to be «Seitenpanel auf Detail schalten», gated on the panel
      // already being open — and the panel has only had `detail` and `collapsed`
      // since the map mode was dropped, so the guard meant it only ever fired
      // when the mode was already `detail`. A key that could not change anything.
      // It now opens the Drucken-Sheet; the palette entry for the panel stays,
      // where clicking it from a collapsed panel does still do something.
      //
      // `k` carried the same leftover gate: it once switched the panel into a
      // map mode, so it required an open panel. It navigates to /map now, which
      // is nothing to do with the panel — with the panel folded the key did
      // nothing at all, silently, while the palette advertised it. Ungated.
      if (e.key === "k" || e.key === "K") {
        e.preventDefault()
        actions.onSidePanelMap()
        return
      }
      if (e.key === "b" || e.key === "B") {
        e.preventDefault()
        actions.onToggleNotifications()
        return
      }

      // Detail modal: Enter or Space. Both are the activation keys of whatever
      // has focus — taking them unconditionally killed every focused button and
      // link on the board, because on a dense board the pointer rests over a
      // card nearly all the time. They only open the hovered card when nothing
      // that they already mean something to has focus.
      if ((e.key === "Enter" || e.key === " ") && !isActivationTarget(e.target)) {
        // Hover first — the pointer is the more specific intent when it is on a
        // card — then the selection, which is where a keyboard-only operator
        // is. (Enter on the focused card is handled by the card itself, which
        // stops propagation; this is the no-hover fallback.)
        const targetId = hoveredOperationId ?? selectedOperationId
        if (targetId) {
          const operation = operations.find((op) => op.id === targetId)
          if (operation) {
            e.preventDefault()
            actions.onOpenDetail(operation)
          }
        }
        return
      }

      // Refresh
      if (e.key === "r" || e.key === "R" || e.key === "F5") {
        e.preventDefault()
        const toastId = toast.loading(translateOutsideReact("kanban.shortcuts.refreshing"))
        actions
          .onRefresh()
          .then((ok) => {
            if (ok) toast.success(translateOutsideReact("kanban.shortcuts.refreshed"), { id: toastId, duration: 1500 })
            else toast.error(translateOutsideReact("kanban.shortcuts.refreshFailed"), { id: toastId })
          })
          .catch(() => {
            toast.error(translateOutsideReact("kanban.shortcuts.refreshFailed"), { id: toastId })
          })
        return
      }

      // Delete with confirmation — on the SELECTED card. The most destructive
      // key on the board was the one most easily aimed by accident.
      if (e.key === "Delete" || e.key === "Backspace") {
        if (selectedOperationId) {
          const operation = operations.find((op) => op.id === selectedOperationId)
          if (operation) {
            e.preventDefault()
            actions.onRequestDelete(operation)
          }
        }
      }
    }

    window.addEventListener("keydown", handleKeyPress)
    return () => window.removeEventListener("keydown", handleKeyPress)
  }, [
    modalOpen,
    readOnly,
    hoveredOperationId,
    selectedOperationId,
    operations,
    vehicleTypes,
    gPrefix,
    actions,
  ])
}
