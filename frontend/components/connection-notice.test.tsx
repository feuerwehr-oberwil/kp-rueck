import { describe, expect, it, vi, beforeEach } from "vitest";
import { screen, act } from "@testing-library/react";
import { renderWithIntl } from "@/test-utils/render-with-intl";

import type { WebSocketStatus } from "@/lib/websocket-client";

let mockLastSyncAt: Date | null = null;
let mockLoadError: Error | null = null;
let mockNeverLoaded = false;
let mockLiveSince: Date | null | undefined = undefined;
let mockWsStatus: WebSocketStatus = "disconnected";
let statusListener: ((status: WebSocketStatus) => void) | null = null;
let mockRestReachable = true;
let restListener: ((reachable: boolean) => void) | null = null;
let mockPathname = "/map";
const refreshOperations = vi.fn(async () => {});

vi.mock("@/lib/contexts/operations-context", () => ({
  useOperations: () => ({ refreshOperations, boardNeverLoaded: mockNeverLoaded }),
  useBoardSyncStatus: () => ({ lastSyncAt: mockLastSyncAt, loadError: mockLoadError, liveSince: mockLiveSince }),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
}));

vi.mock("@/lib/websocket-client", () => ({
  wsClient: {
    reconnect: vi.fn(),
    getStatus: () => mockWsStatus,
    onStatusChange: (cb: (s: WebSocketStatus) => void) => {
      statusListener = cb;
      cb(mockWsStatus);
      return () => {
        statusListener = null;
      };
    },
  },
}));

vi.mock("@/lib/api-client", () => ({
  getRestReachable: () => mockRestReachable,
  onRestReachableChange: (cb: (reachable: boolean) => void) => {
    restListener = cb;
    return () => {
      restListener = null;
    };
  },
}));

import { ConnectionNotice } from "@/components/connection-notice";

beforeEach(() => {
  mockLastSyncAt = null;
  mockLoadError = null;
  mockNeverLoaded = false;
  mockLiveSince = undefined;
  mockWsStatus = "disconnected";
  statusListener = null;
  mockRestReachable = true;
  restListener = null;
  mockPathname = "/map";
  refreshOperations.mockClear();
});

/** Nothing on screen. The line a screen reader watches stays: put in with its first words, it would
 *  not be read out. */
const expectSilence = () => {
  expect(screen.getByRole("status")).toBeEmptyDOMElement();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
};

