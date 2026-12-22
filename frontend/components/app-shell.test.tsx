import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

const mockUseAuth = vi.fn();
let pathname = "/";

vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
}));

vi.mock("@/lib/contexts/auth-context", () => ({
  useAuth: () => mockUseAuth(),
}));

// Everything the shell mounts besides the palette is irrelevant here and pulls in
// half the app's contexts — stub it down to the one thing under test.
vi.mock("@/components/ui/command-palette", () => ({
  CommandPalette: ({ open }: { open: boolean }) => <div data-testid="command-palette">{open ? "open" : "closed"}</div>,
}));
vi.mock("@/lib/hooks/use-global-navigation", () => ({
  GlobalShortcuts: () => <div data-testid="global-shortcuts" />,
}));
vi.mock("@/components/demo-banner", () => ({ DemoBanner: () => null }));
vi.mock("@/components/deployment-banner", () => ({ DeploymentBanner: () => <div data-testid="deployment-band" /> }));
vi.mock("@/components/standby-band", () => ({ StandbyBand: () => null }));
vi.mock("@/components/stale-data-banner", () => ({ StaleDataBanner: () => null }));
vi.mock("@/components/notifications/persistent-notification-sidebar", () => ({
  PersistentNotificationSidebar: () => <div data-testid="notification-sidebar" />,
}));

import { AppShell } from "@/components/app-shell";
import { CommandPalette } from "@/components/lazy-surfaces";

// Its chunk is in, so «not in the document» below means «not mounted», never «not loaded yet».
beforeAll(async () => {
  CommandPalette.prefetch();
  await vi.dynamicImportSettled();
});

beforeEach(() => {
  pathname = "/";
  mockUseAuth.mockReturnValue({ isAuthenticated: false });
});

/**
 * ⌘K used to work on the login screen and on the public phone forms, because the
 * palette was mounted for everybody. It lists the board's actions and the names of
 * the open Aufträge — none of which is public, and a keyboard shortcut is not an
 * access control. Gating the MOUNT (not the handler) is what also removes the
 * document-level `keydown` listener and the `kp:open-command-palette` listener.
 */
describe("AppShell – Kommandopalette", () => {
  it("does not mount the palette while signed out", () => {
    render(<AppShell>content</AppShell>);
    expect(screen.queryByTestId("command-palette")).not.toBeInTheDocument();
  });

  it("does not mount it on the public phone forms either", () => {
    pathname = "/alarm";
    render(<AppShell>content</AppShell>);
    expect(screen.queryByTestId("command-palette")).not.toBeInTheDocument();
  });

  // The palette is a lazy chunk; its keys are the shell's, so an early ⌘K opens it when it lands.
  it("opens it on ⌘K once an editor is signed in", async () => {
    mockUseAuth.mockReturnValue({ isAuthenticated: true, isViewer: false });
    render(<AppShell>content</AppShell>);
    fireEvent.keyDown(document, { key: "k", metaKey: true });
    expect(await screen.findByTestId("command-palette")).toHaveTextContent("open");
  });

  // A viewer (on a phone only) has no command to give: they write or open writing sheets.
  it("does not mount it for a viewer", () => {
    mockUseAuth.mockReturnValue({ isAuthenticated: true, isViewer: true });
    render(<AppShell>content</AppShell>);
    expect(screen.queryByTestId("command-palette")).not.toBeInTheDocument();
  });

  it("keeps a wall display quiet: no palette, no notification sidebar", () => {
    mockUseAuth.mockReturnValue({ isAuthenticated: true, isViewer: false });
    pathname = "/display/board";
    render(<AppShell>content</AppShell>);
    expect(screen.queryByTestId("command-palette")).not.toBeInTheDocument();
    expect(screen.queryByTestId("notification-sidebar")).not.toBeInTheDocument();
  });

  it("mounts the global G-chords once, only when signed in", () => {
    mockUseAuth.mockReturnValue({ isAuthenticated: true });
    const { unmount } = render(<AppShell>content</AppShell>);
    expect(screen.getAllByTestId("global-shortcuts")).toHaveLength(1);
    unmount();
    mockUseAuth.mockReturnValue({ isAuthenticated: false });
    render(<AppShell>content</AppShell>);
    expect(screen.queryByTestId("global-shortcuts")).not.toBeInTheDocument();
  });
});

// The wrong tab at 02:00: staging must say so where the work is done, not only on the link pages.
describe("AppShell – staging band", () => {
  it.each(["/", "/settings", "/login", "/display/board", "/feld"])("stands on %s", (route) => {
    pathname = route;
    render(<AppShell>content</AppShell>);
    expect(screen.getByTestId("deployment-band")).toBeInTheDocument();
  });
});

/**
 * iOS 26 draws a progressive blur over the top ~40pt of an installed web app unless the element
 * at the top edge sits in a position:fixed/sticky container spanning the viewport with an opaque
 * background — then it takes that colour instead (WebKit's fixed-container-edge sampling). The
 * shell is that container; in flow (`h-dvh`) it was not, and the owner's «Einstellungen» heading
 * came out soft in the home-screen app.
 */
describe("AppShell – top edge of the installed app", () => {
  it("is a viewport-spanning fixed container with the page colour", () => {
    pathname = "/settings";
    render(<AppShell>content</AppShell>);
    const shell = document.querySelector('[data-slot="app-shell"]')!;
    expect(shell).toHaveClass("fixed", "inset-0", "bg-background");
    expect(shell).not.toHaveClass("h-dvh");
  });

  it("leaves the link pages in document flow (their sticky header is the edge container)", () => {
    pathname = "/feld";
    render(<AppShell>content</AppShell>);
    expect(document.querySelector('[data-slot="app-shell"]')).toBeNull();
  });
});

describe("AppShell – on paper", () => {
  it("goes back in flow for print, so the A4 view is not clipped to one page", () => {
    // A fixed shell would be the containing block of the absolute `.print-view` and clip it to a
    // viewport-high page (measured: 5 A4 pages → 1); and a fixed box repeats on every sheet.
    const css = readFileSync(resolve(__dirname, "../app/globals.css"), "utf8");
    // jsdom applies no stylesheet: this only checks the print rules still name the shell.
    const print = css.slice(css.indexOf("@media print {"));
    expect(print).toContain('[data-slot="app-shell"]');
  });
});

