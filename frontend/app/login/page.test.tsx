import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import { renderWithIntl } from "@/test-utils/render-with-intl";
import userEvent from "@testing-library/user-event";

const mockPush = vi.fn();
const mockReplace = vi.fn();
const mockLogin = vi.fn();
const mockLogout = vi.fn();
const mockSetSelectedEvent = vi.fn();
const mockCreateDemoSandbox = vi.fn();
const mockGetEvent = vi.fn();
const mockGetSetupStatus = vi.fn();
const mockGetIncident = vi.fn();
const mockGetDemoStatus = vi.fn();
const mockGetMicrosoftAuthConfig = vi.fn();
const mockSession: { sessionUnknown: boolean; recheckSession: () => void; user?: { role: string } } = {
  sessionUnknown: false,
  recheckSession: vi.fn(),
};
const mockStartMicrosoftLogin = vi.fn();

// Stable like the real Next router — the setup-status effect depends on it.
const mockRouter = { push: mockPush, replace: mockReplace };
vi.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
}));

vi.mock("@/lib/contexts/auth-context", () => ({
  useAuth: () => ({ login: mockLogin, logout: mockLogout, ...mockSession }),
}));

vi.mock("@/lib/contexts/event-context", () => ({
  useEvent: () => ({ setSelectedEvent: mockSetSelectedEvent }),
  apiEventToEvent: (apiEvent: { id: string; name: string }) => ({
    id: apiEvent.id,
    name: apiEvent.name,
  }),
}));

vi.mock("@/lib/auth-client", () => ({
  getMicrosoftAuthConfig: (...args: unknown[]) => mockGetMicrosoftAuthConfig(...args),
  startMicrosoftLogin: () => mockStartMicrosoftLogin(),
}));

vi.mock("@/lib/api-client", () => ({
  apiClient: {
    getDemoStatus: (...args: unknown[]) => mockGetDemoStatus(...args),
    createDemoSandbox: (...args: unknown[]) => mockCreateDemoSandbox(...args),
    getEvent: (...args: unknown[]) => mockGetEvent(...args),
    getSetupStatus: (...args: unknown[]) => mockGetSetupStatus(...args),
    getIncident: (...args: unknown[]) => mockGetIncident(...args),
  },
}));

import { ApiError } from "@/lib/api/types/common";
import { takeLoginReturn } from "@/lib/login-return";
import LoginPage from "./page";

const SANDBOX_EVENT_ID = "11111111-2222-3333-4444-555555555555";

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mockGetSetupStatus.mockResolvedValue({ claimed: true });
  mockGetDemoStatus.mockResolvedValue({
    demo: true,
    next_reset: null,
    seconds_until_reset: 3600,
    reset_interval_hours: 2,
  });
  mockGetMicrosoftAuthConfig.mockResolvedValue(null);
  mockLogin.mockResolvedValue(undefined);
  mockLogout.mockResolvedValue(undefined);
  mockCreateDemoSandbox.mockResolvedValue({
    event_id: SANDBOX_EVENT_ID,
    name: "Demo-Lage #ab12",
  });
  mockGetEvent.mockResolvedValue({
    id: SANDBOX_EVENT_ID,
    name: "Demo-Lage #ab12",
    training_flag: false,
    created_at: "2026-06-11T10:00:00Z",
    updated_at: "2026-06-11T10:00:00Z",
    archived_at: null,
    last_activity_at: "2026-06-11T10:00:00Z",
    incident_count: 12,
  });
});

describe("LoginPage while the sign-in options are out", () => {
  it("keeps the room of the last visit's options, and offers none of them yet", async () => {
    localStorage.setItem("kp-login-options", JSON.stringify({ demo: true, microsoft: false }));
    mockGetDemoStatus.mockReturnValue(new Promise(() => {}));
    renderWithIntl(<LoginPage />);

    expect(await screen.findByText("Anmelden als Bearbeiter")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Anmelden/ })).not.toBeInTheDocument();
  });

  it("keeps a refusal in place until the next answer", async () => {
    mockGetDemoStatus.mockResolvedValue({ demo: false });
    mockLogin.mockRejectedValueOnce(new ApiError("nope", 401)).mockReturnValueOnce(new Promise(() => {}));
    const user = userEvent.setup();
    renderWithIntl(<LoginPage />);
    await user.type(await screen.findByLabelText("Benutzername"), "kp");
    await user.type(screen.getByLabelText("Passwort"), "falsch");
    await user.click(screen.getByRole("button", { name: "Anmelden" }));
    const refusal = await screen.findByText("nope");

    await user.click(screen.getByRole("button", { name: "Anmelden" }));
    expect(refusal).toBeInTheDocument();
  });
});

