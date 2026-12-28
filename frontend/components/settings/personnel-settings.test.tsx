import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import { renderWithIntl } from "@/test-utils/render-with-intl";
import userEvent from "@testing-library/user-event";

import { ApiError, type ApiDiveraSyncPreview, type ApiDiveraSyncResult, type ApiPersonnel } from "@/lib/api-client";

const apiPerson = (overrides: Partial<ApiPersonnel> = {}): ApiPersonnel => ({
  id: "11111111-1111-1111-1111-111111111111",
  name: "Müller Stefan",
  role: "Offizier",
  role_sort_order: 0,
  status: "available",
  tags: [],
  checked_in: true,
  checked_in_at: "2026-05-01T00:00:00Z",
  checked_out_at: null,
  created_at: "2026-05-01T00:00:00Z",
  updated_at: "2026-05-01T00:00:00Z",
  kennung: null,
  divera_linked: false,
  planned_from: null,
  planned_until: null,
  ...overrides,
});

const getAllPersonnel = vi.fn();
const createPersonnel = vi.fn();
const updatePersonnel = vi.fn();
const deletePersonnel = vi.fn();
const getAllSettings = vi.fn();
const updateSetting = vi.fn();
const getDiveraSyncPreview = vi.fn<() => Promise<ApiDiveraSyncPreview>>();
const executeDiveraSync = vi.fn<() => Promise<ApiDiveraSyncResult>>();
/** Capability registry – decides whether the «Mit Divera abgleichen» button is live. */
const getIntegrations = vi.fn();

vi.mock("@/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-client")>()),
  apiClient: {
    getAllPersonnel: (...args: unknown[]) => getAllPersonnel(...args),
    createPersonnel: (...args: unknown[]) => createPersonnel(...args),
    updatePersonnel: (...args: unknown[]) => updatePersonnel(...args),
    deletePersonnel: (...args: unknown[]) => deletePersonnel(...args),
    updatePersonnelCategorySortOrder: vi.fn(),
    // The Gradabkürzungen card loads its map from the settings row.
    getAllSettings: (...args: unknown[]) => getAllSettings(...args),
    updateSetting: (...args: unknown[]) => updateSetting(...args),
    getDiveraSyncPreview: () => getDiveraSyncPreview(),
    executeDiveraSync: () => executeDiveraSync(),
    getIntegrations: (...args: unknown[]) => getIntegrations(...args),
  },
}));

const capability = (configured: boolean) => ({
  provider: configured ? "divera" : null,
  display_name: configured ? "DIVERA 24/7" : null,
  configured,
  capabilities: [],
  blocked: false,
  blocked_reason: null,
});

const integrationsWithPersonnel = (configured: boolean) => ({
  alarms: capability(configured),
  alerting: capability(configured),
  personnel: capability(configured),
  vehicles: capability(false),
  builtin_alarm_paths: [],
  known_providers: [],
  deployment: { role: "production", label: null, blocked_domains: [] },
});

const toastError = vi.fn();
const toastSuccess = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    error: (...args: unknown[]) => toastError(...args),
    success: (...args: unknown[]) => toastSuccess(...args),
  },
}));

const phone = vi.hoisted(() => ({ current: false }));
vi.mock("@/components/ui/use-mobile", () => ({ useIsMobile: () => phone.current }));

import { PersonnelSettings } from "@/components/settings/personnel-settings";

beforeEach(() => {
  localStorage.clear();
  phone.current = false;
  getAllPersonnel.mockReset().mockResolvedValue([]);
  createPersonnel.mockReset();
  updatePersonnel.mockReset();
  deletePersonnel.mockReset();
  getAllSettings.mockReset().mockResolvedValue({});
  updateSetting.mockReset().mockResolvedValue({ key: "", value: "" });
  getDiveraSyncPreview.mockReset();
  executeDiveraSync.mockReset();
  toastError.mockReset();
  toastSuccess.mockReset();
  // The registry answer is cached per module, not per test – clear it so one test's
  // "not configured" cannot decide the next test's sync button.
  getIntegrations.mockReset().mockResolvedValue(integrationsWithPersonnel(true));
});

