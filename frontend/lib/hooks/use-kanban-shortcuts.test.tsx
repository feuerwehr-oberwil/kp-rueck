import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { closeNoteCompose, isNoteComposing, openNoteCompose } from "@/lib/note-compose";
import { renderHook, cleanup } from "@testing-library/react";

import type { Operation } from "@/lib/contexts/operations-context";

const toastLoading = vi.fn();
const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    loading: (...args: unknown[]) => {
      toastLoading(...args);
      return "toast-id";
    },
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args),
  },
}));

const openCommandPalette = vi.fn();
vi.mock("@/lib/app-events", () => ({
  openCommandPalette: () => openCommandPalette(),
}));

import {
  useKanbanShortcuts,
  type KanbanShortcutsActions,
  type KanbanShortcutsState,
} from "./use-kanban-shortcuts";
import type { UseGPrefixNavigation } from "./use-g-prefix-navigation";
import { assignedVehicle, makeOperation } from "@/test-utils/operation-fixtures"

const baseOp = (overrides: Partial<Operation> = {}): Operation =>
  makeOperation({
    id: "op-1",
    location: "Bahnhof",
    dispatchTime: new Date(),
    priority: "low",
    coordinates: [47.5, 7.5],
    ...overrides,
  });

const press = (key: string, init: KeyboardEventInit = {}) => {
  const evt = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  window.dispatchEvent(evt);
  return evt;
};

const makeGPrefix = (
  overrides: Partial<UseGPrefixNavigation> = {},
): UseGPrefixNavigation => ({
  isActive: false,
  handleKey: vi.fn(() => false),
  cancel: vi.fn(() => false),
  ...overrides,
});

let actions: KanbanShortcutsActions;

beforeEach(() => {
  toastLoading.mockReset();
  toastSuccess.mockReset();
  toastError.mockReset();
  openCommandPalette.mockReset();
  actions = {
    onToggleVehicle: vi.fn(),
    onUpdateOperation: vi.fn(),
    onMoveRight: vi.fn(),
    onMoveLeft: vi.fn(),
    onMoveSelection: vi.fn(),
    onToggleZuFuss: vi.fn(),
    onRefresh: vi.fn().mockResolvedValue(true),
    onOpenDetail: vi.fn(),
    onRequestDelete: vi.fn(),
    onOpenNewEmergency: vi.fn(),
    onFocusSearch: vi.fn(),
    onFocusPersonnel: vi.fn(),
    onFocusMaterial: vi.fn(),
    onToggleVehicleFooter: vi.fn(),
    onToggleAuftraege: vi.fn(),
    onToggleFigures: vi.fn(),
    onToggleLeftSidebar: vi.fn(),
    onToggleRightSidebar: vi.fn(),
    onToggleSidePanel: vi.fn(),
    onSidePanelDetail: vi.fn(),
    onTogglePrint: vi.fn(),
    onSidePanelMap: vi.fn(),
    onToggleNotifications: vi.fn(),
    onToggleJournal: vi.fn(),
  } as unknown as KanbanShortcutsActions;
});

afterEach(() => cleanup());

const baseState = (
  overrides: Partial<KanbanShortcutsState> = {},
): KanbanShortcutsState => ({
  modalOpen: false,
  readOnly: false,
  hoveredOperationId: null,
  selectedOperationId: null,
  operations: [],
  vehicleTypes: [],
  gPrefix: makeGPrefix(),
  ...overrides,
});