describe("ConnectionNotice", () => {
  it("renders nothing while the WebSocket is connected and a load got through since it came up", () => {
    mockWsStatus = "connected";
    mockLiveSince = new Date(Date.now() - 20 * 60_000);
    mockLastSyncAt = new Date(Date.now() - 10 * 60_000);
    renderWithIntl(<ConnectionNotice />);
    expectSilence();
  });

  it("stays up after a reconnect until a load is confirmed, and says which of the two is missing", () => {
    mockWsStatus = "connected";
    mockLiveSince = new Date(Date.now() - 20_000);
    mockLastSyncAt = new Date(2026, 9, 2, 9, 41, 7);
    renderWithIntl(<ConnectionNotice />);
    const banner = screen.getByRole("status");
    expect(banner).toHaveTextContent("Verbindung steht wieder – der aktuelle Stand ist noch nicht bestätigt");
    expect(banner).toHaveTextContent("Stand 09:41:07");
    expect(banner).not.toHaveTextContent(/Verbindung verloren/i);
  });

  it("stays up while the socket is still connecting past the threshold", () => {
    mockWsStatus = "connecting";
    mockLastSyncAt = new Date(Date.now() - 60_000);
    renderWithIntl(<ConnectionNotice />);
    expect(screen.getByRole("status")).toHaveTextContent(/Verbindung verloren/i);
  });

  it("renders nothing when there has never been a successful sync", () => {
    mockWsStatus = "disconnected";
    mockLastSyncAt = null;
    renderWithIntl(<ConnectionNotice />);
    expectSilence();
  });

  it("renders the warning when WS is disconnected and last sync is stale", () => {
    mockWsStatus = "disconnected";
    mockLastSyncAt = new Date(Date.now() - 60_000);
    renderWithIntl(<ConnectionNotice />);
    expect(screen.getByRole("status")).toHaveTextContent(/Verbindung verloren/i);
    // The confirmed time, to the second — not «vor 1 Minute».
    expect(screen.getByRole("status")).toHaveTextContent(/Stand \d{2}:\d{2}:\d{2}/);
  });

  it("shows after a failed board load even while the WebSocket is connected", () => {
    mockWsStatus = "connected";
    mockLastSyncAt = new Date(Date.now() - 60_000);
    mockLoadError = new Error("503");
    renderWithIntl(<ConnectionNotice />);
    expect(screen.getByRole("status")).toHaveTextContent(/Aktualisierung fehlgeschlagen/i);
  });

  it("names the time of the last good board when a reload fails, and never «Verbindung verloren»", () => {
    // A 500 is an answer: the connection is fine, the board is still stale.
    mockWsStatus = "connected";
    mockLastSyncAt = new Date(2026, 8, 23, 9, 55, 0);
    mockLoadError = new Error("500");
    renderWithIntl(<ConnectionNotice />);
    const banner = screen.getByRole("status");
    expect(banner).toHaveTextContent("Aktualisierung fehlgeschlagen – das Board zeigt den letzten geladenen Stand – Stand 09:55:00");
    expect(banner).not.toHaveTextContent(/Verbindung verloren/i);
  });

  it("reloads the board from the failed-load banner", async () => {
    mockLastSyncAt = new Date(Date.now() - 60_000);
    mockLoadError = new Error("503");
    renderWithIntl(<ConnectionNotice />);
    await act(async () => screen.getByRole("button", { name: "Erneut laden" }).click());
    expect(refreshOperations).toHaveBeenCalledTimes(1);
  });

  it("says the board never loaded on other pages, without naming a last update that never happened", () => {
    mockWsStatus = "connected";
    mockLastSyncAt = null;
    mockLoadError = new Error("timeout");
    mockNeverLoaded = true;
    mockPathname = "/map";
    renderWithIntl(<ConnectionNotice />);
    const banner = screen.getByRole("status");
    expect(banner).toHaveTextContent("Einsätze konnten nicht geladen werden");
    expect(banner).not.toHaveTextContent(/Stand|Letzte Aktualisierung/i);
  });

  it("stands back on the board when it never loaded — the board's error panel says it", () => {
    mockLastSyncAt = null;
    mockLoadError = new Error("timeout");
    mockNeverLoaded = true;
    mockPathname = "/";
    renderWithIntl(<ConnectionNotice />);
    expectSilence();
  });

  it("speaks on the board itself when what it painted was never confirmed and the next load fails", () => {
    mockWsStatus = "connected";
    mockLastSyncAt = null;
    mockLoadError = new Error("500");
    mockPathname = "/";
    renderWithIntl(<ConnectionNotice />);
    expect(screen.getByRole("status")).toHaveTextContent("Aktualisierung fehlgeschlagen");
    expect(screen.getByRole("button", { name: /Nicht bestätigt/ })).toBeVisible();
  });

  it("shows on a REST outage even while the WebSocket claims connected", () => {
    mockWsStatus = "connected";
    mockLastSyncAt = new Date(Date.now() - 2_000);
    mockRestReachable = false;
    renderWithIntl(<ConnectionNotice />);
    expect(screen.getByRole("status")).toHaveTextContent(/Verbindung verloren/i);
  });

  it("hides again when the api-client reports REST reachable", () => {
    mockWsStatus = "connected";
    mockLastSyncAt = new Date(Date.now() - 2_000);
    mockRestReachable = false;
    renderWithIntl(<ConnectionNotice />);
    expect(screen.getByRole("status")).toHaveTextContent(/Verbindung verloren/i);

    act(() => {
      mockRestReachable = true;
      restListener?.(true);
    });

    expectSilence();
  });

  it("a reconnect alone does not clear it — the first confirmed load does", () => {
    mockWsStatus = "disconnected";
    mockLiveSince = null;
    mockLastSyncAt = new Date(Date.now() - 60_000);
    const { rerender } = renderWithIntl(<ConnectionNotice />);
    expect(screen.getByRole("status")).toHaveTextContent(/Verbindung verloren/i);

    act(() => {
      mockWsStatus = "connected";
      mockLiveSince = new Date();
      statusListener?.("connected");
    });
    expect(screen.getByRole("status")).toHaveTextContent(/noch nicht bestätigt/i);

    // The resync lands.
    mockLastSyncAt = new Date(Date.now() + 1);
    rerender(<ConnectionNotice />);
    expectSilence();
  });

  it("says on a tap what a narrow head has no room for", async () => {
    mockLastSyncAt = new Date(2026, 9, 2, 9, 41, 7);
    renderWithIntl(<ConnectionNotice compact />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    // the server still answers: old, not offline
    expect(screen.getByRole("button", { name: "Stand 09:41:07" })).toBeInTheDocument();
    act(() => {
      mockRestReachable = false;
      restListener?.(false);
    });
    await act(async () => screen.getByRole("button", { name: /^Offline\s·\sStand\s09:41$/ }).click());
    expect(screen.getByRole("dialog")).toHaveTextContent("Verbindung verlorenDaten sind möglicherweise veraltet.Stand 09:41:07");
  });

  it("colours the page heads while it shows, and no longer", () => {
    mockLastSyncAt = new Date(Date.now() - 60_000);
    const { unmount } = renderWithIntl(<ConnectionNotice />);
    expect(document.documentElement).toHaveAttribute("data-connection-lost");
    unmount();
    expect(document.documentElement).not.toHaveAttribute("data-connection-lost");
  });
});