describe("LoginPage demo sandbox flow", () => {
  // Block 20 (04.12.2026): the login says what the two roles get, and links back to the site.
  it("says what each role gets and links to the site", async () => {
    renderWithIntl(<LoginPage />);

    expect(await screen.findByText("Bearbeiter: Board · Betrachter: Wandanzeige")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /kp-rueck.ch – selbst betreiben/ })).toHaveAttribute(
      "href",
      "https://kp-rueck.ch/#betrieb",
    );
  });

  it("creates a sandbox and selects it on demo-editor login", async () => {
    const user = userEvent.setup();
    renderWithIntl(<LoginPage />);

    await user.click(await screen.findByRole("button", { name: /Anmelden als Bearbeiter/i }));

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/"));
    expect(mockLogin).toHaveBeenCalledWith("demo-editor", "demo123");
    expect(mockCreateDemoSandbox).toHaveBeenCalledTimes(1);
    expect(mockSetSelectedEvent).toHaveBeenCalledWith(
      expect.objectContaining({ id: SANDBOX_EVENT_ID }),
    );
  });

  it("still navigates when the sandbox call fails", async () => {
    mockCreateDemoSandbox.mockRejectedValue(new Error("429 Too Many Requests"));
    const user = userEvent.setup();
    renderWithIntl(<LoginPage />);

    await user.click(await screen.findByRole("button", { name: /Anmelden als Bearbeiter/i }));

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/"));
    expect(mockSetSelectedEvent).not.toHaveBeenCalled();
    // No error message shown — sandbox is best-effort
    expect(screen.queryByText(/fehlgeschlagen/i)).not.toBeInTheDocument();
  });

  it("says that the demo is full and stays on the login page, signed out", async () => {
    // The API client has put the coded sentence into the visitor's language already.
    const full = "Die Demo ist gerade voll. Bitte später nochmals versuchen.";
    mockCreateDemoSandbox.mockRejectedValue(new ApiError(full, 503, false, "demo_full"));
    const user = userEvent.setup();
    renderWithIntl(<LoginPage />);

    await user.click(await screen.findByRole("button", { name: /Anmelden als Bearbeiter/i }));

    expect(await screen.findByText(full)).toBeInTheDocument();
    expect(mockLogout).toHaveBeenCalledTimes(1);
    // It used to land on an empty board.
    expect(mockPush).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /Anmelden als Bearbeiter/i })).toBeEnabled();
  });

  it("creates its own sandbox on demo-viewer login", async () => {
    const user = userEvent.setup();
    renderWithIntl(<LoginPage />);

    await user.click(await screen.findByRole("button", { name: /Anmelden als Betrachter/i }));

    // Viewers also get their own Demo-Lage (not a shared base event), then land
    // on the read-only board.
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/display/board"));
    expect(mockLogin).toHaveBeenCalledWith("demo-viewer", "demo123");
    expect(mockCreateDemoSandbox).toHaveBeenCalled();
    expect(mockSetSelectedEvent).toHaveBeenCalledWith(
      expect.objectContaining({ id: SANDBOX_EVENT_ID }),
    );
  });
});