describe("PersonnelSettings", () => {
  it("locks the Divera sync, with a reason, when no personnel provider is configured", async () => {
    getIntegrations.mockResolvedValue(integrationsWithPersonnel(false));
    renderWithIntl(<PersonnelSettings />);

    const syncButton = await screen.findByRole("button", { name: /Mit Divera abgleichen/i });
    await waitFor(() => expect(syncButton).toBeDisabled());
    // Never disabled in silence: the reason sits next to the control.
    expect(screen.getByRole("note")).toBeInTheDocument();
  });

  it("shows a person whose name changes as «alt → neu», and that change alone can be synced", async () => {
    getDiveraSyncPreview.mockResolvedValue({
      new: [],
      renamed: [
        {
          member: { divera_id: 4711, name: "Muster Anna" },
          status: "renamed",
          existing_id: "11111111-1111-1111-1111-111111111111",
          existing_name: "Muster Anna-Lena",
          divera_linked: true,
        },
      ],
      unchanged: [],
      not_in_divera: [],
    });
    executeDiveraSync.mockResolvedValue({ created: 0, renamed: 1, deleted: 0, unchanged: 0, linked: 0, kept_assigned: 0 });
    const user = userEvent.setup();
    renderWithIntl(<PersonnelSettings />);

    const syncButton = await screen.findByRole("button", { name: /Mit Divera abgleichen/i });
    await waitFor(() => expect(syncButton).toBeEnabled());
    await user.click(syncButton);

    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("Name geändert")).toBeInTheDocument();
    expect(within(dialog).getByText("Muster Anna").parentElement).toHaveTextContent("Muster Anna-Lena → Muster Anna");
    await user.click(within(dialog).getByRole("button", { name: "Abgleichen" }));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Abgleich abgeschlossen: 1 umbenannt"));
  });

  it("says a name clash (409) under the Kennung field, not in a toast", async () => {
    const { ApiError } = await import("@/lib/api-client");
    createPersonnel.mockRejectedValue(
      new ApiError("„Meier Alex“ gibt es schon. Kennung angeben, z.B. Jahrgang oder Personal-Nr.", 409, true),
    );
    const user = userEvent.setup();
    renderWithIntl(<PersonnelSettings />);
    await waitFor(() => expect(getAllPersonnel).toHaveBeenCalled());

    await user.click(screen.getByRole("button", { name: /Person erstellen/i }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText(/^Name\s*\*?$/i), "Meier Alex");
    await user.type(within(dialog).getByLabelText(/Grad/i), "Offizier");
    await user.click(within(dialog).getByRole("button", { name: /Erstellen/i }));

    const kennung = within(dialog).getByLabelText(/^Kennung$/);
    await waitFor(() => expect(kennung).toHaveAttribute("aria-invalid", "true"));
    const message = document.getElementById(kennung.getAttribute("aria-describedby")!.split(" ")[0])!;
    expect(message).toHaveTextContent("„Meier Alex“ gibt es schon. Kennung angeben");
    expect(message).toHaveAttribute("role", "alert");
    expect(toastError).not.toHaveBeenCalled();
    // The dialog stays open: the operator fixes it right there.
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("creates a person on happy-path submit", async () => {
    createPersonnel.mockResolvedValue(apiPerson({ name: "Müller Stefan" }));
    const user = userEvent.setup();
    renderWithIntl(<PersonnelSettings />);
    await waitFor(() => expect(getAllPersonnel).toHaveBeenCalled());

    await user.click(screen.getByRole("button", { name: /Person erstellen/i }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText(/^Name\s*\*?$/i), "Müller Stefan");
    await user.type(within(dialog).getByLabelText(/Grad/i), "Offizier");
    await user.click(within(dialog).getByRole("button", { name: /Erstellen/i }));

    await waitFor(() => expect(createPersonnel).toHaveBeenCalledTimes(1));
    expect(createPersonnel).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Müller Stefan",
        role: "Offizier",
        status: "available",
        tags: [],
      }),
    );
  });

  it("warns about unsaved changes when cancelling while dirty", async () => {
    const user = userEvent.setup();
    renderWithIntl(<PersonnelSettings />);
    await waitFor(() => expect(getAllPersonnel).toHaveBeenCalled());

    await user.click(screen.getByRole("button", { name: /Person erstellen/i }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText(/^Name\s*\*?$/i), "Halffilled");
    await user.click(within(dialog).getByRole("button", { name: /Abbrechen/i }));

    expect(await screen.findByText(/Ungespeicherte Änderungen/i)).toBeInTheDocument();
  });

  it("adds and removes a custom tag before submit", async () => {
    createPersonnel.mockResolvedValue(apiPerson());
    const user = userEvent.setup();
    renderWithIntl(<PersonnelSettings />);
    await waitFor(() => expect(getAllPersonnel).toHaveBeenCalled());

    await user.click(screen.getByRole("button", { name: /Person erstellen/i }));
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText(/^Name\s*\*?$/i), "Müller Stefan");
    await user.type(within(dialog).getByLabelText(/Grad/i), "Offizier");

    const tagInput = within(dialog).getByPlaceholderText(/Neuer Tag/i);
    await user.type(tagInput, "Atemschutz");
    await user.click(within(dialog).getByRole("button", { name: /Hinzufügen/i }));

    await user.click(within(dialog).getByRole("button", { name: /Erstellen/i }));

    await waitFor(() => expect(createPersonnel).toHaveBeenCalledTimes(1));
    expect(createPersonnel).toHaveBeenCalledWith(
      expect.objectContaining({ tags: ["Atemschutz"] }),
    );
  });
});