describe("useKanbanShortcuts", () => {
  // The board had no keyboard route to a card: `selectedOperationId` — which
  // every mutating shortcut acts on — could only be set by a click or a drop.
  describe("arrow keys move the selection", () => {
    it.each(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"] as const)(
      "%s asks for a move and swallows the key",
      (key) => {
        renderHook(() => useKanbanShortcuts(baseState(), actions));
        const evt = press(key);
        expect(actions.onMoveSelection).toHaveBeenCalledTimes(1);
        expect(evt.defaultPrevented).toBe(true);
      },
    );

    it("maps each arrow to its direction", () => {
      renderHook(() => useKanbanShortcuts(baseState(), actions));
      press("ArrowDown");
      expect(actions.onMoveSelection).toHaveBeenLastCalledWith("down");
      press("ArrowLeft");
      expect(actions.onMoveSelection).toHaveBeenLastCalledWith("left");
    });

    it("stays out of the way while a modal is open", () => {
      renderHook(() => useKanbanShortcuts(baseState({ modalOpen: true }), actions));
      press("ArrowDown");
      expect(actions.onMoveSelection).not.toHaveBeenCalled();
    });

    // Alt+← / Alt+→ are the browser's history. Taking those would be a worse
    // bug than the one the arrow branch exists to fix.
    it.each(["altKey", "ctrlKey", "metaKey", "shiftKey"] as const)(
      "leaves a %s-modified arrow alone",
      (modifier) => {
        renderHook(() => useKanbanShortcuts(baseState(), actions));
        const evt = press("ArrowLeft", { [modifier]: true });
        expect(actions.onMoveSelection).not.toHaveBeenCalled();
        expect(evt.defaultPrevented).toBe(false);
      },
    );

    // The side panel's tabs are nonmodal, so `modalOpen` does not cover them:
    // an arrow they already used must not also walk the board behind them.
    it("leaves an arrow a widget below already handled alone", () => {
      renderHook(() => useKanbanShortcuts(baseState(), actions));
      const evt = new KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
      });
      evt.preventDefault();
      window.dispatchEvent(evt);
      expect(actions.onMoveSelection).not.toHaveBeenCalled();
    });
  });

  // The detail key used to follow the pointer only, so a keyboard-only operator
  // could select a card and still have no way to open it.
  describe("opening the detail without a pointer", () => {
    it("falls back from hover to the selection", () => {
      const operations = [{ id: "op-1" }] as KanbanShortcutsState["operations"];
      renderHook(() =>
        useKanbanShortcuts(
          baseState({ selectedOperationId: "op-1", hoveredOperationId: null, operations }),
          actions,
        ),
      );
      press("Enter");
      expect(actions.onOpenDetail).toHaveBeenCalledWith(operations[0]);
    });

    it("still prefers the hovered card when there is one", () => {
      const operations = [{ id: "op-1" }, { id: "op-2" }] as KanbanShortcutsState["operations"];
      renderHook(() =>
        useKanbanShortcuts(
          baseState({ selectedOperationId: "op-1", hoveredOperationId: "op-2", operations }),
          actions,
        ),
      );
      press("Enter");
      expect(actions.onOpenDetail).toHaveBeenCalledWith(operations[1]);
    });
  });

  describe("guards", () => {
    it("skips all shortcuts when modalOpen=true", () => {
      renderHook(() => useKanbanShortcuts(baseState({ modalOpen: true }), actions));
      press("n");
      expect(actions.onOpenNewEmergency).not.toHaveBeenCalled();
    });

    it("skips shortcuts when typing in an input (except Esc/blur)", () => {
      renderHook(() => useKanbanShortcuts(baseState(), actions));
      const input = document.createElement("input");
      document.body.appendChild(input);
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true }));
      expect(actions.onOpenNewEmergency).not.toHaveBeenCalled();
      document.body.removeChild(input);
    });

    it("Esc on an input blurs it when no g-prefix is armed", () => {
      const gPrefix = makeGPrefix({ cancel: vi.fn(() => false) });
      renderHook(() => useKanbanShortcuts(baseState({ gPrefix }), actions));
      const input = document.createElement("input");
      document.body.appendChild(input);
      input.focus();
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
      expect(document.activeElement).not.toBe(input);
      document.body.removeChild(input);
    });

    it("stands down while a dropdown menu is open", () => {
      // Menus are unmanaged Radix state, so `modalOpen` cannot see them — but
      // an open one owns the keyboard (typeahead, arrows, Enter).
      renderHook(() => useKanbanShortcuts(baseState(), actions));
      const menu = document.createElement("div");
      menu.setAttribute("role", "menu");
      menu.setAttribute("data-state", "open");
      document.body.appendChild(menu);

      press("n");
      expect(actions.onOpenNewEmergency).not.toHaveBeenCalled();

      menu.remove();
      press("n");
      expect(actions.onOpenNewEmergency).toHaveBeenCalledTimes(1);
    });

    it("forwards keys to gPrefix.handleKey and short-circuits when consumed", () => {
      const handleKey = vi.fn(() => true);
      const gPrefix = makeGPrefix({ handleKey });
      renderHook(() => useKanbanShortcuts(baseState({ gPrefix }), actions));
      press("g");
      expect(handleKey).toHaveBeenCalled();
      expect(actions.onOpenNewEmergency).not.toHaveBeenCalled();
    });
  });

  describe("operation-targeted shortcuts", () => {
    // Two targets on purpose: a key that SHOWS something follows the pointer,
    // a key that CHANGES something follows the click. See the hook's own note.
    it("'0' toggles zu_fuss on the selected op", () => {
      renderHook(() =>
        useKanbanShortcuts(
          baseState({ selectedOperationId: "op-1", operations: [baseOp()] }),
          actions,
        ),
      );
      press("0");
      expect(actions.onToggleZuFuss).toHaveBeenCalledWith("op-1");
    });

    it("mutating keys do nothing on a merely hovered card", () => {
      const vehicleTypes = [{ key: "1", id: "v1", name: "TLF" }];
      renderHook(() =>
        useKanbanShortcuts(
          baseState({ hoveredOperationId: "op-1", operations: [baseOp()], vehicleTypes }),
          actions,
        ),
      );
      press("0");
      press("1");
      press("1", { shiftKey: true });
      press(">");
      press("<");
      press("Delete");
      expect(actions.onToggleZuFuss).not.toHaveBeenCalled();
      expect(actions.onToggleVehicle).not.toHaveBeenCalled();
      expect(actions.onUpdateOperation).not.toHaveBeenCalled();
      expect(actions.onMoveRight).not.toHaveBeenCalled();
      expect(actions.onMoveLeft).not.toHaveBeenCalled();
      expect(actions.onRequestDelete).not.toHaveBeenCalled();
    });

    // Key E asks for the Notiz list, whose chunk may not be in yet: the 2 that follows is the
    // second key of a Notiz, never a vehicle on the selected card.
    it("E then a number key: the board takes no key while a Notiz is being written", () => {
      const vehicleTypes = [{ key: "2", id: "v2", name: "TLF" }];
      actions.onWriteJournal = () => openNoteCompose("op-1", "card");
      renderHook(() =>
        useKanbanShortcuts(
          baseState({ selectedOperationId: "op-1", operations: [baseOp({ vehicles: [] })], vehicleTypes }),
          actions,
        ),
      );
      press("e");
      expect(isNoteComposing()).toBe(true);
      press("2");
      press("ArrowDown");
      press("Delete");
      expect(actions.onToggleVehicle).not.toHaveBeenCalled();
      expect(actions.onMoveSelection).not.toHaveBeenCalled();
      expect(actions.onRequestDelete).not.toHaveBeenCalled();

      closeNoteCompose();
      press("2");
      expect(actions.onToggleVehicle).toHaveBeenCalledTimes(1);
    });

    it("E outside a field brings the open Notiz list to the front and types nothing; E in its line is a letter", () => {
      const line = document.createElement("input");
      line.setAttribute("data-note-line", "");
      line.value = "Pumpe läuft noch";
      document.body.append(line);
      renderHook(() => useKanbanShortcuts(baseState({ selectedOperationId: "op-1" }), actions));
      openNoteCompose("op-1", "card");

      const outside = press("e");
      expect(outside.defaultPrevented).toBe(true);
      expect(line).toHaveFocus();
      expect(line.value).toBe("Pumpe läuft noch");

      const inside = new KeyboardEvent("keydown", { key: "e", bubbles: true, cancelable: true });
      line.dispatchEvent(inside);
      expect(inside.defaultPrevented).toBe(false);

      closeNoteCompose();
      line.remove();
    });

    it("vehicle number key toggles assignment via onToggleVehicle", () => {
      const vehicleTypes = [{ key: "1", id: "v1", name: "TLF" }];
      renderHook(() =>
        useKanbanShortcuts(
          baseState({
            selectedOperationId: "op-1",
            operations: [baseOp({ vehicles: [] })],
            vehicleTypes,
          }),
          actions,
        ),
      );
      press("1");
      expect(actions.onToggleVehicle).toHaveBeenCalledWith(
        vehicleTypes[0],
        "op-1",
        false,
      );
    });

    it("vehicle number key reports already-assigned=true when vehicle is in the op", () => {
      const vehicleTypes = [{ key: "2", id: "v2", name: "Pio" }];
      renderHook(() =>
        useKanbanShortcuts(
          baseState({
            selectedOperationId: "op-1",
            operations: [baseOp({ vehicles: [assignedVehicle("Pio", { vehicleId: "v2" })] })],
            vehicleTypes,
          }),
          actions,
        ),
      );
      press("2");
      expect(actions.onToggleVehicle).toHaveBeenCalledWith(
        vehicleTypes[0],
        "op-1",
        true,
      );
    });

    it("Shift+1/2/3 sets priority", () => {
      renderHook(() =>
        useKanbanShortcuts(
          baseState({ selectedOperationId: "op-1", operations: [baseOp()] }),
          actions,
        ),
      );
      press("1", { shiftKey: true });
      press("2", { shiftKey: true });
      press("3", { shiftKey: true });
      expect(actions.onUpdateOperation).toHaveBeenNthCalledWith(1, "op-1", {
        priority: "low",
      });
      expect(actions.onUpdateOperation).toHaveBeenNthCalledWith(2, "op-1", {
        priority: "medium",
      });
      expect(actions.onUpdateOperation).toHaveBeenNthCalledWith(3, "op-1", {
        priority: "high",
      });
    });

    it("Shift+1/2/3 sets priority on Swiss/German layout (shifted char differs, e.code matches)", () => {
      renderHook(() =>
        useKanbanShortcuts(
          baseState({ selectedOperationId: "op-1", operations: [baseOp()] }),
          actions,
        ),
      );
      // Swiss German: Shift+1/2/3 print "+ " * — not ! @ #. e.code stays Digit1/2/3.
      press("+", { shiftKey: true, code: "Digit1" });
      press('"', { shiftKey: true, code: "Digit2" });
      press("*", { shiftKey: true, code: "Digit3" });
      expect(actions.onUpdateOperation).toHaveBeenNthCalledWith(1, "op-1", {
        priority: "low",
      });
      expect(actions.onUpdateOperation).toHaveBeenNthCalledWith(2, "op-1", {
        priority: "medium",
      });
      expect(actions.onUpdateOperation).toHaveBeenNthCalledWith(3, "op-1", {
        priority: "high",
      });
    });

    it("'>' and '<' move the selected op forward / back", () => {
      renderHook(() =>
        useKanbanShortcuts(
          baseState({ selectedOperationId: "op-1", operations: [baseOp()] }),
          actions,
        ),
      );
      press(">");
      press("<");
      expect(actions.onMoveRight).toHaveBeenCalledWith("op-1");
      expect(actions.onMoveLeft).toHaveBeenCalledWith("op-1");
    });

    it("Space opens the detail modal for the hovered op", () => {
      const op = baseOp();
      renderHook(() =>
        useKanbanShortcuts(
          baseState({ hoveredOperationId: op.id, operations: [op] }),
          actions,
        ),
      );
      press(" ");
      expect(actions.onOpenDetail).toHaveBeenCalledWith(op);
    });

    it("'e' writes a journal entry (KP Front's key) and opens no detail", () => {
      const op = baseOp();
      const onWriteJournal = vi.fn();
      renderHook(() =>
        useKanbanShortcuts(
          baseState({ hoveredOperationId: op.id, operations: [op] }),
          { ...actions, onWriteJournal },
        ),
      );
      press("e");
      expect(onWriteJournal).toHaveBeenCalledTimes(1);
      expect(actions.onOpenDetail).not.toHaveBeenCalled();
    });

    it("Enter opens the hovered op only when nothing activatable has focus", () => {
      const op = baseOp();
      renderHook(() =>
        useKanbanShortcuts(
          baseState({ hoveredOperationId: op.id, operations: [op] }),
          actions,
        ),
      );

      // A focused button owns Enter — the board must not take it, or the whole
      // keyboard UI dies while the pointer merely rests over a card.
      const button = document.createElement("button");
      document.body.appendChild(button);
      const fromButton = new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      });
      button.dispatchEvent(fromButton);
      expect(actions.onOpenDetail).not.toHaveBeenCalled();
      expect(fromButton.defaultPrevented).toBe(false);
      button.remove();

      const bare = press("Enter");
      expect(actions.onOpenDetail).toHaveBeenCalledWith(op);
      expect(bare.defaultPrevented).toBe(true);
    });

    it("'Delete' stages the selected op for delete confirmation", () => {
      const op = baseOp();
      renderHook(() =>
        useKanbanShortcuts(
          baseState({ selectedOperationId: op.id, operations: [op] }),
          actions,
        ),
      );
      press("Delete");
      expect(actions.onRequestDelete).toHaveBeenCalledWith(op);
    });
  });

  describe("standalone shortcuts", () => {
    it("'n' opens the new-emergency modal", () => {
      renderHook(() => useKanbanShortcuts(baseState(), actions));
      press("n");
      expect(actions.onOpenNewEmergency).toHaveBeenCalled();
    });

    // A viewer's phone board (lib/role-home.ts): «N» and «T» would open writing sheets.
    it("does nothing on a viewer's read-only board", () => {
      renderHook(() => useKanbanShortcuts(baseState({ readOnly: true }), actions));
      press("n");
      expect(actions.onOpenNewEmergency).not.toHaveBeenCalled();
    });

    it("'/' focuses search", () => {
      renderHook(() => useKanbanShortcuts(baseState(), actions));
      press("/");
      expect(actions.onFocusSearch).toHaveBeenCalled();
    });

    it("'f' toggles the vehicle footer", () => {
      renderHook(() => useKanbanShortcuts(baseState(), actions));
      press("f");
      expect(actions.onToggleVehicleFooter).toHaveBeenCalled();
    });

    it("'a' toggles the Aufträge footer sheet", () => {
      renderHook(() => useKanbanShortcuts(baseState(), actions));
      press("a");
      expect(actions.onToggleAuftraege).toHaveBeenCalledTimes(1);
    });

    it("'j' toggles the Verlauf, but never while typing", () => {
      renderHook(() => useKanbanShortcuts(baseState(), actions));
      press("j");
      press("J");
      expect(actions.onToggleJournal).toHaveBeenCalledTimes(2);
      const input = document.createElement("input");
      document.body.appendChild(input);
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "j", bubbles: true, cancelable: true }));
      expect(actions.onToggleJournal).toHaveBeenCalledTimes(2);
      input.remove();
    });

    it("'z' toggles the Kennzahlen footer sheet", () => {
      renderHook(() => useKanbanShortcuts(baseState(), actions));
      press("z");
      expect(actions.onToggleFigures).toHaveBeenCalledTimes(1);
    });

    it("'[' / 'q' toggle the left sidebar", () => {
      renderHook(() => useKanbanShortcuts(baseState(), actions));
      press("[");
      press("q");
      expect(actions.onToggleLeftSidebar).toHaveBeenCalledTimes(2);
    });

    it("'b' toggles notifications", () => {
      renderHook(() => useKanbanShortcuts(baseState(), actions));
      press("b");
      expect(actions.onToggleNotifications).toHaveBeenCalled();
    });

    it("'?' opens the command palette", () => {
      renderHook(() => useKanbanShortcuts(baseState(), actions));
      press("?");
      expect(openCommandPalette).toHaveBeenCalledTimes(1);
    });

    it("'?' inside an input does not open the command palette", () => {
      renderHook(() => useKanbanShortcuts(baseState(), actions));
      const input = document.createElement("input");
      document.body.appendChild(input);
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "?", bubbles: true }),
      );
      expect(openCommandPalette).not.toHaveBeenCalled();
      document.body.removeChild(input);
    });
  });

  describe("modifier-aware keys", () => {
    it("leaves every browser combo alone, however much is selected", () => {
      const gPrefix = makeGPrefix();
      const operation = baseOp();
      const vehicleTypes = [{ id: "v-3", key: "3", name: "Mowa" }];
      renderHook(() =>
        useKanbanShortcuts(baseState({ gPrefix, vehicleTypes, selectedOperationId: "op-1", operations: [operation] }), actions),
      );
      const pressed = ["0", "3", ".", ",", "Backspace", "Delete", "g", "a", "Enter"].flatMap((key) =>
        [{ ctrlKey: true }, { metaKey: true }, { altKey: true }].map((held) => press(key, held)),
      );
      pressed.push(press("1", { ctrlKey: true, shiftKey: true, code: "Digit1" }), press("[", { ctrlKey: true }));

      expect(pressed.every((evt) => !evt.defaultPrevented)).toBe(true);
      expect(gPrefix.handleKey).not.toHaveBeenCalled();
      for (const action of Object.values(actions)) expect(action).not.toHaveBeenCalled();
    });

    it("still takes [ ] and \\ typed with AltGr (Ctrl+Alt) or Option on a Swiss keyboard", () => {
      renderHook(() => useKanbanShortcuts(baseState(), actions));
      press("[", { ctrlKey: true, altKey: true });
      press("]", { altKey: true });
      press("\\", { ctrlKey: true, altKey: true });
      expect(actions.onToggleLeftSidebar).toHaveBeenCalledTimes(1);
      expect(actions.onToggleRightSidebar).toHaveBeenCalledTimes(1);
      expect(actions.onToggleSidePanel).toHaveBeenCalledTimes(1);
    });

    it("ignores 'n' when Cmd/Ctrl held (lets the browser handle Cmd+N)", () => {
      renderHook(() => useKanbanShortcuts(baseState(), actions));
      press("n", { metaKey: true });
      expect(actions.onOpenNewEmergency).not.toHaveBeenCalled();
    });

    it("ignores 'r' when Cmd held but fires R on bare press", () => {
      renderHook(() => useKanbanShortcuts(baseState(), actions));
      press("r", { metaKey: true });
      expect(actions.onRefresh).not.toHaveBeenCalled();
      press("r");
      expect(actions.onRefresh).toHaveBeenCalledTimes(1);
    });
  });

  describe("side panel view switching", () => {
    it("'k' opens the Karte with the side panel COLLAPSED", () => {
      // The binding used to require an open side panel — a leftover from when
      // `k` switched the panel into a map mode. It navigates to /map now, which
      // has nothing to do with the panel, so a collapsed panel must not eat it.
      renderHook(() =>
        useKanbanShortcuts(baseState(), actions),
      );
      press("k");
      expect(actions.onSidePanelMap).toHaveBeenCalledTimes(1);
    });

    it("'k' opens the Karte with the side panel OPEN", () => {
      renderHook(() =>
        useKanbanShortcuts(baseState(), actions),
      );
      press("k");
      expect(actions.onSidePanelMap).toHaveBeenCalledTimes(1);
    });

    it("'k' stands down while typing or under an open menu", () => {
      renderHook(() =>
        useKanbanShortcuts(baseState(), actions),
      );

      const input = document.createElement("input");
      document.body.appendChild(input);
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "k", bubbles: true }));
      expect(actions.onSidePanelMap).not.toHaveBeenCalled();
      input.remove();

      const menu = document.createElement("div");
      menu.setAttribute("role", "menu");
      menu.setAttribute("data-state", "open");
      document.body.appendChild(menu);
      press("k");
      expect(actions.onSidePanelMap).not.toHaveBeenCalled();
      menu.remove();

      press("k");
      expect(actions.onSidePanelMap).toHaveBeenCalledTimes(1);
    });

    it("'k' stands down while a modal is open", () => {
      renderHook(() =>
        useKanbanShortcuts(baseState({ modalOpen: true }), actions),
      );
      press("k");
      expect(actions.onSidePanelMap).not.toHaveBeenCalled();
    });

    it("'d' prints — it no longer switches the panel view", () => {
      // The old binding fired only while the panel was already open, and the
      // panel's only other mode is `collapsed`, so it set `detail` on something
      // that was already `detail`. The key belongs to the Drucken-Sheet now, and
      // since the hook no longer knows about panel state at all, it cannot
      // depend on it: pressing twice must print twice.
      renderHook(() => useKanbanShortcuts(baseState(), actions));
      press("d");
      press("d");

      expect(actions.onSidePanelDetail).not.toHaveBeenCalled();
      expect(actions.onTogglePrint).toHaveBeenCalledTimes(2);
    });
  });

  describe("refresh flow", () => {
    it("'r' calls onRefresh and resolves to success toast", async () => {
      let resolveRefresh: (v: boolean) => void = () => {};
      (actions.onRefresh as ReturnType<typeof vi.fn>).mockReturnValue(
        new Promise((res) => {
          resolveRefresh = res;
        }),
      );
      renderHook(() => useKanbanShortcuts(baseState(), actions));
      press("r");
      expect(toastLoading).toHaveBeenCalledWith("Wird aktualisiert …");
      expect(actions.onRefresh).toHaveBeenCalled();
      await new Promise<void>((res) => {
        resolveRefresh(true);
        setTimeout(res, 0);
      });
      expect(toastSuccess).toHaveBeenCalled();
    });

    it("says «Aktualisierung fehlgeschlagen», not «Aktualisiert», when the reload failed", async () => {
      (actions.onRefresh as ReturnType<typeof vi.fn>).mockResolvedValue(false);
      renderHook(() => useKanbanShortcuts(baseState(), actions));
      press("r");
      await new Promise<void>((res) => setTimeout(res, 0));
      expect(toastSuccess).not.toHaveBeenCalled();
      expect(toastError).toHaveBeenCalledWith("Aktualisierung fehlgeschlagen", expect.anything());
    });

    it("toasts an error when refresh rejects", async () => {
      let rejectRefresh: (e?: unknown) => void = () => {};
      (actions.onRefresh as ReturnType<typeof vi.fn>).mockReturnValue(
        new Promise((_res, rej) => {
          rejectRefresh = rej;
        }),
      );
      renderHook(() => useKanbanShortcuts(baseState(), actions));
      press("r");
      await new Promise<void>((res) => {
        rejectRefresh(new Error("nope"));
        setTimeout(res, 0);
      });
      expect(toastError).toHaveBeenCalled();
    });
  });
});