describe("LoginPage opened by a link with a language", () => {
  it("takes `lang` off the URL, so the language switcher's reload is not overruled", async () => {
    window.history.replaceState(null, "", "/login?lang=fr&from=site");
    try {
      renderWithIntl(<LoginPage />);

      await waitFor(() => expect(window.location.search).toBe("?from=site"));
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });
});

describe("LoginPage first-run gating", () => {
  it("redirects to /setup while the board is unclaimed", async () => {
    mockGetSetupStatus.mockResolvedValue({ claimed: false });
    renderWithIntl(<LoginPage />);

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/setup"));
  });

  it("stays a login page when the setup status cannot be read (fail open)", async () => {
    // getSetupStatus swallows network errors into null — an unreachable
    // backend must never lock a working station out of its login.
    mockGetSetupStatus.mockResolvedValue(null);
    renderWithIntl(<LoginPage />);

    await screen.findByRole("button", { name: /Anmelden als Bearbeiter/i });
    expect(mockReplace).not.toHaveBeenCalled();
  });
});

/**
 * Both ways in are on screen at once. The password form used to hide behind a
 * «Mit Passwort anmelden» link whenever Entra ID was configured, which cost a click
 * on every login for the accounts that have no Entra ID at all — the Magazin display,
 * the shared editor account, and everyone during an outage of the identity provider.
 */
describe("LoginPage – beide Anmeldewege", () => {
  beforeEach(() => {
    mockGetDemoStatus.mockResolvedValue({
      demo: false,
      next_reset: null,
      seconds_until_reset: 0,
      reset_interval_hours: 0,
    });
  });

  it("shows the password form next to the Microsoft button, without a click", async () => {
    mockGetMicrosoftAuthConfig.mockResolvedValue({
      client_id: "c",
      tenant_id: "t",
      redirect_uri: "https://kp.example.li/auth/callback",
    });
    renderWithIntl(<LoginPage />);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Mit Microsoft anmelden/i })).toBeInTheDocument(),
    );
    expect(screen.getByLabelText(/Benutzername/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Passwort/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Anmelden$/i })).toBeInTheDocument();
  });

  it("shows the password form when no identity provider is configured", async () => {
    mockGetMicrosoftAuthConfig.mockResolvedValue(null);
    renderWithIntl(<LoginPage />);

    await waitFor(() => expect(screen.getByLabelText(/Benutzername/i)).toBeInTheDocument());
    expect(
      screen.queryByRole("button", { name: /Mit Microsoft anmelden/i }),
    ).not.toBeInTheDocument();
  });
});

describe("LoginPage with a page to return to", () => {
  beforeEach(() => {
    mockGetDemoStatus.mockResolvedValue({ demo: false, next_reset: null, seconds_until_reset: 0, reset_interval_hours: 0 });
    mockGetMicrosoftAuthConfig.mockResolvedValue({ client_id: "c", tenant_id: "t", redirect_uri: "https://kp.example.li/auth/callback" });
  });
  afterEach(() => {
    delete mockSession.user;
    window.history.replaceState(null, "", "/");
    sessionStorage.clear();
  });
  const open = (wanted: string) => {
    window.history.replaceState(null, "", `/login?return_to=${encodeURIComponent(wanted)}`);
    renderWithIntl(<LoginPage />);
  };
  const signIn = async () => {
    mockLogin.mockResolvedValue({ role: "editor" });
    // The form is inert until the options are in.
    await screen.findByRole("button", { name: /Mit Microsoft anmelden/i });
    await userEvent.type(screen.getByLabelText(/Benutzername/i), "someone");
    await userEvent.type(screen.getByLabelText(/Passwort/i), "secret");
    await userEvent.click(screen.getByRole("button", { name: /^Anmelden$/i }));
  };

  it("opens it after the password, with the Ereignis of its Einsatz chosen", async () => {
    mockGetIncident.mockResolvedValue({ event_id: SANDBOX_EVENT_ID });
    const wanted = "/?highlight=99999999-2222-4333-8444-555555555555&detail=1";
    open(wanted);
    await signIn();
    await waitFor(() => expect(mockPush).toHaveBeenCalledExactlyOnceWith(wanted));
    expect(mockSetSelectedEvent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: SANDBOX_EVENT_ID }));
  });

  it("opens it although the Einsatz is gone", async () => {
    mockGetIncident.mockRejectedValue(new ApiError("weg", 404));
    const wanted = "/map?highlight=99999999-2222-4333-8444-555555555555";
    open(wanted);
    await signIn();
    await waitFor(() => expect(mockPush).toHaveBeenCalledExactlyOnceWith(wanted));
    expect(mockSetSelectedEvent).not.toHaveBeenCalled();
  });

  it("opens the board instead of another site", async () => {
    open("//example.com/board");
    await signIn();
    await waitFor(() => expect(mockPush).toHaveBeenCalledExactlyOnceWith("/"));
  });

  it("opens it when there is a session already", async () => {
    mockSession.user = { role: "editor" };
    open("/map?highlight=abc");
    await waitFor(() => expect(mockReplace).toHaveBeenCalledExactlyOnceWith("/map?highlight=abc"));
  });

  it("keeps it for the way back from Microsoft", async () => {
    // Never leaves: the test stays on this page.
    mockStartMicrosoftLogin.mockResolvedValue("#microsoft");
    open("/settings?section=users");
    await userEvent.click(await screen.findByRole("button", { name: /Mit Microsoft anmelden/i }));
    await waitFor(() => expect(takeLoginReturn()).toBe("/settings?section=users"));
  });
});