describe("the Grad short forms", () => {
  const openShortForms = async (options: { strict?: boolean } = {}) => {
    getAllPersonnel.mockResolvedValue([apiPerson({ role: "Wachtmeister" })]);
    const user = userEvent.setup();
    renderWithIntl(<PersonnelSettings />, { reactStrictMode: options.strict });
    await user.click(await screen.findByRole("tab", { name: /sortieren/i }));
    const field = within((await screen.findAllByText("Wachtmeister")).at(-1)!.parentElement!).getByRole("textbox");
    return { user, field };
  };

  it("are not written when the settings did not load", async () => {
    getAllSettings.mockRejectedValue(new Error("offline"));
    const { user, field } = await openShortForms();

    await user.click(field);
    await user.tab();

    expect(updateSetting).not.toHaveBeenCalled();
    expect(field).toBeDisabled();
  });

  it("say that they did not load, and come by themselves with the next try", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      getAllSettings
        .mockRejectedValueOnce(new Error("offline"))
        .mockResolvedValue({ "personnel.role_abbreviations": '{"Wachtmeister":"Wm"}' });
      const { field } = await openShortForms();
      expect(await screen.findByText("Nicht geladen")).toBeInTheDocument();
      expect(field).toBeDisabled();

      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(field).toBeEnabled();
      expect(field).toHaveValue("Wm");
      expect(screen.queryByText("Nicht geladen")).not.toBeInTheDocument();

      // Loaded once is enough: a later answer would replace what somebody is typing.
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(getAllSettings).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keep what somebody types when the answer of an overlapping request comes late", async () => {
    let late: (settings: Record<string, string>) => void = () => {};
    getAllSettings
      .mockReturnValueOnce(new Promise((resolve) => (late = resolve)))
      .mockResolvedValue({ "personnel.role_abbreviations": '{"Wachtmeister":"Wm"}' });
    const { user, field } = await openShortForms({ strict: true });
    await waitFor(() => expect(field).toBeEnabled());
    await user.clear(field);
    await user.type(field, "Wmst");
    await act(async () => late({ "personnel.role_abbreviations": '{"Wachtmeister":"Wm"}' }));
    expect(field).toHaveValue("Wmst");
  });

  it("stay loaded when an overlapping request fails late", async () => {
    let fail: (reason: Error) => void = () => {};
    getAllSettings
      .mockReturnValueOnce(new Promise((_, reject) => (fail = reject)))
      .mockResolvedValue({ "personnel.role_abbreviations": '{"Wachtmeister":"Wm"}' });
    const { field } = await openShortForms({ strict: true });
    await waitFor(() => expect(field).toBeEnabled());
    await act(async () => fail(new Error("offline")));
    expect(screen.queryByText("Nicht geladen")).not.toBeInTheDocument();
  });

  it("are asked for once when the server refuses them", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      getAllSettings.mockRejectedValue(new ApiError("Nein", 403));
      await openShortForms();
      expect(await screen.findByText("Nicht geladen")).toBeInTheDocument();
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(getAllSettings).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("are written when one changed, not when a field was only visited", async () => {
    getAllSettings.mockResolvedValue({ "personnel.role_abbreviations": '{"Wachtmeister":"Wm","Leutnant":"Lt"}' });
    const { user, field } = await openShortForms();
    await waitFor(() => expect(field).toHaveValue("Wm"));

    await user.click(field);
    await user.tab();
    expect(updateSetting).not.toHaveBeenCalled();

    await user.type(field, ".");
    await user.tab();
    await waitFor(() =>
      expect(updateSetting).toHaveBeenCalledExactlyOnceWith(
        "personnel.role_abbreviations",
        '{"Wachtmeister":"Wm.","Leutnant":"Lt"}',
      ),
    );
  });

  it("are written again when the earlier try failed, also back to the first value", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    getAllSettings.mockResolvedValue({ "personnel.role_abbreviations": '{"Wachtmeister":"Wm"}' });
    const { user, field } = await openShortForms();
    await waitFor(() => expect(field).toHaveValue("Wm"));
    let refuse: (reason: Error) => void = () => {};
    updateSetting
      .mockReturnValueOnce(new Promise<void>((_, reject) => (refuse = reject)))
      .mockRejectedValueOnce(new Error("offline"));

    await user.type(field, ".");
    await user.tab();
    await user.type(field, "x");
    await user.tab();
    refuse(new Error("offline"));
    await waitFor(() => expect(updateSetting).toHaveBeenCalledTimes(2));

    await user.type(field, "{Backspace}");
    await user.tab();
    await waitFor(() =>
      expect(updateSetting).toHaveBeenNthCalledWith(3, "personnel.role_abbreviations", '{"Wachtmeister":"Wm."}'),
    );
  });

  it("are written back, after the running save, when a change is undone", async () => {
    getAllSettings.mockResolvedValue({ "personnel.role_abbreviations": '{"Wachtmeister":"Wm"}' });
    let answerFirst: () => void = () => {};
    updateSetting.mockReturnValueOnce(new Promise<void>((resolve) => (answerFirst = resolve)));
    const { user, field } = await openShortForms();
    await waitFor(() => expect(field).toHaveValue("Wm"));

    await user.type(field, ".");
    await user.tab();
    await user.type(field, "{Backspace}");
    await user.tab();
    expect(updateSetting).toHaveBeenCalledTimes(1);
    answerFirst();

    await waitFor(() =>
      expect(updateSetting).toHaveBeenLastCalledWith("personnel.role_abbreviations", '{"Wachtmeister":"Wm"}'),
    );
    expect(updateSetting).toHaveBeenCalledTimes(2);
  });
});

// Phone sweep 14.11.2026: the desk toolbar (half-width search, two buttons, a five-column table)
// squeezed into 393px. The phone gets a full-width search over a plain read-only list.
describe("PersonnelSettings on a phone", () => {
  it("lists name over Grad · tags · «Nicht verfügbar», searchable, with no way to edit", async () => {
    phone.current = true;
    getAllPersonnel.mockResolvedValue([
      apiPerson({ id: "p1", name: "Bendik-Dimitrijević Alexandra", role: "Mannschaft", tags: ["Atemschutz"] }),
      apiPerson({ id: "p2", name: "Müller Stefan", role: "Offizier", status: "unavailable" }),
    ]);
    const user = userEvent.setup();
    renderWithIntl(<PersonnelSettings />);

    expect(await screen.findByText("Bendik-Dimitrijević Alexandra")).toBeInTheDocument();
    expect(screen.getByText("Mannschaft · Atemschutz")).toBeInTheDocument();
    expect(screen.getByText("Offizier · Nicht verfügbar")).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("button", { name: /Person erstellen|Mit Divera abgleichen|Aktionen/ })).toBeNull();

    await user.type(screen.getByPlaceholderText("Person suchen …"), "müller");
    expect(screen.queryByText("Bendik-Dimitrijević Alexandra")).toBeNull();
    expect(screen.getByText("Müller Stefan")).toBeInTheDocument();
  });
});