describe("LoginPage without an answer to the session check", () => {
  it("says so instead of a form that cannot work, asks again, and reads the options once the server is back", async () => {
    mockSession.sessionUnknown = true;
    vi.useFakeTimers();
    const view = renderWithIntl(<LoginPage />);
    expect(screen.getByRole("heading", { name: "Server nicht erreichbar" })).toBeInTheDocument();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(mockSession.recheckSession).toHaveBeenCalledTimes(1);
    expect(mockGetDemoStatus).not.toHaveBeenCalled();

    vi.useRealTimers();
    mockSession.sessionUnknown = false;
    view.rerender(<LoginPage />);
    // The options are read now, and the demo's own way in is offered.
    expect(await screen.findByRole("button", { name: /Anmelden als Bearbeiter/i })).toBeInTheDocument();
    expect(mockGetDemoStatus).toHaveBeenCalledTimes(1);
  });

  it("does not let the read of the outage overrule the one after it", async () => {
    let failFirst: (answer: null) => void = () => {};
    mockGetDemoStatus.mockReturnValueOnce(new Promise((resolve) => { failFirst = resolve; }));
    const view = renderWithIntl(<LoginPage />);
    mockSession.sessionUnknown = true;
    view.rerender(<LoginPage />);
    mockSession.sessionUnknown = false;
    view.rerender(<LoginPage />);
    expect(await screen.findByRole("button", { name: /Anmelden als Bearbeiter/i })).toBeInTheDocument();
    await act(async () => failFirst(null));
    expect(screen.getByRole("button", { name: /Anmelden als Bearbeiter/i })).toBeInTheDocument();
  });
});

describe("LoginPage while signing in", () => {
  it("shows the busy button with words, and no made-up percentage", async () => {
    mockGetDemoStatus.mockResolvedValue({ demo: false });
    mockLogin.mockReturnValue(new Promise(() => {})); // the sign-in never answers
    const user = userEvent.setup();
    renderWithIntl(<LoginPage />);

    await user.type(await screen.findByLabelText(/Benutzername/i), "editor");
    await user.type(screen.getByLabelText(/Passwort/i), "editor");
    await user.click(screen.getByRole("button", { name: "Anmelden" }));

    const busy = await screen.findByRole("button", { name: /Wird angemeldet …/ });
    expect(busy).toBeDisabled();
    expect(busy.querySelector("[data-slot=shell-loader]")).not.toBeNull();
    // It used to be a progress bar above the card creeping up by Math.random() to 85 %.
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("marks only the demo button that was pressed as busy", async () => {
    mockLogin.mockReturnValue(new Promise(() => {}));
    const user = userEvent.setup();
    renderWithIntl(<LoginPage />);

    await user.click(await screen.findByRole("button", { name: /Anmelden als Bearbeiter/i }));

    expect(await screen.findByRole("button", { name: /Wird angemeldet …/ })).toBeDisabled();
    const viewer = screen.getByRole("button", { name: /Anmelden als Betrachter/i });
    expect(viewer).toBeDisabled();
    expect(viewer.querySelector("[data-slot=shell-loader]")).toBeNull();
  });
});
